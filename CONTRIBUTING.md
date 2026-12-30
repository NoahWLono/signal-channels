# Working on Channels

This repository is independent of the Signal Foundation. Direct changes and review comments here. Avoid sending candidate implementation patches to unrelated upstream issue trackers.

Use an isolated local checkout and a fresh browser profile. All automated network tests bind to loopback. The project requires Node 24.14 or later in the 24.x line. Rebuild packaged artifacts after changing shared sources.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run bundle
npm run e2e
npm run embedded
npm run a11y
```

The browser tests require Python and Playwright. See [README.md](README.md) for the optional QR test and platform prerequisites. Prior results in `evidence` are examples of executed checks. Regenerating them will change timings, ephemeral public fingerprints and screenshots.

## Review expectations

- Preserve the read-only boundary in the client and in authenticated service requests. Cover retries and storage failures as well as successful requests.
- Keep the client and service trust boundaries explicit. Discuss changes to metadata, replication, delivery order, expiry or key material in the privacy document.
- Update migration tests before changing the database schema. Verify a backup and recovery before touching an operational copy.
- Keep the checked-in Wasm and Rust sources synchronized. Test both directions with the independent upstream binding and compare the offline build. Verify any native issuer against the same public key and transcript.
- Review the archive file list and all generated patches before sharing them. Leave secrets, real accounts, logs, raw test databases, signing identities, local machine paths and user-specific drafts out of commits.
- Include the tested OS, runtime and precise scope when reporting results. A storage cardinality test cannot establish a service rate.

Please use [the private reporting guidance](SECURITY.md) for security concerns.
