'use strict';
const api = window.pinpad;
const $ = (id) => document.getElementById(id);
const editor = $('editor');

let data = null;          // { active, fontSize, compact, notes: [{id,title,html,images,created,updated}] }
let saveTimer = null;
let pinned = true;
let opened = false;       // a note is in the editor, so it's safe to save from it

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function newNote(title = '') {
  const now = Date.now();
  return { id: uid(), title, html: '', images: [], created: now, updated: now };
}
const current = () => data.notes.find(n => n.id === data.active) || data.notes[0];

function noteLabel(n) {
  if (n.title) return n.title;
  const tmp = document.createElement('div');
  tmp.innerHTML = n.html;
  const first = (tmp.innerText || '').split('\n').map(s => s.trim()).find(Boolean);
  return first ? first.slice(0, 32) : 'Untitled';
}

// ---------- Saving ----------
function commitEditor() {
  if (!opened) return;
  const n = current();
  if (n && n.html !== editor.innerHTML) {
    n.html = editor.innerHTML;
    n.updated = Date.now();
  }
}
function scheduleSave() {
  $('saved').textContent = 'Editing…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    commitEditor();
    await api.saveNotes(data);
    $('saved').textContent = 'Saved';
    renderTabs();
    updateCount();
  }, 500);
}
window.addEventListener('beforeunload', () => {
  clearTimeout(saveTimer);
  if (!opened) return;
  commitEditor();
  api.saveNotesSync(data);
});

