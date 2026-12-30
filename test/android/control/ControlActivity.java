// SPDX-License-Identifier: AGPL-3.0-only
package local.webview.control;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.RenderProcessGoneDetail;

/** A disposable control with no Channels code, data, connection or INTERNET permission. */
public final class ControlActivity extends Activity {
    private static final String TAG = "LocalViewTest";
    private boolean closed;

    private void mark(String step) {
        Log.i(TAG, step);
    }

    private void end(WebView web) {
        if (closed) return;
        closed = true;
        setContentView(new View(this));
        web.destroy();
        finish();
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        mark("LAUNCH");
        WebView web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                mark(d.didCrash() ? "CRASH" : "STOP");
                end(v);
                return true;
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (closed) return;
                mark("PAGE");
                v.evaluateJavascript("document.querySelector('p')?.textContent === 'Hello'", r -> {
                    if (closed) return;
                    mark("true".equals(r) ? "TEXT" : "TEXT_FAIL");
                    v.evaluateJavascript("Boolean(crypto.subtle && indexedDB && WebAssembly)", q -> {
                        if (closed) return;
                        mark("true".equals(q) ? "API" : "API_FAIL");
                        v.evaluateJavascript("new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0))"
                                + " instanceof WebAssembly.Module", t -> {
                            if (closed) return;
                            mark("true".equals(t) ? "EMPTY_MODULE" : "MODULE_FAIL");
                            mark("DONE");
                            end(v);
                        });
                    });
                });
            }
        });
        setContentView(web);
        mark("LOAD");
        web.loadDataWithBaseURL("https://webview.invalid/",
            "<!doctype html><html lang='en'><body><p>Hello</p></body></html>",
            "text/html", "UTF-8", null);
    }
}
