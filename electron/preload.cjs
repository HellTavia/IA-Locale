const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  platform: process.platform, // 'win32' ou 'linux'
  startOllama: () => ipcRenderer.invoke('ollama:start'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
});
