// Appli Windows / Linux : une fenêtre qui affiche l'interface (dist/) et
// parle à Ollama sur http://localhost:11434.
const { app, BrowserWindow, protocol, net, session, shell, ipcMain, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const DIST = path.join(__dirname, '..', 'dist');

// AppImage sur Ubuntu 24.04+ : AppArmor bloque le bac à sable de Chromium et
// l'appli ne démarre pas. L'interface n'affiche que du contenu local, on le
// désactive donc uniquement dans ce cas (le paquet .deb n'est pas concerné).
if (process.platform === 'linux' && process.env.APPIMAGE) {
  app.commandLine.appendSwitch('no-sandbox');
}

// Schéma app:// : l'interface est servie comme un vrai site sécurisé.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

function serveDist() {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    let rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST) || !fs.existsSync(file)) {
      return new Response('Introuvable', { status: 404 });
    }
    return net.fetch(pathToFileURL(file).toString());
  });
}

// Ollama refuse les origines inconnues : pour ses adresses, on retire
// l'en-tête Origin à l'envoi et on autorise la réponse côté fenêtre.
function allowOllamaCors() {
  const filter = { urls: ['http://*/*', 'https://*/*'] };
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, cb) => {
    const headers = { ...details.requestHeaders };
    delete headers.Origin;
    delete headers.origin;
    cb({ requestHeaders: headers });
  });
  session.defaultSession.webRequest.onHeadersReceived(filter, (details, cb) => {
    const headers = { ...details.responseHeaders };
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase().startsWith('access-control-')) delete headers[k];
    }
    headers['Access-Control-Allow-Origin'] = ['*'];
    headers['Access-Control-Allow-Headers'] = ['*'];
    headers['Access-Control-Allow-Methods'] = ['GET, POST, DELETE, OPTIONS'];
    cb({ responseHeaders: headers });
  });
}

// Cherche l'exécutable d'Ollama aux emplacements habituels.
function findOllama() {
  const candidates = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'));
    if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, 'Ollama', 'ollama.exe'));
  } else {
    // l'appli lancée depuis le menu n'a pas toujours /usr/local/bin dans son PATH
    candidates.push('/usr/local/bin/ollama', '/usr/bin/ollama', path.join(process.env.HOME || '', '.local', 'bin', 'ollama'));
  }
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'ollama'; // dans le PATH
}

function startOllama() {
  return new Promise((resolve) => {
    try {
      const child = spawn(findOllama(), ['serve'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => resolve(false));
      child.unref();
      setTimeout(() => resolve(true), 300);
    } catch {
      resolve(false);
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 380,
    minHeight: 500,
    title: 'IA Locale',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // autorise http://IP-du-PC:11434 si Ollama tourne sur une autre machine
      allowRunningInsecureContent: true,
    },
  });
  // Les liens s'ouvrent dans le navigateur, pas dans l'appli.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });
  win.loadURL('app://ia/index.html');
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  serveDist();
  allowOllamaCors();
  ipcMain.handle('ollama:start', () => startOllama());
  ipcMain.handle('open-external', (_e, url) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
