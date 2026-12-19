const { app, BrowserWindow, session, Menu, shell } = require("electron");
const path = require("path");
const fs = require("fs");

const HALL_URL =
  process.env.ORION_HALL_URL ||
  "https://play.orionstars.vip/hot_play/orionstars777/";

const coachSrc = fs.readFileSync(path.join(__dirname, "coach_v8.js"), "utf8");
const parentSrc = fs.readFileSync(path.join(__dirname, "coach_parent.js"), "utf8");

/* Session ledger (coach hub) on the abliterated node. */
const HUB_DEFAULT =
  process.env.ORION_COACH_HUB || "https://abliterated.tail426e74.ts.net/coach";
const HUB_TOKEN =
  process.env.ORION_COACH_TOKEN || "pE0w-TQ7GRucYCRDl7wnvStfr5EizI2s8W1P0UubfII";

function bootPayload() {
  return (
    "window.__ORION_COACH_HUB=" +
    JSON.stringify(HUB_DEFAULT) +
    ";\nwindow.__ORION_COACH_TOKEN=" +
    JSON.stringify(HUB_TOKEN) +
    ";\nwindow.__ORION_COACH_SRC=" +
    JSON.stringify(coachSrc) +
    ";\n" +
    parentSrc
  );
}

function injectCoach(webContents) {
  if (!webContents || webContents.isDestroyed()) return;
  webContents
    .executeJavaScript(bootPayload(), true)
    .catch(() => {});
}

function guidePath() {
  return path.join(__dirname, "COACH_GUIDE.html");
}

function openCoachGuide() {
  const p = guidePath();
  if (!fs.existsSync(p)) return;
  const win = new BrowserWindow({
    width: 980,
    height: 860,
    minWidth: 640,
    minHeight: 480,
    title: "Orion Coach — Guide",
    autoHideMenuBar: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  win.loadFile(p);
  win.setMenuBarVisibility(true);
}

function installAppMenu() {
  const help = {
    label: "Help",
    submenu: [
      {
        label: "Coach guide",
        accelerator: "F1",
        click: () => openCoachGuide(),
      },
      {
        label: "Coach guide in default browser",
        click: () => {
          const p = guidePath();
          if (fs.existsSync(p)) shell.openPath(p);
        },
      },
      { type: "separator" },
      {
        label: "Reload hall",
        accelerator: "CmdOrCtrl+Shift+R",
        click: () => {
          const w = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
          if (w && !w.isDestroyed()) w.webContents.reloadIgnoringCache();
        },
      },
    ],
  };
  const template =
    process.platform === "darwin"
      ? [{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, help]
      : [{ role: "fileMenu" }, { role: "viewMenu" }, help];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1366,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: "Orion Stars Coach",
    autoHideMenuBar: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webviewTag: false,
      partition: "persist:orion-coach",
    },
  });

  win.webContents.setUserAgent(
  win.webContents.getUserAgent() + " OrionCoachDesktop/1.0"
  );

  let injected = false;
  function injectOnce() {
    if (injected) return;
    injected = true;
    injectCoach(win.webContents);
  }
  win.webContents.on("did-finish-load", injectOnce);

  win.loadURL(HALL_URL);
}

app.whenReady().then(() => {
  installAppMenu();
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) =>
    cb(true)
  );
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});