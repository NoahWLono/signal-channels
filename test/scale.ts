// Offline real SQLite cardinality exercise. No traffic to a live service.
import { Store, commitment } from "../src/store.ts";
import {
  CAP,
  curve,
  algo,
  random,
  b64,
  utf,
  signed,
  GENESIS,
  type Create,
  type Publish,
} from "../src/wire.ts";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, statSync, rmSync } from "node:fs";
import { strict as assert } from "node:assert";
import { performance } from "node:perf_hooks";
mkdirSync("build", { recursive: true });
const folder = mkdtempSync("build/capacity-");
const path = folder + "/channels.sqlite";
const pair = await crypto.subtle.generateKey(curve, true, ["sign", "verify"]);
const key = b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
const sign = async (s: string) =>
  b64(new Uint8Array(await crypto.subtle.sign(algo, pair.privateKey, utf(s))));
const grant = random(),
  admin = random(),
  candidates = Array.from({ length: 8 }, () => random());
const create: Create = {
  op: "create",
  key,
  grant: commitment(grant),
  admin: commitment(admin),
  sig: "",
};
create.sig = await sign(signed(create));
let store = new Store(path);
await store.dispatch(create);
const join = (ticket: string) =>
  store.dispatch({ op: "join", key, pass: ticket, grant, from: 0, at: Date.now() });
const stats = () => store.dispatch({ op: "stats", key, pass: admin });
const id = Number(store.db.prepare("SELECT id FROM channel").get()!.id);
const start = performance.now();
const now = Date.now();
const batch = 5000;
for (let offset = 0; offset < CAP - 1; offset += batch) {
  const bytes = randomBytes(32 * Math.min(batch, CAP - 1 - offset));
  store.transaction(() => {
    for (let j = 0; j < bytes.length; j += 32) store.admit(id, bytes.subarray(j, j + 32), now);
  });
  if (offset % 500000 === 0) console.error(offset, "filled");
}
const fence = new SharedArrayBuffer(4);
const racers = candidates.map(
  (pass) =>
    new Worker(new URL("./race-worker.ts", import.meta.url), {
      workerData: { path, grant, key, pass, fence },
    }),
);
await Promise.all(
  racers.map(async (worker) => assert.equal((await once(worker, "message"))[0], "ready")),
);
const outcomes = Promise.all(racers.map(async (worker) => (await once(worker, "message"))[0]));
const exits = Promise.all(
  racers.map(async (worker) => assert.equal((await once(worker, "exit"))[0], 0)),
);
const latch = new Int32Array(fence);
Atomics.store(latch, 0, 1);
Atomics.notify(latch, 0);
const places = await outcomes;
await exits;
assert.equal(places.filter((x) => x === "admitted").length, 1);
assert.equal(places.filter((x) => x === "FULL").length, 7);
const pass = candidates[places.indexOf("admitted")];
const filled = performance.now();
await join(pass);
assert.deepEqual(await stats(), { count: CAP, head: 0 });
await assert.rejects(join(random()), /FULL/);
assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM follower").get()!.n, CAP);
assert.throws(
  () =>
    store.db
      .prepare("INSERT INTO follower(channel,ticket,expires) VALUES(?,?,?)")
      .run(id, randomBytes(32), now),
  /CHECK/,
);
const put: Publish = {
  op: "publish",
  key,
  event: { n: 0, prev: GENESIS, cipher: random(1200), sig: "", stop: false },
};
put.event.sig = await sign(signed(put));
const before = performance.now();
await store.dispatch(put);
const publishMs = performance.now() - before;
store.close();
store = new Store(path);
assert.deepEqual(await stats(), { count: CAP, head: 1 });
const read = () => store.dispatch({ op: "read", key, pass, from: 0 });
assert.deepEqual(await read(), { head: 1, events: [put.event] });
const t = performance.now();
for (let i = 0; i < 10000; i++) await read();
const readMs = performance.now() - t;
await store.dispatch({ op: "leave", key, pass });
await join(random());
assert.deepEqual(await stats(), { count: CAP, head: 1 });
assert.equal(store.db.prepare("PRAGMA quick_check").get()!.quick_check, "ok");
store.close();
console.log(
  JSON.stringify(
    {
      test: "SQLite capacity, one channel",
      node: process.version,
      platform: process.platform,
      slots: CAP,
      batch,
      competingFinalJoins: 8,
      winners: 1,
      deniedFull: 7,
      schema: 3,
      bulkAdmissionSeconds: +((filled - start) / 1000).toFixed(2),
      sqliteBytes: statSync(path).size,
      duplicateIdempotent: true,
      overflow: "FULL",
      databaseConstraint: "PASS",
      restart: "PASS",
      leaveAndRefill: "PASS",
      quickCheck: "ok",
      signedOpaqueEnvelopePublishMs: +publishMs.toFixed(2),
      hotSingleCredentialReads: 10000,
      hotReadMs: +readMs.toFixed(2),
      scope:
        "Batched random 32-byte commitments via Store.admit, eight worker threads use separate SQLite connections for the final slot. Local, no network or OHTTP. Synthetic envelope. Not simultaneous users.",
    },
    null,
    2,
  ),
);
rmSync(folder, { recursive: true });
