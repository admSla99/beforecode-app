// A browser for the page of a paired device: the Chromium of Electron with one
// plain page, which has no bridge and nothing of the app.
const { app, BrowserWindow } = require("electron");

app.setPath("userData", process.env.BROWSER_DATA);
void app.whenReady().then(() => new BrowserWindow({ width: 1000, height: 720, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } }).loadURL(process.env.BROWSER_URL));
