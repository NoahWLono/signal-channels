# Channels for Signal · 1.0 release candidate

An independent, invitation-only broadcast feature for technical review. A publisher can send text updates to a channel with at most **5,000,000 active subscriptions**. Followers cannot post, reply or enumerate each other. Linked readers share one credential. One publisher device holds the signing state.

**Do not deploy this as Signal or use it for sensitive traffic.** The code runs and the archive includes patches for three client repositories. This is an unaudited proposal. It uses Signal's Sender Key and anonymous credential libraries with a separate invitation, storage and delivery system. It has no connection to live Signal accounts or production infrastructure. Privacy equivalence, sustained five-million-device throughput and app-store readiness remain unverified. See [privacy review](docs/PRIVACY.md) and [release gates](docs/RELEASE.md).

<p>
  <img width="72%" src="evidence/screenshots/publisher.png" alt="Publisher view with a channel list and a text composer" />
  <img width="22%" src="evidence/screenshots/reader.png" alt="Phone layout with the same posts and a read-only footer" />
</p>

[Illustrated review](review/Channels-review.pdf) · [Three integration patches](review/Patches/) · [Timer settings](docs/DISAPPEARING.md) · [Delivery estimates](docs/CAPACITY.md) · [Test methods](docs/TESTING.md) · [Platform builds](docs/PLATFORMS.md) · [Test evidence](evidence/)

Each broadcast is stored once. Readers verify the publisher, sequence and preceding post before rendering text. Optional timers range from **one minute to 90 days** and start when the publisher presses Publish. Invitations are secret and forwardable. There is no public directory, advertiser tracking, contact import, reply field or per-reader read receipt.

In the [linked-client test](evidence/linked.json), the web resources from the Android APK published three timed updates. The iOS document ran in Linux WebKit and shared one subscription with the Linux Electron app. The middle update expired while WebKit was offline and Electron was closed. Both readers then showed only the first and third updates. This tests the shared client and desktop runtime. [Native device validation](docs/PLATFORMS.md) is a separate release step.

The limit counts active subscription credentials. It cannot count unique people or prevent credential sharing. In the [capacity test](evidence/capacity.json), eight contenders raced for the last of five million slots. One succeeded. A [three-day post](evidence/timed-fanout.json) reached all five million storage reads, then expired under a test clock.