// ---------- Rendering ----------
function renderTabs() {
  const list = $('tablist');
  list.innerHTML = '';
  for (const n of data.notes) {
    const tab = document.createElement('div');
    tab.className = 'tab' + (n.id === data.active ? ' active' : '');
    tab.title = `${noteLabel(n)}\nCreated ${stamp(new Date(n.created))}`;
    const label = document.createElement('span');
    label.textContent = noteLabel(n);
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.title = 'Close note (Ctrl+W)';
    x.onclick = (e) => { e.stopPropagation(); closeNote(n.id); };
    tab.append(label, x);
    tab.onclick = () => switchTo(n.id);
    tab.onauxclick = (e) => { if (e.button === 1) closeNote(n.id); };
    tab.ondblclick = () => renameNote(n.id, tab, label);
    list.append(tab);
  }
  $('title').textContent = noteLabel(current());
  list.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function updateCount() {
  const text = editor.innerText.trim();
  const words = text ? text.split(/\s+/).length : 0;
  const imgs = imagesOf(current()).length;
  $('count').textContent = `${words} words · ${text.length} chars` + (imgs ? ` · ${imgs} image${imgs > 1 ? 's' : ''}` : '');
}

function loadEditor() {
  editor.innerHTML = current().html || '';
  opened = true;
  openImages();
  updateCount();
  renderTabs();
}

function focusEnd() {
  editor.focus();
  const r = document.createRange();
  r.selectNodeContents(editor);
  r.collapse(false);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
  scroller.scrollTop = scroller.scrollHeight;
}

// ---------- Notes ----------
function switchTo(id) {
  if (id === data.active) return;
  commitEditor();
  data.active = id;
  loadEditor();
  focusEnd();
  scheduleSave();
}
function addNote() {
  commitEditor();
  const n = newNote();
  data.notes.push(n);
  data.active = n.id;
  loadEditor();
  editor.focus();
  scheduleSave();
}
function closeNote(id) {
  const n = data.notes.find(x => x.id === id);
  if (!n) return;
  if (id === data.active) commitEditor();
  const hasContent = n.html.replace(/<br>|&nbsp;|\s/g, '') !== '' || imagesOf(n).length > 0;
  if (hasContent && !confirm(`Delete "${noteLabel(n)}"? This can't be undone.`)) return;
  const i = data.notes.indexOf(n);
  data.notes.splice(i, 1);
  if (!data.notes.length) data.notes.push(newNote());
  if (id === data.active) data.active = data.notes[Math.max(0, i - 1)].id;
  loadEditor();
  editor.focus();
  scheduleSave();
}
function renameNote(id, tab, label) {
  const n = data.notes.find(x => x.id === id);
  const input = document.createElement('input');
  input.value = n.title || noteLabel(n);
  tab.replaceChild(input, label);
  input.focus();
  input.select();
  const done = (keep) => {
    if (keep) n.title = input.value.trim();
    renderTabs();
    scheduleSave();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') done(true);
    if (e.key === 'Escape') done(false);
  };
  input.onblur = () => done(true);
  input.onclick = (e) => e.stopPropagation();
}
function cycle(dir) {
  const i = data.notes.findIndex(n => n.id === data.active);
  switchTo(data.notes[(i + dir + data.notes.length) % data.notes.length].id);
}

// ---------- Editing helpers ----------
function insertText(t) {
  if (!t.includes('\n')) { exec('insertText', t); return; }
  // Several lines: put in as plain line breaks. The browser's own way wraps each line in a block.
  const d = document.createElement('div');
  d.textContent = t;
  exec('insertHTML', d.innerHTML);
}

function currentLineIsEmpty() {
  const s = getSelection();
  if (!s.rangeCount) return true;
  const r = s.getRangeAt(0).cloneRange();
  r.setStart(editor, 0);
  const before = r.toString();
  const tail = before.slice(before.lastIndexOf('\n') + 1);
  // Text before a <br> isn't in toString(); if we're right after a BR the line is empty.
  const node = s.anchorNode;
  const prev = node && node.nodeType === 1 ? node.childNodes[s.anchorOffset - 1] : null;
  if (prev && prev.nodeName === 'BR') return true;
  if (node && node.nodeType === 3 && s.anchorOffset === 0 && node.previousSibling?.nodeName === 'BR') return true;
  return editor.innerText.trim() === '' || tail.trim() === '';
}

function insertTimestamp() {
  editor.focus();
  if (!currentLineIsEmpty()) exec('insertLineBreak');
  insertText(`[${stamp()}] `);
}

function insertImageFile(file) {
  const at = pasteTarget();
  const reader = new FileReader();
  reader.onload = () => addImage(reader.result, at);
  reader.readAsDataURL(file);
}

function setFontSize(px) {
  data.fontSize = Math.min(32, Math.max(9, px));
  document.documentElement.style.setProperty('--font-size', data.fontSize + 'px');
  layoutImages();
}

function setSpell(on) {
  data.spellcheck = on;
  document.body.classList.toggle('nospell', !on);
  editor.spellcheck = on;
  $('btn-spell').title = on ? 'Spell check is on — click to turn off (F7)' : 'Spell check is off — click to turn on (F7)';
  // Chromium only re-checks text it touches, so nudge it to redo the whole note.
  const html = editor.innerHTML;
  const [a, b] = editor.contains(getSelection().anchorNode) ? selIndices() : [null, null];
  editor.innerHTML = html;
  if (a !== null) select(a, b);
}

function setCompact(on) {
  data.compact = on;
  document.body.classList.toggle('compact', on);
}

async function setPinned(on) {
  pinned = await api.setPin(on);
  showPin(pinned);
}
function showPin(on) {
  pinned = on;
  document.body.classList.toggle('pinned', on);
  $('btn-pin').title = on ? 'Pinned on top — click to unpin (Ctrl+T)' : 'Not pinned — click to keep on top (Ctrl+T)';
}

async function nudgeOpacity(delta) {
  const s = $('opacity');
  s.value = Math.min(100, Math.max(25, Number(s.value) + delta));
  await api.setOpacity(s.value / 100);
}

async function exportNote() {
  commitEditor();
  const n = current();
  const path = await api.exportNote({ title: noteLabel(n), text: editor.innerText, html: exportHtml() });
  if (path) $('saved').textContent = 'Exported';
}

// ---------- Lists ----------
// Notes are plain text, so a list item is just a line starting with a marker:
// optional tabs (indent) + marker + space.
const BULLETS = ['•', '◦', '▪'];
const MARK_RE = /^(\t*)(?:([•◦▪])|(–)|(→)|([☐☑])|(\d+)\.) /;

function textNodes() {
  const w = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const out = [];
  let n;
  while ((n = w.nextNode())) out.push(n);
  return out;
}
const fullText = () => textNodes().map(n => n.data).join('');

function indexOf(node, offset) {
  const r = document.createRange();
  r.setStart(editor, 0);
  r.setEnd(node, offset);
  return r.toString().length;
}
function pointAt(idx) {
  const nodes = textNodes();
  for (const n of nodes) {
    if (idx <= n.data.length) return [n, idx];
    idx -= n.data.length;
  }
  if (nodes.length) { const l = nodes[nodes.length - 1]; return [l, l.data.length]; }
  return [editor, editor.childNodes.length];
}
function select(a, b = a) {
  const [sn, so] = pointAt(a);
  const [en, eo] = pointAt(b);
  const r = document.createRange();
  r.setStart(sn, so);
  r.setEnd(en, eo);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function selIndices() {
  const s = getSelection();
  if (!s.rangeCount || !editor.contains(s.anchorNode)) { const L = fullText().length; return [L, L]; }
  const r = s.getRangeAt(0);
  return [indexOf(r.startContainer, r.startOffset), indexOf(r.endContainer, r.endOffset)];
}
function lineBounds(text, idx) {
  const s = idx === 0 ? 0 : text.lastIndexOf('\n', idx - 1) + 1;
  let e = text.indexOf('\n', idx);
  if (e < 0) e = text.length;
  return [s, e];
}
// Replace text[a..b) with str, through execCommand so Ctrl+Z still works.
function replaceRange(a, b, str) {
  if (a === b && !str) return;
  select(a, b);
  if (str) exec('insertText', str);
  else exec('delete');
}

function parseLine(line) {
  const m = line.match(MARK_RE);
  const indent = (line.match(/^\t*/) || [''])[0];
  if (!m) return { indent, kind: null, prefixLen: indent.length };
  const kind = m[2] ? 'bullet' : m[3] ? 'dash' : m[4] ? 'arrow' : m[5] ? 'check' : 'num';
  return { indent, kind, glyph: m[2], num: m[6] ? parseInt(m[6], 10) : 0, prefixLen: m[0].length };
}
function marker(kind, depth, n = 1, glyph) {
  switch (kind) {
    case 'bullet': return (glyph || BULLETS[depth % BULLETS.length]) + ' ';
    case 'dash': return '– ';
    case 'arrow': return '→ ';
    case 'check': return '☐ ';
    case 'num': return n + '. ';
  }
  return '';
}

// Turn the current line (or every selected line) into a list, or back to plain text.
function toggleList(kind) {
  editor.focus();
  const text = fullText();
  const [a, b] = selIndices();
  const endLine = lineBounds(text, b);
  const lines = [];
  let p = lineBounds(text, a)[0];
  for (;;) {
    const [s, e] = lineBounds(text, p);
    lines.push({ s, info: parseLine(text.slice(s, e)), blank: !text.slice(s, e).trim() });
    if (e >= endLine[1] || e >= text.length) break;
    p = e + 1;
  }
  const targets = lines.length > 1 ? lines.filter(l => !l.blank) : lines;
  if (!targets.length) return;
  const turnOff = targets.every(l => l.info.kind === kind);
  targets.forEach((l, i) => {
    l.newPrefix = l.info.indent + (turnOff ? '' : marker(kind, l.info.indent.length, i + 1));
  });
  // Apply bottom-up so earlier positions stay valid.
  for (let i = targets.length - 1; i >= 0; i--) {
    const l = targets[i];
    replaceRange(l.s + l.info.indent.length, l.s + l.info.prefixLen, l.newPrefix.slice(l.info.indent.length));
  }
  if (targets.length === 1) {
    const l = targets[0];
    const delta = l.newPrefix.length - l.info.prefixLen;
    select(Math.max(l.s + l.newPrefix.length, a + delta));
  } else {
    select(lineBounds(fullText(), targets[targets.length - 1].s)[1]);
  }
  scheduleSave();
}

function indentLine(dir) {
  const text = fullText();
  const [a, b] = selIndices();
  const [s, e] = lineBounds(text, a);
  const info = parseLine(text.slice(s, e));
  if (!info.kind) return false;
  const depth = info.indent.length + dir;
  if (depth < 0) return true;
  let mk = marker(info.kind, depth, info.num || 1, info.kind === 'bullet' ? null : undefined);
  if (info.kind === 'check') mk = text.slice(s + info.indent.length, s + info.prefixLen); // keep ☑
  if (info.kind === 'num') mk = dir > 0 ? '1. ' : info.num + '. ';
  const prefix = '\t'.repeat(depth) + mk;
  replaceRange(s, s + info.prefixLen, prefix);
  const delta = prefix.length - info.prefixLen;
  select(Math.max(s + prefix.length, a + delta), Math.max(s + prefix.length, b + delta));
  scheduleSave();
  return true;
}

// Enter inside a list: carry the list on. Enter on an empty item: end the list.
function listEnter() {
  const text = fullText();
  const [a, b] = selIndices();
  if (a !== b) return false;
  const [s, e] = lineBounds(text, a);
  const info = parseLine(text.slice(s, e));
  if (!info.kind || a < s + info.prefixLen) return false;
  if (!text.slice(s + info.prefixLen, e).trim()) {
    if (info.indent.length) indentLine(-1);
    else { replaceRange(s, s + info.prefixLen, ''); scheduleSave(); }
    return true;
  }
  exec('insertLineBreak');
  insertText(info.indent + marker(info.kind, info.indent.length, info.num + 1, info.glyph));
  return true;
}

// Backspace right after a marker removes the marker (or outdents first).
function listBackspace() {
  const text = fullText();
  const [a, b] = selIndices();
  if (a !== b) return false;
  const [s, e] = lineBounds(text, a);
  const info = parseLine(text.slice(s, e));
  if (!info.kind || a !== s + info.prefixLen) return false;
  if (info.indent.length) return indentLine(-1);
  replaceRange(s, s + info.prefixLen, '');
  scheduleSave();
  return true;
}

// Typing "- " or "* " at the start of a line starts bullets; "[] " starts a checklist.
function autoList() {
  const text = fullText();
  const [a, b] = selIndices();
  if (a !== b) return false;
  const [s] = lineBounds(text, a);
  const before = text.slice(s, a);
  const m = before.match(/^(\t*)([-*]|\[\])$/);
  if (!m) return false;
  const mk = m[2] === '[]' ? '☐ ' : marker('bullet', m[1].length);
  replaceRange(s + m[1].length, a, mk);
  scheduleSave();
  return true;
}

// ---------- Events ----------
editor.addEventListener('input', () => { scheduleSave(); updateCount(); });

// Enter makes a simple line break, like Notepad.
editor.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.ctrlKey) {
    e.preventDefault();
    if (e.shiftKey || !listEnter()) exec('insertLineBreak');
  }
  if (e.key === 'Tab' && !e.ctrlKey) {
    e.preventDefault();
    if (!indentLine(e.shiftKey ? -1 : 1) && !e.shiftKey) insertText('\t');
  }
  if (e.key === 'Backspace' && !e.ctrlKey && listBackspace()) e.preventDefault();
  if (e.key === ' ' && !e.ctrlKey && autoList()) e.preventDefault();
});

