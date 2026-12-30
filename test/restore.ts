// SPDX-License-Identifier: AGPL-3.0-only
// Packaged offline restore. No real records, remote calls, credentials or service.
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import init from "../engine/pkg/sender.js";
import { Store, DAY } from "../src/store.ts";
import {
  create,
  deliver,
  follow,
  invite,
  publish,
  refresh,
  setTimer,
  type Channel,
} from "../src/client.ts";
import { CAP, type RPC } from "../src/wire.ts";

process.umask(0o077);
const command = "build/recovery/prepare-restore.mjs";
const admin = "build/service/admin.mjs";
const full = process.argv[2] === "--full";
assert.equal(process.argv.length, full ? 3 : 2);
assert(existsSync(command) && existsSync(admin), "Run npm run bundle first");
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });

const n = full ? CAP : 8192;
const cohort = 4096;
const root = mkdtempSync("build/restore test-");
const path = (name: string) => join(root, name);
const db = (directory: string) => join(directory, "db.sqlite");
const live = path("ledger"),
  first = path("earlier"),
  saved = path("snapshot"),
  candidate = path("prepared"),
  approved = path("approved.sha256");
const begin = performance.now();
const seconds = (start: number) => +((performance.now() - start) / 1000).toFixed(3);
const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const observe = (directory: string) =>
  readdirSync(directory)
    .sort()
    .map((name) => {
      const stat = statSync(join(directory, name), { bigint: true });
      return [name, stat.ino, stat.size, stat.mtimeNs];
    });
async function scan(file: string, marker: Buffer) {
  const sha = createHash("sha256");
  let found = false,
    prior: Buffer = Buffer.alloc(0);
  for await (const chunk of createReadStream(file)) {
    sha.update(chunk);
    const block = Buffer.concat([prior, chunk]);
    if (block.includes(marker)) found = true;
    prior = block.subarray(-marker.length);
  }
  return { digest: sha.digest("hex"), found };
}
const rejected: string[] = [];
function refuse(caseName: string, backup: string, receipt: string, target = path("rejected")) {
  const absent = !existsSync(target);
  const result = spawnSync(process.execPath, [command, backup, receipt, target], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1, caseName);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Restore preparation failed/);
  assert(!result.stderr.includes(root) && !result.stderr.includes(receipt));
  if (absent) assert(!existsSync(target));
  assert(!readdirSync(root).some((s) => s.startsWith(".prepare-")));
  rejected.push(caseName);
}
function snapshot(folder: string) {
  const out = execFileSync(process.execPath, [admin, "snapshot", live, folder], {
    encoding: "utf8",
  });
  assert.match(out, /^PASS/);
}

