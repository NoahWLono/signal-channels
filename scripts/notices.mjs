import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
const deps = ["@hpke/core", "@hpke/common", "@hpke/ohttp", "preact", "lucide-preact"];
const parts = [
  "Private Channels · browser and service dependency notices",
  "The root license applies to the project source. The dependencies below carry their own terms.",
  "Signal's libsignal protocol and SparsePostQuantumRatchet are licensed under the GNU AGPL v3. See LICENSE, engine/Cargo.lock and the source archive.",
  "qrcode-generator 2.0.4\n" + readFileSync("docs/QR-LICENSE.txt", "utf8"),
  "Electron and Chromium notices are distributed with each desktop runtime.",
];
for (const d of deps) {
  const dir = "node_modules/" + d;
  const pkg = JSON.parse(readFileSync(dir + "/package.json", "utf8"));
  const file = readdirSync(dir).find((x) => /^license(\.\w+)?$/i.test(x));
  if (!file) throw Error(d);
  parts.push(d + " " + pkg.version + "\n" + readFileSync(dir + "/" + file, "utf8"));
}
mkdirSync("build", { recursive: true });
writeFileSync("build/NOTICES.txt", parts.join("\n\n"));
