import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { validateConnection, suite } from "../src/transport.ts";
let settings = "null";
let pinnedRelay = "";
if (process.env.CHANNEL_CONNECTION) {
  try {
    const path = process.env.CHANNEL_CONNECTION;
    if (statSync(path).size > 4096) throw Error();
    const data = JSON.parse(readFileSync(path, "utf8"));
    const { pin, url } = validateConnection(data);
    // Only a DNS name or IPv4 host and an optional port can be encoded in
    // this CSP host-source. No wildcards, parser delimiters or empty suffixes.
    if (
      url.protocol !== "https:" ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(url.hostname) ||
      url.href !== url.origin + "/ohttp"
    )
      throw Error();
    await suite().kem.deserializePublicKey(pin.slice(5, 70).buffer);
    settings = JSON.stringify({ relay: data.relay, pin: data.pin, issuer: data.issuer });
    pinnedRelay = url.href;
  } catch {
    // Even JSON.parse diagnostics can echo secret values.
    throw Error(
      "Expected a public HTTPS connection.json with only relay, pin and issuer. Nothing was bundled.",
    );
  }
}
const assets = ["index.html", "mark.svg", "icon-192.png", "icon-512.png", "manifest.webmanifest"];
mkdirSync("dist", { recursive: true });
for (const f of assets) copyFileSync("web/" + f, "dist/" + f);
if (pinnedRelay) {
  const html = readFileSync("web/index.html", "utf8");
  const rule = "connect-src 'self' https: http://localhost:* http://127.0.0.1:*;";
  if (html.split(rule).length !== 2) throw Error("Missing client network policy");
  writeFileSync("dist/index.html", html.replace(rule, "connect-src " + pinnedRelay + ";"));
}
const blob = readFileSync("engine/pkg/sender_bg.wasm").toString("base64url");
await build({
  entryPoints: ["web/app.tsx", "web/app.css"],
  inject: ["web/network.ts"],
  bundle: true,
  outdir: "dist",
  minify: true,
  target: ["safari17", "chrome120", "firefox122"],
  format: "iife",
  define: {
    __WASM__: JSON.stringify(blob),
    "import.meta.url": '""',
    __CONNECTION__: settings,
  },
  legalComments: "inline",
  logLevel: "info",
});
assets.push("app.js", "app.css");
const digest = createHash("sha256");
for (const f of assets) digest.update(readFileSync("dist/" + f));
writeFileSync(
  "dist/sw.js",
  `// Cache immutable application code only, never credentials or traffic.
const version="channels-${digest.digest("hex")}";
const files=${JSON.stringify(assets)};
self.addEventListener("install",event=>event.waitUntil(caches.open(version).then(c=>c.addAll(files))));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith("channels-") && k!==version).map(k=>caches.delete(k))))));
self.addEventListener("fetch",event=>{
  const u=new URL(event.request.url);
  if(u.origin!==self.location.origin || event.request.method!=="GET" || u.search)return;
  const f=u.pathname==="/"? "index.html":u.pathname.slice(1);
  if(files.includes(f))event.respondWith(caches.open(version).then(c=>c.match(f)).then(r=>r||fetch(event.request)));
});
`,
);