try {
  mkdirSync(live);
  const ledger = new Store(db(live));
  const rpc: RPC = (q) => ledger.dispatch(q);
  const send = async (c: Channel) => (await deliver(c, rpc))!;
  let author: Channel, reader: Channel, marker: Buffer, deadline: number, anchor: string;
  try {
    author = await send(await create("Offline recovery exercise"));
    author = await send(await publish(author, "Old position"));
    anchor = author.tip;
    reader = await send(await follow(await invite(author, false)));
    assert.equal(reader.head, 1);
    snapshot(first);
    const earlier = path("earlier.sha256");
    writeFileSync(earlier, hash(db(first)) + "\n");

    // Check selection, collisions and a bad ledger independently of the large run.
    const before = observe(first);
    const bogus = path("wrong.sha256");
    writeFileSync(bogus, "not a checksum");
    refuse("malformed approval", first, bogus);
    writeFileSync(bogus, "0".repeat(64));
    refuse("different digest", first, bogus);
    refuse("nested output", first, earlier, join(first, "inside"));
    symlinkSync("earlier", path("link"));
    refuse("source link", path("link"), earlier);
    const dirty = path("unexpected");
    mkdirSync(dirty);
    copyFileSync(db(first), db(dirty));
    writeFileSync(db(dirty) + "-wal", "pending");
    refuse("uncommitted sidecar", dirty, earlier);
    rmSync(db(dirty) + "-wal");
    writeFileSync(join(dirty, "gateway.json"), "{}");
    refuse("gateway material", dirty, earlier);
    rmSync(join(dirty, "gateway.json"));
    const unhealthy = new DatabaseSync(db(dirty));
    unhealthy.exec("UPDATE channel SET members=0");
    unhealthy.close();
    writeFileSync(bogus, hash(db(dirty)));
    refuse("incorrect count with matching digest", dirty, bogus);
    // A normal sweep could discard this position. Authentication must
    // still fail before restoring or changing any retained record.
    const damaged = new DatabaseSync(db(dirty));
    damaged.exec("UPDATE channel SET members=1");
    damaged
      .prepare("UPDATE post SET envelope=json_set(envelope,'$.sig',?),expires=0")
      .run("A".repeat(86));
    damaged.close();
    writeFileSync(bogus, hash(db(dirty)));
    refuse("bad signature on overdue history", dirty, bogus);
    const race = path("one only");
    const pair = await Promise.allSettled(
      [0, 1].map(() => promisify(execFile)(process.execPath, [command, first, earlier, race])),
    );
    assert.equal(pair.filter((r) => r.status === "fulfilled").length, 1);
    const old = hash(db(race));
    refuse("existing destination", first, earlier, race);
    assert.equal(hash(db(race)), old);
    assert.deepEqual(observe(first), before);

    const id = Number(ledger.db.prepare("SELECT id FROM channel").get()!.id);
    const starting = Date.now();
    for (let offset = 1; offset < n; offset += 5000) {
      const tickets = randomBytes(Math.min(5000, n - offset) * 32);
      ledger.transaction(() => {
        for (let pos = 0; pos < tickets.length; pos += 32) {
          const expired = offset + pos / 32 <= cohort;
          ledger.admit(id, tickets.subarray(pos, pos + 32), starting - (expired ? 100 * DAY : 0));
        }
      });
      if ((offset - 1) % 1000000 === 0) console.error("Preparing roster", offset - 1, "of", n);
    }
    assert.equal(ledger.db.prepare("SELECT members FROM channel").get()!.members, n);
    // Simulate the ordinary retention horizon and a pair of departure records.
    ledger.db.prepare("UPDATE post SET expires=? WHERE n=0").run(starting - 1);
    ledger.db
      .prepare("INSERT INTO spent VALUES(?,?,?),(?,?,?)")
      .run(id, randomBytes(32), starting - 1, id, randomBytes(32), starting + DAY);
    author = await send(await publish(setTimer(author, 259200), "Three days"));
    author = await send(await publish(setTimer(author, 60), "Remove this post"));
    deadline = author.posts.at(-1)!.until!;
    author = await send(await publish(setTimer(author, 0), "Timer off"));
    marker = Buffer.from(
      String(ledger.db.prepare("SELECT data FROM attachment WHERE n=2").get()!.data).slice(0, 64),
    );
    assert.equal(marker.length, 64);
    assert.equal(ledger.db.prepare("SELECT COUNT(*) AS n FROM attachment").get()!.n, 2);
    assert(Date.now() < deadline);
    console.error("Saving signed history with both encrypted bodies");
    snapshot(saved);
  } finally {
    ledger.close();
  }
  const files = observe(saved);
  const sealed = await scan(db(saved), marker);
  assert(sealed.found);
  writeFileSync(approved, sealed.digest + "\n");
  refuse("earlier valid snapshot with current approval", first, approved);
  if (Date.now() <= deadline) await delay(deadline - Date.now() + 100);
  console.error("Preparing a new offline candidate");
  const start = performance.now();
  const result = JSON.parse(
    execFileSync(process.execPath, [command, saved, approved, candidate], { encoding: "utf8" }),
  );
  const duration = seconds(start);
  assert(
    result.checked && result.promoted === false && Date.parse(result.sweptThroughUtc) >= deadline,
  );
  assert.deepEqual(observe(saved), files);
  assert.deepEqual(await scan(db(saved), marker), sealed);
  assert.deepEqual(readdirSync(candidate), ["db.sqlite"]);
  assert.equal(statSync(candidate).mode & 0o777, 0o700);
  assert.equal(statSync(db(candidate)).mode & 0o777, 0o600);
  assert(!(await scan(db(candidate), marker)).found);
  assert(!readdirSync(root).some((s) => s.startsWith(".prepare-")));
  const restored = new Store(db(candidate), Date.now, "audit");
  try {
    const sql = (s: string) => restored.db.prepare(s).get()!;
    const state = sql("SELECT * FROM channel");
    assert.equal(state.members, n - cohort);
    assert.equal(state.first, 1);
    assert.equal(state.anchor, anchor);
    assert.equal(state.head, author.head);
    assert.equal(state.tip, author.tip);
    assert.equal(sql("SELECT COUNT(*) AS n FROM spent").n, 1);
    assert.equal(sql("SELECT COUNT(*) AS n FROM post").n, 3);
    assert.equal(sql("SELECT COUNT(*) AS n FROM attachment").n, 1);
    assert.equal(sql("SELECT n FROM attachment").n, 1);
    assert.equal(sql("PRAGMA freelist_count").freelist_count, 0);
    const { next, more } = await refresh(reader, (q) => restored.dispatch(q));
    assert(!more && next.tip === author.tip);
    assert.deepEqual(
      next.posts.map((p) => [p.n, p.body]),
      [
        [1, "Three days"],
        [3, "Timer off"],
      ],
    );
  } finally {
    restored.close();
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        packagedSHA256: hash(command),
        sourceSHA256: hash("ops/prepare-restore.ts"),
        initialSlots: n,
        eligibleAfterSweep: n - cohort,
        expiredLeases: cohort,
        spentRows: [2, 1],
        encryptedBodies: [2, 1],
        retainedHeaders: 3,
        prunedOldHeaders: 1,
        visibleAfterRecovery: [1, 3],
        elapsedTimerSeconds: 60,
        longerTimerSeconds: 259200,
        unchangedSource: true,
        checkedFirstAnchor: true,
        matchedAuthorTip: true,
        ciphertextMarkerInOriginal: true,
        ciphertextMarkerInCandidate: false,
        candidateFileMode: "0600",
        candidateDirectoryMode: "0700",
        remainingFreePages: 0,
        competingPreparations: 2,
        successfulPreparations: 1,
        rejected,
        prepareSeconds: duration,
        totalSeconds: seconds(begin),
        promoted: false,
        scope:
          "Closed operator snapshot of a local synthetic ledger. Real one-minute expiry. Old history, spent entries and lease cohorts use simulated ages. The expected digest was provided locally. Matching a digest cannot prove freshness, detect later changes elsewhere or guarantee data erasure.",
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