// Paste: screenshots become images, everything else arrives as plain text.
editor.addEventListener('paste', (e) => {
  e.preventDefault();
  const items = [...(e.clipboardData?.items || [])];
  const img = items.find(i => i.type.startsWith('image/'));
  if (img) { insertImageFile(img.getAsFile()); return; }
  const text = e.clipboardData.getData('text/plain');
  if (text) insertText(text.replace(/\r\n/g, '\n'));
});

// Drop: image files become images, text stays plain.
$('scroll').addEventListener('drop', (e) => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith('image/'));
  if (files.length) {
    const r = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (r) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    setPasteSpot(e);
    files.forEach(insertImageFile);
    return;
  }
  const text = e.dataTransfer.getData('text/plain');
  if (text) insertText(text);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

// Click a ☐ to tick it, click ☑ to untick.
editor.addEventListener('click', (e) => {
  const r = document.caretRangeFromPoint(e.clientX, e.clientY);
  if (!r || r.startContainer.nodeType !== 3) return;
  const node = r.startContainer;
  const t = node.data;
  for (const i of [r.startOffset, r.startOffset - 1]) {
    if (i < 0 || i >= t.length || (t[i] !== '☐' && t[i] !== '☑')) continue;
    const cr = document.createRange();
    cr.setStart(node, i);
    cr.setEnd(node, i + 1);
    const b = cr.getBoundingClientRect();
    if (e.clientX >= b.left - 2 && e.clientX <= b.right + 2 && e.clientY >= b.top && e.clientY <= b.bottom) {
      node.data = t.slice(0, i) + (t[i] === '☐' ? '☑' : '☐') + t.slice(i + 1);
      textChanged();
      scheduleSave();
      return;
    }
  }
});

