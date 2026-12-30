# Platform integration

All clients run the same source paths for cryptography, state transitions, network requests and rendering. The native containers use an isolated web client with locally bundled code. They do not expose a native Signal database bridge or load executable code from the channel service. This reduces implementation drift. It also introduces a browser security boundary that needs review before inclusion in Signal.

## Android

The standalone app ID is `org.privatechannels.app`. The minimum SDK is 29 and the target is 36. Use a current Android System WebView with Web Crypto, WebAssembly, modern JavaScript and IndexedDB. The standalone shell requests only internet access. It disables application backups, uses a secure window, blocks file and content access and serves an allow-list of assets from a synthetic HTTPS origin. It disables WebView autofill, content capture and saved view state. It filters obscured touches and allows HTTPS transport to the OHTTP path. No JavaScript interface is registered.

Run `npm run build`, set `ANDROID_HOME` to an SDK with Android 36 and Build Tools 36.0.0, then run `npm run android` with JDK 21 and zip available. Override `ANDROID_JAR` and `BUILD_TOOLS` for other SDK layouts. The default output is `build/channels-unsigned.apk`. A supplied `CHANNELS_KEYSTORE` and `CHANNELS_KEYSTORE_PASSWORD` produce a signed `build/channels.apk`. Use your own authorized signing process. The handoff's evaluation APK uses a generated test certificate. Do not distribute it as an official release. No keystore is included.

The standalone Gradle project in `platforms/android` is a second build route. From the source root, run `npm run build`, then `gradle -p platforms/android assembleDebug testDebugUnitTest` with Gradle 9.6, Android Gradle Plugin 9.4.0, SDK 37 and JDK 21. The target remains 36. The build stages the seven local app assets. Robolectric 4.16 exercises both API 35 and 36, including the window flags, permissions, asset types, WebView settings, navigation and transport rules. When prefetching the Android framework test JARs from Maven Central, supply their directory with `-PsdkJars=/absolute/path`. To compare the Gradle debug APK with signed and unsigned artifacts from the command-line build, run `python3 scripts/android_checks.py`.

The Signal integration patch adds a settings row, a non-exported activity and the seven local assets. The activity extends the host’s `PassphraseRequiredActivity`. It waits for the host’s lifecycle check and checks registration, setup, service rejection, client status and key lock before opening or resuming. A recipient notification prompts another check. On pause the view becomes invisible. After 45 seconds away the host discards the view, including on return from deep sleep. Clearing the master secret also closes it. The secure window flag is reapplied on resume.

