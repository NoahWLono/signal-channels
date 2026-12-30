import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { Store } from "../src/store.ts";
import { http, forwardTo, gateway, makeKeys } from "../src/http.ts";
import { connect, endpoint } from "../src/transport.ts";
import { deliver, create, follow, invite, publish, refresh, type Channel } from "../src/client.ts";
import init from "../engine/pkg/sender.js";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
test("split ingress and gateway, pinned OHTTP, no direct command or identity headers", async (t) => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  const seen: string[] = [];
  const g = await gateway(await makeKeys(), (q) => {
    seen.push(JSON.stringify(q));
    return db.dispatch(q);
  });
  const server = http({ handler: g.call, ingress: false });
  const listen = async (s: typeof server) => {
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    t.after(() => {
      s.closeAllConnections();
      s.close();
    });
    return "http://127.0.0.1:" + (s.address() as AddressInfo).port + "/ohttp";
  };
  const headers: string[] = [];
  server.on("request", (req) => headers.push(JSON.stringify(req.headers)));
  const proxy = forwardTo(await listen(server));
  const frames: Buffer[] = [];
  const relay = await listen(
    http({
      ingress: true,
      handler: (body) => {
        frames.push(Buffer.from(body));
        return proxy(body);
      },
    }),
  );
  const rpc = connect({ relay, pin: g.pin, issuer: g.issuer });
  const flush = async (c: Channel) => (await deliver(c, rpc))!;
  const owner = await flush(await create("Secret channel name"));
  const reader = await flush(await follow(await invite(owner)));
  const posted = await flush(await publish(owner, "No relay should see this"));
  assert.deepEqual((await refresh(reader, rpc)).next.posts, posted.posts);
  await refresh(reader, rpc);
  assert.equal(seen.length, 6);
  const clear = seen.join("");
  for (const secret of [
    owner.name,
    owner.writer!.secret,
    owner.writer!.distribution,
    posted.posts[0].body,
  ])
    assert(!clear.includes(secret));
  for (const req of headers) assert(!/forwarded|x-real-ip|origin|cookie|authorization/i.test(req));
  for (const bytes of frames)
    for (const s of [reader.key, reader.pass!, owner.name, "read", "publish"])
      if (s.length > 7) assert(!bytes.includes(s));
  assert.notDeepEqual(frames[4], frames[5]);
  assert.equal(JSON.parse(seen[3]).op, "issue");
  for (const item of seen.slice(4)) {
    assert.equal(JSON.parse(item).op, "cleared");
    assert(!item.includes(reader.pass!));
  }
  assert.equal(frames[0].length, frames[1].length);
  assert.equal((await fetch(relay, { method: "POST", body: "{}" })).status, 415);
  assert.equal(
    (
      await fetch(relay, {
        method: "POST",
        headers: { "Content-Type": "message/ohttp-req" },
        body: "a".repeat(18000),
      })
    ).status,
    413,
  );
  assert.equal((await fetch(relay + "/extra")).status, 404);
  const wrong = await gateway(await makeKeys(), (q) => db.dispatch(q));
  await assert.rejects(
    refresh(reader, connect({ relay, pin: wrong.pin, issuer: g.issuer })),
    /NETWORK/,
  );
  assert.equal(seen.length, 6);
});
test("only fixed HTTPS endpoints or loopback development", () => {
  for (const url of [
    "http://example.com/ohttp",
    "https://a:b@test.net/ohttp",
    "https://test.net/ohttp?name=X",
    "file:///ohttp",
    "https://test.net/feed",
  ])
    assert.throws(() => endpoint(url));
});