$('viewer').onclick = () => $('viewer').classList.add('hidden');

// Ctrl+click a link opens it in the browser.
editor.addEventListener('mousedown', (e) => {
  const a = e.target.closest('a');
  if (a && e.ctrlKey) { e.preventDefault(); window.open(a.href); }
});

document.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (e.key === 'Escape') {
    $('help').classList.add('hidden');
    showKeys(false);
    $('viewer').classList.add('hidden');
    return;
  }
  if (e.key === 'F1') { e.preventDefault(); $('help').classList.toggle('hidden'); return; }
  if (e.key === 'F7') { e.preventDefault(); setSpell(!data.spellcheck); scheduleSave(); return; }
  if (!e.ctrlKey) return;

  if (e.shiftKey && e.key === 'ArrowUp') { e.preventDefault(); nudgeOpacity(10); return; }
  if (e.shiftKey && e.key === 'ArrowDown') { e.preventDefault(); nudgeOpacity(-10); return; }
  if (e.key === 'Tab') { e.preventDefault(); cycle(e.shiftKey ? -1 : 1); return; }
  if (e.shiftKey && e.code === 'KeyS') { e.preventDefault(); api.snip(); return; }
  if (e.shiftKey) {
    const lists = { Digit8: 'bullet', Digit7: 'num', KeyD: 'dash', KeyA: 'arrow' };
    if (lists[e.code]) { e.preventDefault(); toggleList(lists[e.code]); return; }
  }

  const actions = {
    t: () => setPinned(!pinned),
    d: insertTimestamp,
    k: () => toggleList('check'),
    n: addNote,
    w: () => closeNote(data.active),
    m: () => { setCompact(!data.compact); scheduleSave(); },
    e: exportNote,
    s: () => { clearTimeout(saveTimer); commitEditor(); api.saveNotes(data); $('saved').textContent = 'Saved'; },
    '=': () => { setFontSize(data.fontSize + 1); scheduleSave(); },
    '+': () => { setFontSize(data.fontSize + 1); scheduleSave(); },
    '-': () => { setFontSize(data.fontSize - 1); scheduleSave(); },
    '0': () => { setFontSize(14); scheduleSave(); }
  };
  if (actions[k]) { e.preventDefault(); actions[k](); }
});

