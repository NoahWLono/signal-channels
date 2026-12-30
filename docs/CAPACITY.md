# Delivery demand at five million subscriptions

**Decision for review.** The ledger limits a channel to 5,000,000 active tickets. The network needs its own capacity plan. The invitation is transferable, several readers can link to a ticket and one person can hold more than one ticket. Count active devices separately when planning traffic.

Download and open the [offline calculator](../review/Delivery-calculator.html) in a browser to change the device count, timing, message size and share of reads that return posts. The worksheet uses embedded measurement data. It performs all calculations locally without sending requests or saving the inputs. The links below lead to the inputs and reproduction instructions.

## What the client sends

A reader normally obtains a short-lived access credential once per 900-second interval and sends a fresh randomized proof for each page. During continuous foreground use an open thread refreshes roughly once per 120 to 180 seconds. Each manual refresh can add requests. An empty credential cache needs an extra round trip. The app does not poll while locked. Staggered reads help spread load. Event-driven peaks, device linking and many devices returning from the background still matter.

The [wire sample](../evidence/traffic.json) measures OHTTP body lengths with the shipped protocol, a fresh channel and an independent local reader. Each message in these samples uses ASCII text. Other encodings, cursor lengths and padding boundaries can affect the result. No timing measurement is inferred from a byte length.

| Successful exchange | Request bytes | Response bytes |
| --- | ---: | ---: |
| Credential issuance | 1,188 | 1,110 |
| No new posts | 1,188 | 1,110 |
| One 160-byte post | 1,188 | 2,134 |
| One 160-byte disappearing post | 1,188 | 4,182 |
| One 4,096-byte post | 1,188 | 8,278 |
| One 4,096-byte disappearing post | 1,188 | 9,302 |
| Page of 24 posts, 4,096 bytes each | 1,188 | 172,158 |
| Page of 24 disappearing posts, 4,096 bytes each | 1,188 | 208,006 |

The timer adds a removable attachment and a sealed Sender Key header. One signed broadcast is stored for all five million subscriptions. Each OHTTP response is encrypted separately. Equal request sizes hide some differences from the relay. Response sizes can still indicate that new posts were available.

## Worked examples

Assume **5,000,000 active devices**, one per subscription, one open channel per device and 150 seconds between successful refreshes. For a continuously active population, the average page rate is 5,000,000 ÷ 150, or **33,333.3 reads per second**. One issuance per device per interval adds 5,000,000 ÷ 900, or **5,555.6 issuances per second**. Together this gives **38,888.9 exchanges per second** before retries and other operations.

If 20% of reads return one 160-byte disappearing post, the average page response is 1,724.4 bytes. Across one network hop, mean request bodies total **46.2 MB/s**, and response bodies total **63.65 MB/s**, including renewals. The resulting transfer is **16.48 GB per 150 seconds** in both directions combined. With no new posts it still costs about **13.41 GB per 150 seconds**. MB and GB here are decimal units.

For a separate opening wave, assume all five million members require a new credential, followed by one timed short post each within **60 seconds**. That is 10 million exchanges, or **166,666.7 per second** on average. The one-hop transfer is **38.34 GB**. The busiest second can be much busier. Unusually large pages can dominate egress.

The relay forwards these bodies again on its gateway link. Provision both directions on both links. Add HTTP, preflight, TLS, packet overhead, retries, session establishment, replies carrying errors and private service traffic. These estimates omit enrollment, posting, departure, multi-page catch-up beyond the selected page and operational headroom. They do not predict CPU, provider costs, latency or the number of servers.

## Renewal load within each quarter hour

The average hides a regular change in load. The gateway checks the UTC quarter hour on every read. When that interval changes, each active reader renews on its next page request. For a simple model, give every device the same 150-second refresh interval and distribute refresh times evenly across it. Keep the same 20% mix of short timed posts.

| Time from a UTC quarter hour | Page reads/s | Credentials/s | Total exchanges/s | Request and response bodies on one hop |
| --- | ---: | ---: | ---: | ---: |
| First 150 seconds | 33,333.3 | 33,333.3 | 66,666.7 | 173.68 MB/s |
| Next 750 seconds | 33,333.3 | 0 | 33,333.3 | 97.08 MB/s |
| Whole 900-second average | 33,333.3 | 5,555.6 | 38,888.9 | 109.85 MB/s |

