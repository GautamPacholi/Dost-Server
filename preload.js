const { contextBridge, ipcRenderer } = require('electron');
const calls = ['get', 'versions', 'save', 'language', 'eula', 'start', 'stop', 'backup', 'copy', 'link', 'folder', 'files', 'openFiles', 'plugins', 'searchPlugins', 'installPlugin', 'removePlugin', 'openPlugins', 'readConfig', 'saveConfig'];
const api = {};
for (const c of calls) api[c] = (arg) => ipcRenderer.invoke(c, arg);
api.onChange = (fn) => ipcRenderer.on('change', (_e, s) => fn(s));
api.onLog = (fn) => ipcRenderer.on('log', (_e, l) => fn(l));
contextBridge.exposeInMainWorld('dost', api);