// Ctrl+mouse wheel: text size.
document.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  setFontSize(data.fontSize + (e.deltaY < 0 ? 1 : -1));
  scheduleSave();
}, { passive: false });

$('btn-pin').onclick = () => setPinned(!pinned);
$('btn-min').onclick = () => api.minimize();
$('btn-close').onclick = () => api.close();
$('btn-new').onclick = addNote;
$('btn-compact').onclick = () => { setCompact(!data.compact); scheduleSave(); };
$('btn-export').onclick = exportNote;
$('btn-spell').onclick = () => { setSpell(!data.spellcheck); scheduleSave(); editor.focus(); };
$('help-close').onclick = () => $('help').classList.add('hidden');
$('opacity').oninput = (e) => api.setOpacity(e.target.value / 100);
// Double-click the title bar toggles compact mode (like PureRef's minimal view).
$('titlebar').ondblclick = (e) => { if (!e.target.closest('.controls')) { setCompact(!data.compact); scheduleSave(); } };

// Shortcuts in the bottom bar: hover or keyboard focus shows the list, a click opens the
// full panel (same as F1) with the version and update check. The list is copied from that panel.
const keysBtn = $('btn-shortcuts');
const keysPanel = $('shortcuts');
keysPanel.prepend($('help').querySelector('table').cloneNode(true));
let keysTimer = null;
function showKeys(on) {
  clearTimeout(keysTimer);
  keysPanel.classList.toggle('hidden', !on);
  keysBtn.setAttribute('aria-expanded', on);
}
const hideKeysSoon = () => { clearTimeout(keysTimer); keysTimer = setTimeout(() => showKeys(false), 200); };
for (const el of [keysBtn, keysPanel]) {
  el.addEventListener('mouseenter', () => { if ($('help').classList.contains('hidden')) showKeys(true); });
  el.addEventListener('mouseleave', hideKeysSoon);
}
keysBtn.addEventListener('focus', () => { if (keysBtn.matches(':focus-visible')) showKeys(true); });
keysBtn.addEventListener('blur', hideKeysSoon);
keysBtn.addEventListener('keydown', (e) => {
  const step = { ArrowDown: 40, ArrowUp: -40, PageDown: keysPanel.clientHeight, PageUp: -keysPanel.clientHeight }[e.key];
  if (step && !e.ctrlKey) { e.preventDefault(); keysPanel.scrollTop += step; }
});
keysBtn.onclick = () => { showKeys(false); $('help').classList.remove('hidden'); };

