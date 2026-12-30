// Exercise a disposable v1 fanout fixture with the current service.
import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { Store } from "../src/store.ts";
import { CAP } from "../src/wire.ts";
import { check } from "../src/maintenance.ts";
const path = "build/v1-fixture/upgrade.sqlite";
const before = new DatabaseSync(path, { readOnly: true });
assert.equal(before.prepare("PRAGMA user_version").get()!.user_version, 1);
const row = before.prepare("SELECT id,pub,members,head FROM channel").get()!;
assert.equal(row.members, CAP);
assert.equal(row.head, 1);
before.close();
const store = new Store(path);
assert.equal(store.db.prepare("PRAGMA user_version").get()!.user_version, 3);
assert.throws(
  () => store.transaction(() => store.admit(Number(row.id), randomBytes(32), Date.now())),
  /FULL/,
);
for (const i of [1, 1000, 1_000_000, 3_000_000, CAP - 1]) {
  const pass = createHash("sha256")
    .update("public-test-" + i)
    .digest("base64url");
  const page = await store.dispatch({ op: "read", key: String(row.pub), pass, from: 0 });
  assert("events" in page && page.events.length === 1 && page.head === 1);
}
store.close();
await check(path);
console.log(
  JSON.stringify(
    {
      sourceSchema: 1,
      targetSchema: 3,
      subscribers: CAP,
      readSpots: 5,
      overflow: "FULL",
      archiveVerification: "PASS",
    },
    null,
    2,
  ),
);
