// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import init from "../engine/pkg/sender.js";
import { fetch as clientFetch } from "../web/network.ts";
import { boundedBody } from "../src/bounds.ts";
import { makeKeys, gateway } from "../src/http.ts";
import { connect } from "../src/transport.ts";
import { b64, un64, random } from "../src/wire.ts";
import { Vault } from "../src/vault.ts";

await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });

test("client transport sets the outer request privacy policy and accepts only the tunnel", async (t) => {
  const outer: Request[] = [];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    outer.push(request);
    return new Response(new Uint8Array([1, 2, 3]), {
      headers: { "Content-Type": "message/ohttp-res" },
    });
  });
  const input = "https://relay.invalid/ohttp";
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "message/ohttp-req" },
    body: new Uint8Array([4, 5, 6]),
    credentials: "include",
    redirect: "follow",
  };
  const answer = await clientFetch(input, init);
  assert.equal(answer.headers.get("Content-Type"), "message/ohttp-res");
  assert.deepEqual(new Uint8Array(await answer.arrayBuffer()), new Uint8Array([1, 2, 3]));
  await assert.rejects(clientFetch(input));
  await assert.rejects(clientFetch(input + "?unexpected", init));
  await assert.rejects(clientFetch("http://relay.invalid/ohttp", init));
  await assert.rejects(clientFetch(input, { ...init, headers: {} }));
  assert.equal(outer.length, 1);
  const [request] = outer;
  assert.equal(request.referrer, "");
  assert.equal(request.referrerPolicy, "no-referrer");
  assert.equal(request.credentials, "omit");
  assert.equal(request.redirect, "error");
  assert.equal(request.cache, "no-store");
});

test("reply bounds apply to announced sizes and actual streamed bytes, with cancellation", async () => {
  const response = (bytes: number[][], headers?: Record<string, string>) => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of bytes) controller.enqueue(new Uint8Array(part));
      },
      cancel() {
        cancelled = true;
      },
    });
    return { reply: new Response(stream, { headers }), cancelled: () => cancelled };
  };
  for (const fixture of [
    response([[1]], { "content-length": "5" }),
    response([[1], [2], [3, 4, 5]], { "content-length": "3" }),
    response([[1, 2, 3, 4, 5]]),
  ]) {
    await assert.rejects(boundedBody(fixture.reply, 4), /Oversized/);
    assert(fixture.cancelled());
  }
  const bytes = new Uint8Array([1, 2, 3, 4]);
  assert.deepEqual(await boundedBody(new Response(bytes), 4), bytes);
});

test("an invalid service public key cannot strand a first-run vault", async () => {
  const settings = await gateway(await makeKeys(), async () => {
    throw Error();
  });
  const bad = un64(settings.pin);
  bad.fill(0, 6, 70);
  let saved = false;
  const port = {
    read: async () => undefined,
    replace: async () => {
      saved = true;
    },
  };
  await assert.rejects(
    Vault.init(port, random(), {
      relay: "https://relay.invalid/ohttp",
      pin: b64(bad),
      issuer: settings.issuer,
    }),
    /CONFIG/,
  );
  assert(!saved);
});

test(
  "clearing an unlocked session aborts an outstanding encrypted request",
  { timeout: 30000 },
  async (t) => {
    const server = createServer();
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const { pin, issuer } = await gateway(await makeKeys(), async () => {
      throw Error();
    });
    const rpc = connect({ pin, issuer, relay: "http://127.0.0.1:" + address.port + "/ohttp" });
    const arrived = once(server, "request");
    const result = rpc({ op: "stats", key: random(65), pass: random() });
    const rejected = assert.rejects(result, /NETWORK|LOCKED/);
    const [req] = await arrived;
    const closed = once(req.socket, "close");
    req.resume();
    rpc.clear();
    await Promise.all([closed, rejected]);
  },
);
