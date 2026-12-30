// SPDX-License-Identifier: AGPL-3.0-only
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import init from "../engine/pkg/sender.js";
import {
  create,
  apply,
  deliver,
  follow,
  invite,
  inspect,
  publish,
  purge,
  refresh,
  setTimer,
  type Channel,
} from "../src/client.ts";
import { Vault, shareDevice, linkDevice, type StoragePort } from "../src/vault.ts";
import { DAY, Store } from "../src/store.ts";
import { MAX_TIMER, random, type RPC, type Page } from "../src/wire.ts";
import { makeKeys, gateway } from "../src/http.ts";
import { VERIFIED } from "../src/access.ts";
import { cachePages } from "../src/ledger.ts";
import { check } from "../src/maintenance.ts";

await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "timed-posts-"));
  const file = join(dir, "test.sqlite");
  // Using a controllable wall clock also exercises scheduling over long
  // absences without making a test wait weeks.
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const store = new Store(file, () => Date.now());
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const rpc: RPC = (q) => store.dispatch(q);
  const post = async (c: Channel) => (await deliver(c, rpc))!;
  const w = await post(await create("Forest updates"));
  const r = await post(await follow(await invite(w)));
  const advance = (ms: number) => t.mock.timers.tick(ms);
  const page = async (from = 0) =>
    (await rpc({ op: "read", key: w.key, pass: r.pass!, from })) as Page;
  return { store, rpc, post, w, r, page, advance, file };
}

test("timer applies only to new posts, hides exactly at the deadline and keeps signed order", async (t) => {
  const { store, rpc, post, w, r, page, advance, file } = await setup(t);
  assert.throws(() => setTimer(r, 86400), /READ_ONLY/);
  for (const seconds of [-1, 1, 59, 60.5, 61, MAX_TIMER + 60, Infinity, NaN])
    assert.throws(() => setTimer(w, seconds), /TIMER/);
  const first = await post(await publish(w, "Permanent A"));
  const owner = await post(await publish(setTimer(first, 3 * 86400), "Disappear in three days"));
  const expiredAt = Date.now() + 3 * DAY;
  const snapshot = await page();
  const received = (await refresh(r, rpc)).next;
  assert.deepEqual(received.posts, owner.posts);
  assert.equal(received.posts.at(-1)!.until, expiredAt);
  const previous = received.latestReceived!.event;
  assert(previous.expiry?.data);
  const row = store.db.prepare("SELECT envelope FROM post WHERE n=1").get()!;
  assert(!String(row.envelope).includes(previous.expiry.data));
  assert(!String(row.envelope).includes("Disappear in three days"));
  await check(file);
  const later = await post(await publish(setTimer(owner, 0), "Permanent B"));
  advance(3 * DAY - 1);
  assert((await page()).events[1].expiry?.data);
  assert.equal(purge(received).posts.length, 2);
  advance(1);
  const front = purge(received);
  assert.equal(front.latestReceived, undefined);
  assert.equal(front.posts.length, 1);
  assert.equal(purge(owner).writer?.latest, undefined);
  assert.equal((await inspect(await invite(owner))).from, 2);
  assert.equal((await page()).events[1].expiry?.data, null);
  // A relay that held an older page cannot make its attachment display.
  const stale = (await refresh(r, async () => snapshot)).next;
  assert.deepEqual(stale.posts, front.posts);
  assert.equal(stale.tip, front.tip);
  store.sweep();
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM attachment").get()?.n, 0);
  const late = (await refresh(r, rpc)).next;
  assert.deepEqual(
    late.posts.map((p) => p.body),
    ["Permanent A", "Permanent B"],
  );
  assert.equal(late.tip, later.tip);
  assert.deepEqual((await refresh(received, rpc)).next, late);
  await check(file);
});

test("detached encrypted text, timer, signature and deletion are independently validated", async (t) => {
  const { rpc, post, w, r, page, advance, file, store } = await setup(t);
  const queued = await publish(setTimer(w, 60), "🌲".repeat(1024));
  assert(queued.pending?.op === "publish");
  const q = queued.pending,
    e = q.event,
    f = e.expiry!;
  const wrong = { ...f, data: random(1040) };
  for (const invalid of [
    wrong,
    { ...f, until: f.until + 60000 },
    { ...f, digest: random() },
    { ...f, data: null },
  ]) {
    const event = { ...e, expiry: invalid };
    await assert.rejects(rpc({ ...q, event }), /AUTH|CLOCK/);
    await assert.rejects(apply(r, event), /AUTH|CLOCK/);
  }
  await post(queued);
  assert.equal((await refresh(r, rpc)).next.posts[0].body, "🌲".repeat(1024));
  store.db.prepare("UPDATE attachment SET data=?").run(wrong.data);
  await assert.rejects(check(file), /AUTH/);
  await assert.rejects(refresh(r, rpc), /AUTH/);
  store.db.prepare("UPDATE attachment SET data=?").run(f.data);
  advance(60000);
  assert.equal((await page()).events[0].expiry?.data, null);
  store.sweep();
  await post(queued);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM attachment").get()?.n, 0);
  await check(file);
});

