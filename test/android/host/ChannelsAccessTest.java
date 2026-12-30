// SPDX-License-Identifier: AGPL-3.0-only
package org.privatechannels.app;

import static org.junit.Assert.*;

import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.time.Duration;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.LooperMode;
import org.robolectric.shadows.ShadowLooper;
import org.robolectric.shadows.ShadowSystemClock;
import org.thoughtcrime.securesms.keyvalue.SignalStore;
import org.thoughtcrime.securesms.recipients.Recipient;
import org.thoughtcrime.securesms.service.KeyCachingService;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {35, 36})
@LooperMode(LooperMode.Mode.PAUSED)
public final class ChannelsAccessTest {
    private ActivityController<ChannelsActivity> controller;
    private ChannelsActivity screen;
    private WebView web;

    @Before public void prepare() {
        SignalStore.registered = true;
        SignalStore.complete = true;
        SignalStore.deprecated = false;
        SignalStore.rejected = false;
        SignalStore.since = 1234;
        SignalStore.aci = "synthetic-host-A";
        SignalStore.refuseWrite = false;
        SignalStore.localKey = null;
        KeyCachingService.locked = false;
        WebViewCompat.reset();
        Recipient.reset();
    }

    @After public void finish() {
        if (controller != null) controller.pause().stop().destroy();
        prepare();
    }

    private void launch() {
        controller = Robolectric.buildActivity(ChannelsActivity.class).setup();
        screen = controller.get();
        assertFalse(screen.isFinishing());
        web = (WebView) content().getChildAt(0);
        assertEquals(View.VISIBLE, web.getVisibility());
    }

    private ViewGroup content() { return screen.findViewById(android.R.id.content); }

    private String profileAndFinish() {
        launch();
        String profile = WebViewCompat.getProfile(web).getName();
        assertTrue(profile.matches("Channels-[A-Za-z0-9_-]{43}"));
        assertFalse(profile.contains(SignalStore.aci));
        assertFalse(profile.contains(SignalStore.localKey));
        assertEquals("https://appassets.androidplatform.net/channels/index.html", web.getUrl());
        controller.pause().stop().destroy();
        web = null;
        controller = null;
        Recipient.reset();
        return profile;
    }

    @Test public void accountSwitchUsesSeparateStorageAtTheSameOrigin() {
        String a = profileAndFinish();
        SignalStore.since++;
        assertEquals(a, profileAndFinish());
        SignalStore.aci = "synthetic-host-B";
        String b = profileAndFinish();
        assertNotEquals(a, b);
        SignalStore.aci = "synthetic-host-A";
        assertEquals(a, profileAndFinish());
        assertEquals(4, WebViewCompat.attempts);
    }

    @Test public void losingLocalPreferencesStartsANewStoragePartition() {
        String a = profileAndFinish();
        SignalStore.localKey = null;
        assertNotEquals(a, profileAndFinish());
    }

    @Test public void replacementAtSameTimestampClosesTheOpenView() {
        launch();
        SignalStore.aci = "synthetic-host-B";
        Recipient.notifyChange();
        assertClosed();
    }

    @Test public void missingAccountCannotSelectAProfile() {
        SignalStore.aci = null;
        rejectedAtCreation();
        assertNull(SignalStore.localKey);
        assertEquals(0, WebViewCompat.attempts);
    }

    @Test public void unsupportedProfileNeverLoadsDefaultView() {
        WebViewFeature.supported = false;
        rejectedAtCreation();
        assertNull(SignalStore.localKey);
        assertEquals(0, WebViewCompat.attempts);
    }

    @Test public void providerFailureNeverLoadsDefaultView() {
        WebViewCompat.throwsOnSet = true;
        rejectedAtCreation();
        assertEquals(1, WebViewCompat.attempts);
    }

    @Test public void unexpectedProviderProfileIsRejected() {
        WebViewCompat.wrongProfile = true;
        rejectedAtCreation();
        assertEquals(1, WebViewCompat.attempts);
    }

    @Test public void corruptLocalKeyFailsWithoutOverwrite() {
        SignalStore.localKey = "broken";
        rejectedAtCreation();
        assertEquals("broken", SignalStore.localKey);
        assertEquals(0, WebViewCompat.attempts);
    }

