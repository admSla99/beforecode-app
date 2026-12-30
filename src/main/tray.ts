/// <reference types="electron-vite/node" />
import { Menu, nativeImage, Tray } from "electron";
import icon from "../../build/icon.png?asset";

/**
 * createTray puts the app beside the clock, where it stays while its window is
 * closed (ADR 0110). Where the desktop has no tray it shows nothing, and is no error.
 */
export function createTray(open: () => void, quit: () => void): Tray {
  const size = process.platform === "darwin" ? 18 : 32;
  const tray = new Tray(nativeImage.createFromPath(icon).resize({ width: size, height: size, quality: "best" }));
  tray.setToolTip("BeforeCode Preview");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open BeforeCode", click: open },
      { type: "separator" },
      { label: "Quit BeforeCode", click: quit },
    ]),
  );
  // Elsewhere than on Windows a click opens the menu.
  if (process.platform === "win32") tray.on("click", open);
  return tray;
}
