// SPDX-License-Identifier: AGPL-3.0-only
import { BrowserWindow, powerMonitor, session } from "electron";
import { join } from "node:path";
import { readFile } from "node:fs/promises";

const files = new Map(
  Object.entries({
    "/index.html": "text/html; charset=utf-8",
    "/app.css": "text/css",
    "/app.js": "application/javascript",
    "/icon-192.png": "image/png",
    "/icon-512.png": "image/png",
    "/mark.svg": "image/svg+xml",
    "/manifest.webmanifest": "application/manifest+json",
  }),
);
let current: BrowserWindow | undefined;
let configured = false;

// Drop the entire renderer on host lock. The encrypted vault stays on disk.
export function closeChannels(): void {
  if (current && !current.isDestroyed()) current.destroy();
}

export function openChannels(directory: string): BrowserWindow {
  if (current && !current.isDestroyed()) {
    current.show();
    current.focus();
    return current;
  }
  const isolated = session.fromPartition("persist:channels-1", { cache: false });
  if (!configured) {
    configured = true;
    // Chromium can try to obtain a dictionary when the session starts,
    // even with spellcheck disabled on the BrowserWindow.
    isolated.setSpellCheckerEnabled(false);
    isolated.setSpellCheckerLanguages([]);
    powerMonitor.on("lock-screen", closeChannels);
    powerMonitor.on("suspend", closeChannels);
    isolated.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on("will-download", (event) => event.preventDefault());
    isolated.protocol.handle("channellocal", async (request) => {
      const url = new URL(request.url);
      const mime = files.get(url.pathname);
      if (url.host !== "client" || !mime || request.method !== "GET")
        return new Response(null, { status: 404 });
      const bytes = await readFile(join(directory, url.pathname.slice(1)));
      return new Response(new Uint8Array(bytes), {
        headers: { "Content-Type": mime, "Cache-Control": "no-store" },
      });
    });
    isolated.webRequest.onBeforeRequest((details, finish) => {
      const url = new URL(details.url);
      const clean = !url.username && !url.password && !url.search && !url.hash;
      const asset =
        clean &&
        details.method === "GET" &&
        url.protocol === "channellocal:" &&
        url.host === "client" &&
        files.has(url.pathname);
      const relay =
        clean &&
        url.pathname === "/ohttp" &&
        (details.method === "POST" || details.method === "OPTIONS") &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)));
      finish({ cancel: !(asset || relay) });
    });
  }
  const win = new BrowserWindow({
    title: "Channels",
    width: 1120,
    height: 780,
    minWidth: 360,
    minHeight: 480,
    backgroundColor: "#f2f5fa",
    autoHideMenuBar: true,
    show: false,
    icon: join(directory, "icon-512.png"),
    webPreferences: {
      session: isolated,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      devTools: false,
      spellcheck: false,
      webviewTag: false,
      allowRunningInsecureContent: false,
    },
  });
  current = win;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  win.setContentProtection(true);
  win.once("closed", () => {
    current = undefined;
  });
  win.once("ready-to-show", () => win.show());
  void win.loadURL("channellocal://client/index.html");
  return win;
}
