// SPDX-License-Identifier: AGPL-3.0-only
package org.privatechannels.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;

/** An isolated asset origin. No file access, external navigations or JS bridge. */
public final class ChannelsActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/channels/index.html";
    private WebView web;

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE,
                             WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT < 29) {
            Toast.makeText(this, "Channels requires Android 10 or newer.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        web = new WebView(this);
        web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        web.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS);
        // Form values and navigation state belong only to the encrypted vault.
        web.setSaveEnabled(false);
        web.setSaveFromParentEnabled(false);
        web.setFilterTouchesWhenObscured(true);
        final WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // A dead renderer cannot be reused. Keep the rest of the
                // host process alive, discard this view and require a fresh
                // unlock. Never automatically reload a crashing document.
                if (view == web) {
                    releaseClient();
                    if (!isFinishing() && !isDestroyed()) {
                        Toast.makeText(getApplicationContext(),
                            "Channels closed unexpectedly. Open it again to continue.",
                            Toast.LENGTH_LONG).show();
                        finish();
                    }
                }
                return true;
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !HOME.equals(request.getUrl().toString());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (!"https".equals(url.getScheme()) || url.getHost() == null
                    || url.getEncodedUserInfo() != null || url.getEncodedQuery() != null
                    || url.getEncodedFragment() != null) return denied();
                if (!HOST.equals(url.getHost())) {
                    if (!request.isForMainFrame() && !request.isRedirect()
                        && "/ohttp".equals(url.getEncodedPath())
                        && ("OPTIONS".equals(request.getMethod()) || "POST".equals(request.getMethod()))) {
                        return null;
                    }
                    return denied();
                }
                String path = url.getEncodedPath();
                if (!HOST.equals(url.getEncodedAuthority()) || path == null
                    || !path.startsWith("/channels/") || !"GET".equals(request.getMethod())
                    || (request.isForMainFrame() && !HOME.equals(url.toString()))) return denied();
                String type;
                switch (path.substring("/channels/".length())) {
                    case "index.html": type = "text/html"; break;
                    case "app.js": type = "application/javascript"; break;
                    case "app.css": type = "text/css"; break;
                    case "mark.svg": type = "image/svg+xml"; break;
                    case "icon-192.png":
                    case "icon-512.png": type = "image/png"; break;
                    case "manifest.webmanifest": type = "application/manifest+json"; break;
                    default: return denied();
                }
                try {
                    return new WebResourceResponse(type, "UTF-8", 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"),
                        getAssets().open(path.substring(1)));
                } catch (IOException e) { return denied(); }
            }
        });
        if (Build.VERSION.SDK_INT >= 30) {
            web.setOnApplyWindowInsetsListener((v,insets) -> {
                android.graphics.Insets pad = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(pad.left, pad.top, pad.right, pad.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(web);
        web.loadUrl(HOME);
    }
    private static WebResourceResponse denied() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }
    @Override protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        // The host's base activity may reapply a user screenshot preference.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (web != null) web.onResume();
    }
    private void releaseClient() {
        if (web != null) {
            WebView previous = web;
            web = null;
            setContentView(new View(this));
            previous.destroy();
        }
    }
    @Override protected void onDestroy() {
        releaseClient();
        super.onDestroy();
    }
}
