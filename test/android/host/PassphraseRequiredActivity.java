// SPDX-License-Identifier: AGPL-3.0-only
// Robolectric test double. Never included in a distributed app.
package org.thoughtcrime.securesms;

import android.app.Activity;
import android.os.Bundle;

public class PassphraseRequiredActivity extends Activity {
    public boolean keyCleared;

    @Override protected final void onCreate(Bundle state) {
        super.onCreate(state);
        onCreate(state, true);
    }

    protected void onCreate(Bundle state, boolean ready) {}

    public void onMasterSecretCleared() {
        keyCleared = true;
        finish();
    }
}
