// SPDX-License-Identifier: AGPL-3.0-only
// Run the actual menu, window module, assets, scheme and lifecycle hooks
// from a trusted patched Signal Desktop checkout without starting Signal.
import { build } from "esbuild";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";

const desktop = resolve(process.argv[2]);
const electron = process.env.CHANNEL_ELECTRON;
assert(electron && isAbsolute(electron), "Set CHANNEL_ELECTRON to an absolute path");
const revisions = JSON.parse(readFileSync("platforms/signal/revisions.json"));
const base = revisions["Signal-Desktop"];
function git(...args) {
  return execFileSync("git", ["-C", desktop, ...args], { encoding: "utf8" });
}
assert.equal(git("rev-parse", "HEAD").trim(), base);
git("apply", "--reverse", "--check", resolve("review/Patches/Signal-Desktop.patch"));
const src = (name) => readFileSync(join(desktop, name), "utf8");
const menuPath = "app/menu.std.ts";
assert.equal(src(menuPath), git("show", "HEAD:" + menuPath));
assert.equal(src("app/channels.main.ts"), readFileSync("platforms/desktop/window.ts", "utf8"));
for (const file of [
  "app.js",
  "index.html",
  "app.css",
  "icon-512.png",
  "mark.svg",
  "icon-192.png",
  "manifest.webmanifest",
]) {
  assert(readFileSync(join(desktop, "channels", file)).equals(readFileSync(join("dist", file))));
}
const main = src("app/main.main.ts");
function section(start, end) {
  const from = main.indexOf(start);
  const to = main.indexOf(end, from + start.length);
  assert(from !== -1 && to > from && main.lastIndexOf(start) === from);
  return main.slice(from, to);
}
const initializer = section("electronProtocol.registerSchemesAsPrivileged([", "  },\n  {");
assert(initializer.includes("'channellocal'") && !initializer.includes("file:"));
const menu = section(
  "  const template = createTemplate(",
  "  mainWindow?.webContents.send('window:set-menu-options'",
);
const readiness = section("function updateChannelsAccess(", "function setupMenu(");
const account = section("function isChannelsHost(", "ipc.on('remove-setup-menu-items'");
const hooks = section(
  "  mainWindow.on('hide', closeChannels);",
  "  mainWindow.on('closed', () => {",
);
assert(menu.includes("openChannels(") && hooks.includes("mainWindow.on('closed', closeChannels)"));
const scratch = mkdtempSync(join(tmpdir(), "channels-desktop-"));
try {
  const entry = join(scratch, "host.cjs");
  const report = join(scratch, "result.json");
  // The harness supplies a local window, three synthetic translations and
  // setup state. The code paths under test are all from the patched host.
  await build({
    stdin: {
      contents: `
        import { app, BrowserWindow, Menu, protocol as electronProtocol, powerMonitor, session } from "electron";
        import { writeFileSync } from "node:fs";
        import { join } from "node:path";
        import { setTimeout as delay } from "node:timers/promises";
        import assert from "node:assert/strict";
        import { createTemplate } from "./app/menu.std.ts";
        import { openChannels, closeChannels } from "./app/channels.main.ts";
        const rootDir = ${JSON.stringify(desktop)};
        ${initializer} }]);
        let channelsReady = false;
        let menuOptions, mainWindow, title;
        const messages = new Map();
        const register = (key, handler) => {
          assert(!messages.has(key));
          messages.set(key, handler);
        };
        const ipc = { on: register, handle: register };
        const flags = new Map();
        let cleanErrors = 0, failFlagRemoval = false;
        const userConfig = {
          get: name => flags.get(name),
          set(name, value) {
            assert.equal(name, "channelsErasePending");
            if (failFlagRemoval && value === undefined) throw Error("fixture write failure");
            flags.set(name, value);
          }
        };
        const log = { error: () => cleanErrors++ };
        let completion;
        const drop = task => { completion = task; };
        ${readiness}
        ${account}
        function setupMenu(overrides) {
          install({...menuOptions,...overrides}, title, mainWindow);
        }
        function install(options, fileLabel, hostWindow) {
          menuOptions = options;
          mainWindow = hostWindow;
          title = fileLabel;
          const getResolvedMessagesLocale = () => ({ i18n: key =>
             key === "icu:mainMenuFile" ? fileLabel : key });
          ${menu}
          return menu;
        }
        function attach(mainWindow) {
          ${hooks}
        }
        ${readFileSync("test/desktop-menu-body.js", "utf8")}
      `,
      resolveDir: desktop,
      loader: "ts",
    },
    outfile: entry,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    bundle: true,
  });
  const child = spawnSync(
    electron,
    ["--user-data-dir=" + join(scratch, "profile"), "--proxy-server=http://127.0.0.1:1", entry],
    {
      env: { ...process.env, MENU_REPORT: report },
      timeout: 240000,
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  if (child.error) throw child.error;
  assert.equal(child.status, 0);
  const checked = JSON.parse(readFileSync(report));
  console.log(
    JSON.stringify(
      {
        base,
        ...checked,
        scope:
          "Isolated Electron process with the patched host's menu, IPC handlers, window module and assets. The test supplies translated File labels, config storage, a simulated failure to remove the pending flag, IPC senders, setup and account state, navigation, process loss and power events. Platform names select menu templates only. No registration, production service, signed installer or other operating system.",
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
