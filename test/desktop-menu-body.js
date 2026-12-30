// SPDX-License-Identifier: AGPL-3.0-only
// Bundled inside the isolated, temporary main process in desktop-menu.mjs.
async function exercise() {
  await app.whenReady();
  app.on("window-all-closed", () => {});
  const main = new BrowserWindow({
    width: 480,
    height: 360,
    show: true,
    webPreferences: { spellcheck: false, sandbox: true },
  });
  await main.loadURL("about:blank");
  attach(main);
  const menus = new Map([
    ["darwin", "Fichier"],
    ["win32", "Archivo"],
    ["linux", "Datei"],
  ]);
  const clients = () => BrowserWindow.getAllWindows().filter((win) => win !== main);
  const checkedTemplates = [];
  function item(platform, includeSetup) {
    const file = menus.get(platform);
    const options = { includeSetup, platform, isProduction: true, devTools: false };
    const menu = install(options, file, main);
    const row = menu.items.find((entry) => entry.label === file);
    assert(row && row.submenu);
    const buttons = row.submenu.items.filter((entry) => entry.label === "Channels");
    const allowed = !includeSetup && channelsReady;
    assert.equal(buttons.length, allowed ? 1 : 0);
    if (allowed) {
      assert.equal(buttons[0], row.submenu.items[0]);
      assert(buttons[0].visible && buttons[0].enabled);
    }
    return buttons[0];
  }
  for (const platform of menus.keys()) {
    updateChannelsAccess(false);
    item(platform, false);
    item(platform, true);
    updateChannelsAccess(true);
    item(platform, true);
    const old = item(platform, false);
    updateChannelsAccess(false);
    old.click();
    assert.equal(clients().length, 0);
    checkedTemplates.push(platform);
  }
  const originalSpellcheck = session.defaultSession.isSpellCheckerEnabled();
  const open = async () => {
    updateChannelsAccess(true);
    const button = item(process.platform, false);
    button.click();
    assert.equal(clients().length, 1);
    const current = clients()[0];
    button.click();
    assert.equal(clients().length, 1);
    assert.equal(clients()[0], current);
    const web = current.webContents;
    const prefs = web.getLastWebPreferences();
    assert(prefs.contextIsolation && prefs.sandbox && prefs.webSecurity);
    assert(!prefs.nodeIntegration && !prefs.webviewTag && !prefs.devTools);
    assert.equal(web.session, session.fromPartition("persist:channels-1"));
    assert.notEqual(web.session, session.defaultSession);
    assert.equal(web.session.isSpellCheckerEnabled(), false);
    assert.equal(session.defaultSession.isSpellCheckerEnabled(), originalSpellcheck);
    for (let i = 0; i < 600; i++) {
      if (
        current.isVisible() &&
        !web.isLoading() &&
        (await web.executeJavaScript(
          "!!document.querySelector('main.entry form input[type=password]')",
        ))
      ) {
        assert.equal(web.getURL(), "channellocal://client/index.html");
        assert(
          await web.executeJavaScript(
            "isSecureContext && !!crypto.subtle && typeof require === 'undefined' && typeof process === 'undefined'",
          ),
        );
        return current;
      }
      await delay(100);
    }
    throw Error("Channels entry missing");
  };
  const ready = messages.get("channels:ready");
  const erase = messages.get("channels:erase");
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  const other = { sender: main.webContents, senderFrame: null };
  ready(other, true);
  assert(!channelsReady);
  assert.throws(() => erase(other), /Unexpected Channels cleanup source/);
  ready(event, true);
  assert(channelsReady);
  const initialized = await open();
  const storageTest = initialized.webContents;
  assert(
    await storageTest.executeJavaScript(`
    (async () => {
      localStorage.setItem("partition-test", "one");
      await new Promise((resolve, reject) => {
        const request = indexedDB.open("partition-test", 1);
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = () => reject(request.error);
      });
      return (await indexedDB.databases()).some(db => db.name === "partition-test");
    })()
  `),
  );
  const wrong = { sender: storageTest, senderFrame: storageTest.mainFrame };
  ready(wrong, false);
  assert(channelsReady);
  assert.throws(() => erase(wrong), /Unexpected Channels cleanup source/);
  failFlagRemoval = true;
  const pending = erase(event);
  assert.equal(pending, erase(event));
  await pending;
  assert(initialized.isDestroyed() && !channelsReady && flags.get("channelsErasePending"));
  ready(event, true);
  await completion;
  assert(!channelsReady && cleanErrors === 2 && flags.get("channelsErasePending"));
  failFlagRemoval = false;
  ready(event, true);
  ready(event, false);
  await completion;
  assert(!channelsReady && !flags.get("channelsErasePending"));
  ready(event, true);
  assert(channelsReady);
  const subsequent = await open();
  assert(
    await subsequent.webContents.executeJavaScript(`
    (async () => localStorage.getItem("partition-test") === null &&
      !(await indexedDB.databases()).some(db => db.name === "partition-test"))()
  `),
  );
  ready(event, false);
  assert(subsequent.isDestroyed());
  const events = [];
  for (const action of [
    "hide",
    "setup",
    "account",
    "did-navigate",
    "render-process-gone",
    "lock-screen",
    "suspend",
    "closed",
  ]) {
    if (!main.isVisible()) main.show();
    const win = await open();
    if (action === "hide") main.hide();
    else if (action === "setup") item(process.platform, true);
    else if (action === "account") updateChannelsAccess(false);
    else if (action === "did-navigate" || action === "render-process-gone")
      main.webContents.emit(action);
    else if (action === "closed") main.destroy();
    else powerMonitor.emit(action);
    for (let i = 0; i < 100 && !win.isDestroyed(); i++) await delay(25);
    assert(win.isDestroyed(), "Channels remained open on " + action);
    assert.equal(clients().length, 0);
    events.push(action);
  }
  writeFileSync(
    process.env.MENU_REPORT,
    JSON.stringify({
      platform: process.platform,
      electron: process.versions.electron,
      checkedTemplates,
      hiddenDuringSetup: true,
      hiddenBeforeAccountReady: true,
      staleMenuClickIgnored: true,
      otherFrameRejected: true,
      channelSenderRejected: true,
      storageMarkersCleared: true,
      failedCleanupBlockedAccess: true,
      interruptedRetryStayedClosed: true,
      duplicateOpensReuseWindow: true,
      isolatedSession: true,
      rendererSandbox: true,
      secureEntry: true,
      destroyedOn: events,
    }),
  );
}
exercise().then(
  () => app.exit(0),
  (error) => {
    console.error(
      "Desktop host menu failed",
      error.name,
      error.message.slice(0, 120),
      error.stack?.split("\n")[1],
    );
    app.exit(1);
  },
);
