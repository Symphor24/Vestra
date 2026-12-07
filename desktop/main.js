// Vestra desktop: a window onto the deployed site. Pages are server-rendered with
// server-side secrets, so they cannot be bundled into the app.
import { app, BrowserWindow, Menu, shell } from "electron";

const APP_URL = process.argv.includes("--dev") ? "http://localhost:3000" : "https://vestra-official.netlify.app";
const APP_ORIGIN = new URL(APP_URL).origin;

const isInternal = (url) => {
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
};

const openExternal = (url) => {
  if (/^(https?|mailto):/.test(url)) shell.openExternal(url);
};

const offlinePage = (detail) =>
  "data:text/html;charset=utf-8," +
  encodeURIComponent(`<!DOCTYPE html><html lang="fr"><meta charset="utf-8"><title>Vestra (hors ligne)</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#0B1220;color:#E6EDF7;font:16px system-ui,sans-serif">
<div style="text-align:center"><h1 style="font-size:22px">Impossible de joindre Vestra</h1>
<p style="opacity:.7">Vérifiez votre connexion Internet. (${detail})</p>
<button onclick="location.href='${APP_URL}'" style="padding:10px 20px;border:0;border-radius:8px;background:#C8F169;color:#0B1220;font-weight:600;cursor:pointer">Réessayer</button></div></body></html>`);

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 380,
    minHeight: 600,
    backgroundColor: "#0B1220",
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });

  win.once("ready-to-show", () => win.show());

  // New windows (target=_blank, window.open): internal ones stay in this window, the rest go to the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternal(url)) win.loadURL(url);
    else openExternal(url);
    return { action: "deny" };
  });

  // Same-window navigation off the site goes to the system browser instead.
  const guard = (event, url) => {
    if (isInternal(url)) return;
    event.preventDefault();
    openExternal(url);
  };
  win.webContents.on("will-navigate", guard);
  win.webContents.on("will-redirect", guard);

  win.webContents.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
    // -3 = navigation aborted (normal when a link is clicked mid-load).
    if (isMainFrame && code !== -3 && isInternal(url)) win.loadURL(offlinePage(description));
  });

  win.loadURL(APP_URL);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  Menu.setApplicationMenu(null);
  app.whenReady().then(createWindow);
  app.on("window-all-closed", () => app.quit());
}
