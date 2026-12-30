// SPDX-License-Identifier: AGPL-3.0-only
// Robolectric test double. Never included in a distributed app.
package org.thoughtcrime.securesms.keyvalue;

public final class SignalStore {
    public static boolean registered = true, rejected, complete = true, deprecated;
    public static long since = 1234;
    public static String aci = "synthetic-host-A";
    public static String localKey;
    public static boolean refuseWrite;
    private static final SignalStore INSTANCE = new SignalStore();
    public static final SignalStore Companion = INSTANCE;

    public static SignalStore account() { return INSTANCE; }
    public static SignalStore registration() { return INSTANCE; }
    public static SignalStore misc() { return INSTANCE; }
    public SignalStore getPreferenceDataStore() { return INSTANCE; }
    public String getString(String key, String fallback) {
        if (!key.equals("channels.localProfileKey.v1")) throw new AssertionError();
        return localKey == null ? fallback : localKey;
    }
    public void putString(String key, String value) {
        if (!key.equals("channels.localProfileKey.v1")) throw new AssertionError();
        if (!refuseWrite) localKey = value;
    }
    public String getAci() { return aci; }
    public boolean isRegistered() { return registered; }
    public boolean isUnauthorizedReceived() { return rejected; }
    public boolean isRegistrationComplete() { return complete; }
    public boolean isClientDeprecated() { return deprecated; }
    public long getRegisteredAtTimestamp() { return since; }
}
