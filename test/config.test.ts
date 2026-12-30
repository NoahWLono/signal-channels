// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  cpSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { gateway, loadKeys, makeKeys } from "../src/http.ts";
import { validateConnection } from "../src/transport.ts";
import init from "../engine/pkg/sender.js";
await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });

test("packaging accepts only public HTTPS service settings, with no secret in build errors", async (t) => {
  mkdirSync("build", { recursive: true });
  const tmp = mkdtempSync("build/packaging-");
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const keys = await makeKeys();
  const { pin, issuer } = await gateway(keys, async () => {
    throw Error("no network needed");
  });
  const good = { pin, issuer, relay: "https://relay.invalid/ohttp" };
  assert.throws(() => validateConnection({ ...good, pin: issuer }));
  assert.throws(() => validateConnection({ ...good, issuer: pin }));
  const build = (settings: string) => {
    const path = resolve(tmp, "fixture.json");
    writeFileSync(path, settings, { mode: 0o600 });
    return spawnSync(process.execPath, [resolve("scripts/build.mjs")], {
      cwd: tmp,
      encoding: "utf8",
      env: { ...process.env, CHANNEL_CONNECTION: path },
    });
  };
  const output = join(tmp, "dist/app.js");
  for (const serialized of [
    JSON.stringify(keys),
    JSON.stringify({ ...good, extra: keys.secret }),
    JSON.stringify({ ...good, relay: "http://127.0.0.1:4317/ohttp" }),
    JSON.stringify({ ...good, relay: "https://*.invalid/ohttp" }),
    JSON.stringify({ ...good, relay: "https://relay.invalid/ohttp?" }),
    keys.issuerSeed + " {",
  ]) {
    const r = build(serialized);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /public HTTPS connection/);
    assert(!r.stderr.includes(keys.secret) && !r.stderr.includes(keys.issuerSeed));
    assert(!existsSync(output));
  }
  for (const f of ["src", "engine/pkg", "web", "platforms/ios"])
    cpSync(f, join(tmp, f), { recursive: true });
  const r = build(JSON.stringify(good));
  assert.equal(r.status, 0, r.stderr);
  const js = readFileSync(output, "utf8");
  for (const s of Object.values(good)) assert(js.includes(s));
  assert(!js.includes(keys.secret) && !js.includes(keys.issuerSeed));
  const ios = spawnSync(process.execPath, [resolve("scripts/ios.mjs")], {
    cwd: tmp,
    encoding: "utf8",
  });
  assert.equal(ios.status, 0, ios.stderr);
  for (const file of ["dist/index.html", "build/ios/PrivateChannelsClient.html"]) {
    const html = readFileSync(join(tmp, file), "utf8");
    assert.deepEqual(html.match(/connect-src [^;]+;/g), ["connect-src " + good.relay + ";"]);
  }
});

test("gateway startup rejects corrupt and mismatched secrets without printing them", async (t) => {
  mkdirSync("build", { recursive: true });
  const tmp = resolve(mkdtempSync("build/keys-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const path = join(tmp, "gateway.json");
  const keys = await makeKeys();
  writeFileSync(path, JSON.stringify(keys), { mode: 0o600 });
  assert.deepEqual(await loadKeys(path), keys);
  for (const raw of [
    keys.issuerSeed + " {",
    JSON.stringify({ ...keys, extra: keys.secret }),
    JSON.stringify({ ...keys, pub: (await makeKeys()).pub }),
    JSON.stringify({ ...keys, issuerSeed: "short" }),
  ]) {
    writeFileSync(path, raw);
    const r = spawnSync(process.execPath, [resolve(process.env.CHANNEL_SERVICE ?? "src/main.ts")], {
      encoding: "utf8",
      timeout: 30000,
      env: { ...process.env, MODE: "local", CHANNEL_DATA: tmp, WORKERS: "1" },
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Invalid gateway key file/);
    assert(!r.stderr.includes(keys.secret) && !r.stderr.includes(keys.issuerSeed));
    assert(!existsSync(join(tmp, "connection.json")));
    assert(!existsSync(join(tmp, "db.sqlite")));
  }
});

test("plain HTTP roles reject an external bind before reading or generating private configuration", (t) => {
  mkdirSync("build", { recursive: true });
  const tmp = resolve(mkdtempSync("build/bind-"));
  t.after(() => rmSync(tmp, { force: true, recursive: true }));
  for (const mode of ["local", "gateway", "relay"]) {
    const result = spawnSync(
      process.execPath,
      [resolve(process.env.CHANNEL_SERVICE ?? "src/main.ts")],
      {
        encoding: "utf8",
        timeout: 30000,
        env: { ...process.env, MODE: mode, BIND: "192.0.2.2", WORKERS: "1", CHANNEL_DATA: tmp },
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Plain HTTP listeners require loopback/);
    for (const name of ["gateway.json", "connection.json", "db.sqlite"])
      assert(!existsSync(join(tmp, name)));
  }
});
