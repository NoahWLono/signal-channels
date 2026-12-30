# Scaling delivery across gateways

The public client knows only a relay URL, an OHTTP configuration and an issuer public key. The relay never terminates OHTTP. A pool of trusted gateways decrypts those requests and verifies anonymous presentations. All the gateways for one service use the same key set and the same authoritative ledger. The ledger stores channel state, ticket digests and one ciphertext per post. It has no need for the gateway private keys.

```text
Client   ── HTTPS + OHTTP ──► independent relays
                                      │
                          fresh HTTPS requests
                                      │
                             gateway load balancer
                              ┌───────┴───────┐
                         gateway A       gateway B   … more gateways
                         proof check     proof check
                         page cache      page cache
                              └───────┬───────┘
                         mutual TLS 1.3 on a private link
                                      │
                         ledger workers on one host
                                      │
                            one local SQLite WAL
```

The packaged local evaluation places the first three roles on one host. That configuration is for synthetic data. The two-host example in [operations](OPERATIONS.md) separates the relay but keeps gateway and ledger together. The topology below lets operators add gateways without splitting the capacity counter or running a distributed filesystem. It is a design for a staged load test. Availability, operating costs and performance at five million active devices remain open questions.

## Provision a private test cluster

1. Use a protected staging network with synthetic data. Keep the ledger off the public internet. Do not terminate ledger TLS at an untrusted reverse proxy. Limit network access to the individual gateway hosts. Install the same reviewed service build on each host.
2. Obtain a private CA and one TLS server leaf for the ledger, including its internal DNS name in the subject alternative names. Obtain a separate client authentication leaf and key for **each** gateway host. Keep private keys out of the code, environment values, logs and support bundles. Use the systemd service's account to read only the files for that host.
3. For each client leaf, obtain the DER-encoded certificate's SHA-256 fingerprint. One option is `openssl x509 -in gateway-chain.pem -outform DER | openssl dgst -sha256`. Use only the 64 hexadecimal characters per leaf in the comma-separated `LEDGER_CLIENTS` setting. The ledger checks both the trusted certificate chain and this exact allow-list.
4. Configure the ledger via `deploy/ledger.env.example`. Its CA file validates gateways. Give `CHANNEL_DATA` a durable, encrypted, local volume. Follow [provisioning and restart](OPERATIONS.md#provisioning-and-restart) to create or restore its ledger before starting with `REQUIRE_EXISTING_LEDGER=1`. Keep gateway key generation on the trusted gateway side. Workers on the ledger host share one database. Only the primary sweeps expired records. Use the backup and migration procedure in the operations guide on this host.
5. For a brand-new service run `node admin.mjs keys /secure/new-key-directory` once in a protected environment. This requires a new directory. For an existing setup use its original `gateway.json`. Provision that file inside each gateway's private `CHANNEL_DATA` via an approved secret manager. It contains the OHTTP private key and a separate credential issuer seed. Each gateway can issue access proofs and see the channel-level traffic it receives. Operate all gateways as one trust domain. A compromised gateway does not need a reading key to release ciphertext improperly.
6. Configure each gateway via `deploy/gateway-remote.env.example`. Set the same relay URL and internal HTTPS ledger URL everywhere. The CA file authenticates the ledger server. Remote mode refuses to generate gateway keys automatically. The service never falls back to an empty local database. Every gateway should produce identical public `connection.json` files. Do not copy a private key to a relay or client.
7. Route the relay to a gateway pool that strips user metadata and accepts only relay traffic. Use the same HTTPS path and body limits as the two-host example. Do not route raw ledger requests through the public pool. TLS must protect the outer HTTP layer separately.
8. Check gateway process liveness with `/healthz`. This is not a readiness probe for the whole system. Before enabling traffic through a new gateway, check the certificate chain and issuer pin, then run a synthetic create, join, publish, refresh, leave and close across two different gateways. Verify that disconnecting the ledger causes new admissions to fail and never creates local ledger files.

## What the cache can return

After it validates each fresh presentation, the gateway may reuse an encrypted page for the same channel and starting position. Concurrent requests for that page share one lookup. Successful pages expire for serving after at most two seconds or sooner at the first attached post’s signed deadline. Other workers can therefore return a slightly older signed prefix immediately after publication. The client verifies signatures, expected cursor and predecessor before changing state.

The per-worker bounds are 4,096 entries, 32 MiB of estimated serialized data and 256 distinct in-flight lookups. Memory overhead is additional. Every hit checks its deadline. A separate timer drops idle entries, even with no subsequent requests. Responses that age out on the private service link lose their expired attachments before delivery to waiting clients. Dropping an entry does not guarantee immediate memory erasure. Each worker can open at most 64 connections to the ledger. No access decision, membership request, post plaintext or failed call is cached.

Every issuance looks up an active ticket, so ledger capacity still matters. A five-million-reader foreground scenario with 150 seconds between polls averages about 33,333 page requests per second. Fifteen-minute credentials add about 5,556 issuances per second on average if all readers stay unlocked and active. Actual renewals cluster after UTC interval boundaries. In the first polling cycle of a new interval the request rate can approach twice the average page rate. Each page incurs a fresh proof and OHTTP exchange even when the result is cached. Device locks and app restarts discard cached credentials. This is a sizing model, independent of the included measurements.

## Testing and recovery

Use `node --test test/ledger.test.ts` to run a local multi-process test. It generates an ephemeral test CA with OpenSSL and separate leaf keys. The test rejects a valid CA-issued but unlisted gateway, checks cross-gateway duplicate follow, posts, reads, leaves, verifier cache behavior and absence of stray databases. The stand-alone multi-host test uses loopback networking on a single computer.

Do not fail over by starting a second writable copy. Stop admission and publishing on loss of the authoritative store or an inconsistent head. Retain encrypted snapshots according to the shortest approved recovery window. Validate restored snapshots and compare against trusted heads before serving traffic again. Coordinate any CA, certificate or pin changes. For a leaf rotation, add the new leaf fingerprint before moving the gateway, then remove the old one and drain existing connections. There is no automatic multi-region failover, global quota service or shared rate limiter in this distribution.

## Optional native credential worker

The default gateway verifies and issues read credentials in the same WebAssembly engine used by clients. The Linux x64 helper supplied in the archive is optional. Build for the gateway OS and inspect the result first. In `Source`, run `npm run native` and `npm run test:native`. With the bundled vendor configuration in place the build is offline. To enable the helper, set `CHANNEL_NATIVE_ISSUER` to the absolute path of the installed `channels-issuer` binary on each gateway. Do not set it on a relay or ledger.

Each gateway worker starts one child process with no shell and an empty environment. Initialization passes the private issuer seed through inherited pipes. The child must return the identical serialized public key produced by the portable implementation before that gateway will serve requests. Later messages contain issuance inputs or a page proof. The child has no listener or database. The program does not log requests. It receives sensitive key material and must be trusted at the same level as the gateway. Use a verified executable on a read-only, administrator-owned path. Keep crash dumps and diagnostic logging disabled. Do not configure this path from public input.

One helper processes requests in FIFO order. Messages are bounded to 4,096 bytes and the gateway accepts at most 256 pending credential operations. An unavailable helper, a framing error, a ten-second timeout or loss of the pipe fails the worker. The gateway does not silently fall back after a helper failure. A supervisor should recover the service and investigate repeated exits. The ledger proof boundary and the private TLS transport do not change.

`node test/native.ts` tests interoperability in both directions, verifies independent presentation randomness and rejection of mismatched public fields, and measures sequential and 32-outstanding operations. Set `CHANNEL_BENCH_N` to the sample count. These measurements exclude OHTTP, network, client decryption and storage. Native processing adds IPC and scheduling costs. Select the implementation using staging results for your own host. The test credential and signing seed are generated locally and discarded.
