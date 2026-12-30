// SPDX-License-Identifier: AGPL-3.0-only
package org.privatechannels.app;

import static org.junit.Assert.*;

import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {35, 36})
public final class ChannelsActivityTest {
    private static final String BASE = "https://appassets.androidplatform.net/channels/";
    private ActivityController<ChannelsActivity> controller;
    private ChannelsActivity activity;
    private WebView client;
    private WebViewClient policy;

    @Before public void launch() {
        controller = Robolectric.buildActivity(ChannelsActivity.class).setup();
        activity = controller.get();
        ViewGroup content = activity.findViewById(android.R.id.content);
        client = (WebView) content.getChildAt(0);
        policy = client.getWebViewClient();
    }

    @After public void close() {
        if (controller != null) controller.pause().stop().destroy();
    }

    private static WebResourceRequest request(String text, String method, boolean main, boolean redirect) {
        return new WebResourceRequest() {
            public Uri getUrl() { return Uri.parse(text); }
            public boolean isForMainFrame() { return main; }
            public boolean hasGesture() { return false; }
            public boolean isRedirect() { return redirect; }
            public String getMethod() { return method; }
            public Map<String,String> getRequestHeaders() { return Collections.emptyMap(); }
        };
    }

    @Test public void standaloneSecuritySettings() throws Exception {
        ApplicationInfo info = activity.getApplicationInfo();
        assertEquals(0, info.flags & ApplicationInfo.FLAG_ALLOW_BACKUP);
        assertEquals(0, info.flags & ApplicationInfo.FLAG_USES_CLEARTEXT_TRAFFIC);
        assertArrayEquals(new String[]{"android.permission.INTERNET"},
            activity.getPackageManager().getPackageInfo(activity.getPackageName(),
                PackageManager.GET_PERMISSIONS).requestedPermissions);
        int secure = WindowManager.LayoutParams.FLAG_SECURE;
        assertEquals(secure, activity.getWindow().getAttributes().flags & secure);
        assertEquals(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS, client.getImportantForAutofill());
        assertEquals(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS, client.getImportantForContentCapture());
        assertFalse(client.isSaveEnabled());
        assertFalse(client.isSaveFromParentEnabled());
        assertTrue(client.getFilterTouchesWhenObscured());
        WebSettings s = client.getSettings();
        assertTrue(s.getJavaScriptEnabled());
        assertTrue(s.getDomStorageEnabled());
        assertFalse(s.getJavaScriptCanOpenWindowsAutomatically());
        assertFalse(s.getAllowContentAccess());
        assertFalse(s.getAllowFileAccess());
        assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, s.getMixedContentMode());
        assertEquals(WebSettings.LOAD_NO_CACHE, s.getCacheMode());
        assertEquals(BASE + "index.html", client.getUrl());
    }

    @Test public void onlyTheLocalDocumentCanNavigate() {
        assertFalse(policy.shouldOverrideUrlLoading(client, request(BASE + "index.html", "GET", true, false)));
        for (String uri : new String[] {
                "https://example.invalid/", "file:///android_asset/index.html",
                "https://appassets.androidplatform.net:8443/channels/index.html",
                BASE + "index.html?unwanted", BASE + "app.js", "https://relay.invalid/ohttp"
        }) {
            WebResourceRequest r = request(uri, "GET", true, false);
            assertTrue(uri, policy.shouldOverrideUrlLoading(client, r));
            assertEquals(uri, 403, policy.shouldInterceptRequest(client, r).getStatusCode());
        }
    }

    @Test public void rendererLossClosesOnlyChannelsAndDiscardsView() {
        assertNotNull(client.getParent());
        assertFalse(activity.isFinishing());
        assertTrue(policy.onRenderProcessGone(client, null));
        assertTrue(activity.isFinishing());
        assertNull(client.getParent());
        ViewGroup content = activity.findViewById(android.R.id.content);
        assertEquals(1, content.getChildCount());
        assertFalse(content.getChildAt(0) instanceof WebView);
        // A late notification must not operate on the destroyed view.
        assertTrue(policy.onRenderProcessGone(client, null));
    }

    @Test public void onlyPostAndPreflightCanLeave() {
        String target = "https://relay.invalid:443/ohttp";
        for (String method : new String[]{"OPTIONS", "POST"}) {
            assertNull(policy.shouldInterceptRequest(client, request(target, method, false, false)));
        }
        for (WebResourceRequest r : new WebResourceRequest[]{
                request(target, "POST", true, false),
                request(target, "POST", false, true),
                request(target, "GET", false, false),
                request(target + "?extra", "POST", false, false),
                request(target + "#extra", "POST", false, false),
                request("https://relay.invalid/%6fhttp", "POST", false, false),
                request("https://name@relay.invalid/ohttp", "POST", false, false),
                request("http://relay.invalid/ohttp", "POST", false, false),
                request(BASE + "unknown", "GET", false, false),
                request(BASE + "index.html", "POST", false, false)
        }) {
            assertEquals(403, policy.shouldInterceptRequest(client, r).getStatusCode());
        }
    }

    @Test public void packagedResourcesAreReadableAndNoStore() throws Exception {
        for (String file : new String[]{"index.html", "app.js", "app.css", "icon-192.png",
                                        "icon-512.png", "mark.svg", "manifest.webmanifest"}) {
            WebResourceResponse r = policy.shouldInterceptRequest(client,
                request(BASE + file, "GET", file.equals("index.html"), false));
            assertEquals(file, 200, r.getStatusCode());
            assertEquals("no-store", r.getResponseHeaders().get("Cache-Control"));
            try (InputStream in = r.getData()) {
                ByteArrayOutputStream content = new ByteArrayOutputStream();
                byte[] block = new byte[4096];
                for (int length; (length = in.read(block)) != -1;) content.write(block, 0, length);
                assertTrue(file, content.size() > 0);
                if (file.equals("index.html")) {
                    String html = content.toString(StandardCharsets.UTF_8.name());
                    assertTrue(html.contains("default-src 'none'"));
                    assertTrue(html.contains("form-action 'none'"));
                    assertTrue(html.contains("script-src 'self' 'wasm-unsafe-eval'"));
                    assertFalse(html.contains("'unsafe-inline'"));
                }
            }
        }
    }
}
