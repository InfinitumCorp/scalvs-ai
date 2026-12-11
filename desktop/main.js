// SCALVS.ai desktop: a secure window onto https://scalvs.app. The app itself
// is the live site, so it updates with every deploy. Only scalvs.app pages and the Cumulus ID
// sign-in pages open inside the window (so "Sign in" and "Create a Cumulus ID" come back to the
// app signed in); every other link opens in the system browser.
const { app, BrowserWindow, shell, Menu, session } = require('electron');
const path = require('node:path');

const HOME = 'https://scalvs.app/#/command';
const { isAllowed, opensInApp, isLocalPage, mayGrant } = require('./hosts.js');
const OFFLINE = path.join(__dirname, 'offline.html');

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 380, minHeight: 560,
    title: 'SCALVS.ai',
    backgroundColor: '#ffffff',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  win.loadURL(HOME);
  // Offline or the site unreachable: show a retry page instead of a blank window.
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (isMain && code !== -3) win.loadFile(OFFLINE, { query: { url: url || HOME } });
  });
  guard(win.webContents);
}

// Same rules for the main window and any scalvs.app popup it opens: popups only for scalvs.app;
// same-window navigation may also go to the Cumulus ID sign-in pages (the account bar signs in
// with location.assign, and the issuer redirects back to scalvs.app signed in). Everything else,
// including connector OAuth, opens in the system browser.
function guard(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowed(url)) return { action: 'allow' };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const keepInApp = (e, url) => {
    if (opensInApp(url) || isLocalPage(url, OFFLINE)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  };
  contents.on('will-navigate', keepInApp);
  contents.on('will-redirect', (e, url, _inPlace, isMainFrame) => { if (isMainFrame) keepInApp(e, url); });
  contents.on('did-create-window', (child) => guard(child.webContents));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  // Only scalvs.app, and only the microphone (voice input) and writing the clipboard (Copy, share links).
  // The frame that asks must be scalvs.app too, not just the page it sits in.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(mayGrant(permission, wc.getURL(), details));
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Go', submenu: [
      { label: 'New task', accelerator: 'CmdOrCtrl+N', click: () => win?.loadURL(HOME) },
      { label: 'Automations', click: () => win?.loadURL('https://scalvs.app/#/automations') },
      { label: 'Connect', click: () => win?.loadURL('https://scalvs.app/#/connect') },
      { type: 'separator' },
      { label: 'Back', accelerator: 'Alt+Left', click: () => win?.webContents.navigationHistory.goBack() },
    ] },
    { role: 'windowMenu' },
  ]));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
