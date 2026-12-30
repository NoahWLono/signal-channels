// SPDX-License-Identifier: AGPL-3.0-only
// Models profile selection only. Does not provide WebView storage.
package androidx.webkit;

import android.webkit.WebView;

public final class WebViewCompat {
    public static boolean throwsOnSet, wrongProfile;
    public static int attempts;
    private final String name;

    private WebViewCompat(String name) { this.name = name; }
    public String getName() { return name; }

    public static void setProfile(WebView view, String name) {
        attempts++;
        if (view.getUrl() != null || view.getSettings().getJavaScriptEnabled()
                || view.getTag() != null || view.getParent() != null) {
            throw new AssertionError("Profile must be selected before enabling content");
        }
        if (throwsOnSet) throw new IllegalStateException();
        view.setTag(new WebViewCompat(name));
    }

    public static WebViewCompat getProfile(WebView view) {
        return wrongProfile ? new WebViewCompat("Default") : (WebViewCompat) view.getTag();
    }
    public static void reset() {
        wrongProfile = false;
        throwsOnSet = false;
        attempts = 0;
        WebViewFeature.supported = true;
    }
}
