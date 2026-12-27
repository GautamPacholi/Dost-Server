const { app, BrowserWindow, ipcMain, shell, clipboard, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { Engine, describe } = require('./lib/engine');
const { translate } = require('./ui/strings');

const LINKS = { eula: 'https://aka.ms/MinecraftEULA', playit: 'https://playit.gg/download', serverFile: 'https://www.minecraft.net/download/server' };
let win, engine, quitting = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1000, height: 740, minWidth: 820, minHeight: 600, backgroundColor: '#FFFAF0', title: 'Dost Server', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Closing the window while friends are playing would throw them out, so ask first.
  win.on('close', (e) => {
    if (quitting || engine.state === 'off') return;
    e.preventDefault();
    askQuit();
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

let asking = false;
async function askQuit() {
  if (asking) return;
  asking = true;
  const t = (k) => translate(engine.settings.language, k);
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: [t('quitYes'), t('quitNo')], defaultId: 1, cancelId: 1,
    message: t('quitTitle'), detail: t('quitText'),
  });
  asking = false;
  if (response !== 0) return;
  quitting = true;
  await engine.stop();
  app.quit();
}

const handle = (name, fn) => ipcMain.handle(name, async (_e, arg) => {
  try { return { ok: true, value: await fn(arg) }; } catch (e) {
    console.error(e);
    return { ok: false, error: describe(e) };
  }
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    engine = new Engine(app.getPath('userData') + '/data', global.dostTest || {});
    const tell = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };
    engine.on('change', (s) => tell('change', s));
    engine.on('log', (l) => tell('log', l));
    handle('get', () => ({ ...engine.snapshot(), log: engine.log }));
    handle('versions', async () => (await engine.versions()).map((v) => v.id));
    handle('save', (s) => {
      if (engine.state !== 'off') {
        // While running, only the saved invite address may change.
        return engine.saveSettings({ inviteAddress: s.inviteAddress ?? engine.settings.inviteAddress });
      }
      return engine.saveSettings(s);
    });
    handle('language', (language) => engine.saveSettings({ language }));
    handle('eula', () => engine.acceptEula());
    handle('start', () => { engine.start(); });
    handle('stop', () => { engine.stop(); });
    handle('backup', async () => path.basename(await engine.backup()));
    handle('copy', (t) => clipboard.writeText(String(t)));
    handle('link', (k) => { if (LINKS[k]) return shell.openExternal(LINKS[k]); });
    handle('plugins', () => engine.pluginList());
    handle('searchPlugins', (q) => engine.searchPlugins(q));
    handle('installPlugin', (id) => engine.installPlugin(id));
    handle('removePlugin', async (file) => shell.trashItem(await engine.pluginPath(file)));
    handle('openPlugins', () => { fs.mkdirSync(engine.pluginsDir, { recursive: true }); return shell.openPath(engine.pluginsDir); });
    handle('readConfig', () => engine.readConfig());
    handle('saveConfig', (text) => engine.saveConfig(text));
    handle('files', () => engine.localFiles());
    handle('openFiles', async () => { await engine.localFiles(); return shell.openPath(engine.filesDir); });
    handle('folder', () => { const d = path.join(engine.dir, 'backups'); fs.mkdirSync(d, { recursive: true }); return shell.openPath(d); });
    if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    else Menu.setApplicationMenu(null);
    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
  });
  app.on('before-quit', (e) => { if (!quitting && engine && engine.state !== 'off') { e.preventDefault(); askQuit(); } });
  app.on('window-all-closed', () => app.quit());
}
