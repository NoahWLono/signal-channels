# What the scale and delivery tests measure

All fixtures are local and synthetic. They use no live accounts, third-party endpoints or push services. The Desktop integration exercise creates disposable identities on the upstream test server inside an isolated network. Start from a clean working copy with the dependencies installed. Run `npm run check`, `npm test` and `npm run bundle` first. Use Node 24.14 or newer within 24.x. See [build steps](BUILD.md) and [privacy limits](PRIVACY.md).

## Choose the right measurement

| Command | What it checks | What it leaves out |
| --- | --- | --- |
| `npm run scale` | Five million rows, eight independent SQLite connections racing for the final slot, an overflow attempt, duplicate join, departure, refill and restart. | Normal network enrollment and decrypting devices. |
| `npm run fanout` | Five million distinct indexed tickets, one signed encrypted post, a real client decryption, four anonymous proof checks and identical envelopes across a complete sequential storage walk. | Proofs and client work for every ticket, HTTP, network and devices. |
| `npm run fanout -- --timed` | A second walk using a three-day post. After all reads it advances a test clock and checks that the only attached ciphertext is gone. | Actual elapsed days and physical disk erasure. |
| `npm run expiry-wave` | 1,001 real timed posts with a shared deadline, one later post, multiple cleanup transactions, a restart and a fresh reader checking every signed position. | Live wall time, network throughput and storage forensics. |
| `npm run verified` | Starts with indexed subscriptions and an authenticated invitation checkpoint. Each reader gets its own ticket and empty credential cache. Each requests a credential, presents a fresh proof and verifies and decrypts a timed post. | Bulk enrollment via normal joins, public ingress and device concurrency. |
| `npm run soak` | Individual enrollment calls through the ordinary rate-limited relay, two gateway workers, a gateway restart, three posts per reader including a timed maximum-size body, and departure of every subscriber. | Multiple machines, actual cellular networks, push or a five-million-device burst. |
| `npm run https` | Authentic TLS endpoints for the relay and gateway, a private mutual TLS ledger, encrypted client requests, restricted paths, invitation changes, unfollow and an upstream outage. | Public DNS, independent operators and long-term certificate management. |
| `CHANNEL_ROSTER_TEST=full npm run https` | Four hours of foreground-style refreshes, normal ticket issuance and renewal, online backup, publisher retries, a gateway restart and slot reuse at the cap. | Only 48 clients actively poll. Other tickets are preloaded rows. All processes run on one host. |
| `npm run test:native` | WebAssembly and native credential interoperability, queue overlap, rejection of mismatched requests and timing for isolated operations. | Network and ledger cost. |

The five-million ceiling applies to **active subscription credentials**. Several devices can share a credential. A single person can obtain multiple credentials. A read credential issued before departure can last until the end of its 15-minute interval. No storage test can demonstrate five million distinct people or simultaneous devices.

## Storage, migration and recovery

Allow at least 2 GiB of free space per storage run. Budget additional space for the backup and migrated fixture. Use local storage. Prefer separate clean trees for comparisons. To exercise the old schema and recovery drill, start with no `build/v1-fixture` directory.

```sh
npm run scale
npm run fanout -- --save-v1
node test/upgrade.ts
npm run recovery
npm run fanout -- --timed
```

The fixture export reconstructs a version 1 test database from a disposable copy. It never downgrades an operational database. The migration test opens that fixture with the version 3 code. The recovery check performs an SQLite snapshot on an idle fixture, compares the trusted head, verifies signatures, checks that gateway keys are absent and refuses to overwrite an existing snapshot. On the copy it expires 4,096 entries in a single cohort, exercises four sweep calls and restarts before filling the newly available slots. It checks the whole snapshot again. Remove only the synthetic fixture after review.

For a shorter provisioning and recovery check, run `node --test test/restart.test.ts`. It checks separate key and ledger creation, restart after a missing or empty database, authenticated configuration mismatches, missing and changed triggers, incorrect index definitions, an inconsistent subscription count, snapshot restore and version migration. The sample system services require a provisioned ledger. See [operations](OPERATIONS.md).

## Offline restore after expiry

Use `npm run bundle` to build the service and offline tool. On an encrypted local POSIX volume, use the first command for 8,192 subscriptions. The second creates five million records. Reserve at least 4 GiB for that test and allow time for two integrity checks and a full SQLite rebuild.

```sh
npm run test:restore
npm run test:restore -- --full
```

