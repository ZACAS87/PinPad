const { app, BrowserWindow, ipcMain, globalShortcut, dialog, screen, Menu, desktopCapturer, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const winput = require('./winput');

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
  win.on('closed', () => { if (snipWin && !snipWin.isDestroyed()) snipWin.destroy(); });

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

// ---------- Screen snip ----------
// PinPad turns invisible, the screen under the mouse is frozen in a full-screen overlay,
// you drag a box, and the cropped picture goes to the clipboard to be pasted anywhere.
// The overlay window is made once and kept hidden, so a snip opens without waiting for it.
let snipWin = null;
let snipLoaded = null;     // resolves when the overlay page is ready
let snipImg = null;
let snipping = false;      // from the moment a snip is asked for until PinPad is back
let snipSteps = {};        // messages the overlay is expected to answer

function makeSnipWin() {
  if (snipWin) return;
  const w = snipWin = new BrowserWindow({
    width: 400, height: 300,
    frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, enableLargerThanScreen: true, hasShadow: false,
    show: false, backgroundColor: '#000000', title: 'PinPad snip',
    webPreferences: { preload: path.join(__dirname, 'snip-preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  placeSnipWin(screen.getDisplayNearestPoint(win.getBounds()));
  snipLoaded = w.loadFile(path.join(__dirname, 'snip.html'));
  snipLoaded.catch(() => {});
  w.on('blur', () => { if (snipping && !w.isDestroyed() && w.isVisible()) w.focus(); });
  w.on('closed', () => { if (snipWin === w) snipWin = null; endSnip(); });
}

function placeSnipWin(display) {
  const a = snipWin.getBounds(), b = display.bounds;
  if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height) snipWin.setBounds(b);
}

const pause = (ms) => new Promise(r => setTimeout(r, ms));
// Waits for the overlay to report a step, but never for longer than ms.
const snipStep = (name, ms) => Promise.race([new Promise(r => { snipSteps[name] = r; }), pause(ms)]);
ipcMain.on('snip:step', (_e, name) => { snipSteps[name]?.(true); });

async function captureScreen(display) {
  const sf = display.scaleFactor || 1;
  const size = { width: Math.round(display.size.width * sf), height: Math.round(display.size.height * sf) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  // Windows doesn't always say which monitor a picture is from; then go by their order.
  const displays = screen.getAllDisplays();
  const byOrder = sources.length === displays.length && sources[displays.findIndex(d => d.id === display.id)];
  const src = sources.find(s => String(s.display_id) === String(display.id)) || byOrder || sources[0];
  return src && !src.thumbnail.isEmpty() ? src.thumbnail : null;
}

async function startSnip() {
  if (snipping || !win || win.isDestroyed()) return;
  snipping = true;
  chord = true;                                 // a Shift still held from Shift+C must not count again
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    makeSnipWin();
    if (win.isVisible() && !win.isMinimized()) {
      // Going fully transparent is instant. Hiding the window plays Windows' fade-out first.
      applyOpacity();
      if (process.platform !== 'win32') win.hide();
      await pause(process.platform === 'win32' ? 50 : 300);
    }
    const picture = captureScreen(display);
    placeSnipWin(display);
    [snipImg] = await Promise.all([picture, snipLoaded]);
    if (!snipImg || !snipWin) throw new Error('no picture');
    const { width, height } = snipImg.getSize();
    const drawn = snipStep('drawn', 4000);
    snipWin.webContents.send('snip:show', { width, height, pixels: snipImg.toBitmap() });
    if (!await drawn || !snipWin) throw new Error('not drawn');
    // Shown see-through until the new picture is really on it, so an old one never flashes up.
    snipWin.setOpacity(0);
    snipWin.show();
    placeSnipWin(display);                      // again, now that it's on that monitor's scaling
    snipWin.moveTop();
    snipWin.focus();
    const painted = snipStep('painted', 250);
    snipWin.webContents.send('snip:shown');
    await painted;
    if (snipping && snipWin) snipWin.setOpacity(1);
  } catch {
    const failed = snipping;
    endSnip();
    if (failed && win && !win.isDestroyed()) win.webContents.send('snip-error');
  }
}

function endSnip() {
  if (!snipping) return;
  snipping = false;
  snipImg = null;
  const overlay = snipWin && !snipWin.isDestroyed() ? snipWin : null;
  if (overlay) overlay.setOpacity(0);
  if (win && !win.isDestroyed()) {
    applyOpacity();
    if (win.isMinimized()) win.restore();
    win.show();
    // Taken over from the overlay before it closes. Once it's gone, Windows gives the focus
    // to the app you were in and may not let PinPad have it, and Ctrl+V would go there.
    win.focus();
  }
  if (overlay) {
    overlay.hide();
    overlay.webContents.send('snip:clear');
  }
}

ipcMain.on('snip:done', (_e, r) => {
  if (!snipping || !snipImg) return;
  let out = snipImg;
  if (r && r.vw) {
    const size = snipImg.getSize();
    const kx = size.width / r.vw, ky = size.height / r.vh;
    const crop = {
      x: Math.max(0, Math.round(r.x * kx)),
      y: Math.max(0, Math.round(r.y * ky)),
      width: Math.round(r.w * kx),
      height: Math.round(r.h * ky)
    };
    crop.width = Math.min(crop.width, size.width - crop.x);
    crop.height = Math.min(crop.height, size.height - crop.y);
    if (crop.width > 0 && crop.height > 0) out = snipImg.crop(crop);
  }
  endSnip();
  clipboard.writeImage(out);
  win.webContents.send('snip-copied');
});
ipcMain.on('snip:cancel', endSnip);
ipcMain.on('snip:start', startSnip);

// ---------- IPC ----------
ipcMain.handle('notes:load', () => readJSON(notesFile(), null));
ipcMain.handle('notes:save', (_e, data) => { writeJSON(notesFile(), data); return true; });
// Keeps one copy of the notes as they were before an update changed how they're stored.
ipcMain.handle('notes:backup', () => {
  const copy = path.join(dataDir(), 'notes-before-1.7.0.json');
  if (fs.existsSync(notesFile()) && !fs.existsSync(copy)) fs.copyFileSync(notesFile(), copy);
  return true;
});
ipcMain.on('image:copy', (_e, url) => clipboard.writeImage(nativeImage.createFromDataURL(url)));
ipcMain.on('notes:saveSync', (e, data) => {
  try { writeJSON(notesFile(), data); e.returnValue = true; } catch { e.returnValue = false; }
});

ipcMain.handle('win:state', () => ({ pinned: state.pinned, opacity: state.opacity || 1, dataDir: dataDir(), version: app.getVersion() }));
ipcMain.handle('win:pin', (_e, pinned) => { applyPin(!!pinned); return state.pinned; });
ipcMain.handle('win:opacity', (_e, v) => {
  const o = Math.min(1, Math.max(0.25, Number(v) || 1));
  state.opacity = o;
  applyOpacity();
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
<style>body{font-family:Consolas,monospace;white-space:pre-wrap;max-width:900px;margin:2em auto;line-height:1.5}img{vertical-align:top;margin-top:6px;margin-bottom:6px}</style>
</head><body>${html}</body></html>`;
    fs.writeFileSync(filePath, doc, 'utf8');
  } else {
    fs.writeFileSync(filePath, text.replace(/\r?\n/g, '\r\n'), 'utf8');
  }
  return filePath;
});

// ---------- Hold Shift over PinPad: click-through, see-through, Shift+C ----------
// Only while the mouse is over PinPad. Clicks pass through to whatever is behind it, and at
// 70% opacity or more PinPad also turns see-through. It goes back to normal when Shift is
// released or the mouse leaves. Shift is read globally because the moment you click through,
// the other app has focus and PinPad no longer sees key events.
let passThrough = false;
let rendererShift = false;   // fallback: Shift as seen while PinPad has focus
let shiftSince = 0;          // when Shift went down
let chord = false;           // Shift used with another key (typing capitals) - ignore until released
let ghosted = false;         // temporarily made see-through by holding Shift
const VK_SHIFT = 0x10;
const VK_C = 0x43;
const HOLD_MS = 180;         // Shift must be held this long, so quick capitals don't trigger it
const AUTO_ABOVE = 0.7;      // at or above 70% opacity, holding Shift makes PinPad see-through
const GHOST_OPACITY = 0.45;  // how see-through it gets while Shift is held

// Keys that mean "Shift is being used for typing": letters, digits, punctuation, numpad,
// space, Enter, Tab, Backspace, Insert, Delete and the arrow / page keys.
const TYPING_KEYS = [0x08, 0x09, 0x0D, 0x2D, 0x2E, 0xE2];
for (const [from, to] of [[0x20, 0x28], [0x30, 0x39], [0x41, 0x5A], [0x60, 0x6F], [0xBA, 0xC0], [0xDB, 0xDF]]) {
  for (let vk = from; vk <= to; vk++) TYPING_KEYS.push(vk);
}

function setPassThrough(on) {
  if (!win || win.isDestroyed() || on === passThrough) return;
  passThrough = on;
  win.setIgnoreMouseEvents(on, { forward: true });
  win.webContents.send('passthrough', on);
}
function setGhost(on) {
  if (on === ghosted || !win || win.isDestroyed()) return;
  ghosted = on;
  applyOpacity();
}
function applyOpacity() {
  win.setOpacity(snipping ? 0 : ghosted ? GHOST_OPACITY : (state.opacity || 1));
}

function mouseOverPinPad() {
  const p = screen.getCursorScreenPoint();
  const b = win.getBounds();
  if (p.x < b.x || p.y < b.y || p.x >= b.x + b.width || p.y >= b.y + b.height) return false;
  // While click-through is on, Windows looks straight through PinPad, so the area has to do.
  if (passThrough || !winput) return true;
  try { return winput.isUnderMouse(win.getNativeWindowHandle()); } catch { return true; }
}

// Shift+C is claimed from Windows only while PinPad is in its Shift-held state, so a normal
// Shift+C types a capital C everywhere. Once it has started a capture, C stays claimed until
// the key is let go, otherwise a held C would repeat into whichever app gets the focus.
let captureArmed = false;
let cHeldSince = 0;
const claimed = new Set();
function claim(key, on, fn) {
  if (on === claimed.has(key)) return;
  if (!on) { globalShortcut.unregister(key); claimed.delete(key); return; }
  try { if (globalShortcut.register(key, fn)) claimed.add(key); } catch { /* another app owns it */ }
}
function syncCaptureKeys() {
  if (cHeldSince) {
    const held = winput ? winput.isDown(VK_C) : Date.now() - cHeldSince < 600;
    if (!held) cHeldSince = 0;
  }
  claim('Shift+C', captureArmed || !!cHeldSince, () => {
    if (!captureArmed || snipping) return;
    cHeldSince = Date.now();
    startSnip();
    updatePassThrough();
  });
  claim('C', !!cHeldSince, () => {});
}

function updatePassThrough() {
  if (!win || win.isDestroyed()) return;
  const shift = winput ? winput.isDown(VK_SHIFT) : rendererShift;
  const now = Date.now();
  if (!shift) { shiftSince = 0; chord = false; }
  else {
    if (!shiftSince) {
      shiftSince = now;
      if (winput) TYPING_KEYS.forEach(winput.wasHit);   // forget taps from before Shift went down
    }
    // Typing capitals in any app, not only in PinPad. C itself is left out once it's armed.
    if (winput && !chord) {
      const hit = TYPING_KEYS.filter(winput.wasHit);
      chord = hit.some(vk => vk !== VK_C || !captureArmed);
    }
  }
  const active = shift && !chord && !snipping && now - shiftSince >= HOLD_MS && win.isVisible() && mouseOverPinPad();
  setPassThrough(active);
  setGhost(active && (state.opacity || 1) >= AUTO_ABOVE);
  captureArmed = active;
  syncCaptureKeys();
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
  setTimeout(() => { if (win && !win.isDestroyed()) makeSnipWin(); }, 1500);   // get the snip overlay ready
  // Ctrl+Alt+N anywhere in Windows: show / hide PinPad.
  // Ctrl+Alt+S anywhere in Windows: snip the screen into the current note.
  globalShortcut.register('CommandOrControl+Alt+S', startSnip);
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
