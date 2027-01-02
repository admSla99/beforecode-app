// The main process of the BeforeCode Desktop app (ADR 0100).
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, type IpcMainInvokeEvent, type Tray } from "electron";
import electronUpdater from "electron-updater";
import { eventChannel, type Calls } from "@shared/api";
import { updateEvent } from "@shared/update";
import { scheme, serve } from "./assets";
import { userConfigDir } from "./config";
import { Devices } from "./devices/devices";
import { DeviceServer } from "./devices/server";
import type { Emit } from "./emit";
import { handleCalls, handleUpdates } from "./ipc";
import { Service } from "./service";
import { appDir, devicesPath, readSettings, settingsPath } from "./settings";
import { createTray } from "./tray";
import { runsAsAppImage, Updates } from "./update";
import { createWindow, isAppPage, openExternal } from "./window";

/** The built page. */
const page = join(import.meta.dirname, "../renderer");
const configDir = userConfigDir(process.env, process.platform, homedir());
// Chromium's own files go beside the settings, not among them.
app.setPath("userData", join(appDir(configDir), "chromium"));
protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true } }]);

// One app for each user: a second one would work on the same plans. It shows
// the window of the first instead. The lock belongs to the folder above.
const first = app.requestSingleInstanceLock();
if (!first) app.exit();

let window: BrowserWindow | null = null;
/** Kept here: without a reference the icon goes away. */
let tray: Tray | null = null;
let service: Service | null = null;
let updates: Updates | null = null;
/** Answers the paired devices; null while that is off. */
let devices: DeviceServer | null = null;
let closing: "no" | "stopping" | "stopped" = "no";

const emit: Emit = (name, data) => {
  if (window && !window.isDestroyed()) window.webContents.send(eventChannel(name), data);
  devices?.emit(name, data);
};

/** answerDevices lets paired devices in, when the settings say so. Without the port the app goes on. */
async function answerDevices(running: Service): Promise<void> {
  const settings = settingsPath(configDir);
  const access = readSettings(settings).devices;
  if (!access) return;
  const server = new DeviceServer({ ...access, service: running, devices: await Devices.read(devicesPath(settings)), repositories: () => readSettings(settings).repositories, page });
  if (closing !== "no") return;
  devices = server;
  await server.start().catch((e: unknown) => {
    devices = null;
    console.error("the app does not answer paired devices:", e);
  });
}

/** show opens the window again, or brings it to the front. */
function show(): void {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/**
 * hide closes the window for the person. The page stays as it is, with what
 * they typed, and the work goes on (ADR 0110). Without a repository there is
 * nothing to go on with, so the app ends.
 */
function hide(event: Electron.Event): void {
  if (closing !== "no") return;
  event.preventDefault();
  if (!readSettings(settingsPath(configDir)).repository) return app.quit();
  window?.hide();
  void service?.SetFocused(false);
}

async function choose(): Promise<string> {
  if (!window) return "";
  const { filePaths } = await dialog.showOpenDialog(window, { title: "Open a repository", properties: ["openDirectory"] });
  return filePaths[0] ?? "";
}

/** realPath is path without its links, or as it is when that fails. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// An installed app updates itself from the releases of this repository. One
// from the source does not; only a test gives it a feed, which an installed
// app never reads.
const testFeed = app.isPackaged ? undefined : process.env.BFC_TEST_UPDATE_CONFIG;
function appUpdater() {
  if (process.platform === "darwin" || !(app.isPackaged || testFeed)) return null;
  // autoUpdater goes by the file package-type, which packing the .deb writes
  // into the folder that the AppImage is packed from too.
  const updater = runsAsAppImage(process.env, realPath(process.execPath), realPath) ? new electronUpdater.AppImageUpdater() : electronUpdater.autoUpdater;
  if (testFeed) {
    updater.forceDevUpdateConfig = true;
    updater.updateConfigPath = testFeed;
  }
  return updater;
}

const trusted = (event: IpcMainInvokeEvent) => !!window && event.senderFrame === window.webContents.mainFrame && isAppPage(event.senderFrame.url);

/** start answers the calls of the window, before it opens. */
function start(): void {
  const running = new Service({ settings: settingsPath(configDir), choose, emit });
  service = running;
  updates = new Updates({
    updater: appUpdater(),
    emit: (state) => {
      if (window && !window.isDestroyed()) window.webContents.send(updateEvent, state);
    },
    running: () => running.RunningTurns(),
    stop: async () => {
      await devices?.stop();
      const resume = await running.StopForRestart();
      closing = "stopped"; // the quit of the installer has nothing left to wait for
      return () => {
        closing = "no";
        resume();
        void answerDevices(running);
      };
    },
  });

  void running.ResumeWork();
  running.OpenAgain();
  void answerDevices(running);

  const calls: Calls = Object.assign(running, {
    OpenURL: openExternal,
    CopyText: async (text: string) => clipboard.writeText(text),
    Quit: async () => app.quit(),
  });
  handleCalls<IpcMainInvokeEvent>((channel, listener) => ipcMain.handle(channel, listener), calls, trusted);
  handleUpdates<IpcMainInvokeEvent>((channel, listener) => ipcMain.handle(channel, listener), updates, trusted);
}

app.on("second-instance", () => {
  // Started again while it ends: it starts anew when it has ended.
  if (closing === "no") show();
  else app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : {});
});
app.on("activate", show); // the icon in the Dock of macOS

// Only Quit ends the app. It stops a running turn of Claude and of the First
// mate first; the Crewmates go on at the next start.
app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  if (closing === "stopped") return;
  event.preventDefault();
  if (closing === "stopping") return;
  closing = "stopping";
  window?.hide();
  tray?.destroy();
  // The devices first: a call of one would write while the app ends.
  void Promise.resolve(devices?.stop())
    .then(() => service?.StopAll())
    .finally(() => {
      closing = "stopped";
      app.quit();
    });
});

void app.whenReady().then(() => {
  if (!first) return;
  start();
  // The default menu is one for developers; macOS needs it to copy and paste.
  if (app.isPackaged && process.platform !== "darwin") Menu.setApplicationMenu(null);
  protocol.handle(scheme, (request) => serve(page, request.url));
  const shown = createWindow();
  window = shown;
  shown.on("close", hide);
  shown.on("closed", () => (window = null));
  tray = createTray(show, () => app.quit());
  updates?.start();
});