Use the calculator's **Ongoing refreshes** view to adjust the interval. Each bar integrates a minute of requests. In the default case, the third minute contains 30 seconds of renewals. This model assumes accurate clocks, cached credentials between renewals and continuously unlocked readers. The live client varies the polling interval. Clock skew, uneven starts, failed requests and cold caches can change both the duration and the height of the peak.

Include the minutes after each boundary when testing gateway and ledger saturation. Every credential issuance requires a subscription check. A cached page can reduce repeated ledger reads, but a gateway must still verify each presentation and return a separate encrypted response.

## Delivery to every subscription

The [direct test](../evidence/verified.json) verified and decrypted the same signed post for five million independent subscriptions. It used no HTTP. The [completed encrypted HTTP test](../evidence/verified-ohttp.json) checked one million subscriptions through 2,006,090 requests counted in the saved ranges. The gateways ran on loopback, with no separate relay or TLS. The test used at most 128 concurrent reads and needed three restarts. A larger OHTTP run was unfinished at export. The [comparison and interruption record](TESTING.md#per-reader-results) includes the elapsed time and partial count. The demand estimates above still need validation under live traffic.

## Four hours at the storage limit

The [full-channel run](../evidence/occupied.json) started with 4,999,952 preloaded tickets and 48 readers joining through a TLS relay. During the four hours, those 48 readers made 4,656 refreshes and checked 1,056 deliveries. A wave of 48 concurrent refreshes took 2.79 seconds at the median and 4.47 seconds at the 95th percentile. Two excess joins were rejected, including after a gateway restart and 48 departures and replacements. The backup passed its checks while the service stayed online.

Only 48 subscriptions polled in that run. The timings include competing work and scheduling on one computer. Multiplying this rate by a host count would ignore the authoritative ledger, rate limits, network links and coordinated renewal peaks. See [the measured intervals and test setup](TESTING.md#live-operations-on-a-full-channel).

## What to measure before rollout

| Where | Exercise | Failure signal |
| --- | --- | --- |
| Relay | Shared mobile networks, reconnect storms, trusted proxy peer handling and independent ingress instances | Legitimate throttling, saturation, increasing retries or identifying headers forwarded |
| Gateway | Empty and warm credential caches, timed pages, synchronized epoch boundaries and credential worker loss | Failed verification, worker exhaustion, rising CPU or deadline extension |
| Ledger | Saturated channel plus simultaneous enrollment, expiration cohorts, snapshot load and restore | Counter drift, long transactions, full disks, stale promotion or unavailable writes |
| Devices | Mixed versions, re-entry from background, slow connections, offline queues and revocation | Lost ordering, unexpected plaintext, slow unlock, battery drain or missed deletion |

For a real multi-host trial agree on latency, error, availability, capacity and recovery targets in advance. Use disposable synthetic channels. Record aggregate histograms and resource use without logging tickets, channel identifiers, device addresses, prompts, invitation strings or post contents. Keep relay and gateway administration separate. Stop on the conditions in [release review](RELEASE.md).

## Reproduce

Run `node test/traffic.ts` from the source root with the locked dependencies. It logs aggregate body lengths from one test channel. Local time is held within a single credential interval inside that process. This avoids a boundary renewal splitting a sample. A real client obtains the credential, reads, verifies and decrypts each page. To rerender with reviewed measurements, put the JSON result in `evidence/traffic.json` and run `npm run planning`. The output is `build/Delivery-calculator.html`. The script accepts numeric inputs only and computes the content security policy hashes for the embedded script and stylesheet.

Run `npm run test:planning` with the browser tools in [build instructions](BUILD.md) to check two rendering engines, screen widths, range controls, reset, empty and non-empty pages, network isolation and the formulas. The [recorded worksheet check](../evidence/planning.json) passed 12 cases each in Chromium and WebKit, including refresh intervals of 120, 125, 150 and 180 seconds. It independently computes request and response totals and confirms the bars account for the full renewal interval. See also the [test methods](TESTING.md), [gateway topology](CLUSTER.md) and [operations guide](OPERATIONS.md).
