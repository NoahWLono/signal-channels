# Build and reproduce the review package

The normal source checkout includes the generated WebAssembly bindings and a locked project dependency graph. It needs no live Signal keys, compiler for a mobile OS or remote service to run on a local computer. Release binaries and mobile app signatures require additional tools. All examples run from this source directory.

## JavaScript and service

Use Node 24.14 or newer within 24.x. The review build uses Node 24.22.3. An OpenSSL command-line tool is required for the private TLS ledger test. The default TCP port for an interactive local server is 4317.

The [minimum-runtime check](../evidence/minimum-node.json) also passed on Linux x64 with Node 24.14.0. It used the installed dependencies and the same generated service files. It ran the 41 source tests, repeated 11 tests against the packaged service and used the local HTTPS fixture with Caddy. That runtime emitted an experimental SQLite warning. For ongoing use, keep the runtime on a supported, security-patched release and recheck compatibility. The minimum-runtime test archive is outside the handoff.

```sh
npm ci --ignore-scripts
npm run check
node --test --test-concurrency=1 test/*.test.ts
npm run bundle
(cd build/service && node server.mjs)
```

Use the `Service` folder in the handoff instead of the last command if you want to skip building. The Node executables are self-contained. Always start from the directory containing the adjacent `dist` folder. The server does not require the Electron runtime. The development target `npm start` reads TypeScript sources directly and serves the top-level `dist` folder.

