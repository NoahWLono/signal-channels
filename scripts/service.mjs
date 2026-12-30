import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
mkdirSync("build/service", { recursive: true });
await build({
  entryPoints: { server: "src/main.ts", admin: "src/admin.ts" },
  outdir: "build/service",
  bundle: true,
  define: {
    __ENGINE__: JSON.stringify(readFileSync("engine/pkg/sender_bg.wasm").toString("base64")),
  },
  platform: "node",
  target: "node24",
  format: "esm",
  outExtension: { ".js": ".mjs" },
  legalComments: "inline",
});
cpSync("dist", "build/service/dist", { recursive: true });
// Keep recovery tooling offline, outside the listener's deployment tree.
await build({
  entryPoints: ["ops/prepare-restore.ts"],
  outdir: "build/recovery",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  outExtension: { ".js": ".mjs" },
  legalComments: "inline",
});
