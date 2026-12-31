const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snip', {
  onShow: (cb) => ipcRenderer.on('snip:show', (_e, picture) => cb(picture)),
  onShown: (cb) => ipcRenderer.on('snip:shown', () => cb()),
  onClear: (cb) => ipcRenderer.on('snip:clear', () => cb()),
  step: (name) => ipcRenderer.send('snip:step', name),
  done: (rect) => ipcRenderer.send('snip:done', rect),
  cancel: () => ipcRenderer.send('snip:cancel')
});
