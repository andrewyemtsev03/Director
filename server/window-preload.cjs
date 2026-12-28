// The little the page may ask of Director's own window.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desk', {
  key: (k) => ipcRenderer.invoke('desk:key', String(k)), // false if another program has it
  shot: () => ipcRenderer.invoke('desk:shot'), ready: () => ipcRenderer.send('desk:ready'), done: () => ipcRenderer.send('desk:done'),
});