// List menu. mousedown is cancelled so the editor keeps its cursor/selection.
const listMenu = $('listmenu');
$('btn-list').onclick = () => listMenu.classList.toggle('hidden');
listMenu.addEventListener('mousedown', (e) => e.preventDefault());
listMenu.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  listMenu.classList.add('hidden');
  editor.focus();
  if (btn.dataset.list) toggleList(btn.dataset.list);
  if (btn.dataset.indent) indentLine(Number(btn.dataset.indent));
});
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#listmenu, #btn-list')) listMenu.classList.add('hidden');
});

// Updates
api.onUpdateReady((v) => {
  const b = $('btn-update');
  b.classList.remove('hidden');
  b.title = `PinPad ${v} is ready — click to restart and install (your notes are kept)`;
});
$('btn-update').onclick = () => {
  clearTimeout(saveTimer);
  commitEditor();
  api.saveNotesSync(data);
  api.installUpdate();
};
$('btn-check-update').onclick = async () => {
  const out = $('update-status');
  out.textContent = 'Checking…';
  const r = await api.checkForUpdate();
  out.textContent =
    r.status === 'latest' ? "You're on the latest version." :
    r.status === 'downloading' ? `Downloading ${r.version}… an ⬆ Update button will appear when it's ready.` :
    r.status === 'off' ? (r.reason === 'portable' ? 'The portable version can’t self-update. Install PinPad-Setup once.' : 'Updates are off when running from source.') :
    "Couldn't reach GitHub. Check your connection.";
};

// Click-through cue (main process decides; this just shows it).
api.onPassThrough((on) => document.body.classList.toggle('passthrough', on));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Shift') api.sendShift(true);
  else if (e.shiftKey) api.sendShiftChord(); // typing a capital, not a click-through
});
document.addEventListener('keyup', (e) => { if (e.key === 'Shift') api.sendShift(false); });
window.addEventListener('blur', () => api.sendShift(false));

// Screen snip: the picture is on the clipboard, to be pasted wherever you like.
api.onSnipCopied(() => {
  if (flatSelection()) editor.focus({ preventScroll: true });
  else focusEnd();
  $('saved').textContent = 'Copied – Ctrl+V to paste';
});
api.onSnipError(() => { $('saved').textContent = "Couldn't capture the screen"; });
$('btn-snip').onclick = () => api.snip();

api.onPinChanged(showPin);
api.onFocusEditor(() => editor.focus());

// ---------- Start ----------
document.addEventListener('DOMContentLoaded', async () => {
  data = await api.loadNotes();
  if (!data || !Array.isArray(data.notes) || !data.notes.length) {
    const first = newNote();
    data = { active: first.id, fontSize: 14, compact: false, notes: [first] };
  }
  if (!data.notes.some(n => n.id === data.active)) data.active = data.notes[0].id;
  setFontSize(data.fontSize || 14);
  setCompact(!!data.compact);
  setSpell(data.spellcheck !== false);

  const st = await api.getState();
  showPin(st.pinned !== false);
  $('opacity').value = Math.round((st.opacity || 1) * 100);
  $('version').textContent = 'v' + st.version;

  const converted = await updateOldNotes();
  loadEditor();
  focusEnd();
  if (converted) await api.saveNotes(data);
  $('saved').textContent = 'Saved';
});
