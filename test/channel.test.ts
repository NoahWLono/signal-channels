import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Store, DAY } from "../src/store.ts";
import {
  create,
  follow,
  invite,
  inspect,
  publish,
  refresh,
  deliver,
  count,
  leave,
  rotate,
  type Channel,
} from "../src/client.ts";
import {
  b64,
  un64,
  utf,
  text,
  random,
  PAGE,
  type Page,
  type RPC,
  type Command,
} from "../src/wire.ts";
import { Vault, shareDevice, linkDevice, type StoragePort } from "../src/vault.ts";
import { makeKeys, gateway } from "../src/http.ts";
import init, { begin, receive, seal, open_post } from "../engine/pkg/sender.js";
import * as signal from "@signalapp/libsignal-client";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
class NativeStore extends signal.SenderKeyStore {
  record: signal.SenderKeyRecord | null = null;
  async saveSenderKey(
    _sender: signal.ProtocolAddress,
    _id: signal.Uuid,
    record: signal.SenderKeyRecord,
  ) {
    this.record = record;
  }
  async getSenderKey() {
    return this.record;
  }
}
test("Rust → Signal's Node sender-key binding", async () => {
  const a = JSON.parse(await begin());
  const store = new NativeStore(),
    addr = signal.ProtocolAddress.new("channel", 1);
  const m = signal.SenderKeyDistributionMessage.deserialize(un64(a.distribution));
  await signal.processSenderKeyDistributionMessage(addr, m, store);
  const post = JSON.parse(await seal(un64(a.record), a.id, 0, utf("Hello 🌐")));
  assert.equal(text(await signal.groupDecrypt(addr, store, un64(post.cipher))), "Hello 🌐");
  await assert.rejects(signal.groupDecrypt(addr, store, un64(post.cipher)));
});
test("Signal's Node binding → Rust and rejection of changed sender messages", async () => {
  const store = new NativeStore(),
    addr = signal.ProtocolAddress.new("channel", 1);
  const id = crypto.randomUUID();
  const m = await signal.SenderKeyDistributionMessage.create(addr, id, store);
  const reader = JSON.parse(await receive(m.serialize(), 0));
  const q = await signal.groupEncrypt(addr, id, store, utf("Good morning"));
  const changed = new Uint8Array(q.serialize());
  changed[changed.length - 1] ^= 1;
  await assert.rejects(open_post(un64(reader.record), id, 0, changed));
  const p = JSON.parse(await open_post(un64(reader.record), id, 0, q.serialize()));
  assert.equal(text(un64(p.data)), "Good morning");
  await assert.rejects(open_post(un64(p.record), id, 0, q.serialize()));
  await assert.rejects(seal(un64(p.record), id, 1, utf("not authorized")));
});
async function setup(now = Date.now) {
  const store = new Store(":memory:", now);
  const rpc: RPC = (q) => store.dispatch(q);
  const flush = async (c: Channel) => (await deliver(c, rpc))!;
  const owner = await flush(await create("A channel"));
  const link = await invite(owner);
  const reader = await flush(await follow(link));
  return { store, rpc, flush, owner, reader, link };
}
test("reader cannot publish, rotate, inspect count, or retrieve data with just an invite", async (t) => {
  const { store, owner, reader, rpc } = await setup();
  t.after(() => store.close());
  await assert.rejects(publish(reader, "hi"), /READ_ONLY/);
  await assert.rejects(invite(reader), /READ_ONLY/);
  await assert.rejects(rotate(reader), /READ_ONLY/);
  await assert.rejects(rpc({ op: "stats", key: owner.key, pass: reader.pass! }), /AUTH/);
  await assert.rejects(
    rpc({ op: "read", key: owner.key, pass: owner.writer!.grant, from: 0 }),
    /REVOKED/,
  );
  const q = (await publish(owner, "From the real writer")).pending!;
  assert(q.op === "publish");
  await assert.rejects(rpc({ ...q, event: { ...q.event, cipher: random(200) } }), /AUTH/);
  await assert.rejects(rpc({ ...q, event: { ...q.event, stop: true } }), /AUTH/);
  await assert.rejects(rpc({ ...q, event: { ...q.event, sig: random(64) } }), /AUTH/);
  const changed = { ...q, key: (await create("another")).key };
  await assert.rejects(rpc(changed), /AUTH/);
});
test("signed invite starts at the latest post or exclusively in the future", async (t) => {
  const { store, owner, reader, rpc, flush, link } = await setup();
  t.after(() => store.close());
  const o1 = await flush(await publish(owner, "First"));
  const o2 = await flush(await publish(o1, "Latest"));
  const updated = await flush(await follow(await invite(o2)));
  const future = await flush(await follow(await invite(o2, false)));
  assert.deepEqual((await refresh(future, rpc)).next.posts, []);
  assert.deepEqual(
    (await refresh(updated, rpc)).next.posts.map((x) => x.body),
    ["Latest"],
  );
  assert.deepEqual(
    (await refresh(reader, rpc)).next.posts.map((x) => x.body),
    ["First", "Latest"],
  );
  const i = await inspect(link);
  i.name = "New name";
  await assert.rejects(inspect("channels:1:" + b64(utf(JSON.stringify(i)))), /AUTH/);
});
test("outbox retries lost create/join/post/leave replies without duplicates", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const retry = async (c: Channel) => {
    const wire = JSON.stringify(c);
    await assert.rejects(
      deliver(c, async (q) => {
        await store.dispatch(q);
        throw new Error("dropped");
      }),
      /dropped/,
    );
    assert.equal(JSON.stringify(c), wire);
    return (await deliver(JSON.parse(wire), (q) => store.dispatch(q)))!;
  };
  const w = await retry(await create("Broadcast"));
  const pending = await follow(await invite(w));
  const r = await retry(pending);
  const outbox = await publish(w, "Just once");
  await assert.rejects(publish(outbox, "Again"), /PENDING/);
  const next = await retry(outbox);
  const rpc: RPC = (q) => store.dispatch(q);
  assert.equal(await count(next, rpc), 1);
  assert.equal((await refresh(r, rpc)).next.posts.length, 1);
  assert.equal(await retry(leave(r)), null);
  await assert.rejects(rpc(pending.pending!), /REVOKED/);
  await assert.rejects(refresh(r, rpc), /REVOKED/);
  assert.equal(await count(next, rpc), 0);
});
test("page order, rollback, duplicate, tamper and gap defenses", async (t) => {
  const { store, owner, reader, rpc, flush } = await setup();
  t.after(() => store.close());
  let c = owner;
  for (let i = 0; i < PAGE + 1; i++) c = await flush(await publish(c, "post " + i));
  const page = (await rpc({ op: "read", key: c.key, from: 0, pass: reader.pass! })) as Page;
  for (const events of [
    page.events.slice(1),
    page.events.toReversed(),
    [page.events[0], ...page.events.slice(0, -1)],
    page.events.map((e, i) => (i === 1 ? { ...e, cipher: random(333) } : e)),
  ]) {
    await assert.rejects(refresh(reader, async () => ({ ...page, events })));
  }
  assert.equal(reader.head, 0);
  const first = await refresh(reader, rpc);
  assert(first.more);
  await assert.rejects(
    refresh(first.next, async () => ({ head: 0, events: [] })),
    /CONFLICT/,
  );
  const second = await refresh(first.next, rpc);
  assert(!second.more);
  assert.deepEqual(second.next.posts, c.posts);
});
test("rotation blocks old invitations and close is authenticated and final", async (t) => {
  const { store, reader, owner, link, rpc, flush } = await setup();
  t.after(() => store.close());
  const w = await flush(await rotate(owner));
  await assert.rejects(flush(await follow(link)), /INVITE/);
  const newLink = await invite(w);
  await flush(await follow(newLink));
  const end = await flush(await publish(w, "End", true));
  assert((await refresh(reader, rpc)).next.closed);
  await assert.rejects(flush(await follow(newLink)), /CLOSED/);
  await assert.rejects(publish(end, "Never"), /CLOSED/);
  await assert.rejects(flush(await publish(w, "Stale writer")), /CLOSED/);
});
test("expiry sweep releases only inactive slots", async (t) => {
  let time = Date.now();
  const { store, rpc, reader, owner, link, flush } = await setup(() => time);
  t.after(() => store.close());
  const inactive = await flush(await follow(link));
  time += 60 * DAY;
  await refresh(reader, rpc);
  time += 32 * DAY;
  assert.equal(store.sweep(), 1);
  assert.equal(await count(owner, rpc), 1);
  await assert.rejects(refresh(inactive, rpc), /REVOKED/);
  await refresh(reader, rpc);
});
test("at rest protection, wrong passphrase, stale writer, independent linked reader", async (t) => {
  const { store, rpc, owner, reader, flush } = await setup();
  t.after(() => store.close());
  const { pin, issuer } = await gateway(await makeKeys(), (q) => store.dispatch(q));
  const connection = { pin, issuer, relay: "https://example.com/ohttp" };
  let row: Awaited<ReturnType<StoragePort["read"]>>;
  const port: StoragePort = {
    read: async () => row,
    replace: async (prev, next) => {
      if (prev !== row?.revision) throw new Error("STALE");
      row = next;
    },
  };
  const phrase = random();
  const v = await Vault.init(port, phrase, connection);
  const second = await Vault.unlock(port, phrase);
  await assert.rejects(Vault.unlock(port, random()), /LOCKED/);
  await v.vault.save({ channels: [owner, reader], connection });
  await assert.rejects(second.vault.save(second.state), /STALE/);
  assert(!JSON.stringify(row).includes(owner.writer!.secret));
  const fresh = await Vault.unlock(port, phrase);
  assert.equal(fresh.state.channels[0].writer!.secret, owner.writer!.secret);
  const nextPhrase = random();
  await assert.rejects(fresh.vault.changePassphrase(random(), nextPhrase), /LOCKED/);
  await fresh.vault.changePassphrase(phrase, nextPhrase);
  await assert.rejects(Vault.unlock(port, phrase), /LOCKED/);
  await assert.rejects(v.vault.save(fresh.state), /STALE/);
  const rewrapped = await Vault.unlock(port, nextPhrase);
  assert.deepEqual(rewrapped.state, fresh.state);
  await assert.rejects(shareDevice(owner, connection));
  const { code, packet } = await shareDevice(reader, connection);
  await assert.rejects(linkDevice(random(18), packet, connection), /LOCKED/);
  const linked = await linkDevice(code, packet, connection);
  const latest = await flush(await publish(owner, "Linked"));
  const received = (await refresh(linked, rpc)).next;
  assert.deepEqual(received.posts, latest.posts);
  const copy = await shareDevice(
    { ...received, posts: [{ ...received.posts[0], body: "Unverified text" }] },
    connection,
  );
  assert.deepEqual((await linkDevice(copy.code, copy.packet, connection)).posts, latest.posts);
  await assert.rejects(
    linkDevice(copy.code, copy.packet, { ...connection, issuer: random(224) }),
    /LOCKED/,
  );
  const record = received.latestReceived!;
  const changed = await shareDevice(
    { ...received, latestReceived: { ...record, event: { ...record.event, sig: random(64) } } },
    connection,
  );
  await assert.rejects(linkDevice(changed.code, changed.packet, connection), /AUTH/);
  assert.equal(await count(latest, rpc), 1);
  await flush(leave(linked));
  await assert.rejects(refresh(reader, rpc), /REVOKED/);
});
test("malformed inputs and key reuse guards", async (t) => {
  const { store, rpc, owner, reader, link } = await setup();
  t.after(() => store.close());
  for (const cmd of [
    null,
    [],
    {},
    { op: "read", key: owner.key, pass: reader.pass, from: -1 },
    { op: "leave", key: owner.key, pass: reader.pass, extra: true },
    { op: "join", key: owner.key, grant: owner.writer!.grant, pass: random(), from: 0, at: 0 },
  ]) {
    await assert.rejects(rpc(cmd as Command));
  }
  await assert.rejects(create("a\u202eb"), /NAME/);
  await assert.rejects(publish(owner, "😀".repeat(1025)), /BODY/);
  await assert.rejects(inspect(link + "="));
  await assert.rejects(inspect("https://example.com/" + link));
  assert.equal(await count(owner, rpc), 1);
});

