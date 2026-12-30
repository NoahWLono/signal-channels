// SPDX-License-Identifier: AGPL-3.0-only
// Measure opaque OHTTP message bodies, never cleartext or user identifiers.
// Disconnected fixture, no wall-clock boundary crossing or real service keys.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import init from "../engine/pkg/sender.js";
import { Store } from "../src/store.ts";
import { gateway, http, makeKeys } from "../src/http.ts";
import { PERIOD } from "../src/access.ts";
import { PAGE } from "../src/wire.ts";
import { boundedBody } from "../src/bounds.ts";
import { connect } from "../src/transport.ts";
import {
  BODY_LIMIT,
  create,
  deliver,
  invite,
  follow,
  publish,
  refresh,
  setTimer,
  leave,
} from "../src/client.ts";

await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
const clock = Date.now;
const anchor = Math.floor(clock() / PERIOD) * PERIOD + 5000;
Date.now = () => anchor;
const store = new Store(":memory:");
const measurements: Record<string, { request: number; response: number }> = {};
const labels: string[] = [];
const g = await gateway(await makeKeys(), (q) => store.dispatch(q));
const listener = http({
  ingress: false,
  handler: async (body) => {
    const response = await g.call(body);
    assert.equal(response.status, 200);
    const bytes = await boundedBody(response);
    const sample = labels.shift();
    if (sample) {
      const size = { request: body.byteLength, response: bytes.byteLength };
      assert(size.request > 32 && size.response > 32);
      assert(!measurements[sample], "Each label refers to one OHTTP exchange");
      measurements[sample] = size;
    }
    return new Response(bytes, { status: response.status, headers: response.headers });
  },
});
try {
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const a = listener.address();
  assert(a && typeof a !== "string");
  const cfg = { relay: "http://127.0.0.1:" + a.port + "/ohttp", pin: g.pin, issuer: g.issuer };
  const publisher = connect(cfg);
  const reader = connect(cfg);
  let author = (await deliver(await create("Traffic sample"), publisher))!;
  labels.push("join");
  let client = (await deliver(await follow(await invite(author)), reader))!;
  assert.equal(labels.length, 0);
  // Separate the first credential exchange from the empty page it authorizes.
  // The ordinary client takes care of creating, verifying and using its proof.
  let initial = true;
  labels.push("issue", "empty");
  const r = await refresh(client, reader);
  assert(!r.more && r.next.head === 0 && measurements.issue && measurements.empty);
  labels.push("warm");
  await refresh(client, reader);
  assert.deepEqual(measurements.empty, measurements.warm);
  delete measurements.warm;
  assert.equal(labels.length, 0);

  async function readPosts(name: string, length: number, n: number, timed: boolean) {
    author = setTimer(author, timed ? 3 * 86400 : 0);
    const first = author.head;
    for (let i = 0; i < n; i++) {
      const text = String(i + 1).padEnd(length, "x");
      const out = await publish(author, text);
      if (n === 1) labels.push("write_" + name);
      author = (await deliver(out, publisher))!;
      assert.equal(labels.length, 0);
    }
    labels.push(name);
    const page = await refresh(client, reader);
    assert.equal(labels.length, 0);
    assert(!page.more && page.next.head === first + n && page.next.tip === author.tip);
    assert.deepEqual(page.next.posts, author.posts);
    client = page.next;
  }
  await readPosts("short", 160, 1, false);
  await readPosts("long", BODY_LIMIT, 1, false);
  await readPosts("timed", 160, 1, true);
  await readPosts("timedLong", BODY_LIMIT, 1, true);
  await readPosts("page", BODY_LIMIT, PAGE, false);
  await readPosts("timedPage", BODY_LIMIT, PAGE, true);
  labels.push("leave");
  assert.equal(await deliver(leave(client), reader), null);
  reader.clear();
  publisher.clear();
  assert.equal(Object.keys(measurements).length, 14);
  console.log(
    JSON.stringify(
      {
        platform: process.platform,
        node: process.version,
        unit: "bytes",
        credentialSeconds: PERIOD / 1000,
        shortTextBytes: 160,
        longTextBytes: BODY_LIMIT,
        postsPerPage: PAGE,
        measurements,
        scope:
          "Synthetic loopback Node client and gateway, one sample per exchange, verified reads. Frozen test clock inside one credential interval. OHTTP request and response bodies only. Excludes outer HTTP headers, TLS, transport, preflight, errors, retries and secondary hops. Sizes can change with encoding, padding and message content.",
      },
      null,
      2,
    ),
  );
} finally {
  listener.close();
  listener.closeAllConnections();
  store.close();
  Date.now = clock;
}