    @Test public void failedPreferenceWriteDoesNotLoadContent() {
        SignalStore.refuseWrite = true;
        rejectedAtCreation();
        assertEquals(0, WebViewCompat.attempts);
        assertNull(SignalStore.localKey);
    }

    private void rejectedAtCreation() {
        controller = Robolectric.buildActivity(ChannelsActivity.class).create();
        screen = controller.get();
        assertClosed();
        controller.destroy();
        controller = null;
    }

    private void assertClosed() {
        assertTrue(screen.isFinishing());
        if (web != null) assertNull(web.getParent());
        for (int i = 0; i < content().getChildCount(); i++) {
            assertFalse(content().getChildAt(i) instanceof WebView);
        }
        Recipient.notifyChange();
        assertTrue(screen.isFinishing());
    }

    @Test public void incompleteSetupNeverCreatesWebView() {
        SignalStore.complete = false;
        rejectedAtCreation();
    }

    @Test public void unauthenticatedNeverCreatesWebView() {
        SignalStore.registered = false;
        rejectedAtCreation();
    }

    @Test public void serverRejectionNeverCreatesWebView() {
        SignalStore.rejected = true;
        rejectedAtCreation();
    }

    @Test public void lockedNeverCreatesWebView() {
        KeyCachingService.locked = true;
        rejectedAtCreation();
    }

    @Test public void obsoleteBuildNeverCreatesWebView() {
        SignalStore.deprecated = true;
        rejectedAtCreation();
    }

    @Test public void accountRejectionClosesAnOpenClient() {
        launch();
        SignalStore.rejected = true;
        Recipient.notifyChange();
        assertClosed();
    }

    @Test public void masterSecretClearedForwardsToHostAndCloses() {
        launch();
        screen.onMasterSecretCleared();
        assertTrue(screen.keyCleared);
        assertClosed();
    }

    @Test public void briefPauseHidesTheViewAndCancelsItsTimeout() {
        launch();
        controller.pause();
        assertEquals(View.INVISIBLE, web.getVisibility());
        ShadowLooper.shadowMainLooper().idleFor(Duration.ofSeconds(30));
        controller.resume();
        assertSame(web, content().getChildAt(0));
        assertEquals(View.VISIBLE, web.getVisibility());
        ShadowLooper.shadowMainLooper().idleFor(Duration.ofSeconds(60));
        assertFalse(screen.isFinishing());
    }

    // ActivityController can advance the UI clock during lifecycle work.
    // Call the patched guard directly to isolate both exact instants.
    @Test public void guardChecksExactMonotonicBoundary() {
        launch();
        boolean[] discarded = {false};
        ChannelsHostAccess gate = new ChannelsHostAccess(screen, () -> discarded[0] = true);
        assertTrue(gate.begin());
        long start = SystemClock.elapsedRealtime();
        gate.pause();
        ShadowSystemClock.simulateDeepSleep(Duration.ofMillis(44999));
        assertEquals(44999L, SystemClock.elapsedRealtime() - start);
        assertTrue(gate.resume());
        assertFalse(discarded[0]);
        assertFalse(screen.isFinishing());
        start = SystemClock.elapsedRealtime();
        gate.pause();
        ShadowSystemClock.simulateDeepSleep(Duration.ofMillis(45000));
        assertEquals(45000L, SystemClock.elapsedRealtime() - start);
        assertFalse(gate.resume());
        assertTrue(discarded[0]);
        assertTrue(screen.isFinishing());
    }

    @Test public void pausedClientClosesAtDeadline() {
        launch();
        controller.pause();
        ShadowLooper.shadowMainLooper().idleFor(Duration.ofSeconds(45));
        assertClosed();
        controller.resume();
        assertClosed();
    }

    @Test public void deepSleepCannotExtendTheDeadline() {
        launch();
        controller.pause();
        ShadowSystemClock.simulateDeepSleep(Duration.ofSeconds(45));
        controller.resume();
        assertClosed();
    }

    @Test public void registrationChangeWhileAwayClosesTheOldView() {
        launch();
        controller.pause();
        SignalStore.since++;
        controller.resume();
        assertClosed();
    }

    @Test public void returningToLockedHostNeverShowsTheOldView() {
        launch();
        controller.pause();
        KeyCachingService.locked = true;
        controller.resume();
        assertClosed();
    }
}
