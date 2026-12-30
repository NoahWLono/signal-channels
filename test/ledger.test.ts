import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { pki, port } from "./local-pki.ts";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { random } from "../src/wire.ts";
import { VERIFIED } from "../src/access.ts";
import { remoteLedger, cachePages } from "../src/ledger.ts";
import { deliver, create, invite, follow, count, refresh, publish, leave } from "../src/client.ts";
import { connect } from "../src/transport.ts";
import init from "../engine/pkg/sender.js";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });

test("cache coalesces concurrent authorized pages, rejects unverified reads and never caches errors or membership checks", async () => {
  let calls = 0,
    now = 0;
  const key = random();
  let fail = false;
  const cache = cachePages(
    async (q) => {
      calls++;
      if (fail) throw new Error("UNAVAILABLE");
      if (q.op === "cleared") return { head: 0, events: [] };
      return { ok: true };
    },
    () => now,
  );
  const q = { op: "cleared", key, from: 0, verified: VERIFIED } as const;
  await Promise.all(Array.from({ length: 200 }, () => cache(q)));
  assert.equal(calls, 1);
  await cache(q);
  await assert.rejects(cache({ ...q, verified: Symbol() as typeof VERIFIED }), /AUTH/);
  assert.equal(calls, 1);
  await cache({ ...q, from: 1 });
  await cache({ ...q, key: random() });
  const access = { op: "issue", key, pass: random() } as const;
  await cache(access);
  await cache(access);
  assert.equal(calls, 5);
  now += 2000;
  fail = true;
  await assert.rejects(cache(q), /UNAVAILABLE/);
  fail = false;
  await cache(q);
  assert.equal(calls, 7);
});
test(
  "two isolated gateway hosts, separate TLS 1.3 ledger, shared membership and publisher state",
  { timeout: 180000 },
  async (t) => {
    mkdirSync("build", { recursive: true });
    const dir = mkdtempSync("build/multi-");
    const children: ChildProcess[] = [];
    t.after(async () => {
      for (const child of children.reverse())
        if (child.exitCode === null && !child.signalCode) {
          const stop = once(child, "exit");
          child.kill("SIGTERM");
          await stop;
        }
      rmSync(dir, { recursive: true, force: true });
    });
    const { server, one, two, unapproved } = pki(dir);
    const endpoint = (port: string) => "https://127.0.0.1:" + port + "/v1/ledger";
    const lp = await port();
    const listen = async (
      mode: string,
      port: string,
      data: string,
      env: Record<string, string>,
    ) => {
      const proc = spawn(process.execPath, [process.env.CHANNEL_SERVICE ?? "src/main.ts"], {
        env: {
          ...process.env,
          MODE: mode,
          CHANNEL_NATIVE_ISSUER: mode === "gateway" ? process.env.CHANNEL_TEST_NATIVE : undefined,
          PORT: port,
          WORKERS: "1",
          CHANNEL_DATA: data,
          BIND: "127.0.0.1",
          LOOPBACK_PROXY: "0",
          ...env,
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      children.push(proc);
      const started = await Promise.race([
        once(proc.stdout!, "data").then(() => true),
        once(proc, "exit").then(() => false),
      ]);
      assert(started);
    };
    const storage = dir + "/db";
    await listen("ledger", lp, storage, { ...server.env, LEDGER_CLIENTS: one.pin + "," + two.pin });
    assert(existsSync(storage + "/db.sqlite"));
    assert(!existsSync(storage + "/gateway.json"));
    const denied = remoteLedger(endpoint(lp), unapproved.tls);
    await assert.rejects(
      denied.dispatch({ op: "issue", key: random(), pass: random() }),
      /UNAVAILABLE/,
    );
    denied.close();
    assert.throws(() => remoteLedger("http://127.0.0.1:1/v1/ledger", one.tls));
    const admin = process.env.CHANNEL_ADMIN ?? "src/admin.ts";
    execFileSync(process.execPath, [admin, "keys", dir + "/provision"]);
    const file = readFileSync(dir + "/provision/gateway.json");
    assert.throws(() =>
      execFileSync(process.execPath, [admin, "keys", dir + "/provision"], { stdio: "ignore" }),
    );
    const worker = async (name: string, tls: typeof one) => {
      const folder = dir + "/" + name;
      mkdirSync(folder);
      writeFileSync(folder + "/gateway.json", file, { mode: 0o600 });
      const p = await port();
      const relay = "http://127.0.0.1:" + p + "/ohttp";
      await listen("gateway", p, folder, {
        ...tls.env,
        RELAY_URL: relay,
        LEDGER_URL: endpoint(lp),
      });
      assert(!existsSync(folder + "/db.sqlite"));
      return JSON.parse(readFileSync(folder + "/connection.json", "utf8"));
    };
    const a = await worker("one", one),
      b = await worker("two", two);
    assert.equal(a.pin, b.pin);
    assert.equal(a.issuer, b.issuer);
    const first = connect(a),
      second = connect(b);
    const owner = (await deliver(await create("Many hosts"), first))!;
    const pending = await follow(await invite(owner));
    const [r1, r2] = await Promise.all([deliver(pending, first), deliver(pending, second)]);
    assert(r1 && r2);
    assert.equal(await count(owner, second), 1);
    assert.equal((await refresh(r2, second)).next.head, 0);
    const posted = (await deliver(await publish(owner, "Across hosts"), first))!;
    await delay(2050);
    assert.deepEqual((await refresh(r2, second)).next.posts, posted.posts);
    await deliver(leave(r1), first);
    assert.equal(await count(posted, second), 0);
    second.clear();
    await assert.rejects(refresh(r2, second), /REVOKED/);
    first.clear();
    second.clear();
  },
);