All five million subscriptions [verified and decrypted a post in process](evidence/verified.json). A separate [Oblivious HTTP test](evidence/verified-ohttp.json) completed one million reads with up to 128 in flight. It needed three restarts. A larger encrypted HTTP test was still running at export, with 2,308,096 of 5,000,000 reads checked. See the [test record](docs/TESTING.md#per-reader-results) for network failures and Node.js aborts.

In a [four-hour run at the limit](evidence/occupied.json), 48 active readers joined 4,999,952 preloaded subscriptions. They verified 1,056 deliveries over TLS. A post completed during a backup. A second post survived a gateway outage and repeated retries without duplication. Both overflow checks failed as expected, and 48 new readers filled the slots released by the test readers.

In a separate [network run](evidence/soak.json), 2,048 readers enrolled through the relay. The first post expired on a real one-minute timer. After a gateway restart every reader verified the expired position, decrypted the next three posts and left the channel. The run used waves of up to 32 clients and checked 6,144 deliveries. A [TLS browser test](evidence/https.json) used the preconfigured client with separate service processes. These measurements do not establish five million simultaneous connections.

To explore network demand, download [the offline calculator](review/Delivery-calculator.html) and open it in a browser. It uses [measured encrypted message sizes](evidence/traffic.json). With five million continuously active devices reading every 150 seconds, page reads and renewals would average about 38,889 exchanges per second. The model rises to 66,667 per second during the first 150 seconds after credentials expire together. The [capacity notes](docs/CAPACITY.md) explain the assumptions and what remains to be load-tested.

## Try it locally

Use Node 24.14 or newer in the 24.x line. The archive has a prebuilt `Service` folder. From that folder, run `node server.mjs`. It requires no package installation. For a build from this source tree, use the commands below.

```sh
npm ci --ignore-scripts
npm run build
npm start
```

Open **http://127.0.0.1:4317/** in two separate browser profiles. Two tabs in one profile intentionally share a vault. Use synthetic data. No real phone numbers, Signal accounts or email are needed.

1. In profile A, choose a unique passphrase, then **Create a channel**. Publish a short update with the send button.
2. Choose **Invite followers**. Copy the invitation or scan its QR code as text with a trusted offline reader. Anyone with it may obtain reading keys. Keep it private. Leave **Include the latest post** checked for this test.
3. In profile B, choose **Follow with invite**, paste the text and compare the fingerprint with **Channel details** in A. Select **Follow channel**. The reader sees the latest post and no composer.
4. Publish in A and use **Refresh posts** in B. Disable the network in A, publish, reconnect and use **Retry**. Check for a single copy. The read-only footer and the server's signature checks are independent.
5. To test a third device, open **Channel details → Link a device** in B. On another profile use **Add a channel → Link a subscription**. Within ten minutes, transfer the encrypted packet and its code separately. Confirm the publisher's subscription count remains one. **Unfollow everywhere** releases its slot. An already issued access credential on the other device lasts until the end of the current 15-minute interval.
6. As the publisher, choose **Channel details → Disappearing messages → Custom time**. Enter a number of days, then **Save timer**. Try **1 minute** for a quick check. The timer runs from publication for everyone. A later change only affects new posts. See [timer behavior and limits](docs/DISAPPEARING.md).
7. Reset invitations to reject new admissions with old codes. Use **Close channel** to sign a final post. This is permanent. Existing copies remain readable.

The bundled review server binds to loopback only. For a phone, an installed desktop build or real separate hosts, see [operations](docs/OPERATIONS.md). A new native installation needs the public service connection JSON, then an invitation. Never paste the gateway private key. There is no hosted service or preconfigured Signal endpoint.

## Check the review files

In a fresh source checkout run `python3 scripts/review.py` with Python 3.11 or newer. It checks the review checksums, public patch references and recorded test results using only the standard library. With a separate copy of the ZIP, run `python3 scripts/verify_delivery.py --verify /path/to/archive.zip` from the matching checkout to compare the source and release files against Git. The [build guide](docs/BUILD.md) explains the independent checks and rebuild instructions.

## Code map

| Path | What to review |
| --- | --- |
| `engine/src/lib.rs` | Narrow Rust binding to libsignal Sender Keys, built to WebAssembly |
| `engine/src/access.rs`, `src/access.ts` | Signal zkcredential issuance and fresh presentations for each page |
| `engine/pkg` | Checked-in generated bindings and Wasm so the JavaScript build works immediately |
| `src/client.ts`, `src/wire.ts` | Signed invitations, verified posts, outbox, history and authorization |
| `src/disappearing.ts`, `web/timer.tsx` | Signed deadlines, encrypted attachments and publisher controls |
| `src/vault.ts` | Encrypted browser storage, guarded updates and reader transfers |
| `src/store.ts`, `src/http.ts`, `src/main.ts` | SQLite ledger, OHTTP gateway and independent relay |
| `src/ledger.ts` | Private TLS 1.3 service link and authorized page cache for multiple gateways |
| `native`, `src/native.ts` | Optional credential worker using the same Rust implementation as the client |
| `src/maintenance.ts`, `deploy` | Verified snapshots and two-host service examples |
| `web` | Responsive Preact client with local assets, dark mode and no trackers |
| `platforms`, `scripts/signal_patches.py` | Android, iOS, Electron and Signal integration sources |
| `test`, `evidence` | Reproducible tests, screenshots, capacity results and build verification |

## Build and verify

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run bundle
npm run e2e
npm run embedded
npm run a11y
```

The multi-gateway tests use the OpenSSL command-line tool to make short-lived test certificates. The browser checks use Python 3, Playwright, Chromium and WebKit. To test decoding a locally generated invitation QR code, install Pillow and zxing-cpp and set `VERIFY_QR=1`. Set `CHROMIUM` to a Chromium executable if it is outside `/usr/bin/chromium`. Install Playwright's WebKit runtime separately. The desktop runtime is necessary only for the Electron smoke test. It is not downloaded by `npm ci --ignore-scripts`.

- In the full handoff, `npm run deps:offline` in a clean copy of `Source` can replace `npm ci --ignore-scripts` for Linux, macOS and Windows on x64 and arm64. The script verifies the local archives against the lockfile and refuses an existing node_modules directory.
- `npm run bundle` produces static assets, ESM service executables, an Electron app directory and a complete Xcode project under `build`. For mobile and desktop builds see [platforms](docs/PLATFORMS.md).
- `npm run scale` allocates five million real SQLite memberships. `npm run fanout` independently populates five million and reads one signed post using each distinct ticket. Run these separately on a local disk with at least 2 GiB free. They run for minutes or longer and perform significant writes. Neither generates public network traffic. To reproduce the migration test, run `npm run fanout -- --save-v1` in a fresh tree followed by `node test/upgrade.ts`. Allow an additional GiB for the synthetic fixture.
- `npm run engine` rebuilds the Wasm from the lockfile. Audited inputs should include the generated artifacts. The reference build used Rust 1.101.0, target `wasm32-unknown-unknown`, protoc 32.0 and wasm-bindgen-cli 0.2.114. Install those first. For an offline comparison, extract the full archive’s `Dependencies/rust-sources.tar.gz` into `Source/build` and run `bash scripts/engine-offline.sh`. The online and offline builds have different source paths. Use the offline build for the packaged artifact check.
- `python3 scripts/signal_patches.py /path/to/checkouts` creates and checks full patches using the exact pinned Git revisions. It needs the three clean checkouts side by side and a prior `npm run bundle`.
- `node build/service/admin.mjs check SNAPSHOT_DIRECTORY` verifies a database copy. Use the backup procedure in the operations guide.
- `npm run native` builds the optional local credential worker. `npm run test:native` checks interoperability and measures operation costs. See [cluster setup](docs/CLUSTER.md) and the [build guide](docs/BUILD.md) for multiple gateways and the offline toolchain.
- `npm run fanout -- --timed` exercises an encrypted three-day post at full storage cardinality. It then advances the ledger clock and checks that the payload is gone. This mode is incompatible with exporting a v1 fixture.
- `npm run recovery` makes and verifies a disposable backup after the migration test. It expires 4,096 subscriptions on the copy and checks that they can be refilled after restart.
- `npm run test:restore` exercises the packaged [offline restore tool](docs/OPERATIONS.md#prepare-a-restore-offline) on a separate test database after a real one-minute timer. Run `npm run bundle` first on a local POSIX volume.
- `npm run verified` exercises 256 independent subscriptions by default, including private proof issuance and verified decryption. `npm run soak` uses the normal relay budget, a gateway restart and 2,048 readers. `npm run https` exercises the three services and two TLS reverse proxies. See [service and scale tests](docs/TESTING.md) for prerequisites, running times and how to interpret results.

## License and attribution

The project code is AGPL-3.0-only. Existing copyrights and third-party licenses remain with their owners. See `LICENSE`, the lockfiles and the notices in the release archive. Signal is referenced to identify the intended integration and upstream code. No trademark license, approval, official build signature or endorsement is implied.

