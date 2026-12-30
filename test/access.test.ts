import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifier, reader, PERIOD, type WireCall } from "../src/access.ts";
import { create, deliver, follow, invite, leave, publish, refresh, count } from "../src/client.ts";
import { Store } from "../src/store.ts";
import { random, un64, b64 } from "../src/wire.ts";
import init, { ReadIssuer, ReadPass } from "../engine/pkg/sender.js";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
test("Signal credential pins issuer, ticket, channel, epoch and cursor, with fresh presentation randomness", () => {
  const issuer = new ReadIssuer(un64(random()));
  const other = new ReadIssuer(un64(random()));
  const channel = un64(random(65)),
    otherChannel = un64(random(65)),
    ticket = un64(random());
  const pk = issuer.public_key();
  assert.equal(pk.length, 224);
  const issued = issuer.issue(channel, 100, ticket);
  const pass = new ReadPass(pk, channel, 100, ticket, issued);
  try {
    assert.throws(() => new ReadPass(pk, channel, 101, ticket, issued));
    assert.throws(() => new ReadPass(pk, otherChannel, 100, ticket, issued));
    assert.throws(() => new ReadPass(pk, channel, 100, un64(random()), issued));
    assert.throws(() => new ReadPass(other.public_key(), channel, 100, ticket, issued));
    const proof = pass.present(15),
      fresh = pass.present(15);
    assert.notDeepEqual(proof, fresh);
    assert.notDeepEqual(proof.slice(0, 64), fresh.slice(0, 64));
    issuer.verify(channel, 100, 15, proof);
    issuer.verify(channel, 100, 15, fresh);
    assert.throws(() => issuer.verify(channel, 100, 14, proof));
    assert.throws(() => issuer.verify(channel, 101, 15, proof));
    assert.throws(() => issuer.verify(otherChannel, 100, 15, proof));
    assert.throws(() => other.verify(channel, 100, 15, proof));
    assert.throws(() => issuer.verify(channel, 100, 15, Uint8Array.from([...proof, 0])));
    proof[proof.length - 1] ^= 1;
    assert.throws(() => issuer.verify(channel, 100, 15, proof));
  } finally {
    pass.free();
    issuer.free();
    other.free();
  }
});
test("OHTTP read protocol omits the ticket on pages, denies unproved access and bounds post-leave grace", async (t) => {
  let time = Math.floor(Date.now() / PERIOD) * PERIOD + 3000;
  const now = () => time;
  const db = new Store(":memory:", now);
  t.after(() => db.close());
  const v = verifier(random(), (q) => db.dispatch(q), now);
  const observed: WireCall[] = [];
  const rpc = reader(
    v.issuer,
    async (q) => {
      observed.push(q);
      return v.process(q);
    },
    now,
  );
  t.after(() => rpc.clear());
  const owner = (await deliver(await create("One"), rpc))!;
  const pending = await follow(await invite(owner));
  assert(pending.pending?.op === "join");
  pending.pending.at = time;
  await v.process(pending.pending);
  const a = { ...pending, pending: undefined };
  const key = owner.key;
  const raw = { op: "read", key, from: 0, pass: a.pass };
  await assert.rejects(v.process(raw as unknown as WireCall), /INVALID/);
  await assert.rejects(
    v.process({ op: "cleared", key, from: 0, verified: true } as unknown as WireCall),
    /INVALID/,
  );
  await assert.rejects(v.process({ op: "issue", key, pass: owner.writer!.grant }), /REVOKED/);
  const start = observed.length;
  const sent = (await deliver(await publish(owner, "Hello"), rpc))!;
  const first = (await refresh(a, rpc)).next;
  await refresh(a, rpc);
  assert.deepEqual(first.posts, sent.posts);
  const calls = observed.slice(start + 1);
  assert.deepEqual(
    calls.map((x) => x.op),
    ["issue", "page", "page"],
  );
  const p = calls[1],
    next = calls[2];
  assert(p.op === "page" && next.op === "page");
  assert.deepEqual(Object.keys(p).sort(), ["epoch", "from", "key", "op", "proof"]);
  assert(!JSON.stringify(p).includes(a.pass!));
  assert.notEqual(p.proof, next.proof);
  await assert.rejects(v.process({ ...p, from: 1 }), /AUTH/);
  await assert.rejects(v.process({ ...p, proof: b64(new Uint8Array(14)) }), /AUTH/);
  const linked = reader(v.issuer, v.process, now);
  await deliver(leave(first), linked);
  assert.equal(await count(sent, rpc), 0);
  await assert.rejects(refresh(first, linked), /REVOKED/);
  await refresh(first, rpc); // minted access remains good for the current interval
  time += PERIOD;
  await assert.rejects(v.process(p), /RENEW/);
  await assert.rejects(refresh(first, rpc), /REVOKED/);
  linked.clear();
});
test("access renews when a page crosses the UTC epoch boundary", async (t) => {
  let time = Date.now();
  const now = () => time;
  const db = new Store(":memory:", now);
  t.after(() => db.close());
  const v = verifier(random(), (q) => db.dispatch(q), now);
  let issues = 0,
    pages = 0;
  const rpc = reader(
    v.issuer,
    async (q) => {
      if (q.op === "issue") issues++;
      if (q.op === "page" && ++pages === 1) time += PERIOD;
      return v.process(q);
    },
    now,
  );
  t.after(() => rpc.clear());
  const owner = (await deliver(await create("Boundary"), rpc))!;
  const r = (await deliver(await follow(await invite(owner)), rpc))!;
  await refresh(r, rpc);
  assert.equal(issues, 2);
  assert.equal(pages, 2);
  rpc.clear();
  await refresh(r, rpc);
  assert.equal(issues, 3);
});