test("an offline queued post expires into a header, later posts and closure still work", async (t) => {
  const { post, w, r, advance, rpc } = await setup(t);
  const queued = await publish(setTimer(w, 60), "Expired while offline");
  const tip = queued.tip;
  advance(60000);
  const cleaned = purge(queued);
  assert(cleaned.pending?.op === "publish");
  assert.equal(cleaned.pending.event.expiry?.data, null);
  assert.deepEqual(cleaned.posts, []);
  const committed = await post(queued);
  assert.equal(committed.tip, tip);
  assert.deepEqual(committed.posts, []);
  const next = await post(await publish(setTimer(committed, MAX_TIMER), "Still available"));
  const end = await post(await publish(setTimer(next, 60), "Timed final notice", true));
  advance(60001);
  const late = (await refresh(r, rpc)).next;
  assert.deepEqual(
    late.posts.map((p) => p.body),
    ["Still available"],
  );
  assert.equal(late.closed, true);
  assert.equal(late.tip, end.tip);
});

test("gateway cache never extends a signed deadline", async (t) => {
  const { store, post, w, advance } = await setup(t);
  await post(await publish(setTimer(w, 60), "No caching past the deadline"));
  let calls = 0;
  const read = cachePages(
    (q) => {
      calls++;
      return store.dispatch(q);
    },
    () => Date.now(),
  );
  const get = async () =>
    (await read({ op: "cleared", key: w.key, from: 0, verified: VERIFIED })) as Page;
  advance(59500);
  assert((await get()).events[0].expiry!.data);
  assert((await get()).events[0].expiry!.data);
  assert.equal(calls, 1);
  advance(500);
  assert.equal((await get()).events[0].expiry!.data, null);
  assert.equal(calls, 2);
});

test("locked vault is pruned on unlock, and linked devices cannot restore elapsed posts", async (t) => {
  const { store, post, w, r, rpc, advance } = await setup(t);
  const { pin, issuer } = await gateway(await makeKeys(), (q) => store.dispatch(q));
  const connection = { pin, issuer, relay: "https://example.org/ohttp" };
  let row: Awaited<ReturnType<StoragePort["read"]>>;
  const port: StoragePort = {
    read: async () => row,
    replace: async (previous, next) => {
      assert.equal(row?.revision, previous);
      row = next;
    },
  };
  const pass = random();
  const session = await Vault.init(port, pass, connection);
  const writer = await post(await publish(setTimer(w, 60), "Never return"));
  const reader = (await refresh(r, rpc)).next;
  await session.vault.save({ channels: [writer, reader], connection });
  const rev = (await port.read())!.revision;
  const copy = await shareDevice(reader, connection);
  advance(60000);
  const restored = await Vault.unlock(port, pass);
  assert.notEqual((await port.read())!.revision, rev);
  for (const c of restored.state.channels) {
    assert.equal(c.posts.length, 0);
    assert.equal(c.latestReceived, undefined);
    assert.equal(c.writer?.latest, undefined);
  }
  for (const transfer of [copy, await shareDevice(reader, connection)]) {
    const linked = await linkDevice(transfer.code, transfer.packet, connection);
    assert.deepEqual(linked.posts, []);
    assert.equal(linked.tip, writer.tip);
    assert.equal(linked.latestReceived, undefined);
  }
});

test("coalesced ledger replies drop an attachment that expires in transit", async (t) => {
  const { store, post, w, r, advance } = await setup(t);
  const owner = await post(
    await publish(setTimer(w, 60), "Expires during the private ledger call"),
  );
  advance(59999);
  let calls = 0;
  const read = cachePages(
    async (q) => {
      calls++;
      const original = await store.dispatch(q);
      assert("events" in original && original.events[0].expiry?.data);
      advance(1);
      return original;
    },
    () => Date.now(),
  );
  const req = { op: "cleared", key: w.key, from: 0, verified: VERIFIED } as const;
  const pages = await Promise.all([read(req), read(req)]);
  assert.equal(calls, 1);
  for (const page of pages) {
    assert("events" in page);
    assert.equal(page.events[0].expiry?.data, null);
    const after = await apply(r, page.events[0]);
    assert.equal(after.tip, owner.tip);
    assert.deepEqual(after.posts, []);
  }
});

test("idle gateway pages are evicted without another request or a publish", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  // Hold the wall clock steady to distinguish real timer-based eviction
  // from the independent timestamp comparison on the following cache hit.
  const read = cachePages(
    async () => {
      calls++;
      return { head: 0, events: [] };
    },
    () => 0,
  );
  const req = { op: "cleared", key: random(), from: 0, verified: VERIFIED } as const;
  await read(req);
  t.mock.timers.tick(1999);
  await read(req);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await read(req);
  assert.equal(calls, 2);
});