test("online snapshot includes WAL, detects inconsistent ledger and never overwrites", async () => {
  const { snapshot, check } = await import("../src/maintenance.ts");
  const { mkdirSync, mkdtempSync, rmSync } = await import("node:fs");
  mkdirSync("build", { recursive: true });
  const dir = mkdtempSync("build/snapshot-");
  const db = new Store(dir + "/db.sqlite");
  const rpc: RPC = (q) => db.dispatch(q);
  try {
    const owner = (await deliver(await create("Check snapshot"), rpc))!;
    await deliver(await follow(await invite(owner)), rpc);
    await deliver(await publish(owner, "One signed event"), rpc);
    const backup = dir + "/snapshot";
    await snapshot(dir + "/db.sqlite", backup);
    await assert.rejects(snapshot(dir + "/db.sqlite", backup), /DESTINATION_EXISTS/);
    const restored = new Store(backup + "/db.sqlite");
    try {
      assert.equal(restored.db.prepare("SELECT COUNT(*) AS n FROM post").get()!.n, 1);
      restored.db.exec("UPDATE channel SET members=0");
      await assert.rejects(check(backup + "/db.sqlite"), /COUNTER/);
      restored.db.exec("UPDATE channel SET members=1;DELETE FROM post");
      await assert.rejects(check(backup + "/db.sqlite"), /HEAD/);
    } finally {
      restored.close();
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true });
  }
});

test("expired envelopes are removed, older invitations fail and remaining history verifies", async (t) => {
  let now = Date.now();
  const { store, owner, flush, reader, rpc, link } = await setup(() => now);
  t.after(() => store.close());
  const w = await flush(await publish(owner, "First"));
  const upToDate = (await refresh(reader, rpc)).next;
  now += 60 * DAY;
  await refresh(upToDate, rpc); // renew the shared lease
  const w2 = await flush(await publish(w, "Second"));
  now += 32 * DAY;
  store.sweep();
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM post").get()!.n, 1);
  await assert.rejects(refresh(reader, rpc), /EXPIRED/);
  const q = await follow(link);
  assert(q.pending?.op === "join");
  await assert.rejects(rpc({ ...q.pending, at: now }), /EXPIRED/);
  assert.deepEqual((await refresh(upToDate, rpc)).next.posts, w2.posts);
  const fresh = await follow(await invite(w2));
  assert(fresh.pending?.op === "join");
  await rpc({ ...fresh.pending, at: now });
  const last = await refresh({ ...fresh, pending: undefined }, rpc);
  assert.equal(last.next.posts[0].body, "Second");
});
