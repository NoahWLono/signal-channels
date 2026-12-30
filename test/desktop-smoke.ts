// SPDX-License-Identifier: AGPL-3.0-only
// Launch a packaged service and two successive Electron processes in one
// disposable profile. The random local passphrase travels only over stdin.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { port } from "./local-pki.ts";
import { random } from "../src/wire.ts";

const electron = process.env.CHANNEL_ELECTRON;
assert(electron && isAbsolute(electron), "Set CHANNEL_ELECTRON to the full runtime path");
process.umask(0o077);
mkdirSync("build", { recursive: true });
const root = resolve(mkdtempSync("build/desktop-"));
const p = await port();
const config = root + "/service/connection.json";
const prefix = "http://127.0.0.1:" + p;
const server = spawn(
  process.execPath,
  [process.env.CHANNEL_SERVICE ?? "build/service/server.mjs"],
  {
    env: {
      MODE: "local",
      BIND: "127.0.0.1",
      PORT: p,
      CHANNEL_DATA: root + "/service",
      SystemRoot: process.env.SystemRoot,
    },
    stdio: ["ignore", "ignore", "inherit"],
  },
);
try {
  for (let index = 0; index < 300; index++) {
    assert.equal(server.exitCode, null);
    const live = await fetch(prefix + "/healthz").catch(() => null);
    if (live?.status === 204) break;
    await delay(100);
  }
  assert.equal(JSON.parse(readFileSync(config, "utf8")).relay, prefix + "/ohttp");
  const phrase = random();
  const results = [];
  for (const stage of ["new", "reload"]) {
    const report = root + "/" + stage + ".json";
    const client: ChildProcess = spawn(
      electron,
      ["--user-data-dir=" + root + "/profile", "test/desktop.cjs"],
      {
        env: { ...process.env, TEST_STAGE: stage, TEST_CONFIG: config, TEST_REPORT: report },
        stdio: ["pipe", "ignore", "inherit"],
        timeout: 270000,
      },
    );
    const done = once(client, "exit");
    client.stdin!.end(phrase);
    const [code, signal] = await done;
    assert.equal(signal, null);
    assert.equal(code, 0);
    results.push(JSON.parse(readFileSync(report, "utf8")));
  }
  assert(results[0].independentAuthorReadOnly === "pass" && results[1].relaunch === "pass");
  console.log(
    JSON.stringify(
      {
        ...results[0],
        ...results[1],
        processes: 2,
        scope:
          "Standalone Electron on a virtual display with a disposable profile and loopback service. Screen lock signal simulated. No signed installer or host Signal account.",
      },
      null,
      2,
    ),
  );
} finally {
  if (server.exitCode === null && !server.signalCode) {
    const ended = once(server, "exit");
    server.kill("SIGTERM");
    await ended;
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
