const { app, BrowserWindow, ipcMain, globalShortcut, dialog, screen, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

// Only one PinPad at a time; a second launch just brings the first forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const dataDir = () => app.getPath('userData');
const notesFile = () => path.join(dataDir(), 'notes.json');
const stateFile = () => path.join(dataDir(), 'window.json');

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Write to a temp file then rename, so a crash mid-save never corrupts notes.
function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

let win;
let state = { width: 420, height: 540, pinned: true, opacity: 1 };

function onScreen(b) {
  if (b.x === undefined || b.y === undefined) return false;
  return screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x + 60 > a.x && b.x < a.x + a.width - 60 && b.y >= a.y - 10 && b.y < a.y + a.height - 40;
  });
}

function saveState() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  const b = win.getBounds();
  Object.assign(state, b);
  writeJSON(stateFile(), state);
}

function applyPin(pinned) {
  state.pinned = pinned;
  // 'screen-saver' level keeps it above normal and most "always on top" windows.
  win.setAlwaysOnTop(pinned, 'screen-saver');
  win.webContents.send('pin-changed', pinned);
  saveState();
}

function createWindow() {
  state = Object.assign(state, readJSON(stateFile(), {}));
  const opts = {
    width: state.width,
    height: state.height,
    minWidth: 240,
    minHeight: 150,
    frame: false,
    backgroundColor: '#1d1f23',
    title: 'PinPad',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  };
  if (onScreen(state)) { opts.x = state.x; opts.y = state.y; }

  win = new BrowserWindow(opts);
  win.setOpacity(Math.min(1, Math.max(0.25, state.opacity || 1)));
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    applyPin(state.pinned !== false);
  });

  let t;
  const later = () => { clearTimeout(t); t = setTimeout(saveState, 400); };
  win.on('move', later);
  win.on('resize', later);
  win.on('close', saveState);

  setupSpellcheck();

  // Links open in the default browser, never inside PinPad.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) require('electron').shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------- Spell check ----------