The integrated activity requires Android 10 or newer and [AndroidX WebKit 1.15.0](https://developer.android.com/jetpack/androidx/releases/webkit#1.15.0). This version retains support for the Signal Android host’s minimum API level of 23. Only the Channels screen requires API 29. The patch adds Google Maven artifact hashes to the host's Gradle verification metadata. This Apache 2.0 dependency is resolved by the host build. The standalone app has no account integration or AndroidX WebKit dependency.

The host must support `MULTI_PROFILE`. It selects a separate WebView profile for each local Signal account and checks the selected name before loading the first asset. The app keeps the same synthetic HTTPS origin across accounts. If isolation fails, Channels closes before navigation. Losing the local preference key can make a previous vault inaccessible. Review [storage separation](PRIVACY.md#account-changes-on-the-host) and [the simulated host checks](TESTING.md#android-host-access) before testing real lifecycle transitions on supported phones.

### Android renderer recovery

An [early run on the Android 15 AOSP test image](../evidence/android-early-run.json) ended in a WebView 124 renderer crash before setup. The original host then terminated. The new activity handles `onRenderProcessGone` by detaching and destroying the affected view, notifying the user and closing Channels. Reopening starts a new view. A previous vault must be unlocked again. The app never automatically reloads a failed document. Unsaved input can be lost.

The host tests model the callback and check detachment and shutdown on API 35 and 36. On an [API 37 software emulator with WebView 145](../evidence/android-atd.json), the renderer also exited before profile creation. Android recorded an application-requested activity finish and the same host process remained alive. The instrumentation failed at the entry screen. A separate app with no network permission or Channels code also reported a renderer crash before its single paragraph of HTML finished loading. The instrumentation now checks for a closed activity while waiting for callbacks.

Both observations came from AOSP Automated Test Devices using software CPU emulation. The [separate control on the standard x86_64 Android 16 image](../evidence/android-aosp.json) used WebView 133. Android recorded native process exits before the control reached the HTML load marker. It happened with two combinations of virtual CPU and graphics settings on the same image. No Channels test package ran on that image.

On an [API 35 recheck](../evidence/android-recheck.json) with two virtual CPUs, the same WebView 124 version as the first run exited again. This time the instrumentation returned a managed `ViewClosed` error during the entry check. It did not reach the profile or message tests. The independent page also lost its renderer on this image and twice on the Android 14 test image with WebView 113. The older WebView was used for the page control only. The web build targets Chromium 120 or newer.

These observations do not establish a cause, hardware compatibility or general WebView support. This Linux host had no KVM device. An ARM64 image under cross-architecture software emulation could not sustain Android framework startup and provided no application results. Follow the [control and instrumentation steps](TESTING.md#android-instrumentation) on disposable, hardware-accelerated emulators and a [dedicated USB lab phone](TESTING.md#dedicated-usb-lab-phone) with each supported WebView version before a pilot.

## iPhone and iPad

Open the packaged `iOS/Channels.xcodeproj` in Xcode with an iOS 17+ target. From source use `npm run bundle` and open `build/ios/Channels.xcodeproj`. The source template alone lacks the generated document. Choose your own team and available bundle identifier. Run a simulator build from the generated directory with the following command.

```sh
xcodebuild -project Channels.xcodeproj -target Channels -configuration Debug -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO build
```

The shared `Channels` scheme includes a separate `ChannelsHostTests` XCTest bundle. Use a disposable Simulator running iOS 17 or newer. From the generated directory run `xcodebuild -project Channels.xcodeproj -scheme Channels -showdestinations` to find its identifier. Then run the following with the chosen identifier.

```sh
xcodebuild -project Channels.xcodeproj -scheme Channels -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" test
```

The tests check the WKWebView entry page, secure context, locked field, app-switcher cover and a disposable IndexedDB marker across controllers. A separate nonpersistent test profile exercises creation, a rejected passphrase, unlock and relock. The UI sequence in that test is also runnable on Linux via `python3 test/ios_profile.py`. This executes the same JavaScript body against the inlined document without an Apple runtime. They do not use a Signal account. They have been syntax checked here, with native execution pending. In a shell with `plutil`, Swift and Python, use `python3 scripts/ios_checks.py` from the source root after bundling. Pass `--host /path/to/patched/Signal-iOS` to compare the patched resources. The optional `python3 test/webview.py` check needs Linux WebKitGTK 6.0, GTK 4, PyGObject and a display. It loads the HTML as a string and verifies a fresh profile can unlock the same vault across two processes.

The [disappearing-post test](TESTING.md#disappearing-posts-in-a-webkit-view) uses the same browser steps in Linux WebKitGTK and a separate optional Simulator XCTest. It checks read-only following, custom timers, expiry while closed and a subsequent publish through the TLS relay. Only the Linux execution is recorded here.

The UIKit host stores a random local WebKit profile name in app preferences. The HTML origin and network requests never include that value or a Signal account identifier. The host checks registration when opening the screen, when returning to the foreground and on registration changes. Losing registration permanently closes that controller. An app data reset detaches active renderers, forgets the local profile name and requests a WebKit cleanup. App termination can interrupt that cleanup. The next setup uses a new store. Review storage remnants, backups and the supplied privacy manifest on an Apple build.

The controller covers app and scene snapshots, discards its web view when protected data locks and replaces the view after 45 seconds away. A [Swift Foundation check](../evidence/ios-lifecycle.json) ran on Linux. It exercised the policy at eight time intervals, repeated concealment, loss of access, separate temporary preference domains, invalid values and reset. Reproduce it from the repository root with Swift 6 and a linker.

```sh
swiftc -swift-version 6 -warnings-as-errors platforms/ios/ChannelsLifecycle.swift \
  test/ios_lifecycle.swift -o build/ios-policy
build/ios-policy
```

The standalone test bundle also contains XCTest cases for protected-data loss and revocation. These require UIKit and have not been run here. The app loads one local HTML document with compiled Wasm, UI and CSS under CSP hashes. The iOS patch places those resources in Signal's synchronized app source group and adds a Settings row for registered devices on iOS 17 or later.

Linux Swift parsing, project validation and the WebKit asset test are narrower than an Apple SDK build. Before sign-off, confirm WKWebView storage origin and persistence across relaunch and upgrade, app-switcher redaction, scene activation, clipboard, dynamic type, VoiceOver, keyboard insets, ATS, device linking and actual signature verification on iPhones and iPads.

## Desktop

The standalone client uses Electron 45.8.0 with an isolated persistent partition. Node integration and webviews are disabled in the renderer. The application enables the sandbox and context isolation, restricts navigation and permissions, and permits only local assets and the OHTTP transport path. The desktop window does not receive a preload script with privileged APIs.

Electron can fetch spellchecking dictionaries when it starts a session, even when the editor has spelling disabled. The standalone app disables spellchecking and clears the requested dictionary languages for each new session. The Signal Desktop patch applies these settings to the Channels partition alone. It leaves the host's chat preferences intact. The [startup test](TESTING.md#desktop-startup) checks for unexpected network requests before setup.

Run `npm run build && npm run desktop` and launch the resulting `build/desktop` directory with the matching Electron executable. The complete package contains upstream runtime ZIPs for x64 and arm64 on Linux, macOS and Windows. Extract your runtime with permissions and symlinks preserved. Point the executable at the supplied app directory. Keep the OS sandbox enabled.

In the patched Signal Desktop host, choose **File → Channels** from a registered inbox. The menu is absent during sign-in and setup. Hiding or closing the host, returning to setup, losing account access, navigating away, losing the renderer, screen lock and system suspend close the Channels window. See the [menu checks](TESTING.md#signal-desktop-menu) and [linked-account run](TESTING.md#linked-signal-desktop-accounts).

For a repeatable smoke check, set `CHANNEL_ELECTRON` to the absolute path of the Electron executable and run `npm run test:desktop` after bundling. A display is required on Linux. The harness starts a temporary loopback service and two successive Electron processes. The first publishes, locks, unlocks and follows a timed post from a separate author. It checks that the renderer has no Node globals and that a simulated screen-lock signal destroys the window. The next process starts locked and reopens the same encrypted profile. Set `TEST_MAIN` if the packaged main.js is outside `build/desktop`. The harness in `test/desktop.cjs` is separate from the shipped application entry point.

The full handoff includes `Desktop/start-desktop.sh` and `Desktop/start-desktop.cmd`. They check the SHA-256 digest of the supplied Electron ZIP first and use a temporary extraction. For local testing, paste the public configuration from `http://127.0.0.1:4317/config.json` into the first setup field while the local service runs.

The host sends a registration and inbox availability bit to its own main process. The Channels renderer never receives the account identity. Relinking the same account keeps the separate passphrase-protected vault. Confirming a different account or deleting local data requests erasure of the Channels partition. A pending erase prevents the menu from reopening. This cannot erase a backup or revoke another device. Console lock support varies across desktop operating systems. Closing the renderer can lose an unpublished draft.

## Applying the patches

Use disposable clean checkouts. Match the hashes in `platforms/signal/revisions.json`. Apply each patch from the matching repository root. The archive already includes complete patches with generated assets.

```sh
git apply --check /path/to/Signal-Android.patch
git apply /path/to/Signal-Android.patch
```

Use the same commands with `Signal-iOS.patch` or `Signal-Desktop.patch`. A fresh build requires the host repository's own dependencies and instructions. If you use a bundled source snapshot, `git apply` also works outside a repository, but some host build scripts require Git metadata. Use real checkouts to regenerate patches.

No server-side change to Signal's private group limits or delivery endpoints is proposed. The OHTTP ingress and gateway are separate services. A public rollout would require a decision from Signal about membership credentials, infrastructure ownership, account lifecycle, native integration, product placement, localization and supported OS versions. The package contains no links to a live production service.



## Reproduce the host build checks

The source checkout versions, generated patch digests and inspected build outputs are recorded in `evidence/host-builds.json`. The patches were applied to the named upstream commits, each in a separate working tree. Initialize each host according to its upstream build instructions. Do not commit a local keystore, account configuration or build cache.

- **Signal Android** uses its Gradle 9.6 wrapper, Android Gradle Plugin 9.4, compile SDK 37 and JDK 21. The [full debug build](#local-android-host-assembly) includes the Kotlin app settings module and the Java activity. Use `:Signal-Android:compilePlayProdDebugJavaWithJavac` for only the compiler check.
- **Signal Desktop** uses the host’s JavaScript dependencies and generated resources. The review used Node 24.24, pnpm 11.24, TypeScript 6.0.2 and Rolldown 1.0.1. Run `pnpm exec tsc --noEmit` and `pnpm run build:rolldown:prod` in the prepared worktree. The standalone Electron smoke test is separate.
- **Signal iOS** received source parsing and resource checks. Use Xcode and the host’s setup on a Mac for compilation, linking, native tests and signing.

With the patched build outputs still in place, run these commands from the Channels source directory. The first command expects generated patches in `build/patches`. It checks the compiled artifacts and reverse application of each patch. It also retrieves the original files at each pinned revision, reapplies the patch in a temporary directory and compares the result byte for byte with every touched file in the host build. It is separate from the compiler invocations. The recorded class and bundle digests identify these particular builds. Local build tools can produce different digests.

```sh
python3 scripts/host_checks.py --android /path/to/Signal-Android --desktop /path/to/Signal-Desktop --ios /path/to/Signal-iOS
python3 scripts/ios_checks.py --host /path/to/Signal-iOS
```

### Local Android host assembly

The patched Signal Android tree produced five [debug APKs](../evidence/host-apk.json) in a private build. From that trusted upstream checkout, run the following on a local volume with enough space for the full Android build and Gradle cache.

```sh
./gradlew --max-workers=2 --no-daemon \
  '-Dorg.gradle.jvmargs=-Xmx5g -XX:ActiveProcessorCount=2' \
  -Pkotlin.compiler.execution.strategy=in-process :Signal-Android:assemblePlayProdDebug
```

After building the Channels web resources, set `ANDROID_HOME` and run the following from the Channels directory. The inspection uses `apksigner` and `aapt2` from Build Tools 36.0.0. Set `BUILD_TOOLS` to point to another installation.

```sh
python3 scripts/host_apk.py /path/to/Signal-Android/app/build/outputs/apk/playProd/debug
```

All five archives verified with the same signer. The packaged manifests retained API 23 as their minimum and API 36 as their target. The Channels activity was non-exported in every merged manifest. The checker also found the profile-selection and lifecycle methods in compiled code. The seven Channels assets and 27 DEX files matched across all builds. The checker also compared 13 native libraries per architecture with their counterparts in the universal package and checked ELF architecture headers. The build reported Gradle deprecations relevant to upgrading to Gradle 10. These private debug builds were neither installed nor included in the handoff. They do not establish device behavior or production signing.

### Local Linux host packaging

The [Linux x64 package check](../evidence/desktop-host.json) uses Electron 45.8.0 and electron-builder 26.11.1. Use the pinned checkout with trusted upstream dependencies, generated resources and its verified RingRTC prebuild. The generated entry point for the Windows compatibility package is required even on Linux. Our first local launch stopped when this file was missing. Building that workspace package before packaging resolved the missing module. The checker now verifies every declared package entry point in this archive.

From the patched Signal Desktop checkout run the following. Set `ELECTRON_ZIP` to the absolute path of the verified upstream `electron-v45.8.0-linux-x64.zip`. The archive digest is in `scripts/runtime-lock.json` in the Channels project.

```sh
pnpm --filter @signalapp/windows-ucv run build
pnpm run build:policy-files
pnpm run build:compact-locales
pnpm run build:styles:sass:prod
pnpm run build:styles:tailwind:prod
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm run build:release --linux dir --x64 --publish=never --config.electronDist="$ELECTRON_ZIP"
```

From the Channels checkout, run `node scripts/host_desktop.mjs /path/to/Signal-Desktop`. It compares the seven assets in the ASAR to both sets of build inputs, checks both the main and preload bundles, selected file integrity hashes, package entry paths, three native library headers and five Electron fuse settings. Keep this unsigned host build local. No Signal-branded executable is included in the handoff.

The builder reported duplicate references to `bindings`, omitted optional macOS and Windows libsignal packages and could not locate paths for `buffer` and `ieee754`. The last two names have no matching package directories in the archive. Node supplies its own Buffer implementation. Review the dependency graph, full feature usage and the packaging tool's child-process deprecation warning before distribution.

The [isolated launch test](../evidence/desktop-profile.json) ran that same archive twice. The host showed the account-linking screen in a disposable, unregistered profile. A second launch used the same database path. Only the loopback interface was present. Neither launch used an account, activated Channels or reached a Signal server.

To reproduce, use a Linux x64 system with user namespaces, Bubblewrap, Xvfb, xwininfo, libXtst and Python 3.11 or later. In the Channels directory, run `XVFB=/absolute/path/to/Xvfb python3 test/desktop_host.py /path/to/Signal-Desktop`. It creates a temporary home, isolates the filesystem and network, verifies a window for 20 seconds per launch and uses Ctrl+Q inside the private display. It discards the profile and process output. Keep the normal Electron sandbox enabled.
