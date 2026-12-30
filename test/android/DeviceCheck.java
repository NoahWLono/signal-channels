// SPDX-License-Identifier: AGPL-3.0-only
package org.privatechannels.devicechecks;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/**
 * Separate instrumentation application, never linked into a product.
 * Both packages and all credentials are disposable. No real endpoints.
 */
public final class DeviceCheck extends Instrumentation {
    private static final String HOST = "org.privatechannels.checkhost";
    private String phase = "start";
    private WebView web;
    private Activity app;
    private static final class ViewClosed extends Exception {}

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        start();
    }

    private void phase(String name) {
        phase = name;
        Bundle b = new Bundle();
        b.putString("phase", name);
        sendStatus(1, b);
    }

    private static void require(boolean condition) {
        if (!condition) throw new AssertionError();
    }

    private String evaluate(String script) throws Exception {
        CountDownLatch replied = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        runOnMainSync(() -> {
            if (app.isFinishing() || app.isDestroyed() || web.getParent() == null) {
                replied.countDown();
                return;
            }
            web.evaluateJavascript(script, result -> {
                value.set(result);
                replied.countDown();
            });
        });
        // An in-flight callback need not arrive when Android tears down a
        // renderer. Report the closing activity without waiting three minutes.
        long deadline = SystemClock.elapsedRealtime() + 180_000;
        while (!replied.await(1, TimeUnit.SECONDS)) {
            runOnMainSync(() -> {
                if (app.isFinishing() || app.isDestroyed() || web.getParent() == null) {
                    replied.countDown();
                }
            });
            require(SystemClock.elapsedRealtime() < deadline);
        }
        if (value.get() == null) throw new ViewClosed();
        return value.get();
    }

    private void until(String condition) throws Exception {
        long end = SystemClock.elapsedRealtime() + 300_000;
        do {
            if ("true".equals(evaluate("Boolean(" + condition + ")"))) return;
            SystemClock.sleep(300);
        } while (SystemClock.elapsedRealtime() < end);
        throw new AssertionError();
    }

    private void click(String selector) throws Exception {
        String q = "document.querySelector(" + JSONObject.quote(selector) + ")";
        until(q + " && !" + q + ".disabled");
        evaluate(q + ".click()");
    }

    private void label(String name) throws Exception {
        String button = "Array.from(document.querySelectorAll('button')).find(b=>"
            + "b.getClientRects().length&&!b.disabled&&((b.getAttribute('aria-label')||"
            + "b.textContent).trim().startsWith(" + JSONObject.quote(name) + ")))";
        until(button);
        evaluate(button + ".click()");
    }

    private void input(String selector, int index, String value) throws Exception {
        String element = "document.querySelectorAll(" + JSONObject.quote(selector) + ")[" + index + "]";
        until(element);
        String event = selector.endsWith("select") ? "change" : "input";
        evaluate("(()=>{let e=" + element + ";e.value=" + JSONObject.quote(value)
                + ";e.dispatchEvent(new Event('" + event + "',{bubbles:true}))})()");
    }

    private JSONObject fixture() throws Exception {
        try (InputStream input = getContext().getAssets().open("fixture.json")) {
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            byte[] block = new byte[4096];
            int n;
            while ((n = input.read(block)) != -1) {
                data.write(block, 0, n);
                require(data.size() <= 20000);
            }
            return new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    private void exercise() throws Exception {
        require(HOST.equals(getTargetContext().getPackageName()));
        JSONObject data = fixture();
        String settings = data.getJSONObject("connection").toString();
        require(data.getJSONObject("connection").getString("relay")
                .matches("https://127\\.0\\.0\\.1:[0-9]{1,5}/ohttp"));
        String pass = UUID.randomUUID().toString();
        phase("launch");
        app = startActivitySync(new Intent(Intent.ACTION_MAIN)
                .setClassName(HOST, "org.privatechannels.app.ChannelsActivity")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        runOnMainSync(() -> {
            ViewGroup content = app.findViewById(android.R.id.content);
            web = (WebView) content.getChildAt(0);
        });
        require(web != null);
        require((app.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0);
        phase("secure-entry");
        until("document.querySelector('main.entry')");
        require("true".equals(evaluate("isSecureContext && !!crypto.subtle && !!indexedDB && !!WebAssembly"
                + " && location.origin === 'https://appassets.androidplatform.net'")));
        phase("create-profile");
        input("form textarea", 0, settings);
        input("input[type=password]", 0, pass);
        input("input[type=password]", 1, pass);
        click("form button.primary");

        phase("subscribe");
        label("Follow with invite");
        input("dialog textarea", 0, data.getString("invitation"));
        label("Check invitation");
        label("Follow channel");
        phase("read-only-decryption");
        until("document.querySelector('.readonly') && document.querySelector('article .expiry')");
        require("true".equals(evaluate("!document.querySelector('.composer') &&"
                + "document.querySelector('.posttext').textContent === " + JSONObject.quote(data.getString("expected")))));
        label("Back to channels");
        label("Add a channel");
        label("Create a channel");
        input("dialog input", 0, "Device announcements");
        label("Create channel");
        phase("custom-timer");
        until("document.querySelector('[aria-label=\"Invite followers\"]')");
        label("Channel details");
        label("Disappearing messages");
        input("dialog select", 0, "-1");
        input(".timerFields input", 0, "3");
        until("document.querySelector('.timerFields select').value === '86400'");
        label("Save timer");
        until("document.querySelector('.timerLink')?.textContent.includes('3 days')");
        phase("publish");
        String body = "A synthetic Android post";
        input(".composer textarea", 0, body);
        click(".composer button");
        until("document.querySelector('article footer svg') && document.querySelector('article .expiry')"
                + " && !document.querySelector('.retry')");
        phase("lock-and-unlock");
        label("Back to channels");
        label("Lock");
        until("document.querySelector('main.entry') && !document.querySelector('article')");
        input("input[type=password]", 0, pass);
        click("form button.primary");
        until("document.querySelectorAll('button.row').length===2");
        click("button.row");
        until("document.querySelector('.composer') && document.querySelector('article .expiry')");
        require("true".equals(evaluate("document.querySelector('.posttext').textContent === "
                + JSONObject.quote(body))));
        runOnMainSync(app::finish);
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            exercise();
            result.putString("checks", "PASS");
            result.putInt("api", Build.VERSION.SDK_INT);
            result.putString("webviewVersion", WebView.getCurrentWebViewPackage().versionName);
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("failed", phase);
            result.putString("type", error.getClass().getSimpleName());
            finish(Activity.RESULT_CANCELED, result);
        }
    }
}