Both commands run the packaged admin and [offline restore tool](OPERATIONS.md#prepare-a-restore-offline). The publisher creates a history position and a reader joins at the next one. After populating the roster, the publisher sends a three-day post, a one-minute post and one with the timer off. The snapshot begins before that minute elapses. The test waits for the real deadline before requesting a candidate. It uses simulated ages for one old header, two departure records and 4,096 subscription leases. The [8,192-slot exercise](../evidence/restore-minimum.json) ran with the minimum supported runtime, Node 24.14.0.

The test compares the source database digest and file metadata before and after preparation. The candidate must contain one checked, compact database with no gateway material. A short marker from the expired ciphertext must be present in the source and absent from the candidate. The signed history must match the publisher's tip and the first retained position must point to the removed header. The reader must verify all three positions, see only the first and third bodies and find no break in the chain.

Two simultaneous attempts on an earlier snapshot must produce one winner. The test separately checks invalid inputs, a different but internally valid earlier snapshot presented with the current digest, an incorrect count and a bad signature on history due for removal. Supplying the expected checksum locally exercises comparison only. It cannot establish an external record's authenticity or freshness, or verify erasure on the underlying disk.

In the [five-million-slot exercise](../evidence/restore-preparation.json), the candidate retained 4,995,904 subscriptions and three signed headers. One encrypted body and one of two departure records remained. The reader saw positions 1 and 3. The signing history matched the publisher and the original file stayed unchanged. The preparation took 1,561 seconds on a shared machine at reduced scheduling priority. The complete exercise took 5,390 seconds including setup, checks and the competing preparations. Neither time is a production recovery target.

## Complete per-reader verification

`npm run verified` defaults to 256 subscriptions, two workers, up to four reads in flight per worker and encrypted loopback HTTP to each worker’s gateway. No separate edge is used in that test. An optional in-process mode connects the standard client and credential verifier directly with the ledger. It leaves out HTTP and OHTTP to isolate the cost of proof creation, authorization, ordering and decryption.

To repeat the [loopback run with 1,024 tickets](../evidence/verified-http.json) or the [comparison of credential implementations](../evidence/credentials.json), build the native helper first. The latter also checks operation ordering when some of the requests fail, and clean shutdown. Each implementation processes the same proof samples. Host contention, process boundaries and runtime differences make these timings unsuitable as production capacity estimates.

```sh
npm run native
CHANNEL_TEST_NATIVE="$PWD/native/target/release/channels-issuer" CHANNEL_VERIFIED_READERS=1024 CHANNEL_VERIFIED_WORKERS=2 node test/verified.ts
CHANNEL_BENCH_N=512 node test/native.ts
```

The following command is a long-running, CPU-intensive correctness test. It may take many hours or longer on a single machine. Run `npm run native` first and supply a reviewed local worker. Omit `CHANNEL_TEST_NATIVE` to use the portable verifier.

```sh
CHANNEL_VERIFIED_READERS=5000000 CHANNEL_VERIFIED_WORKERS=4 CHANNEL_VERIFIED_WIDTH=4 CHANNEL_VERIFIED_DIRECT=1 CHANNEL_TEST_NATIVE="$PWD/native/target/release/channels-issuer" node test/verified.ts
```

The maximum outstanding reads in this example is 16. The enrollment stage loads synthetic commitments in batches of 5,000 and checks the indexed count. Only after the roster is complete does it publish one three-day post. A per-worker checkpoint records the next ticket in its own range. A stopped test can resume by setting `CHANNEL_VERIFIED_RESUME` to its own named `build/verified-XXXXXX` directory and supplying the same verifier configuration. Use only your own unchanged fixture, sources and binaries. Resume before the test post expires. Completed range counts omit discarded partial attempts. An uninterrupted successful run removes its fixture. Keep interrupted and resumed fixtures private and out of archives.

### Per-reader results

These three completed tests used the same test program with different fixtures. Every completed read checked authorization, the signed sequence, the publisher’s tip and the decrypted timed post. In each case the database held one signed record and one removable encrypted body. The ceiling on parallel reads is the number of workers times the batch width.

| Path | Subscriptions checked | At most in flight | Successful issuance checks | Encrypted HTTP calls | Read time | Restarts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Encrypted HTTP, two gateways](../evidence/verified-http.json) | 1,024 | 8 | 1,024 | 2,048 | 0h 00m 41s | 0 |
| [In process](../evidence/verified.json) | 5,000,000 | 16 | 5,000,872 | 0 | 16h 34m 47s | 0 |
| [Encrypted HTTP, eight gateways](../evidence/verified-ohttp.json) | 1,000,000 | 128 | 1,003,045 | 2,006,090 | 8h 13m 12s | 3 |

Read time starts after local enrollment and includes interruptions and competing work. The small run used two workers. The million-ticket test used eight loopback gateways. The direct test used four workers and no HTTP. Crossing a 15-minute interval can require another issuance and page request. A successful range counts each reader once. Attempts that never reached a checkpoint are excluded from the request totals. These figures do not estimate a failure rate, a maximum delivery rate or a production service level.

A fourth test targeting five million subscriptions over eight local OHTTP gateways was still in progress at export. Its snapshot contains 2,308,096 completed reads across eight disjoint ranges. It has no final result in this package. To run it, build the native helper and run the following command in an isolated tree. Change the count to 1000000 to repeat the completed million-ticket test. The heap setting was used after the first interruption in each test. The [input hashes](../evidence/verified-inputs.json) cover the three large runs. The [attempt history](../evidence/verification-attempts.json) records when the optional diagnostics observer was present.

```sh
CHANNEL_TEST_NATIVE="$PWD/native/target/release/channels-issuer" \
CHANNEL_VERIFIED_READERS=5000000 CHANNEL_VERIFIED_WORKERS=8 \
CHANNEL_VERIFIED_WIDTH=16 CHANNEL_VERIFIED_DIRECT=0 \
node --max-old-space-size=384 test/verified.ts
```

**Interruptions.** For 1,000,000 subscriptions, the interrupted attempts had saved 163,840 (Node assertion), 516,096 (network error), 778,240 (Node assertion) completed reads respectively. For 5,000,000 subscriptions, the interrupted attempts had saved 0 (network error), 573,440 (network error) completed reads respectively. The numbers are cumulative within each fixture. A resume continues from saved ranges after checking the input files, local verifier and each range boundary.

