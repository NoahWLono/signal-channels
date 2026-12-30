// SPDX-License-Identifier: AGPL-3.0-only
import init from "../engine/pkg/sender.js";
import { mkdirSync, existsSync, writeFileSync, readFileSync, renameSync } from "node:fs";
import cluster from "node:cluster";
import { resolve } from "node:path";
import { makeKeys, loadKeys, gateway, http, forwardTo, type GatewayKeys } from "./http.ts";
import { ledger, credentials, remoteLedger } from "./ledger.ts";
import { Store } from "./store.ts";
import { ensure } from "./wire.ts";
import { endpoint } from "./transport.ts";
import { nativeIssuer } from "./native.ts";
process.umask(0o077);
const mode = process.env.MODE ?? "local";
const port = Number(process.env.PORT ?? 4317);
const host = process.env.BIND ?? "127.0.0.1";
const data = resolve(process.env.CHANNEL_DATA ?? "build/private");
const local = mode === "local";
const proxy = process.env.LOOPBACK_PROXY === "1";
const workers = Number(process.env.WORKERS ?? 1);
const path = data + "/gateway.json";
const connectionPath = data + "/connection.json";
const dbPath = data + "/db.sqlite";
const relay = local ? "http://127.0.0.1:" + port + "/ohttp" : (process.env.RELAY_URL ?? "");
const remote = process.env.LEDGER_URL;
const nativePath = process.env.CHANNEL_NATIVE_ISSUER;
ensure(
  nativePath === undefined || (nativePath.length > 0 && (mode === "gateway" || local)),
  "Native issuer requires gateway mode",
);
const ownsDB = mode === "ledger" || local || (mode === "gateway" && remote === undefined);
const requireLedger = process.env.REQUIRE_EXISTING_LEDGER;
ensure(
  requireLedger === undefined || (requireLedger === "1" && ownsDB),
  "REQUIRE_EXISTING_LEDGER must be 1 on a ledger owner or unset",
);
ensure(
  ["local", "gateway", "relay", "ledger"].includes(mode) &&
    Number.isInteger(port) &&
    port > 0 &&
    port < 65536,
);
// Browser-facing TLS terminates at the same-host edge proxy. The private
// ledger is the only listener that implements TLS within this process.
ensure(
  mode === "ledger" || host === "127.0.0.1" || (!local && host === "::1"),
  "Plain HTTP listeners require loopback",
);
ensure(
  !proxy || (host === "127.0.0.1" && mode === "relay"),
  "Proxy mode requires a loopback relay",
);
ensure(
  remote === undefined || (mode === "gateway" && remote.length > 0),
  "LEDGER_URL requires gateway mode",
);
ensure(
  Number.isInteger(workers) &&
    workers >= 1 &&
    workers <= 64 &&
    (["gateway", "ledger"].includes(mode) || workers === 1),
);

declare const __ENGINE__: string;
let gatewayKeys: GatewayKeys | undefined;
let publicConfig: string | undefined;
if (mode === "gateway" || local) {
  endpoint(relay);
  const module_or_path =
    typeof __ENGINE__ === "string"
      ? Buffer.from(__ENGINE__, "base64")
      : readFileSync(new URL("../engine/pkg/sender_bg.wasm", import.meta.url));
  await init({ module_or_path });
  if (cluster.isPrimary) {
    mkdirSync(data, { recursive: true, mode: 0o700 });
    if (!existsSync(path)) {
      ensure(
        !remote && !requireLedger && !existsSync(dbPath) && !existsSync(connectionPath),
        "Provision gateway.json before attaching a ledger",
      );
      writeFileSync(path, JSON.stringify(await makeKeys()), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    }
  }
  gatewayKeys = await loadKeys(path);
  if (cluster.isPrimary) {
    // Public pins are written once per host, independent of worker count.
    const { pin, issuer } = await gateway(gatewayKeys, async () => {
      throw Error("No dispatch before startup");
    });
    if (existsSync(connectionPath)) {
      // A misplaced but well-formed key file must not silently replace
      // the pins that clients have already authenticated.
      try {
        const previous = JSON.parse(readFileSync(connectionPath, "utf8"));
        ensure(previous.pin === pin && previous.issuer === issuer);
      } catch {
        throw Error("Existing service pins do not match. Restore the authenticated configuration.");
      }
    }
    publicConfig = JSON.stringify({ relay, pin, issuer });
  }
}
if (ownsDB && cluster.isPrimary) mkdirSync(data, { recursive: true, mode: 0o700 });
const existing =
  requireLedger && cluster.isPrimary
    ? "audit"
    : requireLedger || !cluster.isPrimary || (mode !== "ledger" && existsSync(connectionPath))
      ? "required"
      : false;
const store = ownsDB ? new Store(dbPath, Date.now, existing) : undefined;
if (publicConfig) {
  const temp = data + "/connection." + process.pid + ".tmp";
  writeFileSync(temp, publicConfig, { mode: 0o600, flush: true });
  renameSync(temp, connectionPath);
}
let timer: NodeJS.Timeout | undefined;
function sweep() {
  if (!store) return;
  // Clear a wave of expired records in small bounded write transactions.
  // Leave time between them for other writers to acquire the WAL.
  store.sweep();
  timer = setTimeout(sweep, store.sweepSoon ? 200 : 10000);
  timer.unref();
}
if (cluster.isPrimary && store) sweep();

if (workers > 1 && cluster.isPrimary) {
  for (let i = 0; i < workers; i++) cluster.fork();
  let stopping = false;
  const stop = (status: number) => {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    // Send a signal without disconnecting IPC first. Workers must finish
    // active requests and reap their own verifier before disconnecting.
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill("SIGTERM");
    store?.close();
    process.exitCode = status;
  };
  cluster.on("exit", () => stop(1));
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => stop(0));
} else {
  const backend = remote ? remoteLedger(remote, credentials()) : store;
  let issuer: Awaited<ReturnType<typeof nativeIssuer>> | undefined;
  let server;
  if (mode === "relay") {
    server = http({ handler: forwardTo(process.env.GATEWAY_URL || ""), ingress: true, proxy });
  } else if (mode === "ledger") {
    server = ledger(credentials(), process.env.LEDGER_CLIENTS ?? "", (q) => store!.dispatch(q));
  } else {
    const keys = gatewayKeys!;
    if (nativePath)
      issuer = await nativeIssuer(nativePath, keys.issuerSeed, () => {
        console.error("Native credential process stopped");
        process.exit(1);
      });
    const g = await gateway(keys, (q) => backend!.dispatch(q), issuer);
    server = http({
      handler: g.call,
      ingress: local,
      local: local ? { relay, pin: g.pin, issuer: g.issuer } : undefined,
      assets: local ? resolve("dist") : undefined,
    });
  }
  server.listen(port, host, () => console.log("Channels", mode, "listening on", host, port));
  let closing = false;
  for (const sig of ["SIGTERM", "SIGINT"])
    process.once(sig, () => {
      if (closing) return;
      closing = true;
      clearTimeout(timer);
      server.close(async () => {
        await issuer?.close();
        backend?.close();
        // Let Node reap the optional native child and flush pending close
        // callbacks. An immediate exit can orphan a terminating helper.
        process.exitCode = 0;
        if (cluster.worker?.isConnected()) cluster.worker.disconnect();
      });
    });
}
