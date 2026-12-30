# Disappearing messages

A publisher can choose how long a new post stays available. On the publishing device, open **Channel details → Disappearing messages**. Choose a preset or **Custom time**, choose a whole number and unit, then **Save timer**. For example, set **3** and **Days**. Return to these settings to select **Off**. The new setting is saved locally, including when offline. Each new post carries its own signed deadline. Existing posts never acquire a new deadline.

The range is **one minute through 90 days**, in whole minutes. Presets include five minutes, one hour, eight hours, one day, one week and four weeks. The timer is off by default. With the timer off the ordinary service retention window still applies. A receiving device can keep its last 100 posts longer than that window.

[Signal's current chat documentation](https://support.signal.org/hc/en-us/articles/360007320771-Set-and-manage-disappearing-messages) describes a custom limit of four weeks. It starts the sender’s timer on send and the recipient’s timer on read. This proposal uses one deadline so the service knows when to stop distributing the shared encrypted body. The service learns that deadline. No reader sends its local viewing time.

## What readers experience

- The clock starts when the publisher selects **Publish**, including for a queued post. All devices use the same absolute deadline. There are no per-reader timers or read acknowledgements. This differs from a chat timer that starts on first viewing by the recipient.
- A timed post shows the deadline in the device's local time zone. The deadline is absolute Unix time. A day means 24 hours regardless of daylight saving changes.
- If a reader opens a channel after a deadline, it can verify the signed position and continue to the next available post without receiving the expired text. It does not need a new invitation solely because a short timer elapsed. The separate 90-day history cutoff can require a new invitation.
- When the app is unlocked, it checks deadlines without network access, on return to the foreground and periodically for changes to the system clock. When a passphrase-protected vault is locked, there is no decryption key available to edit it. Expired posts are removed on the next successful unlock, before the channel list is shown.
- A timer cannot prevent someone from copying a post, saving a screenshot, modifying their app or changing their clock. Backups, memory, in-flight network responses and storage remnants can outlive the deadline. Keep device clocks accurate.

## An eight-hour timer in real time

In the [eight-hour check](../evidence/elapsed-timers.json) one client refreshed 193 times. After the second post expired the original signed headers remained intact. The client could still receive the three-day post and the next update. The expired body was absent from the response and a locked copy disappeared on unlock. An offline reader verified the same two posts. This test used a local TLS service and the client functions, without changing the clock. It did not exercise a suspended phone.

## A three-day example

A post published on Saturday, March 13, 2027 at 12:07 PM in New York expires on Tuesday at 1:07 PM in New York. The clock moves forward that weekend. In Auckland the same deadline is Wednesday, March 17 at 6:07 AM. Both devices allow 72 hours. Opening the channel late does not restart the timer.

In a [controlled-clock test](../evidence/channel-days.json), a publisher in New York and a reader in Auckland both unlocked offline one millisecond before and exactly at each of four deadlines. The posts set for 1, 3, 28 and 90 days were visible before their own deadlines and absent at them. A second reader caught up on day 90 and saw just the two untimed posts. See [how to repeat the test](TESTING.md#custom-days-and-daylight-saving-time).

## How it works

Normal posts are direct Sender Key messages. A timed post consists of a Sender Key header and **one encrypted attachment** for all readers. This is a new Channels format. It is not wire compatible with ordinary Signal disappearing messages.

1. The publisher creates a random 256-bit content key and 96-bit IV using the platform cryptographic random generator. The UTF-8 body uses a two-byte big-endian length followed by the bytes and zero padding to a multiple of 1,024. The maximum is 4,096 UTF-8 bytes. Web Crypto AES-256-GCM authenticates the body and binds the channel, sequence, predecessor, creation time, close flag and expiry as additional data. Each content key is used once.
2. The Sender Key plaintext contains that key and IV, the SHA-256 digest of the base64url attachment, the deadline, channel, position, predecessor, creation time and closure flag. The publisher signs the encrypted header, deadline, digest and other routing fields using the timed-post domain in `src/wire.ts`. The hash chain covers this signed input. The server can see the deadline, approximate length and digest. It does not receive the plaintext, content key or IV.
3. The ledger checks the signature and payload digest. It stores the signed header and the attachment in the same transaction. Only the attachment table can contain the timed body ciphertext. Reads exclude the attachment immediately at the deadline. Gateway page caching ends at the earlier of the next deadline or two seconds. Periodic sweeps delete expired attachment rows in bounded batches. An expired retry has exactly the same signed header. It cannot reinsert the expired data. Closing a channel is permanent even after its closing message expires.
4. A recipient verifies the signature, chain, requested position, digest, deadline and sealed header. If the attachment is already late it never opens the text. A missing attachment ahead of its signed deadline triggers a clock or consistency error. The recipient consumes the Sender Key message in either valid case, so there is no gap in the ratchet. Unexpired bodies must also pass authenticated decryption, length and UTF-8 checks.
5. The client prunes the visible post, device-link checkpoint, invitation checkpoint and any queued attachment. A transport failure leaves only the header needed for a safe retry after the deadline. A device link made before expiration is subject to the same deadline on import. The credential and channel continue to work.

Signed headers and encrypted key material remain until normal history pruning. This is application-level removal, with no guarantee of secure media erasure. A service or recipient that retains the original ciphertext as well as appropriate reading keys can retain the plaintext. Independent review of this attachment format, timer semantics, clock skew, data retention and mobile lifecycle behavior is required before launch.

## What happens to an existing backup

In a [one-minute test](../evidence/storage-lifetime.json), an operator snapshot taken before expiry retained both encrypted bodies. The live service removed the expired body. Both browsers kept their encrypted vaults unchanged while locked. The publisher and reader each unlocked offline and saw only the three-day update.

| Storage location | Before the deadline | After the deadline |
| --- | ---: | ---: |
| Live ledger after cleanup | 2 encrypted bodies | 1 encrypted body |
| Unmodified earlier backup | 2 encrypted bodies | 2 encrypted bodies |
| Signed headers in the live ledger | 2 | 2 |
| Posts visible to each client when unlocked | 2 | 1 |

Plan a separate retention policy for snapshots and redundant copies. Restrict who can read or restore them. Restoring a copy does not change a post’s signed deadline. See the [test method](TESTING.md#locked-vaults-and-backup-retention) and [service operations](OPERATIONS.md).

The [offline restore tool](OPERATIONS.md#prepare-a-restore-offline) checks a snapshot against a separately approved checksum, removes expired bodies and rebuilds a new database before it can be considered for service. It keeps the signed positions needed to catch up within the history window. The original backup still needs its own deletion policy. Review [the restore exercise](TESTING.md#offline-restore-after-expiry) for the checks and their limits.

In a [restore test with five million subscriptions](../evidence/restore-preparation.json), the original backup still contained the one-minute and three-day ciphertexts. After the one-minute deadline, the prepared database retained the three-day text in encrypted form and the signed position of the expired update. A reader verified the next untimed post. Nobody promoted this test copy to a live service.

## Reproduce the checks

For a real one-minute deadline across a publisher and two linked readers, see the [linked client test](TESTING.md#linked-clients-on-a-single-channel) and [measured results](../evidence/linked.json). One reader goes offline. The other exits, restarts and unlocks after the deadline. Both must agree on the first and third posts with the second absent. A [separate restart run](../evidence/soak.json) checks the encrypted body has already left the database before 2,048 readers process its retained header.

Run `node --test test/disappearing.test.ts`. The tests control wall time and use real local cryptographic operations with a temporary SQLite file. They cover mixed deadlines, a three-day timer, the 90-day limit, changed attachments, missing data, late replay, restart, locked storage, linked readers, offline sending, final notices, delayed gateway responses and idle cache eviction. `npm run e2e` also waits for a one-minute timer in Chromium and offline WebKit and checks the next update. Use two independent profiles to reproduce that check manually.

Run `npm run expiry-wave` to exercise 1,001 simultaneous deadlines. The service hides all expired bodies before cleanup. It then removes the rows in batches of 500, 500 and one, with a restart after the first batch. When a batch fills, the service requests another sweep after 200 milliseconds. Otherwise it checks every ten seconds. The reader verifies 42 pages of history and sees only the later unexpired post. See [the recorded result](../evidence/expiry-wave.json).