During one interrupted attempt, only one worker reported its totals. It recorded 16 HTTP errors. Its three sampled errors were connection resets after 6,156–6,195 ms. Its largest observed event-loop delay was 6,090 ms. Node 24.22.3 then reported an assertion in an elliptic-curve key generation callback. The [timing control](#http-timing-control) and [service pause](#a-queued-post-during-a-service-pause) give one reproducible way to lose a connection. They do not establish the cause of these failures. The verification tool runs clients and local gateways in worker threads. Repeat with separate hosts and investigate the runtime exits before any production pilot.

### Inspect a local verification run

For troubleshooting the synthetic HTTP test, Node can report counts and timing from its HTTP diagnostics channel. Use the optional observer with the same reader, worker, width and verifier environment variables. A quick local check is shown below.

```sh
CHANNEL_VERIFIED_READERS=24 CHANNEL_VERIFIED_WORKERS=2 CHANNEL_VERIFIED_WIDTH=4 \
  CHANNEL_TEST_NATIVE="$PWD/native/target/release/channels-issuer" \
  node --import ./test/verified-diagnostics.mjs test/verified.ts
```

This observer only attaches in the verification workers. It counts loopback POST requests to the encrypted endpoint, observes completions, samples event-loop delay and classifies at most three HTTP errors per worker on standard error. It does not inspect headers, request bodies, ticket values or exception messages. It changes neither the timeout nor the retry policy. Do not install it in the service. A worker may exit before it can report its totals. A maximum event-loop delay describes the whole observed worker lifetime, so it cannot establish when or why an individual request failed.

### HTTP timing control

Run `node test/http-timing.mjs` to check the local HTTP/1.1 idle timer independently of Channels. A client sends three POSTs with fixed text to a server in another thread. After the first succeeds, the server pauses its event loop once. The client sends the second request during that pause. The third request is independent. The server counts accepted connections, socket timeouts and replies. We checked [Node 24.14.0](../evidence/http-timing-minimum.json) and [24.22.3](../evidence/http-timing.json) on Linux.

| Requested pause | Server idle timeout plus buffer | Result of the second POST |
| --- | --- | --- |
| None or 0.9 s | 5 s + 1 s | Four successes across two runtimes |
| 6.3 s | 5 s + 1 s | Six resets in six trials. Each server recorded one timeout and two connections. |
| 6.3 s | 5 s + 4 s | Six successes in six trials on a single connection per trial |

The first and third requests succeeded in every case. The buffer change applies only to this control. Increasing the buffer can hold idle sockets longer and does not prevent longer stalls. Scheduling, socket reuse, TLS termination and proxy settings can change the outcome. This comparison cannot attribute the scale test interruptions to an idle timeout or explain a Node assertion.

### A queued post during a service pause

After `npm run bundle`, run `node test/stalled.ts` from the source directory. Allow a few minutes. The test starts disposable copies of the packaged service on loopback with OHTTP and its portable verifier. The harness pauses each service's JavaScript event loop once just before a timed publish. It observes the HTTP request count, idle timeout events, stored rows and both clients' signed history. Each client waits out a real one-minute deadline. The retry deliberately uses the original queued object. The send operation must check the signed expiry again.

In the [two trials](../evidence/stalled.json), a 0.9-second pause still allowed the timed post to arrive. A 6.3-second pause produced a network failure before the server read the publish request. The follower saw only the opening post in that case. Retrying twice after expiry produced the same signed position with no timed body. A later post decrypted successfully in both trials.

The long case requires the client to reuse an idle connection during the pause. If scheduling or the runtime prevents that, the test reports that the expected interruption did not occur. Neither test includes an external proxy or reproduces a worker process abort.

## Rate-limited and TLS runs

```sh
CHANNEL_TEST_NATIVE="$PWD/native/target/release/channels-issuer" node test/soak.ts
CADDY=/absolute/path/to/caddy node test/https.ts
```

The paced test defaults to 2,048 readers. It uses at most 32 active client calls per wave. The default ingress budget of 300 requests per minute per peer stays in place, so the run takes at least 43 minutes. Set `CHANNEL_SOAK_READERS` to a multiple of 32 between 32 and 8,192 for a different sample. Client timing percentiles exclude the deliberate pacing gaps. The total time includes them. These numbers include other work running on the same machine.

The publisher creates an invitation and sends a one-minute post before the readers enroll. The test waits for the deadline and a cleanup interval on the real clock. With the gateway stopped, it checks the offline ledger for one signed header and no remaining encrypted body. After restart, every reader must advance through that expired position, display three subsequent messages in order and agree with the publisher on the final digest. One of those messages has a three-day timer and a 4,096-byte body. The run ends with an empty roster and an integrity check.

The TLS test requires Caddy 2 and OpenSSL. It uses the supplied Caddy configuration templates, with local interfaces, temporary high ports, ephemeral certificates and automatic certificate issuance disabled. The test installs no system trust anchor. It checks a 4,096-byte disappearing post, browser preflight, selected private routes, subscription count, rejected old invitations, service interruption and the absence of selected synthetic markers in process output. Checking those markers does not prove an absence of all logging. Always review the actual edge, operating system, metrics and backup configuration.

To include the pinned browser check on Linux, run `CHANNEL_BROWSER_TLS=1 CADDY=/absolute/path/to/caddy node test/https.ts`. Install Chromium, Python Playwright and the NSS `certutil` command first. This creates a fresh home directory and browser certificate store inside the disposable fixture. Chromium validates the certificates, loads the static client from a third TLS origin and uses two fresh profiles to publish and follow a timed update. The check sets a synthetic site cookie and confirms that it reaches the static origin while OHTTP requests omit it and the referrer. The test neither modifies the system trust store nor disables certificate verification.

## Live operations on a full channel

With the same Caddy and OpenSSL prerequisites, use a short run to check the local setup. Reserve at least 2 GiB of disk space for the full exercise. Allow four hours plus roster creation, verification and cleanup. Use a separate process for each test mode.

```sh
CHANNEL_ROSTER_TEST=smoke CADDY=/absolute/path/to/caddy node test/https.ts
CHANNEL_ROSTER_TEST=full CADDY=/absolute/path/to/caddy node test/https.ts
```

The full run inserts 4,999,952 random ticket digests through the ledger's admission code on an empty database. The service starts in provisioned mode and checks the roster. Another 48 readers join over the ordinary TLS and OHTTP path. Each has a separate ticket, state and credential cache. One additional join must return `FULL`. A compact smoke run uses eight clients and 120 bulk rows and skips the overflow assertions.

The publisher sends a three-day update. The packaged administration tool takes an online snapshot as the publisher sends a one-minute update. The test records the copy's file size before and after publishing. The snapshot operation checks SQLite integrity, references, counters, signatures and ordering. The test checks the copy against a signed prefix remembered by the publisher. It never promotes that copy. During a controlled gateway outage a publish must fail. After restart the publisher sends the same queued envelope twice. The test checks the signed position and the count of stored rows to detect duplicates.

The full run uses an initial read and 96 more waves spaced 150 seconds apart. All 48 clients refresh concurrently in each wave. Additional posts mix short text and 4,096-byte timed updates. The test checks each new plaintext and signed tip, the disappearance of the one-minute text, removal of its ciphertext row and catch-up from the starting checkpoint. Finally, all 48 clients leave, 48 fresh subscriptions fill those slots and a further enrollment must fail.

Client-side refresh timings include the TLS stack, credential operations, decryption, scheduling and other work on the same host. One-exchange and multiple-exchange timings count outer POSTs during a refresh. They exclude pacing gaps. The one-minute pause before departure preserves the ordinary relay budget. This is a functional load and recovery check. Use independent hosts and clients to measure sustainable delivery capacity.

In the [four-hour result](../evidence/occupied.json), 97 waves covered 17 UTC credential windows. All 48 readers verified all 22 signed posts, including the initial pair. Of 4,656 refreshes, 3,648 returned no new posts. The readers made 5,472 encrypted requests during refresh. The separate admission, publisher, membership count and departure requests are outside this total.

| Operation | Samples | Median | 95th percentile | Maximum |
| --- | ---: | ---: | ---: | ---: |
| One-exchange refresh | 3,840 | 1.77 s | 3.15 s | 5.74 s |
| Multiple-exchange refresh | 816 | 3.00 s | 4.43 s | 4.47 s |
| All 48 readers in a wave | 97 | 2.79 s | 4.47 s | 5.76 s |

The snapshot and its checks took 55.14 seconds. When the one-minute post was acknowledged, the backup file had reached 151,552 bytes against a 571,764,736-byte main file. The completed snapshot held both signed posts, matched the publisher checkpoint and retained the full subscription count. The active ledger subsequently removed the timed body. A delayed reader verified the later history. Both overflow attempts returned `FULL`, including the attempt after all 48 released slots were replaced.

## Linked clients on a single channel

This Linux exercise uses the evaluation APK, generated Apple client document and built Electron application together. Run the [platform builds](PLATFORMS.md) first. Use the browser prerequisites above, Playwright WebKit, Xvfb and Electron 45.8.0.

```sh
XVFB=/path/to/Xvfb CHANNEL_ELECTRON=/path/to/electron CHANNEL_LINKED_TLS=1 CADDY=/path/to/caddy node test/https.ts
```

A local HTTPS server serves exactly seven web resources from the evaluation APK, using a separate loopback port from the relay. Linux Chromium loads that site directly and uses the temporary NSS database created by the pinned browser test. The [embedded asset test](../test/embedded.py) separately covers the Android host origin. Linux WebKit loads the inlined iOS document. For this WebKit run the Playwright driver forwards the application's encrypted requests to the exact HTTPS test relay, verifies the certificate using the test CA and rejects redirects. The Linux desktop reader runs the bundled Electron app on an isolated display, with no privileged renderer preload. The test never modifies the system trust store or the app's production trust settings.

The Android assets publish a three-day update. The iOS document follows and supplies a transfer to the desktop reader. Both readers verify the next one-minute post. The desktop app locks and exits, and the WebKit reader goes offline. The publisher switches the timer back to three days. Once the short-lived post disappears, both readers must display the first and third updates in order. During desktop relaunch a DOM observer checks that the expired text never reappears. The publisher should see a single subscription across both readers and zero after the WebKit client unfollows everywhere.

This tests the packaged host resources, encrypted relay traffic, linking and common signed deadlines with actual elapsed time. Native Android and iOS execution require separate checks.

### Reading the Chromium network events

Chromium sometimes reported `net::ERR_ABORTED` at the end of a request after delivering every expected byte. It happened both with intercepted test assets and with assets served directly over HTTPS. Specifying a response length in an experimental server build did not resolve it. The release keeps the original server behavior. The reason for the browser event remains unconfirmed.

The [linked run](../evidence/linked.json) accounts for the terminal events separately. Each of ten publisher operations must produce an HTTP 200 and all 1,110 encrypted reply bytes, the known size for a padded acknowledgement or count in this fixture. The app must accept each result, show the expected membership counts and deliver the messages to the two readers. The test fails on missing or short bodies, absent final events, other failures or unexpected destinations. A cancellation after a full body is recorded in `canceledAfterFullBody`.

In another fresh Chromium profile the test then runs 26 operations with an observer around the browser’s fetch and stream reads. It requires each stream to reach its end, every fetch signal to remain active and the app to acknowledge creation, 12 posts and 13 count queries. The observer collects byte counts and completion flags. It records no headers, message text or keys. The observer code in `test/observe-streams.js` is excluded from the shipped clients.

#### Independent Chromium control

The same terminal event occurred on an empty test page with fixed byte patterns. This [separate experiment](../evidence/fetch-control.json) loads no Channels client, service, cryptographic code or application data. The page makes cross-origin HTTPS requests to a local Caddy site. A temporary profile trusts just the local test CA for this fixture. Each of the 240 HTTP/2 replies had status 200. JavaScript verified all 1,110 expected bytes each time, reached the end of the body and observed no aborted fetch signal.

| Body consumption on Chromium 156.0.8078.79 | Verified bodies | Finished events | Cancellation events after all bytes |
| --- | ---: | ---: | ---: |
| `response.arrayBuffer()` | 80 | 80 | 0 |
| Read each chunk through the end of the stream | 80 | 62 | 18 |
| Read each chunk through the end, then release the reader lock | 80 | 53 | 27 |

Run `CADDY=/absolute/path/to/caddy python3 test/fetch_control.py` with Playwright, Chromium and NSS `certutil` on Linux to repeat. Event frequencies vary. A browser cancellation event alone cannot determine whether the application received a full body. Keep checking status, length, authentication and application state. These observations do not establish the underlying cause or the behavior of another runtime.

## Disappearing posts in a WebKit view

The [shared browser test](../test/apple/relay-flow.js) sets up a disposable vault, follows an encrypted post read-only and creates a second channel. The new publisher sets a three-day timer, posts, switches to one minute, posts again and locks. After at least 63 seconds a new view unlocks the same profile. An observer checks the rendered text for a flash of the expired post. The three-day post and one-minute timer preference must remain. The publisher changes back to three days, publishes a third update and locks.

### Linux WebKitGTK

Use the GTK 4, WebKitGTK 6.0, PyGObject and display setup in [platform builds](PLATFORMS.md), plus the local TLS dependencies above. Build the iOS document and both service bundles first with `npm run bundle`.

```sh
CHANNEL_WEBKIT_GTK=1 GTK_PYTHON=/usr/bin/python3 CADDY=/path/to/caddy node test/https.ts
```

WebKit loads the iOS document from a string with a reserved HTTPS base. Its network session accepts the generated relay certificate for the loopback host only. WebKit sends its own requests directly to the test HTTPS ingress. The test exits one process before starting the other. A read-only connection to the disposable ledger checks the two original signed headers, the removal of the expired encrypted body while the app is closed and the arrival of a third post. See the [recorded result](../evidence/webkit-https.json). This environment exercises WebKitGTK on Linux. It cannot validate Apple's WebKit process model, UIKit or signing.

### Optional iPhone and iPad Simulator test

On a Mac with Xcode 16 or later, choose an installed iOS runtime at version 17 or later and a compatible device type. Use `xcrun simctl list runtimes` and `xcrun simctl list devicetypes` for their identifiers. The example assumes iOS 18.5 and an iPhone 16. Repeat with a compatible iPad. Run the command only on a test Mac where creating a disposable simulator and adding a temporary test CA **inside that simulator** are appropriate.

```sh
CHANNEL_IOS_SIMULATOR=1 \
  CHANNEL_IOS_RUNTIME=com.apple.CoreSimulator.SimRuntime.iOS-18-5 \
  CHANNEL_IOS_DEVICE=com.apple.CoreSimulator.SimDeviceType.iPhone-16 \
  CADDY=/path/to/caddy node test/https.ts
```

The [runner](../test/apple/simulator.py) creates a new simulator and checks its identifier and random name. It copies the standalone Xcode project, appends a test to the XCTest target, boots the new simulator and installs the per-run CA there. The app keeps the original document, controller, trust settings and ATS policy. After the test, the runner checks the XCTest result bundle and deletes the disposable simulator. If the run is interrupted, discard that test simulator and the temporary `build/https-*` directory it used. These can contain synthetic credentials and test keys. No developer account or changes to the Mac's trust store are needed.

This test replaces the controller in the running app. A cold start, app upgrade and a physical device need separate checks. The [Swift parser result](../evidence/ios-runner.json) verifies assembly and syntax of the test source only. An actual Xcode run must report `iosSimulator.simulatorTestPassed` and `iosSimulator.simulatorDeleted`. It remains a release gate.

## Signal Desktop menu

With a trusted, patched Signal Desktop checkout and its dependencies already installed, set `CHANNEL_ELECTRON` to the matching Electron executable. Run `node test/desktop-menu.mjs /absolute/path/to/Signal-Desktop` from the built Channels source directory. A display is required. Run the [host checks](PLATFORMS.md) as well to confirm that the checkout matches the integration patch.

The [menu check](../evidence/desktop-menu.json) builds three platform templates in one Linux Electron process. It tests a secure window with seven local assets, a separate session, no Node access and window reuse. A click on a stale menu entry must do nothing. The test supplies the host's availability flag and translated File labels. It rejects events from a different frame or the Channels renderer. It exercises eight paths that destroy the renderer, checks removal of temporary localStorage and IndexedDB markers and simulates failure to clear the pending flag. Access must stay closed after that failure. A later successful retry cannot reopen a window after the host withdraws permission.

## Linked Signal Desktop accounts

First prepare a patched checkout with the upstream test dependencies and the [unpacked Linux build](PLATFORMS.md#local-linux-host-packaging). Use the matching Node version, the standalone Electron binary required by the checkout, Bubblewrap with user namespaces and Xvfb. Run this from the Channels source directory after `npm run bundle`. Use only a disposable test checkout. Do not point it at an installed application or a user profile.

```sh
CHANNEL_ELECTRON=/absolute/path/to/electron XVFB=/absolute/path/to/Xvfb \
  python3 test/desktop_account.py /path/to/Signal-Desktop
```

The [account check](../evidence/desktop-account.json) uses the host's `ci.js` launcher, Playwright and its local mock Signal servers. The main and preload bundles must match the Linux production archive byte for byte. The test runs under a fresh filesystem and network namespace with a private display. Only loopback is available. All account fixtures, local service state, invitation data, logs and credentials are discarded. No app registration reaches Signal.

1. Link two independent profiles. Check the actual menu before and after linking. Open Channels twice from each host and verify the sandbox, separate session and one window per host.
2. Publish with a three-day timer, transfer an invitation and compare fingerprints. The reader has no composer. Change the timer to one minute and then to three days for the next posts. Hide the reader's main window while the second post is still visible.
3. After expiry, reopen and unlock the reader. Check for the first and third posts only and watch for any temporary rendering of the second. Repeat after a complete desktop restart. The two main Signal windows must not display the test title or post markers. Check the requests observed in Channels for unexpected endpoints, cookies, authorization headers, referrers and clear post markers.
4. Unfollow, check the count returns to zero and perform an upstream mock unlink. The menu disappears and the window closes. Relinking to the same test account requires the existing Channels passphrase. Unlink again, then confirm the host's data deletion prompt for a different synthetic account in the **same disposable profile**. The replacement must start at fresh setup.

The earlier menu test supplied a setup flag that did not cover the first real sign-in screen. The account check exposed that gap. The patch now also requires a registered account in the inbox. This run uses test configuration and Linux only. Production accounts, signed installers and the other desktop operating systems remain outside its scope.

## Desktop startup

Use Linux with Python 3.11+, Xvfb, `xwininfo` and the Electron release listed in [platform builds](PLATFORMS.md). Run `npm run bundle` first.

```sh
XVFB=/path/to/Xvfb CHANNEL_ELECTRON=/path/to/electron npm run test:startup
```

The harness starts the standalone package twice on a private X display, first with a new profile, then with that profile reopened. It supplies no channel, service address, password or other user data. It watches Chromium's default NetLog and a rejecting HTTP proxy on loopback until 15 seconds after the window appears. It fails if it finds any HTTP or HTTPS URLs in network events or any proxy connections. Only counts are retained. This check exercises the startup period on Linux. It cannot establish what all applications and OS services do on every network interface.

## Reading the evidence

Use `evidence/` for run outputs and [release review](RELEASE.md) for what remains. The measurements are specific to the synthetic fixtures and build environment. Avoid extrapolating a concurrent device count from local requests per second. Size deployments using a realistic mixture of foreground polling, credential renewal, catch-up pages, publication bursts, dormant accounts, churn and regional failures.


## Encrypted traffic estimates

Run `npm run traffic` to measure the byte lengths of 14 OHTTP request and response pairs on loopback. The test includes empty pages, new credentials, short and long messages with and without timers, full 24-post pages, joining and leaving. Reader state and decrypted text are checked before recording a result. The test outputs only aggregate lengths and fixture parameters. Consult [delivery demand](CAPACITY.md) for the arithmetic, worksheet build and limitations.

## Locked vaults and backup retention

After `npm run bundle`, use the browser prerequisites in [BUILD.md](BUILD.md) and run `python3 test/storage_lifetime.py`. This uses the bundled service and administration tool, two fresh browser contexts and an isolated local data directory. Keep the system clock synchronized. The [recorded test](../evidence/storage-lifetime.json) used Chromium for the publisher and WebKit for the reader.

The test sends a three-day post and a one-minute post. Both are read before the deadline. Both devices lock, the administration tool creates and verifies a snapshot, then the browsers go offline. The test compares each browser's encrypted record before and after the deadline, unlocks offline, checks only the three-day post remains visible, then locks and confirms the snapshot on each client has changed. It checks the live ledger and earlier copy independently.

The browser check expects one IndexedDB object with four fields, no Web Storage entries or cookies, and no rendered post after locking. It compares every cached file with the seven packaged offline assets. The test searches for selected literal strings including both posts, both passphrases, the title, the invitation and its distribution and admission values. These were absent from the locked document, encoded vault record and fixture's SQLite files. The public handle and admission commitment were present in the ledger, as expected. The handle was also absent from the locked page and encoded vault. This check cannot detect every encoding or cover the browser's internal files, memory, OS services or flash storage.

## Losing an encrypted reply

After `npm run bundle`, use the Playwright and browser dependencies in [BUILD.md](BUILD.md) and run `python3 test/lost_replies.py`. The two [recorded runs](../evidence/lost-replies.json) switch the publisher and follower roles between Chromium and WebKit. Playwright blocks service workers so that its request handler remains active after a page reload. It forwards a single local POST, checks the response status and OHTTP media type, waits for the body and reports a simulated connection reset to the tab. The service has already processed the request.

Each pair loses a reply during creation, following, publication, a read after unlock, a read with a cached credential and departure. The follower restarts with an unconfirmed join. After the missing publication reply, the follower reads the timed post before the publisher retries. Both apps lock. The test advances their clocks and the service clock by one minute, waits for the service to clear the encrypted body, then retries. The publisher's signed tip and the number of stored posts must stay unchanged. Both apps must accept later posts across the gap. The final retry after leaving must keep the roster empty.

This checks the app's handling of a missing response after a commit. It does not exercise a lost request before commit, reproduce a physical link failure, simulate loss of the database or establish why a Node worker exited during a scale test.

## Inactivity and automatic lock

On Linux with the built service, standalone Electron app, Chromium, Playwright WebKit and a local Xvfb binary, allow about ten minutes for this check. It uses a temporary display, browser profiles and application data. Temporary invitation and connection files remain inside that test directory. Do not capture the test directory or diagnostic logs in release artifacts.

```sh
CHANNEL_ELECTRON=/absolute/path/to/electron XVFB=/absolute/path/to/Xvfb python3 test/auto_lock.py
```

A Chromium publisher invites three readers to one channel. Each reader sees a three-day post and a one-minute post. The test sends one last synthetic Shift keydown and records subsequent changes to the page. With no further reader input, the one-minute text must disappear, a new post must arrive through normal polling, and the lock screen must replace all channel rows, text and actions. The clocks and timers run normally.

After all three lock, the publisher posts again. The test watches for channel requests for more than 180 seconds, the longest regular foreground poll interval. Each reader must be silent while locked and catch up after unlock. The Electron window is then hidden for 54 seconds on the private display. The view must lock and the re-opened client must still be able to read the three retained posts.

The observation covers application requests seen by the browser and Electron test listeners. It cannot establish full network silence, zeroization of process memory, reliable OS suspension notifications or privacy of app-switcher snapshots on hardware.

In the [recorded run](../evidence/auto-lock.json) all three clients removed the second post, received a third update automatically, then locked. None sent a channel request in the following 186-second observation. Each unlocked to the first, third and fourth posts after refreshing. Times below are seconds since the final simulated keydown. The minute-long timer was already running at that point.

| Reader on Linux | Second post removed | Third post received | Idle lock | Locked channel requests |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 58.81 | 144.70 | 303.79 | 0 |
| WebKit | 57.81 | 150.89 | 301.22 | 0 |
| Electron | 58.89 | 144.56 | 300.41 | 0 |

In a separate phase, the real Electron window locked 49.83 seconds after becoming hidden. The 45-second threshold is evaluated on five-second checks and on visibility changes.

## Custom days and daylight saving time

Run `python3 test/channel_days.py` after `npm run bundle` with the browser dependencies, a recent Playwright with its Clock API and the IANA time zone database. The harness launches a private loopback service using the packaged files. An external test script controls the service's `Date.now`. Playwright controls the browser dates. Neither the system clock nor the delivered service and app files are changed.

The [recorded run](../evidence/channel-days.json) starts at 17:07:15 UTC on March 13, 2027. Chromium publishes in New York and WebKit follows in Auckland. The test checks disabled Save controls for zero, negative, fractional and 91-day entries. It publishes with the timer off, then 1, 3, 28 and 90 custom days, then Off again. It compares every displayed deadline to independent local time zone data, including the spring clock change in New York and autumn change in Auckland.

Both clients lock and disconnect. They make 16 offline unlocks in total at the exact instants specified in the record. One millisecond before each deadline the corresponding post remains visible. At the deadline it disappears. The test also checks removal of the encrypted attachment rows by the regular service sweep and preservation of all six headers. A third profile stays locked and offline from the first untimed post through day 90, then reconnects and verifies the last untimed update. This simulates the dates. It does not run continuously for 90 days.

## Real elapsed timers and credential renewal

The optional wall-clock test uses a separate channel in the temporary HTTPS deployment. Run the one-minute test first. The second command takes just over eight hours, so keep the host awake and its clock synchronized. Both use local ports, disposable certificates, the normal service sweep and real credential intervals.

```sh
CHANNEL_ELAPSED_TIMERS=1m CADDY=/absolute/path/to/caddy node test/https.ts
CHANNEL_ELAPSED_TIMERS=8h CADDY=/absolute/path/to/caddy node test/https.ts
```

The publisher chooses three days for the first post and a shorter duration for the second. An active client refreshes every 150 seconds in the eight-hour run. It keeps its credential cache. The harness counts outer HTTPS requests during each refresh, so a one-request cache hit is distinct from a refresh that needs more than one exchange. The short check uses ten-second spacing. A linked subscription leaves the channel. In the eight-hour test its other reader must fail to renew once a real 15-minute boundary has passed.

The test separately holds an encrypted vault snapshot in memory and keeps one subscription offline. After the second post expires, it checks that the response omits that encrypted body and the ordinary ledger sweep removes just that row. Both signed headers must still match. Unlock must prune the cached text and device-link checkpoint and replace the encrypted snapshot. The publisher then switches the timer off and publishes again. The active, reopened and previously offline readers must all verify the updated history and see only positions zero and two.

The test uses the real client functions without a UI. It does not simulate application suspension, storage eviction or battery constraints. The three-day deadline is checked for retention during the shorter interval. The test does not wait three days.

The [eight-hour result](../evidence/elapsed-timers.json) covers 28,809 seconds from publication through the final checks. One active client made 193 refreshes, covering 33 UTC credential windows. Of those refreshes, 160 used one exchange and 33 used two, for 226 encrypted requests. The retained signed headers matched, the expired body was absent from the response and unlocking the saved vault pruned the post. The offline reader verified the later post. After leaving, the linked reader could no longer renew. All test memberships were released.

## Android host access

After building the client in the source tree, use JDK 21, the Android SDK and the trusted Gradle 9.6 wrapper from the pinned Signal Android checkout. Run from the Channels source root.

```sh
python3 test/android/host/check.py --gradle /path/to/Signal-Android/gradlew
```

The harness applies just the Java and asset portion of the Android patch to a temporary directory and compares the seven assets with the build. Pass `--patch build/patches/Signal-Android.patch` to test a regenerated patch. For an offline run with the Gradle cache already populated, set `CHANNEL_ANDROID_OFFLINE=1` and point `ROBOLECTRIC_SDK_JARS` to the directory with the test framework JARs.

Robolectric exercises the patched activity on simulated API levels 35 and 36. The [record](../evidence/android-access.json) covers five original activity checks and 22 additional checks on each version. Examples include denied setup, account replacement at an unchanged registration time, a cleared master secret, the pause boundary at 44,999 and 45,000 milliseconds and a deep-sleep interval. Profile tests check selection before loading, a stable local URL, distinct names after account changes or a preference reset, and refusal to load content when isolation fails.

Substitutes model the host activity, account, encrypted preferences, key lock, recipient notifications and AndroidX profile provider. A 30-second activity pause tests concealment and resumption. A direct call to the patched guard with measured monotonic clock deltas checks the millisecond boundary without lifecycle scheduling overhead. These tests exercise the selection logic without real profile storage. The [host assembly](PLATFORMS.md#local-android-host-assembly) builds against the actual upstream types and AndroidX library. Neither check measures Android WebView rendering or lifecycle behavior on a phone.

On a disposable test installation with synthetic accounts, verify that an account switch starts a fresh vault, a return to the first account requires its original passphrase and a host lock conceals the view. Confirm that a rejected or unregistered session cannot show the previous vault. Check the active WebView provider’s support for multiple profiles and its behavior across updates, power loss and backup restore. Also check the back stack, screenshots, recent tasks, OS lock and navigation with TalkBack.

## Android instrumentation

For a separate check of the Android environment, run the following with the same SDK, Build Tools and JDK. It installs a temporary app without the INTERNET permission, loads a local HTML paragraph and waits for the WebView page callback. Only then does it read the text, check Web Crypto and IndexedDB availability and compile an empty WebAssembly module. The program removes its own package after the test. It never uses a Channels asset, credential or service. This check cannot establish that Channels works.

```sh
CHANNEL_EMULATOR=emulator-5554 python3 test/android/device.py --control
```

Use an empty, booted emulator and its actual serial. A successful control shows `LAUNCH`, `LOAD`, `PAGE`, `TEXT`, `API`, `EMPTY_MODULE` and `DONE`. A crash before `PAGE` prevents the script checks. Omitting the serial builds and verifies the control package without running it.

After the standalone Android build, supply the same Android SDK, JDK, Caddy and OpenSSL tools described in the [platform instructions](PLATFORMS.md) and TLS test. Set `CHANNEL_TEST_DEVICE_BUILD=1` in the TLS command to build two disposable Android test packages. The test checks the original DEX and seven bundled assets byte for byte. The host package name, test-only manifest, ephemeral signing identity and test-only trust configuration differ. No test certificate or instrumentation code belongs in an evaluation or production APK.

For execution, use a dedicated disposable AOSP Emulator with a current system WebView and API 29 or newer. Wait for Android to complete boot and confirm that its UTC time matches the host. Supply the device ID listed by `adb devices` to `CHANNEL_EMULATOR`. Do not use a personal device.

```sh
CHANNEL_EMULATOR=emulator-5554 CADDY=/absolute/path/to/caddy node test/https.ts
```

The harness checks for existing test packages, retained package data and port mappings before installation. The control uses `local.webview.control`. The main test uses `org.privatechannels.checkhost` and `org.privatechannels.devicechecks` and forwards one loopback port for the duration of the run. A test-only CA is confined to the temporary app. The harness checks secure rendering, setup, following an encrypted timed post, read-only display, a three-day timer on a new channel, publication and relocking. It removes its own packages and port mapping on completion. Discard the emulator after the run. Only an `android.executed` value of `true` in the result indicates that the instrumentation actually ran successfully.

### Dedicated USB lab phone

For hardware validation, use a disposable, unlocked test phone with no accounts or personal data, authorized for USB debugging on the test host. The same minimum API, WebView and clock requirements apply. Unset `CHANNEL_EMULATOR` and pass the selected USB serial explicitly to each command. Keep the serial local. The harness ignores `ANDROID_SERIAL`, rejects simultaneous targets and requires a USB device path from ADB. It never installs a system certificate. Check for residual packages or port mappings if a run is interrupted. Disable USB debugging and reset the lab phone after testing.

```sh
CHANNEL_TEST_PHONE_SERIAL="$LAB_USB_SERIAL" python3 test/android/device.py --control
CHANNEL_TEST_PHONE_SERIAL="$LAB_USB_SERIAL" CADDY=/absolute/path/to/caddy node test/https.ts
```

Run `python3 test/android/targets_test.py` to check selection and conflict handling without ADB. These checks use simulated device properties. No physical phone was available for this review.
