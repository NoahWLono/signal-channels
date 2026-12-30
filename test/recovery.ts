// SPDX-License-Identifier: AGPL-3.0-only
// Run only after fanout --save-v1 and test/upgrade.ts. The source is read-only.
// All modifications apply to a fresh, isolated snapshot in a temporary folder.
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { check, snapshot } from "../src/maintenance.ts";
import { Store } from "../src/store.ts";
import { CAP, verify, signed, hash } from "../src/wire.ts";

const source = "build/v1-fixture/upgrade.sqlite";
const head = (db: DatabaseSync) =>
  db.prepare("SELECT id,pub,head,tip,members,closed FROM channel").get()!;
function reference() {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 3);
    assert.equal(db.prepare("SELECT count(*) AS n FROM channel").get()!.n, 1);
    const record = head(db);
    assert(record.head === 1 && record.members === CAP && !record.closed);
    return record;
  } finally {
    db.close();
  }
}
const expected = reference();
const root = mkdtempSync("build/recovery-");
const destination = root + "/restore";
const file = destination + "/db.sqlite";
const started = performance.now();
try {
  await snapshot(source, destination);
  const saved = performance.now();
  assert(!existsSync(destination + "/gateway.json"));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0);
  await assert.rejects(snapshot(source, destination), /DESTINATION_EXISTS/);
  const copy = new Store(file, Date.now, "audit");
  const sweep: number[] = [];
  try {
    assert.deepEqual(head(copy.db), expected);
    const id = Number(expected.id);
    const key = String(expected.pub);
    for (const i of [1, 500001, 2500000, 4200000, CAP - 1]) {
      const pass = createHash("sha256")
        .update("public-test-" + i)
        .digest("base64url");
      const response = await copy.dispatch({ op: "read", key, pass, from: 0 });
      assert("events" in response && response.events.length === 1);
      const [event] = response.events;
      const content = signed({ op: "publish", key, event });
      await verify(key, content, event.sig);
      assert.equal(await hash(content), expected.tip);
    }
    assert.throws(
      () => copy.transaction(() => copy.admit(id, randomBytes(32), Date.now())),
      /FULL/,
    );
    // Model a cohort whose leases expire together. Leave the other readers active.
    assert.equal(
      copy.db
        .prepare(
          "UPDATE follower SET expires=? WHERE id IN (SELECT id FROM follower ORDER BY id LIMIT 4096)",
        )
        .run(Date.now() - 1).changes,
      4096,
    );
    for (const amount of [2000, 2000, 96, 0]) {
      const removed = copy.sweep();
      assert.equal(removed, amount);
      sweep.push(Number(removed));
    }
    assert.equal(head(copy.db).members, CAP - 4096);
  } finally {
    copy.close();
  }
  // Restart after releasing the slots, refill, then validate again offline.
  const restarted = new Store(file, Date.now, "audit");
  try {
    assert.equal(head(restarted.db).members, CAP - 4096);
    restarted.transaction(() => {
      for (let i = 0; i < 4096; i++)
        restarted.admit(Number(expected.id), randomBytes(32), Date.now());
    });
    assert.deepEqual(head(restarted.db), expected);
  } finally {
    restarted.close();
  }
  await check(file);
  assert.deepEqual(reference(), expected);
  console.log(
    JSON.stringify(
      {
        platform: process.platform,
        node: process.version,
        initialSubscriptions: CAP,
        postRows: 1,
        snapshotBytes: statSync(file).size,
        backupAndVerificationSeconds: +((saved - started) / 1000).toFixed(3),
        totalSeconds: +((performance.now() - started) / 1000).toFixed(3),
        originalHeadPreserved: true,
        fullIndexAndSchemaChecks: "PASS",
        startupRosterAudits: 2,
        verifiedTicketSamples: 5,
        sweepBatches: sweep,
        readmittedAfterRestart: 4096,
        activeAfterRefill: CAP,
        offlineIntegrityAfterRefill: "PASS",
        gatewayKeyIncluded: false,
        scope:
          "Synthetic upgraded five-million-member database. SQLite online backup API with no concurrent writes. Simulated lease-expiry cohort on the restored copy. No production failover or independent remote checkpoint.",
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
