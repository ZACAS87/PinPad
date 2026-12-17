const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snip', {
  getImage: () => ipcRenderer.invoke('snip:image'),
  done: (rect) => ipcRenderer.send('snip:done', rect),
  cancel: () => ipcRenderer.send('snip:cancel')
});
