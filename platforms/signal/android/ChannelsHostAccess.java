// SPDX-License-Identifier: AGPL-3.0-only
package org.privatechannels.app;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.thoughtcrime.securesms.keyvalue.SignalStore;
import org.thoughtcrime.securesms.recipients.Recipient;
import org.thoughtcrime.securesms.service.KeyCachingService;

/** Main-thread host checks. No account state is sent to the renderer. */
final class ChannelsHostAccess {
    private static final long AWAY_LIMIT_MS = 45_000L;
    private static final String LOCAL_KEY = "channels.localProfileKey.v1";
    private static final int ENCODING = Base64.NO_WRAP | Base64.NO_PADDING | Base64.URL_SAFE;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ChannelsActivity owner;
    private final Runnable discard;
    private final Runnable expire = this::check;
    private long openedRegistration;
    private String openedAccount;
    private long hiddenAt = -1;
    private boolean closed;

    ChannelsHostAccess(ChannelsActivity owner, Runnable discard) {
        this.owner = owner;
        this.discard = discard;
    }

    boolean begin() {
        openedRegistration = SignalStore.account().getRegisteredAtTimestamp();
        openedAccount = currentAccount();
        if (!check()) return false;
        // AccountValues refreshes the local recipient on registration and
        // authorization changes. Recheck on resume even without a notification.
        Recipient.self().live().observe(owner, ignored -> check());
        return !closed;
    }

    private static String currentAccount() {
        Object account = SignalStore.account().getAci();
        return account == null ? null : account.toString();
    }

    // A profile name only selects a local storage partition. It is never a
    // URL, an authentication token, a network identifier or a vault key.
    // Keep one installation key in Signal's encrypted preferences. Separate
    // ACIs do not share website data, even if registration times coincide.
    private String profileName() throws GeneralSecurityException {
        var prefs = SignalStore.Companion.getPreferenceDataStore();
        String encoded = prefs.getString(LOCAL_KEY, null);
        byte[] key = encoded == null ? new byte[32] : Base64.decode(encoded, ENCODING);
        try {
            if (encoded == null) {
                new SecureRandom().nextBytes(key);
                encoded = Base64.encodeToString(key, ENCODING);
                prefs.putString(LOCAL_KEY, encoded);
            }
            if (key.length != 32 || !encoded.equals(Base64.encodeToString(key, ENCODING))
                    || !encoded.equals(prefs.getString(LOCAL_KEY, null))) {
                throw new GeneralSecurityException();
            }
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            byte[] tag = mac.doFinal(openedAccount.getBytes(StandardCharsets.UTF_8));
            return "Channels-" + Base64.encodeToString(tag, ENCODING);
        } finally {
            Arrays.fill(key, (byte) 0);
        }
    }

    // Must run before any navigation, script evaluation or profile access.
    // Never fall back to WebView's shared default profile.
    boolean isolate(WebView view) {
        if (!check()) return false;
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                String profile = profileName();
                WebViewCompat.setProfile(view, profile);
                if (profile.equals(WebViewCompat.getProfile(view).getName())) return check();
            }
        } catch (RuntimeException | GeneralSecurityException ignored) {
            // Fail closed without logging any storage or account details.
        }
        Toast.makeText(owner.getApplicationContext(),
                "Channels needs protected storage and an up-to-date Android System WebView.",
                Toast.LENGTH_LONG).show();
        close();
        return false;
    }

    private boolean check() {
        if (closed) return false;
        long now = SystemClock.elapsedRealtime();
        if (owner.isFinishing() || owner.isDestroyed()
                || !SignalStore.account().isRegistered()
                || SignalStore.account().isUnauthorizedReceived()
                || !SignalStore.registration().isRegistrationComplete()
                || SignalStore.misc().isClientDeprecated()
                || SignalStore.account().getRegisteredAtTimestamp() != openedRegistration
                || openedAccount == null || !openedAccount.equals(currentAccount())
                || KeyCachingService.isLocked(owner)
                || (hiddenAt >= 0 && (now < hiddenAt || now - hiddenAt >= AWAY_LIMIT_MS))) {
            close();
            return false;
        }
        return true;
    }

    void pause() {
        if (closed || hiddenAt >= 0) return;
        hiddenAt = SystemClock.elapsedRealtime();
        main.postDelayed(expire, AWAY_LIMIT_MS);
    }

    boolean resume() {
        main.removeCallbacks(expire);
        if (!check()) return false;
        hiddenAt = -1;
        return true;
    }

    void close() {
        if (closed) return;
        dispose();
        discard.run();
        if (!owner.isFinishing() && !owner.isDestroyed()) owner.finish();
    }

    void dispose() {
        closed = true;
        openedAccount = null;
        main.removeCallbacks(expire);
    }
}
