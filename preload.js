const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pinpad', {
  loadNotes: () => ipcRenderer.invoke('notes:load'),
  saveNotes: (data) => ipcRenderer.invoke('notes:save', data),
  saveNotesSync: (data) => ipcRenderer.sendSync('notes:saveSync', data),
  backupNotes: () => ipcRenderer.invoke('notes:backup'),
  copyImage: (url) => ipcRenderer.send('image:copy', url),
  getState: () => ipcRenderer.invoke('win:state'),
  setPin: (on) => ipcRenderer.invoke('win:pin', on),
  setOpacity: (v) => ipcRenderer.invoke('win:opacity', v),
  minimize: () => ipcRenderer.send('win:minimize'),
  close: () => ipcRenderer.send('win:close'),
  exportNote: (payload) => ipcRenderer.invoke('note:export', payload),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.send('update:install'),
  onUpdateReady: (cb) => ipcRenderer.on('update-ready', (_e, v) => cb(v)),
  sendShift: (down) => ipcRenderer.send('shift', down),
  sendShiftChord: () => ipcRenderer.send('shift-chord'),
  onPassThrough: (cb) => ipcRenderer.on('passthrough', (_e, on) => cb(on)),
  snip: () => ipcRenderer.send('snip:start'),
  onSnipStart: (cb) => ipcRenderer.on('snip-start', () => cb()),
  onSnipImage: (cb) => ipcRenderer.on('snip-image', (_e, url) => cb(url)),
  onSnipError: (cb) => ipcRenderer.on('snip-error', () => cb()),
  onPinChanged: (cb) => ipcRenderer.on('pin-changed', (_e, v) => cb(v)),
  onFocusEditor: (cb) => ipcRenderer.on('focus-editor', () => cb())
});
