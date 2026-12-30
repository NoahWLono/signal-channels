// Offline install from verified tarballs shipped with the full archive.
// The source lockfile never changes. Refuse an existing node_modules tree.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
const base = fileURLToPath(new URL("../", import.meta.url));
const archives = resolve(process.argv[2] ?? join(base, "../Dependencies/npm"));
const modules = join(base, "node_modules");
if (existsSync(modules)) throw Error("Use a fresh copy of Source");
const npm = process.env.npm_execpath;
if (!npm) throw Error("Start with npm run deps:offline");
const lock = JSON.parse(readFileSync(join(base, "package-lock.json"), "utf8"));
if (
  !["linux", "win32", "darwin"].includes(process.platform) ||
  !["arm64", "x64"].includes(process.arch)
)
  throw Error("Use the normal npm workflow for this platform");
const work = mkdtempSync(join(base, ".offline-"));
try {
  for (const [name, p] of Object.entries(lock.packages)) {
    if (!name) continue;
    const path = join(archives, createHash("sha256").update(p.resolved).digest("hex") + ".tgz");
    if (!existsSync(path)) {
      if (
        p.optional &&
        ((p.os && !p.os.includes(process.platform)) || (p.cpu && !p.cpu.includes(process.arch)))
      )
        continue;
      throw Error("Missing dependency " + name);
    }
    const [alg, expected] = p.integrity.split("-");
    const integrity = createHash(alg).update(readFileSync(path)).digest("base64");
    if (integrity !== expected) throw Error("Mismatched dependency " + name);
    p.resolved = pathToFileURL(path).href;
  }
  writeFileSync(join(work, "package.json"), readFileSync(join(base, "package.json")));
  writeFileSync(join(work, "package-lock.json"), JSON.stringify(lock));
  const run = spawnSync(
    process.execPath,
    [
      npm,
      "ci",
      "--offline",
      "--cache",
      join(work, "cache"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    { cwd: work, stdio: "inherit" },
  );
  if (run.status !== 0) throw Error("Offline installation failed");
  renameSync(join(work, "node_modules"), modules);
} finally {
  rmSync(work, { recursive: true, force: true });
}
