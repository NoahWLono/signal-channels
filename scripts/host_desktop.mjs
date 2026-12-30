// SPDX-License-Identifier: AGPL-3.0-only
// Run against the trusted, prepared host worktree *after* its unpacked Linux
// build. Read the ASAR with the host's locked dependencies. Never launch it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

if (process.argv.length !== 3 || process.platform !== "linux" || process.arch !== "x64")
  throw Error("Usage on Linux x64: node scripts/host_desktop.mjs /absolute/path/to/Signal-Desktop");

const root = resolve(import.meta.dirname, "..");
const host = resolve(process.argv[2]);
const load = createRequire(join(host, "package.json"));
const pkg = load("./package.json");
const { extractFile, listPackage, statFile } = load("@electron/asar");
const { FuseV1Options, getCurrentFuseWire } = load("@electron/fuses");
const output = join(host, "release/linux-unpacked");
const executable = join(output, pkg.build.linux.executableName);
const archive = join(output, "resources/app.asar");
const contents = listPackage(archive).map((s) => s.replace(/^\//, ""));
const get = (name) => {
  assert(contents.includes(name), name);
  const entry = statFile(archive, name);
  assert(!entry.link && !entry.unpacked && entry.size > 0, name);
  const data = extractFile(archive, name);
  assert.equal(entry.size, data.length);
  assert.equal(entry.integrity.algorithm, "SHA256");
  assert.equal(createHash("sha256").update(data).digest("hex"), entry.integrity.hash);
  return data;
};
const names = [
  "app.js",
  "app.css",
  "index.html",
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
  "mark.svg",
].map((f) => "channels/" + f);
assert.deepEqual(contents.filter((p) => p.startsWith("channels/")).sort(), [...names].sort());
for (const name of names) {
  const asset = get(name);
  assert(asset.equals(readFileSync(join(host, name))));
  assert(asset.equals(readFileSync(join(root, "dist", name.slice(9)))));
}
const built = JSON.parse(get("package.json").toString());
assert.equal(built.version, pkg.version);
assert.equal(built.environment, "production");
assert.equal(built.main, "bundles/main.js");
const main = get(built.main);
assert(main.equals(readFileSync(join(host, built.main))));
const preload = get("bundles/preload/main.js");
assert(preload.equals(readFileSync(join(host, "bundles/preload/main.js"))));
for (const marker of ["channels:ready", "channels:erase"]) {
  assert(preload.includes(marker) && main.includes(marker));
}
// Even a platform-specific workspace package can be imported by the
// shared main process. Verify emitted entry points inside the final archive.
let entryPoints = 0;
for (const path of contents.filter((file) => file.endsWith("/package.json"))) {
  const meta = JSON.parse(get(path).toString());
  if (!meta.main) continue;
  const entry = join(dirname(path), meta.main);
  const candidate = ["", ".js", ".mjs", ".cjs", ".node", "/index.js"]
    .map((ext) => entry + ext)
    .find((file) => contents.includes(file));
  assert(candidate, "Missing package entry point for " + path);
  if (!candidate.endsWith(".node")) get(candidate);
  entryPoints++;
}
assert(entryPoints > 0);
get("node_modules/@signalapp/windows-ucv/dist/index.js");
for (const marker of ["persist:channels-1", "channellocal", "lock-screen", "Channels"])
  assert(main.includes(marker));
for (const path of [
  "config/production.json",
  "background.html",
  "stylesheets/manifest.css",
  "_locales/en/values.json",
])
  get(path);
const addons = contents.filter((p) => p.endsWith(".node"));
const required = ["libsignal-client", "sqlcipher", "ringrtc"];
for (const kind of required) {
  const hits = addons.filter(
    (name) =>
      name.includes("/@signalapp/" + kind) && name.includes("linux") && name.includes("x64"),
  );
  assert(hits.length >= 1, "Missing native addon " + kind);
  for (const name of hits) {
    assert(statFile(archive, name).unpacked, name);
    const path = join(archive + ".unpacked", name);
    const data = readFileSync(path);
    // 64-bit little-endian ELF, x86-64 machine type.
    assert.equal(data.subarray(0, 6).toString("hex"), "7f454c460201");
    assert.equal(data.readUInt16LE(18), 62);
  }
}
const fuse = await getCurrentFuseWire(executable);
assert.equal(fuse.version, "1");
const flags = {
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  OnlyLoadAppFromAsar: true,
};
for (const [flag, enabled] of Object.entries(flags))
  assert.equal(fuse[FuseV1Options[flag]], (enabled ? "1" : "0").charCodeAt(0), flag);
const hash = createHash("sha256");
for await (const chunk of createReadStream(archive)) hash.update(chunk);
console.log(
  JSON.stringify(
    {
      platform: process.platform,
      architecture: process.arch,
      version: built.version,
      electron: pkg.devDependencies.electron,
      builder: pkg.devDependencies["electron-builder"],
      target: "linux-unpacked",
      matchingAssets: names.length,
      matchingMainBundle: true,
      matchingPreloadBundle: true,
      declaredEntryPointsVerified: entryPoints,
      mainBundleSha256: createHash("sha256").update(main).digest("hex"),
      preloadBundleSha256: createHash("sha256").update(preload).digest("hex"),
      asarSha256: hash.digest("hex"),
      asarBytes: statSync(archive).size,
      requiredLinuxAddons: required,
      fuses: flags,
      scope:
        "Static checks on the unpacked Linux x64 host. ASAR contents, declared package entry paths, selected integrity hashes, asset comparisons, native file headers and Electron fuse settings. No signing or distribution.",
    },
    null,
    2,
  ),
);
