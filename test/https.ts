// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end deployment exercise. No external address or permanent trust change.
import { strict as assert } from "node:assert";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
  rmSync,
  cpSync,
} from "node:fs";
import { setDefaultCACertificates, connect as tlsConnect } from "node:tls";
import { setTimeout as delay } from "node:timers/promises";
import { pki, port } from "./local-pki.ts";
import {
  deliver,
  create,
  invite,
  follow,
  publish,
  refresh,
  leave,
  setTimer,
  count,
  rotate,
} from "../src/client.ts";
import { connect } from "../src/transport.ts";
import init from "../engine/pkg/sender.js";

await init({ module_or_path: readFileSync("engine/pkg/sender_bg.wasm") });
process.umask(0o077);
mkdirSync("build", { recursive: true });
const root = resolve(mkdtempSync("build/https-"));
const caddy = process.env.CADDY ?? "caddy";
const script = process.env.CHANNEL_SERVICE ?? "build/service/server.mjs";
const command = process.env.CHANNEL_ADMIN ?? "build/service/admin.mjs";
const host = "127.0.0.1";
const urls = (p: string) => "https://" + host + ":" + p;
const children = new Set<ChildProcess>();
const messages: string[] = [];
const attached = (process: ChildProcess) => {
  children.add(process);
  for (const pipe of [process.stderr, process.stdout])
    pipe?.on("data", (data: Buffer) => messages.push(data.toString("utf8")));
  return process;
};
async function stop(proc: ChildProcess) {
  if (proc.exitCode === null && !proc.signalCode) {
    const exit = once(proc, "exit");
    proc.kill("SIGTERM");
    const timer = setTimeout(() => proc.kill("SIGKILL"), 10000);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
    }
  }
  children.delete(proc);
}
async function ready(proc: ChildProcess, address: string, status: number) {
  for (let i = 0; i < 400; i++) {
    if (proc.exitCode !== null) throw Error("Deployment process exited before ready");
    try {
      const result = await fetch(address, { redirect: "error", signal: AbortSignal.timeout(2000) });
      await result.body?.cancel();
      if (result.status === status) return;
    } catch {}
    await delay(100);
  }
  throw Error("Local deployment readiness timeout");
}
try {
  const certs = pki(root);
  const ca = certs.one.env.TLS_CA_FILE;
  setDefaultCACertificates([readFileSync(ca, "utf8")]);
  const ports = new Set<string>();
  while (ports.size < 5) ports.add(await port());
  const [db, worker, edge, upstream, publicEdge] = Array.from(ports);
  const service = async (mode: string, p: string, env: Record<string, string>) => {
    const sub = attached(
      spawn(process.execPath, [script], {
        env: {
          NODE_EXTRA_CA_CERTS: ca,
          MODE: mode,
          CHANNEL_DATA: root + "/" + mode,
          BIND: host,
          PORT: p,
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
    if (mode === "ledger") {
      const started = await Promise.race([
        once(sub.stdout!, "data").then(() => true),
        once(sub, "exit").then(() => false),
      ]);
      assert(started);
      const client = tlsConnect({ host, port: Number(p), ...certs.one.tls });
      try {
        await once(client, "secureConnect");
        assert(client.authorized);
        assert.equal(client.getProtocol(), "TLSv1.3");
      } finally {
        client.destroy();
      }
    } else await ready(sub, "http://" + host + ":" + p + "/healthz", 204);
    return sub;
  };
  const proxy = async (role: "gateway" | "relay", external: string, local: string) => {
    const tls = certs.leaf(role + "-edge", true);
    const path = root + "/" + role + ".caddy";
    // Keep production matchers, TLS policy, log rules and header behavior.
    // Use a local-only bind, an ephemeral certificate and high ports.
    const config = readFileSync("deploy/Caddyfile." + role, "utf8")
      .replace("\n{\n", "\n{\n  auto_https off\n  admin off\n")
      .replace(
        /\btls \{/,
        'bind 127.0.0.1\n  tls "' + tls.env.TLS_CERT_FILE + '" "' + tls.env.TLS_KEY_FILE + '" {',
      )
      .replace(/127\.0\.0\.1:431[78]/, host + ":" + local);
    assert(
      config.includes("bind 127.0.0.1") &&
        config.includes("auto_https off") &&
        config.includes("admin off"),
    );
    writeFileSync(path, config);
    const home = root + "/" + role + "-home";
    mkdirSync(home);
    const child = attached(
      spawn(caddy, ["run", "--adapter", "caddyfile", "--config", path], {
        env: {
          HOME: home,
          PATH: process.env.PATH,
          GOMAXPROCS: "2",
          RELAY_CIDR: "127.0.0.1/32",
          [role.toUpperCase() + "_DOMAIN"]: urls(external),
        },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
    await ready(child, urls(external) + "/healthz", 404);
    const socket = tlsConnect({ host, port: Number(external), ca: readFileSync(ca) });
    try {
      await once(socket, "secureConnect");
      assert(socket.authorized);
      assert.equal(socket.getProtocol(), "TLSv1.3");
    } finally {
      socket.destroy();
    }
    return child;
  };
  execFileSync(process.execPath, [command, "init-ledger", root + "/ledger"], { stdio: "ignore" });
  const occupied = process.env.CHANNEL_ROSTER_TEST
    ? await (
        await import("./occupied.ts")
      ).occupy(root + "/ledger", process.env.CHANNEL_ROSTER_TEST)
    : undefined;
  await service("ledger", db, {
    ...certs.server.env,
    LEDGER_CLIENTS: certs.one.pin,
    REQUIRE_EXISTING_LEDGER: "1",
  });
  execFileSync(process.execPath, [command, "keys", root + "/gateway"], { stdio: "ignore" });
  const startGateway = () =>
    service("gateway", worker, {
      ...certs.one.env,
      LEDGER_URL: urls(db) + "/v1/ledger",
      RELAY_URL: urls(publicEdge) + "/ohttp",
    });
  let gateway = await startGateway();
  await proxy("gateway", upstream, worker);
  const ingress = await service("relay", edge, {
    GATEWAY_URL: urls(upstream) + "/ohttp",
    LOOPBACK_PROXY: "1",
  });
  await proxy("relay", publicEdge, edge);
  for (const p of [publicEdge, upstream]) {
    for (const item of ["/", "/config.json", "/gateway.json", "/healthz", "/v1/ledger"]) {
      const res = await fetch(urls(p) + item);
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("server"), null);
      await res.body?.cancel();
    }
  }
  assert(!existsSync(root + "/relay/gateway.json"));
  assert(!existsSync(root + "/ledger/gateway.json"));
  assert(!existsSync(root + "/gateway/db.sqlite"));
  const settings = JSON.parse(readFileSync(root + "/gateway/connection.json", "utf8"));
  assert.equal(settings.relay, urls(publicEdge) + "/ohttp");
  const options = await fetch(settings.relay, {
    method: "OPTIONS",
    headers: {
      Origin: "https://client.invalid",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "Content-Type",
    },
  });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), "*");
  const a = connect(settings),
    b = connect(settings);
  let writer = (await deliver(await create("Synthetic HTTPS broadcast"), a))!;
  const code = await invite(writer);
  const reader = (await deliver(await follow(code), b))!;
  assert.equal(await count(writer, a), 1);
  writer = (await deliver(
    await publish(setTimer(writer, 259200), "Private".padEnd(4096, ".")),
    a,
  ))!;
  assert.deepEqual((await refresh(reader, b)).next.posts, writer.posts);
  writer = (await deliver(await rotate(writer), a))!;
  await assert.rejects(deliver(await follow(code), b), /INVITE/);
  await deliver(leave(reader), b);
  assert.equal(await count(writer, a), 0);
  a.clear();
  b.clear();
  let pinnedBrowser: unknown;
  if (process.env.CHANNEL_BROWSER_TLS === "1" || process.env.CHANNEL_LINKED_TLS === "1") {
    certs.leaf("website", true);
    const build = root + "/pinned";
    mkdirSync(build);
    for (const f of ["src", "web", "engine/pkg"]) cpSync(f, build + "/" + f, { recursive: true });
    execFileSync(process.execPath, [resolve("scripts/build.mjs")], {
      cwd: build,
      env: { ...process.env, CHANNEL_CONNECTION: root + "/gateway/connection.json" },
      stdio: ["ignore", "ignore", "inherit"],
    });
    execFileSync(process.env.PYTHON ?? "python3", ["test/pinned.py", root], {
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 480000,
    });
    pinnedBrowser = JSON.parse(readFileSync(root + "/pinned-result.json", "utf8"));
  }
  let linked: unknown;
  if (process.env.CHANNEL_LINKED_TLS === "1") {
    execFileSync(process.env.PYTHON ?? "python3", ["test/linked.py", root], {
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 900000,
    });
    linked = JSON.parse(readFileSync(root + "/linked-result.json", "utf8"));
  }
  let android: unknown;
  let webKitView: unknown;
  let iosSimulator: unknown;
  const androidRun = Boolean(process.env.CHANNEL_EMULATOR || process.env.CHANNEL_TEST_PHONE_SERIAL);
  const androidCheck = androidRun || process.env.CHANNEL_TEST_DEVICE_BUILD === "1";
  const gtkCheck = process.env.CHANNEL_WEBKIT_GTK === "1";
  const iosCheck = process.env.CHANNEL_IOS_SIMULATOR === "1";
  if (androidCheck || gtkCheck || iosCheck) {
    // Resetting invitations removed the old preview. Publish at the new
    // checkpoint, then check the device's invitation before packaging it.
    const deviceRpc = connect(settings);
    writer = (await deliver(
      await publish(writer, "A three-day post for the mobile reader"),
      deviceRpc,
    ))!;
    const invitation = await invite(writer);
    const preview = await follow(invitation);
    assert.equal(preview.head, writer.head - 1);
    assert(writer.posts.at(-1)?.until);
    deviceRpc.clear();
    // The synthetic writer and server live only for this run. Keep private
    // test data in the disposable fixture, never in command-line arguments.
    writeFileSync(
      root + "/device.json",
      JSON.stringify({
        connection: settings,
        invitation,
        expected: writer.posts.at(-1)!.body,
      }),
      { mode: 0o600 },
    );
    if (androidCheck) {
      execFileSync(process.env.PYTHON ?? "python3", ["test/android/device.py", root], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      android = JSON.parse(readFileSync(root + "/android-result.json", "utf8"));
    }
    if (gtkCheck) {
      execFileSync(process.env.GTK_PYTHON ?? "python3", ["test/webview.py", "--https", root], {
        stdio: ["ignore", "ignore", "inherit"],
        timeout: 630000,
      });
      webKitView = JSON.parse(readFileSync(root + "/gtk-result.json", "utf8"));
    }
    if (iosCheck) {
      execFileSync(process.env.PYTHON ?? "python3", ["test/apple/simulator.py", root], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      iosSimulator = JSON.parse(readFileSync(root + "/ios-result.json", "utf8"));
    }
    const control = connect(settings);
    assert.equal(
      await count(writer, control),
      Number(androidRun) + Number(gtkCheck) + Number(iosCheck),
    );
    control.clear();
  }
  let elapsedTimers: unknown;
  if (process.env.CHANNEL_ELAPSED_TIMERS) {
    const { lifetime } = await import("./lifetime.ts");
    elapsedTimers = await lifetime(
      settings,
      root + "/ledger/db.sqlite",
      process.env.CHANNEL_ELAPSED_TIMERS,
    );
  }
  const busyRoster = await occupied?.(settings, command, async (whileDown) => {
    await stop(gateway);
    await whileDown();
    gateway = await startGateway();
    assert.deepEqual(JSON.parse(readFileSync(root + "/gateway/connection.json", "utf8")), settings);
  });
  await stop(ingress);
  const mark = "fixture-only-check-request-logging";
  const unavailable = await fetch(settings.relay, {
    method: "POST",
    headers: { "User-Agent": mark, "Content-Type": "message/ohttp-req" },
    body: "unavailable",
  });
  assert.equal(unavailable.status, 502);
  await unavailable.body?.cancel();
  await Promise.all(Array.from(children, stop));
  const logs = messages.join("");
  for (const text of [
    mark,
    writer.key,
    reader.pass!,
    writer.name,
    writer.writer!.secret,
    code,
    "/ohttp",
  ]) {
    assert(!logs.includes(text), "Request information found in local process output");
  }
  console.log(
    JSON.stringify(
      {
        node: process.version,
        caddy: execFileSync(caddy, ["version"], { encoding: "utf8" }).trim().split(" ")[0],
        serviceProcesses: 3,
        proxyProcesses: 2,
        edgeTls: "1.3",
        gatewayTls: "1.3",
        ledger: "mutual TLS 1.3",
        preprovisionedLedger: true,
        privatePathsHidden: true,
        accessControlPreflight: true,
        timedTextBytes: 4096,
        verifiedDecryption: true,
        invitationResetAndLeave: true,
        upstreamOutageStatus: 502,
        selectedLogMarkersAbsent: true,
        pinnedBrowser,
        linked,
        android,
        webKitView,
        iosSimulator,
        elapsedTimers,
        busyRoster,
        scope:
          "Loopback only. Caddy site templates with ephemeral certificates, private binds and random ports. OHTTP, independent relay, gateway and private ledger processes. Test CA trusted only for this run. No public DNS, production certificates, remote networks or operator isolation.",
      },
      null,
      2,
    ),
  );
} finally {
  await Promise.all(Array.from(children, stop));
  rmSync(root, { recursive: true, force: true });
}
