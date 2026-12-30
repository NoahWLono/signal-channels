// SPDX-License-Identifier: AGPL-3.0-only
import { app, protocol, Menu } from "electron";
import { join } from "node:path";
import { openChannels } from "./window.ts";
app.setName("Private Channels");
app.enableSandbox();
// The standalone application also owns Electron's default session. The
// Signal integration configures only the dedicated Channels partition.
app.on("session-created", (profile) => {
  profile.setSpellCheckerEnabled(false);
  profile.setSpellCheckerLanguages([]);
});
protocol.registerSchemesAsPrivileged([
  {
    scheme: "channellocal",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const show = () => openChannels(join(__dirname, "assets"));
  app.on("second-instance", () => {
    if (app.isReady()) show();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
        { role: "editMenu" },
        { role: "windowMenu" },
      ]),
    );
    show();
    app.on("activate", show);
  });
  app.on("window-all-closed", () => app.quit());
}
