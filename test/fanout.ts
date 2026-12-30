// Large, offline delivery walk. One head, 5M real indexed tickets.
// Synthetic ticket generation is deterministic for a second scan. Never use
// these credentials in a deployment. Nothing leaves this machine.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { backup, DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { Store } from "../src/store.ts";
import { verifier, reader as proofClient } from "../src/access.ts";
import { CAP, random, type RPC } from "../src/wire.ts";
import {
  create,
  follow,
  deliver,
  invite,
  publish,
  refresh,
  count,
  setTimer,
} from "../src/client.ts";
import init from "../engine/pkg/sender.js";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
mkdirSync("build", { recursive: true });
const folder = mkdtempSync("build/fanout-"),
  path = folder + "/test.sqlite";
const timed = process.argv.includes("--timed");
assert(!(timed && process.argv.includes("--save-v1")), "Timed posts cannot be downgraded to v1");
let offset = 0;
const db = new Store(path, () => Date.now() + offset);
const rpc: RPC = (q) => db.dispatch(q);
const owner = (await deliver(await create("Capacity run"), rpc))!;
const invited = await invite(owner);
const reader = (await deliver(await follow(invited), rpc))!;
const id = Number(db.db.prepare("SELECT id FROM channel").get()!.id);
const ticket = (i: number) =>
  createHash("sha256")
    .update("public-test-" + i)
    .digest("base64url");
const group = 5000;
const t0 = performance.now();
const now = Date.now();
for (let a = 1; a < CAP; a += group) {
  db.transaction(() => {
    for (let i = a; i < Math.min(CAP, a + group); i++)
      db.admit(id, createHash("sha256").update(ticket(i)).digest(), now);
  });
  if ((a - 1) % 500000 === 0) console.error(a, "stored");
}
const t1 = performance.now();
assert.equal(await count(owner, rpc), CAP);
await assert.rejects(deliver(await follow(invited), rpc), /FULL/);
const sent = (await deliver(
  await publish(
    timed ? setTimer(owner, 3 * 86400) : owner,
    "One end-to-end encrypted post for all admitted subscriptions.",
  ),
  rpc,
))!;
const t2 = performance.now();
assert.equal(db.db.prepare("SELECT count(*) AS n FROM post").get()!.n, 1);
assert.deepEqual((await refresh(reader, rpc)).next.posts, sent.posts);
const result = await rpc({ op: "read", key: reader.key, pass: reader.pass!, from: 0 });
assert("events" in result);
const { n, prev, cipher, sig, expiry } = result.events[0];
if (timed) {
  assert(expiry?.data);
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM attachment").get()!.n, 1);
}
const auth = verifier(random(), (q) => db.dispatch(q));
const checked = proofClient(auth.issuer, auth.process);
for (const i of [1, 1000, Math.floor(CAP / 2), CAP - 1]) {
  const page = await checked({ op: "read", key: reader.key, pass: ticket(i), from: 0 });
  assert.deepEqual(page, result);
}
checked.clear();
const t3 = performance.now();
for (let i = 1; i < CAP; i++) {
  const r = await rpc({ op: "read", key: reader.key, pass: ticket(i), from: 0 });
  if (
    !("events" in r) ||
    r.head !== 1 ||
    r.events.length !== 1 ||
    r.events[0].n !== n ||
    r.events[0].prev !== prev ||
    r.events[0].cipher !== cipher ||
    r.events[0].expiry?.data !== expiry?.data ||
    r.events[0].expiry?.until !== expiry?.until ||
    r.events[0].expiry?.digest !== expiry?.digest ||
    r.events[0].sig !== sig ||
    r.events[0].stop
  )
    throw Error("fanout mismatch");
  if (i % 500000 === 0) console.error(i, "read");
}
const t4 = performance.now();
if (timed) {
  offset = 3 * 86400 * 1000;
  const expired = await rpc({ op: "read", key: reader.key, pass: reader.pass!, from: 0 });
  assert("events" in expired && expired.events[0].expiry?.data === null);
  assert.equal(db.sweep(), 0);
  assert.equal(db.db.prepare("SELECT count(*) AS n FROM attachment").get()!.n, 0);
  assert.equal(await count(sent, rpc), CAP);
}
if (process.argv.includes("--save-v1")) {
  // This fixture is disposable. No script downgrades a live database.
  mkdirSync("build/v1-fixture", { mode: 0o700 });
  const path = "build/v1-fixture/upgrade.sqlite";
  await backup(db.db, path);
  const copy = new DatabaseSync(path);
  try {
    copy.exec(
      "BEGIN; DROP TABLE attachment; DROP INDEX post_expiry; ALTER TABLE post DROP COLUMN expires; ALTER TABLE channel DROP COLUMN anchor; ALTER TABLE channel DROP COLUMN first; PRAGMA user_version=1; COMMIT;",
    );
  } finally {
    copy.close();
  }
}
db.close();
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      subscribers: CAP,
      postRows: 1,
      authenticatedLocalReads: CAP,
      allEnvelopesMatch: true,
      decryptingClients: 1,
      schema: 3,
      timed,
      ...(timed
        ? {
            timerDays: 3,
            encryptedAttachmentRows: 1,
            expiredAttachmentRows: 0,
            expiryCheck: "Ledger clock advanced three days after all reads",
          }
        : {}),
      anonymousAccessSpotChecks: 4,
      sqliteBytes: statSync(path).size,
      bulkFillSeconds: +((t1 - t0) / 1000).toFixed(3),
      prepareVerifyAndPublishWithCapacityChecksMs: +(t2 - t1).toFixed(2),
      readPassSeconds: +((t4 - t3) / 1000).toFixed(3),
      scope:
        "One real Sender Key post, one decryption, distinct subscription credentials walked sequentially through Store.dispatch. No network, HPKE, concurrent devices or WAN.",
    },
    null,
    2,
  ),
);
rmSync(folder, { recursive: true });
