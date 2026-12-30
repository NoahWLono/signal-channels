// SPDX-License-Identifier: AGPL-3.0-only
// Sustained, paced, loopback-only service and client exercise. The relay's
// ordinary 300/minute peer budget remains in effect throughout this run.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { strict as assert } from "node:assert";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import {
  create,
  deliver,
  invite,
  follow,
  count,
  publish,
  setTimer,
  leave,
  refresh,
  type Channel,
} from "../src/client.ts";
import { connect } from "../src/transport.ts";
import { check } from "../src/maintenance.ts";
import init from "../engine/pkg/sender.js";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
const N = Number(process.env.CHANNEL_SOAK_READERS ?? 2048);
const WIDTH = 32;
assert(Number.isSafeInteger(N) && N >= 32 && N <= 8192 && N % WIDTH === 0);
mkdirSync("build", { recursive: true });
const root = mkdtempSync("build/soak-");
const dir = root + "/ledger";
const host = "127.0.0.1";
const children = new Set<ChildProcess>();
const entered = performance.now();
async function port() {
  const server = createServer();
  server.listen(0, host);
  await once(server, "listening");
  const a = server.address();
  assert(a && typeof a === "object");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return a.port;
}
const edge = await port();
let gatewayPort = await port();
while (gatewayPort === edge) gatewayPort = await port();
const base = (p: number) => "http://" + host + ":" + p;
const start = async (mode: "gateway" | "relay") => {
  const p = mode === "gateway" ? gatewayPort : edge;
  const proc = spawn(process.execPath, ["build/service/server.mjs"], {
    env: {
      MODE: mode,
      BIND: host,
      PORT: String(p),
      CHANNEL_DATA: dir,
      REQUIRE_EXISTING_LEDGER: mode === "gateway" ? "1" : undefined,
      WORKERS: mode === "gateway" ? "2" : "1",
      RELAY_URL: base(edge) + "/ohttp",
      GATEWAY_URL: base(gatewayPort) + "/ohttp",
      CHANNEL_NATIVE_ISSUER: mode === "gateway" ? process.env.CHANNEL_TEST_NATIVE : undefined,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  children.add(proc);
  for (let i = 0; i < 600; i++) {
    assert.equal(proc.exitCode, null, "child failed");
    try {
      if ((await fetch(base(p) + "/healthz")).status === 204) return proc;
    } catch {}
    await delay(100);
  }
  throw Error("startup");
};
async function stop(proc: ChildProcess) {
  if (proc.exitCode === null && !proc.signalCode) {
    const exited = once(proc, "exit");
    proc.kill("SIGTERM");
    await exited;
  }
  children.delete(proc);
}
const report: Record<string, unknown> = {
  platform: process.platform,
  node: process.version,
  readers: N,
  workerCount: 2,
  relayProcesses: 1,
  verifier: process.env.CHANNEL_TEST_NATIVE ? "native" : "Wasm",
  overlap: WIDTH,
  scope:
    "Disposable loopback only. One Node client process, individual states and tickets, normal ingress budget, paced waves with at most 32 outstanding clients. Timings include competing work and omit pacing gaps. No field devices or WAN.",
};
const clients: Channel[] = [];
let earliest = 0;
async function stage(name: string, cost: number, action: (i: number) => Promise<void>) {
  const elapsed: number[] = [];
  for (let offset = 0; offset < N; offset += WIDTH) {
    const wait = earliest - performance.now();
    if (wait > 0) await delay(wait);
    // At most 192 planned relay calls in a steady minute. Leave margin
    // for channel management and an epoch rollover while a wave is active.
    earliest = performance.now() + 10250 * cost;
    await Promise.all(
      Array.from({ length: WIDTH }, async (_, j) => {
        const t = performance.now();
        await action(offset + j);
        elapsed.push(performance.now() - t);
      }),
    );
    if ((offset + WIDTH) % 256 === 0) console.error(name, offset + WIDTH, "complete");
  }
  elapsed.sort((a, b) => a - b);
  const q = (p: number) => +elapsed[Math.ceil(elapsed.length * p) - 1].toFixed(2);
  report[name] = {
    n: elapsed.length,
    medianMs: q(0.5),
    p95Ms: q(0.95),
    p99Ms: q(0.99),
    maxMs: q(1),
  };
}
try {
  const admin = "build/service/admin.mjs";
  execFileSync(process.execPath, [admin, "init-ledger", dir], { stdio: "ignore" });
  execFileSync(process.execPath, [admin, "keys", root + "/keys"], { stdio: "ignore" });
  copyFileSync(root + "/keys/gateway.json", dir + "/gateway.json");
  const primary = await start("gateway");
  await start("relay");
  const readPins = () => JSON.parse(readFileSync(dir + "/connection.json", "utf8"));
  const pins = readPins();
  assert.equal(pins.relay, base(edge) + "/ohttp");
  const rpc = connect(pins);
  let writer = (await deliver(await create("Soak"), rpc))!;
  const invitation = await invite(writer);
  // Every reader starts before this event. Its real, shared one-minute
  // deadline passes while readers are being admitted. No test clock here.
  writer = (await deliver(await publish(setTimer(writer, 60), "Before restart"), rpc))!;
  const deadline = writer.posts[0].until!;
  assert.equal(deadline - writer.posts[0].time, 60_000);
  await stage("follow", 1, async (i) => {
    clients[i] = (await deliver(await follow(invitation), rpc))!;
  });
  assert.equal(new Set(clients.map((c) => c.pass)).size, N);
  assert.equal(await count(writer, rpc), N);
  // Allow at least one complete cleanup interval even for a small fixture.
  const untilSweep = deadline + 20000 - Date.now();
  if (untilSweep > 0) await delay(untilSweep);
  await stop(primary);
  await check(dir + "/db.sqlite");
  const first = new DatabaseSync(dir + "/db.sqlite", { readOnly: true });
  try {
    assert.equal(first.prepare("SELECT COUNT(*) AS n FROM post").get()!.n, 1);
    assert.equal(first.prepare("SELECT COUNT(*) AS n FROM attachment").get()!.n, 0);
  } finally {
    first.close();
  }
  report.expiredBeforeRestart = {
    timerSeconds: 60,
    remainingBodyRows: 0,
    retainedSignedHeaders: 1,
    clock: "real elapsed time",
  };
  await start("gateway");
  assert.deepEqual(readPins(), pins);
  assert.equal(await count(writer, rpc), N);
  report.gatewayRestartWithFullRoster = "PASS";
  writer = (await deliver(await publish(setTimer(writer, 0), "After restart"), rpc))!;
  writer = (await deliver(await publish(setTimer(writer, 259200), "x".repeat(4096)), rpc))!;
  writer = (await deliver(await publish(setTimer(writer, 0), "Final notice", true), rpc))!;
  assert.deepEqual(
    writer.posts.map((post) => post.n),
    [1, 2, 3],
  );
  await stage("readAndVerify", 2, async (i) => {
    const privateClient = connect(pins);
    try {
      const { next, more } = await refresh(clients[i], privateClient);
      assert(!more && next.closed && next.head === 4);
      assert.equal(next.tip, writer.tip);
      assert.deepEqual(next.posts, writer.posts);
      clients[i] = next;
    } finally {
      privateClient.clear();
    }
  });
  report.verifiedDeliveries = N * writer.posts.length;
  report.verifiedExpiredHeaders = N;
  report.startupRosterAudit = true;
  await stage("leave", 1, async (i) => {
    assert.equal(await deliver(leave(clients[i]), rpc), null);
  });
  assert.equal(await count(writer, rpc), 0);
  rpc.clear();
  report.remaining = 0;
  for (const child of children) await stop(child);
  await check(dir + "/db.sqlite");
  const db = new DatabaseSync(dir + "/db.sqlite", { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM post").get()!.n, 4);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attachment").get()!.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM follower").get()!.n, 0);
  } finally {
    db.close();
  }
  report.signedPostRows = 4;
  report.encryptedAttachmentRows = 1;
  report.finalConsistency = "PASS";
  report.pacedSeconds = +((performance.now() - entered) / 1000).toFixed(1);
  console.log(JSON.stringify(report, null, 2));
} finally {
  for (const child of children) await stop(child);
  rmSync(root, { recursive: true, force: true });
}
