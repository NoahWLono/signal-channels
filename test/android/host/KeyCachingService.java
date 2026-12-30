// SPDX-License-Identifier: AGPL-3.0-only
// Robolectric test double. Never included in a distributed app.
package org.thoughtcrime.securesms.service;

import android.content.Context;

public final class KeyCachingService {
    public static boolean locked;
    public static boolean isLocked(Context ignored) { return locked; }
}
