#!/usr/bin/env python3
"""Generate full patches against verified git objects, without changing a checkout."""

import argparse
import json
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
PINS = json.loads((ROOT / "platforms/signal/revisions.json").read_text())


def git(folder, *args, raw=False):
    out = subprocess.check_output(["git", "-C", folder, *args])
    return out if raw else out.decode().strip()


def generate(checkouts, repo):
    base = checkouts / repo
    head = PINS[repo]
    if git(base, "rev-parse", "HEAD") != head:
        raise ValueError("Different base for " + repo)
    old = {}
    new = {}

    def change(path, find, replacement):
        if path not in old:
            old[path] = git(base, "show", head + ":" + path, raw=True)
        before = new.get(path, old[path]).decode()
        if before.count(find) != 1:
            raise ValueError("Ambiguous patch anchor " + path)
        new[path] = before.replace(find, replacement).encode()

    def assets(directory):
        for name in [
            "index.html",
            "app.css",
            "app.js",
            "mark.svg",
            "manifest.webmanifest",
            "icon-192.png",
            "icon-512.png",
        ]:
            new[directory + "/" + name] = (ROOT / "dist" / name).read_bytes()

    if repo == "Signal-Android":
        # Pin the AndroidX artifacts Gradle resolves from Google's Maven
        # repository. Preserve the host's verification rules for all modules.
        anchor = "  implementation(libs.androidx.window.window)"
        change(
            "app/build.gradle.kts",
            anchor,
            '  implementation("androidx.webkit:webkit:1.15.0")\n' + anchor,
        )
        anchor = '      <component group="androidx.window" name="window" version="1.0.0">'
        metadata = "gradle/verification-metadata.xml"
        change(
            metadata,
            anchor,
            """      <component group="androidx.webkit" name="webkit" version="1.15.0">
         <artifact name="webkit-1.15.0.aar">
            <sha256 value="241c90aac937b6562592976da5cc73100538bf255000f490ed37296da1773960" origin="Google Maven"/>
         </artifact>
         <artifact name="webkit-1.15.0.module">
            <sha256 value="c5d34727dfb45d6df66faf1d74927a7f118808a48ef44d0d9f33ab8d1c8df4fe" origin="Google Maven"/>
         </artifact>
      </component>
"""
            + anchor,
        )
        # Even when Gradle selects a newer annotation runtime it reads the
        # metadata for the lower bound requested by androidx.webkit.
        anchor = '      <component group="androidx.annotation" name="annotation-experimental" version="1.4.0">'
        change(
            metadata,
            anchor,
            """      <component group="androidx.annotation" name="annotation-experimental" version="1.3.0">
         <artifact name="annotation-experimental-1.3.0.aar">
            <sha256 value="abfd29c8556e5bd0325a9f769ab9e9d154ff4a5515c476cdd5a2a8285b1b19dc" origin="Google Maven"/>
         </artifact>
         <artifact name="annotation-experimental-1.3.0.module">
            <sha256 value="5eebeaff01d042e06dcf292abf8964ad391e4b0159f0090f16253d6045d38da0" origin="Google Maven"/>
         </artifact>
      </component>
"""
            + anchor,
        )
        ElementTree.fromstring(new[metadata])
        feature = "feature/app-settings/src/main/"
        context = feature + "java/org/signal/appsettings/home/AppSettingsScreen.kt"
        strings = feature + "res/values/strings.xml"
        anchor = "        if (state.isPrimaryDevice) {"
        change(
            context,
            anchor,
            """        if (android.os.Build.VERSION.SDK_INT >= 29) {
          item {
            val host = androidx.compose.ui.platform.LocalContext.current
            Rows.TextRow(
              text = stringResource(R.string.AppSettingsScreen__channels),
              icon = SignalIcons.Devices.painter,
              onClick = {
                host.startActivity(android.content.Intent().setClassName(host.packageName, "org.privatechannels.app.ChannelsActivity"))
              },
              enabled = state.isRegisteredAndUpToDate,
              modifier = Modifier.testTag("row-channels")
            )
          }
        }

"""
            + anchor,
        )
        text = "    <!-- App settings row that opens linked devices -->"
        change(
            strings,
            text,
            '    <string name="AppSettingsScreen__channels">Channels</string>\n' + text,
        )
        manifest = "app/src/main/AndroidManifest.xml"
        anchor = (
            '        <activity\n            android:name=".components.webrtc.v2.WebRtcCallActivity"'
        )
        change(
            manifest,
            anchor,
            """        <activity
            android:name="org.privatechannels.app.ChannelsActivity"
            android:exported="false"
            android:configChanges="orientation|screenSize|smallestScreenSize|keyboardHidden|uiMode"
            android:theme="@style/Signal.DayNight.NoActionBar" />
"""
            + anchor,
        )
        for f in [manifest, strings]:
            ElementTree.fromstring(new[f])
        activity = (
            ROOT / "platforms/android/src/main/java/org/privatechannels/app/ChannelsActivity.java"
        ).read_text()
        # Enter the host's protected lifecycle. The base class checks the
        # current application state before invoking onCreate(Bundle, boolean).
        for before, after in [
            (
                "import android.app.Activity;",
                "import org.thoughtcrime.securesms.PassphraseRequiredActivity;",
            ),
            ("extends Activity {", "extends PassphraseRequiredActivity {"),
            ("void onCreate(Bundle savedState)", "void onCreate(Bundle savedState, boolean ready)"),
            (
                "private WebView web;",
                """private WebView web;
    private final ChannelsHostAccess access = new ChannelsHostAccess(this, this::releaseClient);""",
            ),
            (
                "super.onCreate(savedState);",
                """super.onCreate(savedState, ready);
        if (!access.begin()) return;""",
            ),
            (
                "web = new WebView(this);",
                """web = new WebView(this);
        if (!access.isolate(web)) return;""",
            ),
            (
                "if (web != null) web.onPause();",
                """access.pause();
        if (web != null) {
            web.setVisibility(View.INVISIBLE);
            web.onPause();
        }""",
            ),
            (
                "if (web != null) web.onResume();",
                """if (!access.resume()) return;
        if (web != null) {
            web.onResume();
            web.setVisibility(View.VISIBLE);
        }""",
            ),
            (
                "@Override protected void onDestroy() {",
                """@Override public void onMasterSecretCleared() {
        access.close();
        super.onMasterSecretCleared();
    }
    @Override protected void onDestroy() {
        access.dispose();""",
            ),
        ]:
            if activity.count(before) != 1:
                raise ValueError("Check Android host lifecycle integration")
            activity = activity.replace(before, after)
        new["app/src/main/java/org/privatechannels/app/ChannelsActivity.java"] = activity.encode()
        new["app/src/main/java/org/privatechannels/app/ChannelsHostAccess.java"] = (
            ROOT / "platforms/signal/android/ChannelsHostAccess.java"
        ).read_bytes()
        assets("app/src/main/assets/channels")
    elif repo == "Signal-iOS":
        src = "Signal/src/ViewControllers/AppSettings/"
        file = src + "AppSettingsViewController.swift"
        change(
            file,
            """        let isPrimaryDevice = db.read { tx in
            tsAccountManager.registrationState(tx: tx).isPrimaryDevice ?? false
        }""",
            """        let registration = db.read { tx in
            tsAccountManager.registrationState(tx: tx)
        }
        let isPrimaryDevice = registration.isPrimaryDevice ?? false""",
        )
        anchor = "        if isPrimaryDevice {\n            section1.add(.disclosureItem(\n                icon: .settingsLinkedDevices,"
        change(
            src + "AppSettingsViewController.swift",
            anchor,
            """        if #available(iOS 17.0, *), registration.isRegistered {
            section1.add(.disclosureItem(
                icon: .settingsLinkedDevices,
                withText: OWSLocalizedString("Channels", comment: "Settings menu item for encrypted broadcasts"),
                actionBlock: { [weak self] in
                    guard let self else { return }
                    let controller = ChannelsViewController()
                    controller.requireRegistration(changesNamed: .registrationStateDidChange) {
                        db.read { tx in tsAccountManager.registrationState(tx: tx).isRegistered }
                    }
                    self.navigationController?.pushViewController(controller, animated: true)
                },
            ))
        }
"""
            + anchor,
        )
        anchor = "    func resetAppData(keyFetcher: GRDBKeyFetcher) {"
        change(
            "Signal/AppLaunch/SignalApp.swift",
            anchor,
            anchor
            + """
        if #available(iOS 17.0, *) {
            ChannelsViewController.forgetLocalProfile()
        }
""",
        )
        for name in ["ChannelsViewController.swift", "ChannelsLifecycle.swift"]:
            new[src + name] = (ROOT / "platforms/ios" / name).read_bytes()
        new["Signal/PrivateChannelsClient.html"] = (
            ROOT / "build/ios/PrivateChannelsClient.html"
        ).read_bytes()
    elif repo == "Signal-Desktop":
        main = "app/main.main.ts"
        anchor = "import { createTemplate } from './menu.std.ts';"
        change(
            main,
            anchor,
            anchor + "\nimport { openChannels, closeChannels } from './channels.main.ts';",
        )
        anchor = "  addSetupMenuItems: () => void;"
        change(
            "ts/window.d.ts",
            anchor,
            anchor
            + "\n  setChannelsReady: (value: boolean) => void;"
            + "\n  eraseChannels: () => Promise<void>;",
        )
        anchor = "  addSetupMenuItems: () => ipc.send('add-setup-menu-items'),"
        change(
            "ts/windows/main/phase0-sandbox.sandbox.ts",
            anchor,
            anchor
            + "\n  setChannelsReady: value => ipc.send('channels:ready', value === true),"
            + "\n  eraseChannels: () => ipc.invoke('channels:erase'),",
        )
        anchor = "    const shouldDownloadBackup ="
        change(
            "ts/textsecure/AccountManager.preload.ts",
            anchor,
            """    // A new identity must never inherit another account's local vault.
    // This comparison stays inside Signal. No identifier crosses the IPC.
    if (previousAci !== ourAci) {
      await window.IPC.eraseChannels();
    }

"""
            + anchor,
        )
        anchor = "  try {\n    await deleteAllLogs();"
        change(
            "ts/shims/deleteAllData.preload.ts",
            anchor,
            """  try {
    await window.IPC.eraseChannels();
  } catch {
    // A failure in this partition must not skip Signal's deletion steps.
    log.error('Channels partition cleanup could not be started');
  }

"""
            + anchor,
        )
        anchor = "async function startApp(): Promise<void> {"
        change("ts/background.preload.ts", anchor, anchor + "\n  let channelsUnlinking = false;")
        anchor = "    initializeRedux(getParametersForRedux());"
        change(
            "ts/background.preload.ts",
            anchor,
            anchor
            + """

    // Keep registration and account identifiers inside Signal. Only send
    // the availability bit to the host process, never to the Channels view.
    let lastChannelsReady = false;
    const syncChannelsMenu = () => {
      const { appView } = window.reduxStore.getState().app;
      const registered = Registration.isDone();
      if (!registered) {
        channelsUnlinking = false;
      }
      const active = appView === AppViewType.Inbox && registered && !channelsUnlinking;
      if (active !== lastChannelsReady) {
        lastChannelsReady = active;
        window.IPC.setChannelsReady(active);
      }
    };
    window.reduxStore.subscribe(syncChannelsMenu);
    syncChannelsMenu();""",
        )
        anchor = "  async function unlinkAndDisconnect(): Promise<void> {"
        change(
            "ts/background.preload.ts",
            anchor,
            anchor + "\n    channelsUnlinking = true;\n    window.IPC.setChannelsReady(false);",
        )
        anchor = "function setupMenu(options?: Partial<CreateTemplateOptionsType>) {"
        change(
            main,
            anchor,
            """function updateChannelsAccess(active: boolean) {
  if (!active) {
    closeChannels();
  }
  if (active === channelsReady) {
    return;
  }
  channelsReady = active;
  if (mainWindow && !mainWindow.isDestroyed() && menuOptions) {
    setupMenu({ includeSetup: menuOptions.includeSetup });
  }
}

"""
            + anchor,
        )
        anchor = "let menuOptions: CreateTemplateOptionsType | undefined;"
        change(main, anchor, anchor + "\nlet channelsReady = false;")
        anchor = "ipc.on('remove-setup-menu-items', () => {"
        change(
            main,
            anchor,
            """function isChannelsHost(
  event: IpcMainEvent | Electron.IpcMainInvokeEvent
): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  const source = mainWindow.webContents;
  return !source.isDestroyed() &&
    event.sender === source && event.senderFrame === source.mainFrame;
}

let channelsRequest = 0;
let channelsErasing: Promise<void> | undefined;
function eraseChannelsPartition(): Promise<void> {
  updateChannelsAccess(false);
  if (channelsErasing) {
    return channelsErasing;
  }
  // Mark pending durably before accepting a new account. A failed erase
  // keeps Channels unavailable and can be retried on the next startup.
  if (!userConfig.get('channelsErasePending')) {
    userConfig.set('channelsErasePending', true);
  }
  channelsErasing = (async () => {
    const isolated = session.fromPartition('persist:channels-1', { cache: false });
    isolated.setSpellCheckerEnabled(false);
    isolated.setSpellCheckerLanguages([]);
    await isolated.clearStorageData();
    await isolated.clearCache();
    userConfig.set('channelsErasePending', undefined);
  })().catch(() => {
    log.error('Channels partition cleanup incomplete');
  }).finally(() => {
    channelsErasing = undefined;
  });
  return channelsErasing;
}

ipc.handle('channels:erase', event => {
  if (!isChannelsHost(event)) {
    throw new Error('Unexpected Channels cleanup source');
  }
  channelsRequest += 1;
  return eraseChannelsPartition();
});

ipc.on('channels:ready', (event, value: unknown) => {
  if (!isChannelsHost(event)) {
    return;
  }
  channelsRequest += 1;
  if (value === true && userConfig.get('channelsErasePending')) {
    const request = channelsRequest;
    drop(eraseChannelsPartition().then(() => {
      if (request === channelsRequest && isChannelsHost(event) &&
          !userConfig.get('channelsErasePending')) {
        updateChannelsAccess(true);
      }
    }));
    return;
  }
  updateChannelsAccess(value === true);
});

"""
            + anchor,
        )
        anchor = "  mainWindow.on('closed', () => {"
        change(
            main,
            anchor,
            """  mainWindow.on('hide', closeChannels);
  mainWindow.on('closed', closeChannels);
  const resetChannelsAccess = () => {
    channelsRequest += 1;
    updateChannelsAccess(false);
  };
  mainWindow.webContents.on('did-navigate', resetChannelsAccess);
  mainWindow.webContents.on('render-process-gone', resetChannelsAccess);
  mainWindow.webContents.on('destroyed', () => {
    channelsRequest += 1;
    channelsReady = false;
  });
"""
            + anchor,
        )
        anchor = "electronProtocol.registerSchemesAsPrivileged(["
        change(
            main,
            anchor,
            anchor
            + """
  {
    scheme: 'channellocal',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },""",
        )
        anchor = "  const menu = Menu.buildFromTemplate(template);"
        change(
            main,
            anchor,
            """  if (menuOptions.includeSetup || !channelsReady) {
    closeChannels();
  }
  const fileMenu = template.find(
    item => item.label === getResolvedMessagesLocale().i18n('icu:mainMenuFile')
  );
  if (channelsReady && !menuOptions.includeSetup && fileMenu && Array.isArray(fileMenu.submenu)) {
    fileMenu.submenu.unshift({
      label: 'Channels',
      click: () => {
        if (channelsReady && !menuOptions?.includeSetup &&
            mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
          openChannels(join(rootDir, 'channels'));
        }
      },
    });
  }
"""
            + anchor,
        )
        anchor = '      "about.html",'
        change("package.json", anchor, anchor + '\n      "channels/**",')
        json.loads(new["package.json"])
        new["app/channels.main.ts"] = (ROOT / "platforms/desktop/window.ts").read_bytes()
        assets("channels")
    with tempfile.TemporaryDirectory(dir=ROOT / "build") as tmp:
        for data in [old, new]:
            for name, contents in data.items():
                path = Path(tmp) / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(contents)
            if data is old:
                git(tmp, "init", "-q")
                git(tmp, "add", ".")
                git(
                    tmp,
                    "-c",
                    "user.name=Build",
                    "-c",
                    "user.email=build@example.invalid",
                    "commit",
                    "--quiet",
                    "-m",
                    "baseline",
                )
        git(tmp, "add", ".")
        patch = ROOT / "build/patches" / (repo + ".patch")
        patch.write_bytes(git(tmp, "diff", "--cached", "--binary", "--no-ext-diff", raw=True))
        git(base, "apply", "--check", str(patch))
        print(repo, head, "git apply --check OK", len(new), "files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("checkouts", type=Path, help="parent directory of clean Signal checkouts")
    args = parser.parse_args()
    (ROOT / "build/patches").mkdir(parents=True, exist_ok=True)
    for name in ["Signal-Android", "Signal-iOS", "Signal-Desktop"]:
        generate(args.checkouts.resolve(), name)