// Uses Windows' own spell checker (same dictionary as Word/Edge on that PC).
// Prefers South African / British English if Windows has them.
function setupSpellcheck() {
  const ses = win.webContents.session;
  try {
    const available = ses.availableSpellCheckerLanguages || [];
    const wanted = ['en-ZA', 'en-GB', 'en-US'].filter(l => available.includes(l));
    if (wanted.length) ses.setSpellCheckerLanguages(wanted.slice(0, 1));
  } catch { /* Windows picks the language from its own settings */ }

  // Right-click menu: suggestions for misspelled words, plus cut/copy/paste.
  win.webContents.on('context-menu', (_e, p) => {
    const items = [];
    if (p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 6)) {
        items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
      }
      if (!p.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
      items.push({ type: 'separator' });
      items.push({
        label: `Add "${p.misspelledWord}" to dictionary`,
        click: () => ses.addWordToSpellCheckerDictionary(p.misspelledWord)
      });
      items.push({ type: 'separator' });
    }
    if (p.isEditable) {
      items.push(
        { role: 'cut', enabled: p.editFlags.canCut },
        { role: 'copy', enabled: p.editFlags.canCopy },
        { role: 'paste', enabled: p.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll' }
      );
    } else if (p.selectionText) {
      items.push({ role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

// ---------- IPC ----------
ipcMain.handle('notes:load', () => readJSON(notesFile(), null));
ipcMain.handle('notes:save', (_e, data) => { writeJSON(notesFile(), data); return true; });
ipcMain.on('notes:saveSync', (e, data) => {
  try { writeJSON(notesFile(), data); e.returnValue = true; } catch { e.returnValue = false; }
});

ipcMain.handle('win:state', () => ({ pinned: state.pinned, opacity: state.opacity || 1, dataDir: dataDir(), version: app.getVersion() }));
ipcMain.handle('win:pin', (_e, pinned) => { applyPin(!!pinned); return state.pinned; });
ipcMain.handle('win:opacity', (_e, v) => {
  const o = Math.min(1, Math.max(0.25, Number(v) || 1));
  state.opacity = o;
  if (!ghosted) win.setOpacity(o);
  saveState();
  return o;
});
ipcMain.on('win:minimize', () => win.minimize());
ipcMain.on('win:close', () => win.close());

ipcMain.handle('note:export', async (_e, { title, text, html }) => {
  const safe = (title || 'note').replace(/[^\w\- ]+/g, '').trim() || 'note';
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Export note',
    defaultPath: safe + '.txt',
    filters: [
      { name: 'Text file', extensions: ['txt'] },
      { name: 'HTML (keeps screenshots)', extensions: ['html'] }
    ]
  });
  if (canceled || !filePath) return null;
  if (filePath.toLowerCase().endsWith('.html')) {
    const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safe}</title>
<style>body{font-family:Consolas,monospace;white-space:pre-wrap;max-width:900px;margin:2em auto;line-height:1.5}img{max-width:100%}</style>
</head><body>${html}</body></html>`;
    fs.writeFileSync(filePath, doc, 'utf8');
  } else {
    fs.writeFileSync(filePath, text.replace(/\r?\n/g, '\r\n'), 'utf8');
  }
  return filePath;
});

// ---------- Click-through: hold Shift ----------
// Mouse clicks pass through PinPad to whatever is behind it. At 70% opacity or more
// PinPad also turns see-through while Shift is held. Release Shift and it's back to normal. Shift is read globally because the moment you click
// through, the other app has focus and PinPad no longer sees key events.
let getAsyncKeyState = null;
if (process.platform === 'win32') {
  try {
    const koffi = require('koffi');
    getAsyncKeyState = koffi.load('user32.dll').func('short __stdcall GetAsyncKeyState(int vKey)');
  } catch { /* falls back to Shift seen while PinPad has focus */ }
}
let passThrough = false;
let rendererShift = false;
let shiftSince = 0;      // when Shift went down
let chord = false;       // Shift used with another key (typing capitals) - ignore until released
let ghosted = false;     // temporarily made see-through by holding Shift
const VK_SHIFT = 0x10;
const HOLD_MS = 180;         // Shift must be held this long, so quick capitals don't trigger it
const AUTO_ABOVE = 0.7;      // at or above 70% opacity, holding Shift makes PinPad see-through
const GHOST_OPACITY = 0.45;  // how see-through it gets while Shift is held

function setPassThrough(on) {
  if (!win || win.isDestroyed() || on === passThrough) return;
  passThrough = on;
  win.setIgnoreMouseEvents(on, { forward: true });
  win.webContents.send('passthrough', on);
}
function setGhost(on) {
  if (on === ghosted || !win || win.isDestroyed()) return;
  ghosted = on;
  win.setOpacity(on ? GHOST_OPACITY : (state.opacity || 1));
}
function updatePassThrough() {
  if (!win || win.isDestroyed()) return;
  const shift = getAsyncKeyState ? (getAsyncKeyState(VK_SHIFT) & 0x8000) !== 0 : rendererShift;
  const now = Date.now();
  if (!shift) { shiftSince = 0; chord = false; }
  else if (!shiftSince) shiftSince = now;
  const active = shift && !chord && now - shiftSince >= HOLD_MS && win.isVisible();
  setPassThrough(active);
  setGhost(active && (state.opacity || 1) >= AUTO_ABOVE);
}
ipcMain.on('shift', (_e, down) => { rendererShift = !!down; updatePassThrough(); });
ipcMain.on('shift-chord', () => { chord = true; updatePassThrough(); });
setInterval(updatePassThrough, 30);

// ---------- Auto-update (GitHub Releases) ----------
// Works for the installed version. The old portable .exe and `npm start` skip it.
let autoUpdater = null;
function setupUpdater() {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return; }
  autoUpdater.autoDownload = true;          // download quietly in the background
  autoUpdater.autoInstallOnAppQuit = true;  // if you ignore the prompt, it installs next time you close PinPad
  autoUpdater.on('update-downloaded', (info) => {
    if (win && !win.isDestroyed()) win.webContents.send('update-ready', info.version);
  });
  autoUpdater.on('error', () => {});        // offline etc. — try again later
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  setInterval(check, 4 * 60 * 60 * 1000);
}

ipcMain.handle('update:check', async () => {
  if (!autoUpdater) {
    return { status: 'off', reason: process.env.PORTABLE_EXECUTABLE_DIR ? 'portable' : 'dev' };
  }
  try {
    const r = await autoUpdater.checkForUpdates();
    const v = r && r.updateInfo && r.updateInfo.version;
    const newer = r && (r.isUpdateAvailable ?? (v && v !== app.getVersion()));
    return newer ? { status: 'downloading', version: v } : { status: 'latest' };
  } catch (e) {
    return { status: 'error', message: String((e && e.message) || e).slice(0, 160) };
  }
});
ipcMain.on('update:install', () => { if (autoUpdater) autoUpdater.quitAndInstall(true, true); });

// ---------- App lifecycle ----------
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app.whenReady().then(() => {
  createWindow();
  setupUpdater();
  // Ctrl+Alt+N anywhere in Windows: show / hide PinPad.
  globalShortcut.register('CommandOrControl+Alt+N', () => {
    if (!win) return;
    if (win.isVisible() && win.isFocused()) {
      win.hide();
    } else {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('focus-editor');
    }
  });
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
