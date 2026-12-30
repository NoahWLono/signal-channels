// SPDX-License-Identifier: AGPL-3.0-only
import { makeKeys } from "./http.ts";
import { Store } from "./store.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { snapshot, check } from "./maintenance.ts";
import { resolve } from "node:path";
process.umask(0o077);
const [operation, directory, output] = process.argv.slice(2);
if (
  !directory ||
  !["snapshot", "check", "keys", "init-ledger"].includes(operation) ||
  (operation === "snapshot" ? !output : !!output) ||
  process.argv.length > 5
) {
  console.error(
    "Usage   admin.mjs snapshot DATA NEW_DIRECTORY  |  admin.mjs check DIRECTORY  |  admin.mjs keys NEW_DIRECTORY  |  admin.mjs init-ledger NEW_DIRECTORY",
  );
  process.exitCode = 2;
} else if (operation === "init-ledger") {
  try {
    mkdirSync(directory, { mode: 0o700 });
    const db = resolve(directory, "db.sqlite");
    new Store(db).close();
    await check(db);
    console.log("Created and checked an empty ledger. No gateway keys were generated.");
  } catch {
    console.error("Ledger creation failed. Choose a new directory on a secure volume.");
    process.exitCode = 1;
  }
} else if (operation === "keys") {
  try {
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(resolve(directory, "gateway.json"), JSON.stringify(await makeKeys()), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    console.log(
      "Created a private key set. Provision the same file to every trusted gateway. Never share the file with clients or relays.",
    );
  } catch {
    console.error("Key generation failed. Choose a new directory on a secure volume.");
    process.exitCode = 1;
  }
} else {
  try {
    const db = resolve(directory, "db.sqlite");
    if (operation === "snapshot") await snapshot(db, output);
    else await check(db);
    console.log("PASS   SQLite, references, active counters, signatures and history chains");
  } catch {
    console.error(
      "Check failed. Do not promote this copy. No gateway keys are included in snapshots.",
    );
    process.exitCode = 1;
  }
}
