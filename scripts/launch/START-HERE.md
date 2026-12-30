# Channels for Signal

**1.0 release candidate for engineering review**

Open **Channels-review.pdf** for the illustrated walkthrough and the limits of each test. This is independent work. No part has shipped in Signal. Use fictional accounts and messages. Keep real Signal credentials and personal information out of this build.

## Try two devices on one computer

1. Extract this ZIP into a new folder. Check the archive checksum supplied separately. The internal `SHA256SUMS` covers the extracted project files.
2. On Linux or macOS, open a terminal in this folder and run `bash start-local.sh`. On Windows, run `start-local.cmd`. Alternatively, run `node server.mjs` in `Service` with Node 24.14 or later in the 24.x line.
3. After the service starts, open **http://127.0.0.1:4317/** in **two separate browser profiles**. Two tabs of the same profile share storage. A private window can be the second profile, but closing the window can discard its keys.
4. In profile A set a local passphrase, create a channel and publish some text. Use **Invite followers**. Keep **Include the latest post** checked. Treat the invitation as a secret.
5. In profile B choose **Follow with invite**. Paste the invitation and compare the complete fingerprint against **Channel details** in profile A. Follow. The reader has no reply field. Send another update from A and select **Refresh posts** in B.
6. In A select **Channel details → Disappearing messages → Custom time**. Try **3 days** or use **1 minute** to see a post expire. Save and publish a new post. Read it in B. It disappears on both devices from a shared deadline, even if a reader never opened it. Changing the timer leaves earlier posts alone.

Press Ctrl+C in the terminal to stop. The launchers bind only to loopback. They keep server state in `Local-data` and device state in each browser profile. The direct Node command uses `Service/build/private` by default. Use the same method and directory on restart. **Never share a folder after running it.** Distribute the original clean ZIP.

The large archive includes checksummed Node runtimes for Linux, Windows and macOS, each in x64 and arm64 builds. The launchers prefer a suitable installed Node release and fall back to a matching archive. The smaller core ZIP requires Node already installed. Both include the same clients, service, code, reader walkthrough and test results.

## Try the desktop application

Leave the local service running. In the full ZIP open the `Desktop` folder and run `bash start-desktop.sh` on Linux or macOS, or `start-desktop.cmd` on Windows. The launcher checks and temporarily extracts the matching Electron archive. Keep system security and sandboxing enabled. Allow extra disk space for extraction. Only the Linux x64 launchers were run here. Windows and Mac packages still need local launch and signing checks.

For this local test, paste the public JSON at **http://127.0.0.1:4317/config.json** into the first setup field. Only use a server configuration you trust. Never paste a file named `gateway.json`. Set a new passphrase, then follow the browser publisher using its invitation. The desktop app keeps its own encrypted profile. Signing and distribution are pending.

## What is in this package

| Location | Contents |
| --- | --- |
| `Channels-review.pdf` | Illustrated overview, privacy decisions, test evidence and release gates. |
| `Delivery-calculator.html` | Interactive local estimate of encrypted traffic for a channel with up to five million active devices. |
| `Service` | Prebuilt server, packaged web client and administration tool. No npm installation needed to run it. |
| `Recovery` | Offline tool for checking a trusted backup and preparing a fresh, pruned candidate on a POSIX filesystem. See `Source/docs/OPERATIONS.md`. |
| `Android` | Standalone evaluation APK signed with a test key, plus an unsigned APK for a separate signing process. No signing keys. |
| `iOS` | Complete standalone Xcode project with bundled web resources. Requires an Apple toolchain and your own signing setup for a device. |
| `Desktop/App` | Electron application directory for supported desktop systems. Use Electron 45.8.0 with the sandbox enabled. |
| `Patches` | Complete Git patches for the three pinned upstream Signal client repositories. |
| `Source` | Source code, build scripts, tests, evidence and documentation. Start with `Source/README.md`. |
| `Notices` | Component inventory and dependency license notices. See also `LICENSE`. |
| `Draft` | An unsent message for Signal as plain text and as a mail draft with the PDF attached. Inspect the recipient and content before use. |
| `Dependencies`, `References`, `Runtimes`, `Desktop/Runtimes` | Full ZIP only. Locked dependency archives, selected upstream Git snapshots and runtime distributions. |

The prebuilt service uses the portable WebAssembly engine by default. The optional Linux x64 credential helper is in `Service/native`. Use `Source/docs/CLUSTER.md` for its build, setup and trust boundary. Runtime publishers retain their own licenses.

## Test on separate hosts

A physical phone cannot use your computer's loopback address. The native apps require public service settings for an operator-controlled HTTPS relay. Follow `Source/docs/OPERATIONS.md` and `Source/docs/PLATFORMS.md`. Provision clients with **connection.json** only. Never paste the gateway's private key file into an app. No Signal production endpoints are configured.

## What the five-million figure means

The server limits active subscription credentials per channel. Linked readers may share one credential, and a person can have multiple credentials. The large runs use a real local database. They do not simulate five million simultaneous phones. A signed invitation can be forwarded. No read receipt or follower list is exposed to the publisher. The service can see channel handles, traffic patterns, deadlines and a ticket at renewal. Read `Source/docs/PRIVACY.md`, `Source/docs/DISAPPEARING.md` and `Source/docs/RELEASE.md` before considering any pilot.
