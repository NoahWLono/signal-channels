import { build } from "esbuild";
import { mkdirSync, writeFileSync, cpSync } from "node:fs";
const outdir = "build/desktop";
mkdirSync(outdir, { recursive: true });
cpSync("dist", outdir + "/assets", { recursive: true });
writeFileSync(
  outdir + "/package.json",
  JSON.stringify({
    name: "private-channels",
    productName: "Private Channels",
    version: "1.0.0",
    main: "main.js",
    license: "AGPL-3.0-only",
  }),
);
await build({
  entryPoints: ["platforms/desktop/main.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outdir,
});
