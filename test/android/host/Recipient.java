// SPDX-License-Identifier: AGPL-3.0-only
// Robolectric test double. Never included in a distributed app.
package org.thoughtcrime.securesms.recipients;

import android.app.Activity;
import java.util.function.Consumer;

public final class Recipient {
    private static final Recipient SELF = new Recipient();
    private static Consumer<Recipient> observer;

    public static Recipient self() { return SELF; }
    public Recipient live() { return SELF; }
    public void observe(Activity ignored, Consumer<Recipient> callback) { observer = callback; }
    public static void notifyChange() { if (observer != null) observer.accept(SELF); }
    public static void reset() { observer = null; }
}