`npm run service` also builds the standalone [offline restore tool](OPERATIONS.md#prepare-a-restore-offline) in `build/recovery/prepare-restore.mjs`. The two ZIP editions include it in `Recovery`. Keep it off the serving hosts. Use the same reviewed source and Node version for the admin snapshot and recovery checks.

To preconfigure a reviewed service use `CHANNEL_CONNECTION=/path/to/connection.json npm run bundle`. The build accepts only the public fields `relay`, `pin` and `issuer` with a valid suite and an HTTPS URL. It rejects accidental inclusion of a key file. A generic handoff leaves this variable unset. For independent deployments review the release host, privacy, access controls and update chain before distributing an app.

## Offline dependencies

Extract the full ZIP first. The JavaScript installer expects `Source` and `Dependencies` to be siblings. In a clean extracted `Source` with no `node_modules`, run `npm run deps:offline`. You can also specify another path with `npm run deps:offline -- /path/to/Dependencies/npm`. The installer compares archive digests against the lockfile, builds a temporary local lock and uses a fresh cache with `npm ci --offline --ignore-scripts`. The original lockfile stays unchanged. The included npm archives target x64 and arm64 on Linux, macOS and Windows. An ordinary install can resolve optional packages for other targets.

The desktop runtimes in `Desktop/Runtimes` are separate from this installer. They are supplied as the original Electron ZIPs. The Node archive is supplied under `Runtimes/Node`. The desktop and Node runtime names and SHA-256 values are pinned in `scripts/runtime-lock.json`. System SDKs, Git, Rust, the Wasm toolchain, OpenSSL and Playwright browser dependencies are not bundled. The original upstream apps have their own much larger build environments.

## Rust and libsignal

The source uses upstream libsignal-protocol and zkcredential at the Git revision in `engine/Cargo.toml`. The independent Node binding in tests uses version 0.109.3. The protocol checks use genuine library calls in both directions. These interoperability results do not establish security of the new system.

The reference toolchain uses Rust 1.101.0, target `wasm32-unknown-unknown`, protoc 32.0 and wasm-bindgen-cli 0.2.114. The native helper requires a host Rust toolchain. For the offline build, select a local system version of each tool first. The following commands assume the source directory is inside the full ZIP.

```sh
mkdir -p build
tar -xzf ../Dependencies/rust-sources.tar.gz -C build
npm run engine:offline
npm run native
npm run test:native
```

The offline build verifies the lockfiles, maps build-machine paths to a common prefix and compares all four generated Wasm files in `build/offline-pkg` against `engine/pkg`. To inspect generated files before comparison, use `bash scripts/engine-offline.sh stage`. Keep the directory names specified above. Code generation can differ with compiler versions, operating systems, target paths, source layout or package manager settings. Treat unexplained differences as a reason to investigate.

An [independent local rebuild](../evidence/reproduction.json) produced byte-identical WebAssembly, JavaScript bindings, TypeScript declarations and a Linux x64 helper in a second directory. To compare a second build run `python3 scripts/reproduce.py /path/to/other/source` after completing the offline steps in both directories with the same toolchain. The second path must contain separate artifacts. This check does not authenticate the dependency sources.

Starting from an ordinary checkout, install the listed toolchain. `npm run engine` builds in place from Cargo's regular registry and Git sources. For the archived layout generate a versioned vendor directory in a fresh tree first.

```sh
mkdir -p build
(cd engine && cargo vendor --locked --versioned-dirs --sync ../native/Cargo.toml ../build/vendor-current) > build/vendor-generated.toml
sed 's#directory = "../build/vendor-current"#directory = "build/vendor-current"#' build/vendor-generated.toml > build/cargo-vendor-current.toml
python3 scripts/vendor_bundle.py
npm run engine:offline
npm run native
```

The versioned vendor tree uses the same Cargo package versions and Git sources as both locks. The Python packaging scripts use Python 3.11+ and GNU tar. `scripts/inventory.py` generates the CycloneDX component inventory and Rust license text index. `scripts/cache_packages.py` downloads integrity-checked npm archives for the supported targets. The inventory includes transitive build and test components, with optional target-specific entries. It excludes the host operating systems, SDKs and the separate upstream products.

## Client checks

Use `python3 -m pip install playwright Pillow zxing-cpp` in a dedicated Python environment. Install the Playwright WebKit runtime and a current system Chromium browser with its OS dependencies. On systems where Chromium is installed outside `/usr/bin/chromium`, set `CHROMIUM` to the executable. Run `npm run bundle` first.

```sh
VERIFY_QR=1 npm run e2e
npm run embedded
python3 test/ios_profile.py
npm run a11y
npm run planning
npm run test:planning
```

These use disposable browser contexts and synthetic messages. The first test starts a real listener on an ephemeral loopback port. It waits for a live one-minute timer with the reader offline. The embedded check intercepts the reserved HTTPS origins and supplies exactly the client assets from the build. The accessibility check injects axe-core in a test page only and includes narrow-screen, theme and keyboard interactions. Do not use real profiles. See [platform builds](PLATFORMS.md) for the standalone Android, iOS and desktop entry points.

To exercise the bundled service through the multi-process tests run the following commands. The second run adds the optional native helper built above.

```sh
export CHANNEL_SERVICE=build/service/server.mjs
export CHANNEL_ADMIN=build/service/admin.mjs
node --test --test-concurrency=1 test/cluster.test.ts test/ledger.test.ts test/config.test.ts test/restart.test.ts
CHANNEL_TEST_NATIVE="$PWD/native/target/release/channels-issuer" node --test --test-concurrency=1 test/cluster.test.ts test/ledger.test.ts test/config.test.ts test/restart.test.ts
```

Set `CHANNEL_METRICS` to the desired JSON output file to record loopback latency samples. To reproduce the high-cardinality runs see [the testing guide](TESTING.md). Use separate directories and avoid changing the database schema or sources during a long run. The normal unit suite does not allocate five million records.

The browser test sets a synthetic site cookie in each disposable profile. Its test-only observer counts whether the cookie reaches ordinary HTML requests and checks if any cookie, authorization or referrer header reaches configuration or tunnel endpoints. Only aggregate counters are saved. A request attempted while offline never reaches the server. The separate HTTPS test uses a second origin for the preconfigured relay. Neither test observes the behavior of a carrier or a public reverse proxy.

## Upstream integrations and handoff

Match `platforms/signal/revisions.json`. The three patch inputs are the Signal-Android, Signal-iOS and Signal-Desktop checkouts. The other references document the service boundary and cryptographic provenance. `libsignal-node` denotes the separate libsignal checkout for the test binding revision. `spqr` denotes the SparsePostQuantumRatchet checkout. The root GitHub organization is `signalapp`. A Git archive contains committed files without repository history, submodule working trees, release signing keys or a configured development account.

```sh
python3 scripts/signal_patches.py /path/to/checkouts
python3 scripts/reference.py /path/to/checkouts
python3 scripts/inventory.py
npm run planning
python3 scripts/report.py
python3 scripts/review.py --refresh
```

The review PDF uses ReportLab and DejaVu Sans. Set `CHANNELS_FONTS` if the fonts are outside the standard Linux directory. The report checks evidence fields before including measured claims. The Android build produces a new evaluation signature only when explicitly given local credentials. The handoff accepts only an explicit list of paths and checks service, desktop and APK assets against the same build. Its full mode expects the upstream archives, the vendor archive and the twelve pinned runtime archives. Run `python3 scripts/handoff.py --help` for local packaging options. Independent rebuilds can omit personal correspondence. Do not include real user data, deployment credentials or local signing material.

For a test of the shipped Linux launchers, use a trusted build of the same generation. Install the standard shell tools, tar, xz, unzip, procps, Xvfb and xwininfo. Leave port 4317 free on loopback. Supply the full ZIP as the final argument.

```sh
npm run bundle
python3 scripts/handoff.py --verify /path/to/Private-Channels-1.0-review.zip
XVFB=/path/to/Xvfb python3 test/launchers.py /path/to/Private-Channels-1.0-review.zip
```

The [runtime list](../scripts/runtime-lock.json) pins the original Node and Electron downloads for both x64 and arm64 on Linux, macOS and Windows. To reproduce the [architecture checks](../evidence/runtimes.json), place the twelve unopened archives together in a directory and run `python3 scripts/runtime_checks.py /path/to/directory`. The check reads executable headers and license entries from each archive, verifies the SHA-256 value and compares it with the relevant launcher. The shipped Windows launchers use CRLF line endings. Their source files use LF. These checks do not verify OS signatures or substitute for running each build on its own platform.

The archive test extracts only the two Linux launchers, required app files and Linux x64 runtimes into a new temporary directory. Before executing them it matches the launchers and assets against the local build and both runtime digests against the source lock. It hides the host’s Node executable, checks loopback health and file permissions, opens the Electron window on an isolated display, stops both applications and checks temporary runtime cleanup. Verifying an archive against a checksum manifest inside that same archive detects damage. Confirm provenance separately.


The public review files are in `review/`. In a fresh source copy, `python3 scripts/review.py` verifies them against their embedded inventory and checks the evidence for internal consistency. It requires Python 3.11 or newer and no additional libraries. Checksums cannot establish provenance. Use a known revision from a trusted source. The `--refresh` option updates only the listed public artifacts from local output. Regenerating an artifact can change its checksum. Recheck the corresponding tests, especially when changing a platform patch. The handoff compares the public and packaged review artifacts before writing a ZIP.

The packaging script accepts an optional private draft directory. A draft must be marked unsent and embed exactly the generated PDF. A normal public rebuild should omit that argument. Create the archive from a clean local Git commit after generating and checking the binaries. The twelve download locations and pinned digests for full mode are in `scripts/runtime-lock.json`. With all build outputs available, run the following from the source root.

```sh
python3 scripts/handoff.py --output /path/to/output --runtimes /path/to/verified-runtimes
python3 scripts/handoff.py --verify /path/to/output/Private-Channels-1.0-review.zip
```

The verifier reads the archive, checks each filename and compares every entry with the internal SHA-256 list. Confirm the external digest through a trusted channel before opening an archive. Omit `--runtimes` to produce only the smaller core ZIP.

### Compare a delivered ZIP with a separate Git checkout

Run the following from an independently obtained checkout of the matching revision with Git and Python 3.11 or newer. Use the same command with the smaller core ZIP. It reads the ZIP without extracting its contents or starting its programs.

```sh
python3 scripts/verify_delivery.py --verify /path/to/Private-Channels-1.0-review.zip
```

The command reads the source and [release file index](../evidence/delivery-files.json) from the local Git commit at `HEAD`. It checks the file list, sizes, executable bits and SHA-256 digests of the source, deliverables, dependencies and runtimes present in that edition. It also checks the internal manifest. Private email drafts have no public digest. When present, the verifier checks for an unsent plain-text message with one recipient, an identical transcript, the matching review PDF as its only attachment and no sender or delivery headers. Review the address and wording yourself. The comparison assumes you trust the chosen Git revision. It cannot establish an official Signal signature or independent build provenance.

When preparing a new release, finish the build, regenerate the public review materials and commit them first. On that clean checkout run `python3 scripts/verify_delivery.py --record /path/to/verified-runtimes`. Review and commit the generated index before packaging either edition. The index omits the source tree to avoid a circular checksum. Verification reads the source directly from Git. A new evaluation signing key or regenerated platform artifact can change the index.
