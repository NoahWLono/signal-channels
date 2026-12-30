// SPDX-License-Identifier: AGPL-3.0-only
// Offline only. Never open the source through SQLite, write to a live directory
// or replace an existing destination. The operator authenticates the digest
// independently and must reconcile current state before any promotion.
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  createReadStream,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { check } from "../src/maintenance.ts";
import { Store } from "../src/store.ts";
import { ensure } from "../src/wire.ts";

process.umask(0o077);

function regular(path: string) {
  const info = lstatSync(path);
  ensure(info.isFile() && info.nlink === 1);
  return info.size;
}

function closedSnapshot(folder: string) {
  ensure(lstatSync(folder).isDirectory());
  const file = join(folder, "db.sqlite");
  ensure(regular(file) > 0);
  // The read-only admin check may have left an empty WAL and a shared
  // memory file. A copy of a live WAL would require SQLite's backup API.
  for (const name of readdirSync(folder)) {
    if (name === "db.sqlite") continue;
    const bytes = regular(join(folder, name));
    ensure(name === "db.sqlite-shm" || (name === "db.sqlite-wal" && bytes === 0));
  }
  return file;
}

async function matches(file: string, approved: string) {
  const digest = createHash("sha256");
  for await (const bytes of createReadStream(file)) digest.update(bytes);
  ensure(digest.digest("hex") === approved);
}

function durable(file: string) {
  const fd = openSync(file, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

async function prepare(source: string, receipt: string, destination: string) {
  const file = closedSnapshot(resolve(source));
  ensure(regular(receipt) <= 66);
  const record = readFileSync(receipt, "utf8");
  ensure(/^[a-f0-9]{64}(\r?\n)?$/.test(record));
  const parent = realpathSync(dirname(resolve(destination)));
  const target = join(parent, basename(resolve(destination)));
  const rel = relative(realpathSync(source), target);
  ensure(rel === ".." || rel.startsWith(".." + sep));
  ensure(!lstatSync(target, { throwIfNoEntry: false }));
  const work = mkdtempSync(join(parent, ".prepare-"));
  try {
    const copy = join(work, "source.sqlite");
    const output = join(work, "candidate.sqlite");
    copyFileSync(file, copy, constants.COPYFILE_EXCL);
    chmodSync(copy, 0o600);
    await matches(copy, record.trim());
    // Check all signatures, attachment digests, constraints and counters
    // before dropping any data, even an already expired attachment.
    await check(copy);
    const cutoff = Date.now();
    const ledger = new Store(copy, () => cutoff, "audit");
    try {
      do {
        ledger.sweep();
      } while (ledger.sweepSoon);
      for (const sql of [
        "SELECT 1 FROM attachment WHERE untilTime <= ? LIMIT 1",
        "SELECT 1 FROM post WHERE expires <= ? LIMIT 1",
        "SELECT 1 FROM spent WHERE untilTime <= ? LIMIT 1",
        "SELECT 1 FROM follower WHERE expires <= ? LIMIT 1",
      ])
        ensure(!ledger.db.prepare(sql).get(cutoff));
      // Write live records into a new database, without the old free list.
      ledger.db.prepare("VACUUM INTO ?").run(output);
    } finally {
      ledger.close();
    }
    chmodSync(output, 0o600);
    await check(output);
    ensure(Date.now() >= cutoff);
    const wal = lstatSync(output + "-wal", { throwIfNoEntry: false });
    ensure(!wal || wal.size === 0);
    durable(output);
    // Publish just one complete file. Hard linking fails if a file already
    // exists, including when two operators race for the same destination.
    mkdirSync(target, { mode: 0o700 });
    linkSync(output, join(target, "db.sqlite"));
    durable(target);
    durable(parent);
    return new Date(cutoff).toISOString();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.length !== 3 || !args.every(Boolean) || process.platform === "win32") {
  console.error(
    "Use a local POSIX filesystem. Usage   node prepare-restore.mjs SNAPSHOT APPROVED_SHA256_FILE NEW_DIRECTORY",
  );
  process.exitCode = 2;
} else {
  try {
    const cutoff = await prepare(args[0], args[1], args[2]);
    console.log(JSON.stringify({ checked: true, sweptThroughUtc: cutoff, promoted: false }));
  } catch {
    console.error(
      "Restore preparation failed. Do not promote any output. Check the offline snapshot, approved SHA-256, available space, permissions and destination.",
    );
    process.exitCode = 1;
  }
}
