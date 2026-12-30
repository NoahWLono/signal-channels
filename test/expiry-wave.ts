// SPDX-License-Identifier: AGPL-3.0-only
// Cross the attachment cleanup bound with real signed posts. Virtual wall time,
// normal client cryptography and the ordinary on-disk ledger implementation.
import { strict as assert } from "node:assert";
import { mock } from "node:test";
import { readFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import init from "../engine/pkg/sender.js";
import { Store } from "../src/store.ts";
import {
  create,
  follow,
  invite,
  publish,
  deliver,
  refresh,
  setTimer,
  type Channel,
} from "../src/client.ts";
import { check } from "../src/maintenance.ts";
import type { RPC } from "../src/wire.ts";

process.umask(0o077);
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
mkdirSync("build", { recursive: true });
const root = mkdtempSync("build/expiry-wave-");
const file = root + "/db.sqlite";
const n = 1001;
mock.timers.enable({ apis: ["Date"], now: Date.now() });
let ledger = new Store(file, () => Date.now());
const rpc: RPC = (q) => ledger.dispatch(q);
const send = async (c: Channel) => (await deliver(c, rpc))!;
const bodies = () => Number(ledger.db.prepare("select count(*) AS n FROM attachment").get()!.n);
try {
  const start = await send(await create("Expiry wave"));
  let r = await send(await follow(await invite(start)));
  let w = setTimer(start, 60);
  for (let i = 0; i < n; i++) w = await send(await publish(w, "Timed announcement " + i));
  const live = "Still readable";
  w = await send(await publish(setTimer(w, 86400), live));
  assert.equal(bodies(), n + 1);
  mock.timers.tick(60000);
  // Only a single sweep can run per transaction. An expired body must
  // never be returned, even when its row is still waiting for the sweep.
  const waiting = await rpc({ op: "read", key: r.key, pass: r.pass!, from: r.head });
  assert("events" in waiting && waiting.events.length > 0);
  assert(waiting.events.every((e) => e.expiry?.data === null));
  const swept: number[] = [];
  const accelerated: boolean[] = [];
  for (let step = 0; step < 3; step++) {
    const old = bodies();
    assert.equal(ledger.sweep(), 0);
    swept.push(old - bodies());
    accelerated.push(ledger.sweepSoon);
    if (step === 0) {
      ledger.close();
      ledger = new Store(file, () => Date.now());
    }
  }
  assert.deepEqual(swept, [500, 500, 1]);
  assert.deepEqual(accelerated, [true, true, false]);
  assert.equal(bodies(), 1);
  let pages = 0;
  for (;;) {
    const { next, more } = await refresh(r, rpc);
    r = next;
    pages++;
    if (!more) break;
    assert(pages < 100);
  }
  assert.equal(r.head, n + 1);
  assert.equal(r.tip, w.tip);
  assert.deepEqual(
    r.posts.map((p) => p.body),
    [live],
  );
  await check(file);
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        simultaneousDeadlines: n,
        totalPosts: w.head,
        expiredHiddenBeforeSweep: true,
        cleanupBatches: swept,
        fastSweepRequested: accelerated,
        restartAfterBatch: 1,
        remainingAttachments: bodies(),
        verifiedHistoryPages: pages,
        visiblePosts: r.posts.length,
        tipMatches: true,
        finalDatabaseCheck: "PASS",
        scope:
          "Synthetic ledger using real signed timed posts, virtual clock, bounded cleanup called directly and a reader starting at the beginning. No elapsed-minute, network, device or throughput claim.",
      },
      null,
      2,
    ),
  );
} finally {
  ledger.close();
  mock.timers.reset();
  rmSync(root, { recursive: true, force: true });
}
