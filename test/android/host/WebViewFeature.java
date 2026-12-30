// SPDX-License-Identifier: AGPL-3.0-only
// Simulates the optional WebView provider capability in the JVM harness.
package androidx.webkit;

public final class WebViewFeature {
    public static final String MULTI_PROFILE = "MULTI_PROFILE";
    public static boolean supported = true;
    public static boolean isFeatureSupported(String feature) {
        return supported && MULTI_PROFILE.equals(feature);
    }
}
