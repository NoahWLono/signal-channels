// SPDX-License-Identifier: AGPL-3.0-only
// Validate failure and recovery on disposable copies only.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Store } from "../src/store.ts";
import { check, snapshot } from "../src/maintenance.ts";
import { create, deliver, follow, invite } from "../src/client.ts";
import { makeKeys, gateway } from "../src/http.ts";
import init from "../engine/pkg/sender.js";

await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
function fixture(t: TestContext) {
  mkdirSync("build", { recursive: true });
  const root = resolve(mkdtempSync("build/provision-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function cli(...args: string[]) {
  return spawnSync(
    process.execPath,
    [resolve(process.env.CHANNEL_ADMIN ?? "src/admin.ts"), ...args],
    { encoding: "utf8", timeout: 30000 },
  );
}

function rejectService(
  dir: string,
  pattern: RegExp,
  extra: Record<string, string | undefined> = {},
) {
  const arg = resolve(process.env.CHANNEL_SERVICE ?? "src/main.ts");
  const result = spawnSync(process.execPath, [arg], {
    env: {
      ...process.env,
      MODE: "local",
      CHANNEL_DATA: dir,
      BIND: "127.0.0.1",
      WORKERS: "1",
      REQUIRE_EXISTING_LEDGER: "1",
      ...extra,
    },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, pattern);
  assert.equal(result.stdout, "");
  return result.stderr;
}

test("ledger initialization is explicit, exclusive and separate from gateway secrets", (t) => {
  const root = fixture(t);
  const data = join(root, "ledger");
  const db = join(data, "db.sqlite");
  const init = cli("init-ledger", data);
  assert.equal(init.status, 0, init.stderr);
  assert(existsSync(db));
  assert(!existsSync(join(data, "gateway.json")));
  const before = readFileSync(db);
  assert.equal(cli("init-ledger", data).status, 1);
  assert.deepEqual(readFileSync(db), before);
  assert.equal(cli("check", data).status, 0);
  const db2 = new Store(db, Date.now, "audit");
  db2.close();
  const keys = join(root, "keys");
  assert.equal(cli("keys", keys).status, 0);
  assert(!existsSync(join(keys, "db.sqlite")));
  rejectService(keys, /An existing ledger is required/);
  assert(!existsSync(join(keys, "db.sqlite")));
  assert(!existsSync(join(keys, "connection.json")));
  rejectService(data, /Provision gateway.json/);
  assert(!existsSync(join(data, "gateway.json")));
  rejectService(data, /REQUIRE_EXISTING_LEDGER must be 1/, { REQUIRE_EXISTING_LEDGER: "true" });
});

test("an existing pair of service pins prevents silent key replacement or database recreation", async (t) => {
  const root = fixture(t);
  const keyFile = join(root, "gateway.json");
  const profile = join(root, "connection.json");
  const keys = await makeKeys();
  const { pin, issuer } = await gateway(keys, async () => {
    throw Error("no calls expected");
  });
  const settings = JSON.stringify({ relay: "https://relay.invalid/ohttp", pin, issuer });
  writeFileSync(profile, settings);
  const other = await makeKeys();
  for (const mismatched of [
    { ...keys, issuerSeed: other.issuerSeed },
    { ...other, issuerSeed: keys.issuerSeed },
  ]) {
    writeFileSync(keyFile, JSON.stringify(mismatched));
    const message = rejectService(root, /Existing service pins do not match/);
    assert(!message.includes(mismatched.secret) && !message.includes(mismatched.issuerSeed));
    assert.equal(readFileSync(profile, "utf8"), settings);
  }
  writeFileSync(keyFile, JSON.stringify(keys));
  rejectService(root, /An existing ledger is required/, { REQUIRE_EXISTING_LEDGER: undefined });
  const db = join(root, "db.sqlite");
  assert(!existsSync(db));
  writeFileSync(db, "");
  rejectService(root, /An existing ledger is required/);
  assert.equal(readFileSync(db).length, 0);
  assert.equal(readFileSync(profile, "utf8"), settings);
});

test("startup and offline checks enforce the schema beyond a version number", async (t) => {
  const root = fixture(t);
  const path = join(root, "data.sqlite");
  const statements = [
    "DROP TRIGGER admitted",
    "DROP TRIGGER released; CREATE TRIGGER released AFTER DELETE ON follower BEGIN SELECT 1; END",
    "DROP INDEX deadline",
    "DROP INDEX expiry; CREATE INDEX expiry ON follower(channel)",
    "PRAGMA user_version=0",
    "PRAGMA user_version=8",
  ];
  for (const sql of statements) {
    const db = new Store(path);
    db.db.exec(sql);
    db.close();
    assert.throws(() => new Store(path), /SCHEMA/);
    await assert.rejects(check(path), /SCHEMA/);
    rmSync(path);
  }
});

test("a provisioned service refuses a counter mismatch and accepts the checked snapshot", async (t) => {
  const root = fixture(t);
  const path = join(root, "db.sqlite");
  const db = new Store(path);
  const rpc = db.dispatch.bind(db);
  const channel = (await deliver(await create("Local test"), rpc))!;
  await deliver(await follow(await invite(channel)), rpc);
  db.close();
  const safe = join(root, "snapshot");
  await snapshot(path, safe);
  const broken = new DatabaseSync(path);
  broken.exec("UPDATE channel SET members=0");
  broken.close();
  await assert.rejects(check(path), /COUNTER/);
  assert.throws(() => new Store(path, Date.now, "audit"), /COUNTER/);
  writeFileSync(join(root, "gateway.json"), JSON.stringify(await makeKeys()));
  rejectService(root, /COUNTER/);
  assert(!existsSync(join(root, "connection.json")));
  const restored = new Store(join(safe, "db.sqlite"), Date.now, "audit");
  try {
    assert.equal(restored.db.prepare("SELECT members FROM channel").get()!.members, 1);
  } finally {
    restored.close();
  }
});

test("legacy admission schema migrates without changing definitions or shadowing unexpected data", (t) => {
  const root = fixture(t);
  const path = join(root, "db.sqlite");
  const db = new Store(path);
  db.db.exec(
    "BEGIN; DROP TABLE attachment; DROP INDEX post_expiry; ALTER TABLE post DROP COLUMN expires; ALTER TABLE channel DROP COLUMN anchor; ALTER TABLE channel DROP COLUMN first; PRAGMA user_version=1; COMMIT;",
  );
  db.close();
  const migrated = new Store(path, Date.now, "audit");
  assert.equal(migrated.db.prepare("PRAGMA user_version").get()!.user_version, 3);
  migrated.close();
  const separate = join(root, "other.sqlite");
  const other = new DatabaseSync(separate);
  other.exec("CREATE TABLE other (data TEXT)");
  other.close();
  assert.throws(() => new Store(separate), /SCHEMA/);
});
