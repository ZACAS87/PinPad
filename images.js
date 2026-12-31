'use strict';
// ---------- Floating images ----------
// Images sit on a layer above the note text, so nothing done to them can move the text.
// Each one is plain data on the note (note.images) and is positioned from here, because the
// page's security policy blocks style attributes in saved HTML:
//   { id, src, p, x, dy, w, h, gap, rev }
//   p   the place in the text it belongs to (character position)
//   x   distance from the left edge;  dy  distance below that line of text
//   w,h size;  gap  how many blank lines at p were put in to make room for it
//   rev  changes whenever the image itself is changed
const scroller = $('scroll');
const page = $('page');
const layer = $('layer');

const SIDE = 12;        // same as the editor's side padding
const MIN_SIZE = 40;
let selectedImage = null;
const imagesOf = (n) => (n.images ||= []);
const imageById = (id) => imagesOf(current()).find(i => i.id === id);

// ----- The text as one string, with <br> counted as a line break -----
function flatNodes(root = editor) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const out = [];
  let n;
  while ((n = w.nextNode())) {
    if (n.nodeType === 3) out.push({ node: n, text: n.data });
    else if (n.nodeName === 'BR') out.push({ node: n, text: '\n', br: true });
  }
  return out;
}
const flat = (root) => flatNodes(root).map(n => n.text).join('');

function flatIndex(container, offset) {
  const r = document.createRange();
  r.setStart(container, offset);
  let i = 0;
  for (const { node, text, br } of flatNodes()) {
    if (node === container) return i + (br ? 0 : offset);
    const at = br ? [node.parentNode, [...node.parentNode.childNodes].indexOf(node)] : [node, 0];
    if (r.comparePoint(...at) >= 0) return i;
    i += text.length;
  }
  return i;
}
function flatSelection() {
  const s = getSelection();
  if (!s.rangeCount || !editor.contains(s.anchorNode)) return null;
  const r = s.getRangeAt(0);
  return [flatIndex(r.startContainer, r.startOffset), flatIndex(r.endContainer, r.endOffset)];
}
function flatRange(a, b, nodes = flatNodes()) {
  const r = document.createRange();
  let i = 0, started = false;
  for (const { node, text, br } of nodes) {
    const end = i + text.length;
    if (!started && a < end) {
      br ? r.setStartBefore(node) : r.setStart(node, a - i);
      started = true;
    }
    if (started && b <= end) {
      br ? r.setEndAfter(node) : r.setEnd(node, b - i);
      return r;
    }
    i = end;
  }
  return null;
}

// Where a place in the text is on the page: { top, bottom }.
function lineBox(p, text = flat(), nodes = flatNodes()) {
  const base = page.getBoundingClientRect().top;
  const box = (a, last) => {
    const rects = flatRange(a, a + 1, nodes)?.getClientRects();
    if (!rects || !rects.length) return null;
    const q = last ? rects[rects.length - 1] : rects[0];
    return { top: q.top - base, bottom: q.bottom - base };
  };
  if (p >= text.length && text.endsWith('\n')) p = text.length - 1;
  const found = (p < text.length && text[p] !== '\n' && box(p)) ||
    (p > 0 && text[p - 1] !== '\n' && box(p - 1, true)) ||
    (p < text.length && box(p));
  if (found) return found;
  const pad = parseFloat(getComputedStyle(editor).paddingTop);
  return { top: pad, bottom: pad + lineHeight() };
}
const lineHeight = () => data.fontSize * 1.5;

// The place in the text for an image whose top edge is at y: the start of the row it overlaps.
function placeAt(y) {
  const text = flat(), nodes = flatNodes();
  const topOf = (p) => lineBox(p, text, nodes).top;
  const lastWith = (ok) => {
    let lo = 0, hi = Math.max(0, text.length - 1);
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ok(topOf(m))) lo = m; else hi = m - 1; }
    return lo;
  };
  const row = topOf(lastWith(t => t <= y + 2));
  const before = lastWith(t => t < row - 2);
  return topOf(before) < row - 2 ? before + 1 : before;
}

// ----- Keeping images with their text while it's edited -----
let lastText = '';
let editHint = null;               // the selection just before an edit
const placesByText = new Map();    // text -> where images were, so undoing text puts them back

function exec(command, value) {
  selectImage(null);
  editHint = flatSelection();
  try { return document.execCommand(command, false, value); } finally { editHint = null; }
}
editor.addEventListener('beforeinput', () => { editHint = flatSelection(); selectImage(null); });

function whatChanged(old, now, type) {
  const grow = now.length - old.length;
  const fits = (a, b) => a >= 0 && b <= old.length && b - a + grow >= 0 &&
    old.slice(0, a) === now.slice(0, a) && old.slice(b) === now.slice(b + grow);
  const tries = [];
  if (editHint) {
    const [a, b] = editHint;
    if (a !== b || grow > 0) tries.push([a, b]);
    if (grow < 0) tries.push(...(/Forward$/.test(type || '') ? [[a, a - grow], [a + grow, a]] : [[a + grow, a], [a, a - grow]]));
  }
  for (const [a, b] of tries) if (fits(a, b)) return [a, b, now.slice(a, b + grow)];
  let a = 0;
  while (a < old.length && a < now.length && old[a] === now[a]) a++;
  let b = old.length;
  while (b > a && b + grow > a && old[b - 1] === now[b + grow - 1]) b--;
  return [a, b, now.slice(a, b + grow)];
}
function movePlace(p, old, [a, b, added]) {
  if (p < a) return p;
  if (p > b || (p === b && b > a)) return p + added.length - (b - a);
  // New lines typed right in front of a line push that line, and its images, down.
  const startsLine = p === 0 || old[p - 1] === '\n';
  if (a === b && added.includes('\n') && startsLine && p < old.length && old[p] !== '\n') return p + added.length;
  return a;
}
function rememberPlaces(text, images) {
  placesByText.delete(text);
  placesByText.set(text, images.map(i => ({ id: i.id, p: i.p, dy: i.dy, rev: i.rev })));
  if (placesByText.size > 400) placesByText.delete(placesByText.keys().next().value);
}
function textChanged(type) {
  const now = flat();
  const images = imagesOf(current());
  if (now !== lastText && images.length) {
    const saved = /^history/.test(type || '') && placesByText.get(now);
    const change = whatChanged(lastText, now, type);
    if (!/^history/.test(type || '')) rememberPlaces(lastText, images);
    for (const i of images) {
      const s = saved && saved.find(q => q.id === i.id && q.rev === i.rev);
      i.p = s ? s.p : movePlace(i.p, lastText, change);
    }
    rememberPlaces(now, images);
  }
  lastText = now;
  editHint = null;
  layoutImages();
}
editor.addEventListener('input', (e) => textChanged(e.inputType));

// ----- Drawing -----
// The scrollbar's width is always left out, so an image can't make it flicker on and off.
const room = () => Math.max(MIN_SIZE, scroller.offsetWidth - 10 - SIDE * 2);

// Where an image shows right now. A narrow window shrinks it on screen, not in the saved note.
function shownAt(i, text, nodes) {
  const scale = Math.min(1, room() / i.w);
  const w = i.w * scale, h = i.h * scale;
  const x = Math.max(0, Math.min(i.x, SIDE * 2 + room() - w));
  const y = Math.max(0, lineBox(i.p, text, nodes).bottom + i.dy);
  return { x, y, w, h };
}
function place(el, g) {
  el.style.left = g.x + 'px';
  el.style.top = g.y + 'px';
  el.style.width = g.w + 'px';
  el.style.height = g.h + 'px';
}
function layoutImages() {
  const images = data ? imagesOf(current()) : [];
  if (!images.length) return;
  const text = flat(), nodes = flatNodes();
  for (const i of images) {
    const el = layer.querySelector(`[data-id="${i.id}"]`);
    if (el && !el.classList.contains('busy')) place(el, shownAt(i, text, nodes));
  }
}
function drawImages() {
  layer.textContent = '';
  for (const i of imagesOf(current())) {
    const el = document.createElement('div');
    el.className = 'shot' + (i.id === selectedImage ? ' selected' : '');
    el.dataset.id = i.id;
    const img = document.createElement('img');
    img.src = i.src;
    img.alt = '';
    img.draggable = false;
    el.append(img);
    for (const c of ['nw', 'ne', 'sw', 'se']) {
      const h = document.createElement('i');
      h.className = 'grip ' + c;
      h.dataset.corner = c;
      el.append(h);
    }
    const x = document.createElement('button');
    x.className = 'shot-x';
    x.textContent = '✕';
    x.title = 'Delete image (Delete)';
    x.setAttribute('aria-label', 'Delete image');
    el.append(x);
    layer.append(el);
  }
  layoutImages();
}
new ResizeObserver(layoutImages).observe(editor);

function selectImage(id) {
  if (id === selectedImage) return;
  selectedImage = id;
  for (const el of layer.children) el.classList.toggle('selected', el.dataset.id === id);
}
// Called when a note is opened.
function openImages() {
  selectedImage = null;
  pasteSpot = null;
  placesByText.clear();
  lastText = flat();
  drawImages();
}

// ----- Undo and redo -----
// Text has the browser's own undo history. Each image change remembers what the text looked
// like when it was made; when undo gets back to that text, the image change is next in line.
const histories = new Map();
function imageHistory() {
  const id = data.active;
  if (!histories.has(id)) histories.set(id, { undo: [], redo: [] });
  return histories.get(id);
}
const copyOf = (i) => (i ? { ...i } : null);

function putImage(id, img, order) {
  const images = imagesOf(current());
  const at = images.findIndex(i => i.id === id);
  if (!img) { if (at >= 0) images.splice(at, 1); }
  else {
    const put = { ...img, p: Math.min(img.p, flat().length) };
    if (at >= 0) images[at] = put; else images.splice(order ?? images.length, 0, put);
  }
}
// The one way images change: before/after are whole copies, null meaning "not there".
// textBefore: what the text was before room was made for the image (or closed up again) as
// part of the same change, so that both are undone together.
function changeImage(id, after, textBefore = flat()) {
  const before = copyOf(imageById(id));
  if (after) after = { ...after, id, rev: uid() };
  const h = imageHistory();
  const order = before ? imagesOf(current()).findIndex(i => i.id === id) : undefined;
  h.undo.push({ id, order, before, after, textBefore, textAfter: flat() });
  if (h.undo.length > 200) h.undo.shift();
  h.redo.length = 0;
  putImage(id, after);
  // Setting the selection again ends the current run of typing, so text typed before and
  // after this change are separate undo steps.
  const s = getSelection();
  if (s.rangeCount && editor.contains(s.anchorNode)) {
    const r = s.getRangeAt(0).cloneRange();
    s.removeAllRanges();
    s.addRange(r);
  }
  imagesTouched();
}
function imagesTouched() {
  if (selectedImage && !imageById(selectedImage)) selectedImage = null;
  current().updated = Date.now();
  drawImages();
  updateCount();
  scheduleSave();
}
function stepHistory(dir) {
  const h = imageHistory();
  const [from, to] = dir === 'undo' ? [h.undo, h.redo] : [h.redo, h.undo];
  const [here, there] = dir === 'undo' ? ['textAfter', 'textBefore'] : ['textBefore', 'textAfter'];
  const stepImage = () => {
    const op = from.pop();
    to.push(op);
    for (let i = 0; i < 20 && op[here] !== op[there] && flat() !== op[there]; i++) {
      const was = editor.innerHTML;
      editor.focus({ preventScroll: true });
      document.execCommand(dir);
      if (editor.innerHTML === was) break;
    }
    putImage(op.id, dir === 'undo' ? op.before : op.after, op.order);
    imagesTouched();
  };
  const next = from[from.length - 1];
  if (next && next[here] === flat()) return stepImage();
  const html = editor.innerHTML;
  editor.focus();
  document.execCommand(dir);
  if (next && editor.innerHTML === html) stepImage();
}
editor.addEventListener('input', (e) => {
  if (!/^history/.test(e.inputType || '')) imageHistory().redo.length = 0;
});

// ----- Adding -----
async function measure(src) {
  const img = new Image();
  img.src = src;
  try { await img.decode(); return { w: img.naturalWidth || 200, h: img.naturalHeight || 150 }; } catch { return { w: 200, h: 150 }; }
}
function fitted({ w, h }) {
  const k = Math.min(1, room() / w);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

// Where a pasted image goes. Click on or beside text: under that line, and the text below
// moves down to make room. Click in the empty area below the text: exactly there.
let pasteSpot = null;        // the last click, if it was below the text
function setPasteSpot(e) {
  if (e.target.closest?.('.shot')) return;
  const r = page.getBoundingClientRect();
  const y = e.clientY - r.top;
  pasteSpot = y > lineBox(flat().length).bottom + 4 ? { x: Math.max(0, e.clientX - r.left), y } : null;
}
scroller.addEventListener('mousedown', setPasteSpot);
editor.addEventListener('input', () => { pasteSpot = null; });
editor.addEventListener('keydown', (e) => { if (/^(Arrow|Home|End|Page)/.test(e.key)) pasteSpot = null; });
const pasteTarget = () => ({ spot: pasteSpot, p: flatSelection()?.[1] ?? flat().length });

function setCursor(p) {
  const nodes = flatNodes();
  const s = getSelection();
  let i = 0;
  for (const { node, text, br } of nodes) {
    if (p <= i + text.length && !(p === i + text.length && text.endsWith('\n'))) {
      if (br) s.collapse(node.parentNode, [...node.parentNode.childNodes].indexOf(node));
      else s.collapse(node, p - i);
      return;
    }
    i += text.length;
  }
  s.selectAllChildren(editor);
  s.collapseToEnd();
}
// How many of the blank lines made for an image are still there.
function gapOf(i, text = flat()) {
  let n = 0;
  while (n < (i.gap || 0) && text[i.p + n] === '\n') n++;
  return n;
}

// Opens up blank lines for an image of height h under the line at p. Returns where they start.
function makeRoom(p, h) {
  editor.focus({ preventScroll: true });
  const text = flat();
  const gaps = imagesOf(current()).map(i => [i.p, i.p + gapOf(i, text)]).filter(([a, b]) => b > a);
  const past = (q) => { for (let g; (g = gaps.find(([a, b]) => q >= a && q < b));) q = g[1]; return q; };
  const end = text.endsWith('\n') ? text.length - 1 : text.length;   // a final line break doesn't show
  const lines = Math.ceil((h + 12) / lineHeight());

  p = Math.min(past(Math.min(p, text.length)), end);
  const start = text.lastIndexOf('\n', p - 1) + 1;
  let stop = text.indexOf('\n', p);
  if (stop < 0 || stop > end) stop = end;
  const blank = start === stop;
  let at = blank ? start : past(stop + 1);
  if (!blank && at > end) {
    // Under the last line. One more line is added for the cursor, so you can type on below.
    setCursor(end);
    exec('insertHTML', '\n'.repeat(lines + 1 + (text.endsWith('\n') ? 0 : 1)));
    at = end + 1;
    setCursor(at + lines);
  } else {
    setCursor(at);
    exec('insertHTML', '\n'.repeat(lines + (text ? 0 : 1)));   // a last line break doesn't show
    // An empty line you were on is still yours, now below the image. Otherwise stay put.
    setCursor(blank ? at + lines : p);
  }
  return { p: at, gap: lines };
}

const GAP_TOP = () => Math.round(6 - lineHeight() * 0.88);   // from a blank line to an image at its top
async function addImage(src, { spot, p }) {
  const n = current();
  const size = fitted(await measure(src));
  if (current() !== n) {   // you switched notes meanwhile: it still belongs to the first one
    imagesOf(n).push({ id: uid(), src, p, x: SIDE, dy: 4, ...size, rev: uid() });
    scheduleSave();
    return;
  }
  const id = uid();
  const textBefore = flat();
  if (spot) {
    const at = textBefore.length;
    const x = Math.max(0, Math.min(spot.x, SIDE * 2 + room() - size.w));
    changeImage(id, { src, p: at, x, dy: spot.y - lineBox(at).bottom, ...size });
  } else {
    const made = makeRoom(p, size.h);
    changeImage(id, { src, ...made, x: SIDE, dy: GAP_TOP(), ...size }, textBefore);
  }
  pasteSpot = null;
  layer.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
}
// Deleting an image closes up the blank lines that were made for it, if it's still there.
function deleteImage(id) {
  const img = imageById(id);
  if (!img) return;
  const textBefore = flat();
  const gap = gapOf(img, textBefore);
  if (gap) {
    const keep = flatSelection()?.[1] ?? 0;
    editor.focus({ preventScroll: true });
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(flatRange(img.p, img.p + gap));
    exec('delete');
    setCursor(keep >= img.p + gap ? keep - gap : Math.min(keep, img.p));
  }
  changeImage(id, null, textBefore);
}

// ----- Mouse: select, move, resize -----
layer.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.shot');
  if (!el || e.button !== 0) return;
  e.preventDefault();
  const id = el.dataset.id;
  const img = imageById(id);
  selectImage(id);
  editor.focus({ preventScroll: true });
  if (e.target.closest('.shot-x')) return;

  const corner = e.target.dataset.corner;
  const start = shownAt(img);
  const at = (ev) => ({ x: ev.clientX, y: ev.clientY + scroller.scrollTop });
  const from = at(e);
  let g = start, moved = false;
  el.setPointerCapture(e.pointerId);

  const move = (ev) => {
    const r = scroller.getBoundingClientRect();
    if (!corner && ev.clientY < r.top + 16) scroller.scrollTop -= 12;
    if (!corner && ev.clientY > r.bottom - 16) scroller.scrollTop += 12;
    const q = at(ev), dx = q.x - from.x, dy = q.y - from.y;
    if (!moved && Math.hypot(dx, dy) < 3) return;
    moved = true;
    el.classList.add('busy');
    const right = SIDE * 2 + room();
    if (!corner) {
      g = { ...start, x: Math.max(0, Math.min(start.x + dx, right - start.w)), y: Math.max(0, start.y + dy) };
    } else {
      const west = corner[1] === 'w', north = corner[0] === 'n';
      const maxW = west ? start.x + start.w : right - start.x;
      const maxH = north ? start.y + start.h : Infinity;
      let w = start.w + (west ? -dx : dx), h = start.h + (north ? -dy : dy);
      if (!ev.ctrlKey) {               // proportions stay locked; Ctrl frees them
        const k = Math.max(w / start.w, h / start.h, MIN_SIZE / Math.min(start.w, start.h));
        const cap = Math.min(maxW / start.w, maxH / start.h);
        w = start.w * Math.min(k, cap); h = start.h * Math.min(k, cap);
      } else {
        w = Math.min(maxW, Math.max(MIN_SIZE, w)); h = Math.min(maxH, Math.max(MIN_SIZE, h));
      }
      g = { w, h, x: west ? start.x + start.w - w : start.x, y: north ? start.y + start.h - h : start.y };
    }
    place(el, g);
  };
  const end = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', end);
    el.removeEventListener('pointercancel', end);
    el.classList.remove('busy');
    if (!moved || !imageById(id)) return;
    // Dragged away from its line: it now belongs to the text it was dropped on.
    const p = !corner && Math.abs(g.y - start.y) >= lineHeight() ? placeAt(g.y) : img.p;
    changeImage(id, {
      ...img, p, gap: p === img.p ? img.gap : 0, x: g.x, dy: g.y - lineBox(p).bottom,
      w: corner ? g.w : img.w, h: corner ? g.h : img.h
    });
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
});
layer.addEventListener('mousedown', (e) => e.preventDefault());   // the text cursor stays where it is
layer.addEventListener('click', (e) => {
  const x = e.target.closest('.shot-x');
  if (x) deleteImage(x.closest('.shot').dataset.id);
});
// Double-click an image to see it full size.
layer.addEventListener('dblclick', (e) => {
  const el = e.target.closest('.shot');
  if (!el || e.target.closest('.shot-x')) return;
  $('viewer-img').src = imageById(el.dataset.id).src;
  $('viewer').classList.remove('hidden');
});
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.shot')) selectImage(null); });
// Below the last line, a click still puts the cursor in the note.
scroller.addEventListener('mousedown', (e) => {
  if (e.target === scroller || e.target === page) { e.preventDefault(); focusEnd(); }
});

// ----- Keyboard -----
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('.tab input')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && !e.altKey && (k === 'z' || k === 'y')) {
    e.preventDefault();
    e.stopPropagation();
    stepHistory(k === 'y' || e.shiftKey ? 'redo' : 'undo');
    if (e.shiftKey) api.sendShiftChord();
    return;
  }
  if (!selectedImage) return;
  if (e.key === 'Delete' && !e.ctrlKey) {
    e.preventDefault();
    e.stopPropagation();
    deleteImage(selectedImage);
  } else if (e.key === 'Escape') selectImage(null);
}, true);

// Copy or cut the selected image, as was possible when images were part of the text.
for (const type of ['copy', 'cut']) {
  document.addEventListener(type, (e) => {
    if (!selectedImage || !getSelection().isCollapsed) return;
    e.preventDefault();
    e.stopPropagation();
    api.copyImage(imageById(selectedImage).src);
    if (type === 'cut') deleteImage(selectedImage);
  }, true);
}

// ----- Notes from before images floated -----
// Takes the <img> tags out of the text and leaves blank lines in their place, so each image
// opens where it was and doesn't cover the text under it.
async function floatOldImages(n) {
  const t = document.createElement('template');
  t.innerHTML = n.html;
  const imgs = [...t.content.querySelectorAll('img')];
  if (!imgs.length) return false;
  const lh = lineHeight();
  for (const img of imgs) {
    const src = img.getAttribute('src');
    const size = fitted(await measure(src));
    const nodes = flatNodes(t.content);
    const before = nodes.filter(q => q.node.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING);
    const after = nodes.length > before.length;
    const text = before.map(q => q.text).join('');
    const lead = text && !text.endsWith('\n') ? '\n' : '';
    const lines = Math.ceil((size.h + 12) / lh) + (after ? 0 : 1);
    imagesOf(n).push({ id: uid(), src, p: text.length + lead.length, x: SIDE, dy: GAP_TOP(), ...size, gap: lines, rev: uid() });
    img.replaceWith(lead + '\n'.repeat(lines));
  }
  const box = document.createElement('div');
  box.append(t.content);
  n.html = box.innerHTML;
  return true;
}
// Pasted text used to be stored as one block per line. Turns that into plain line breaks, which
// is what lists and images work with. Bold and the like are kept.
function withoutBlocks(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  let any = false, pending = false, last = '';
  const add = (out, node, text) => {
    if (pending) { out.push(document.createTextNode('\n')); pending = false; }
    if (node) out.push(node);
    any = true;
    last = text;
  };
  const dropFinalBreak = (el) => {
    let q = el.lastChild;
    while (q && q.lastChild) q = q.lastChild;
    if (q?.nodeName === 'BR') q.remove();
    else if (q?.nodeType === 3 && q.data.endsWith('\n')) q.data = q.data.slice(0, -1);
  };
  let count = 0;
  const walk = (from, out) => {
    for (const q of [...from.childNodes]) {
      if (q.nodeType === 3) { if (q.data) { add(out, q, q.data); count++; } }
      else if (q.nodeName === 'BR') { add(out, document.createTextNode('\n'), '\n'); count++; }
      else if (/^(DIV|P)$/.test(q.nodeName)) {
        if (any && !pending && !last.endsWith('\n')) pending = true;
        dropFinalBreak(q);
        const was = count;
        walk(q, out);
        if (count === was) add(out, null, '');   // an empty line
        pending = any = true;
      } else if (q.childNodes.length) {
        const kids = [];
        const copy = q.cloneNode(false);
        walk(q, kids);
        copy.append(...kids);
        out.push(copy);
      } else { add(out, q, ''); count++; }
    }
  };
  const out = [];
  walk(t.content, out);
  const box = document.createElement('div');
  box.append(...out);
  box.normalize();
  return box.innerHTML;
}
async function updateOldNotes() {
  const blocks = /<(div|p)\b/i, pics = /<img\b/i;
  if (!data.notes.some(n => blocks.test(n.html) || pics.test(n.html))) return false;
  await api.backupNotes().catch(() => {});   // a failed copy must not keep PinPad from opening
  for (const n of data.notes) {
    if (blocks.test(n.html)) {
      const text = (html) => { const t = document.createElement('template'); t.innerHTML = html; return flat(t.content); };
      const old = text(n.html);
      n.html = withoutBlocks(n.html);
      // The new line breaks shift positions: keep each image after the same characters.
      const now = text(n.html);
      for (const i of imagesOf(n)) {
        let chars = old.slice(0, i.p).replace(/\n/g, '').length, p = 0;
        while (p < now.length && (chars > 0 || (now[p] === '\n' && old[i.p] && old[i.p] !== '\n'))) { if (now[p] !== '\n') chars--; p++; }
        i.p = p;
      }
    }
    if (pics.test(n.html)) await floatOldImages(n);
  }
  return true;
}

// ----- Export -----
// In the exported page each image follows the line it belongs to, so it never hides text.
// Blank lines that were only there to make room for it are dropped.
function exportHtml() {
  const copy = editor.cloneNode(true);
  const text = flat();
  const lh = lineHeight();
  const groups = new Map();
  for (const i of imagesOf(current())) {
    let e = text.indexOf('\n', i.p);
    if (e < 0) e = text.length;
    if (!groups.has(e)) groups.set(e, []);
    groups.get(e).push(i);
  }
  for (const [e, images] of [...groups].sort((a, b) => b[0] - a[0])) {
    const covers = Math.floor(Math.max(...images.map(i => shownAt(i).y + shownAt(i).h)) / lh -
      lineBox(images[0].p).bottom / lh);
    let to = Math.min(text.length, e + 1);
    for (let k = 0; k < covers && text[to] === '\n'; k++) to++;
    const pics = images.map(i => {
      const img = document.createElement('img');
      img.src = i.src;
      img.width = Math.round(i.w);
      return img;
    });
    const r = to > e ? flatRange(e, to, flatNodes(copy)) : null;
    if (r) { r.deleteContents(); r.insertNode(fragmentOf(pics)); }
    else copy.append(...pics);
  }
  return copy.innerHTML;
}
function fragmentOf(nodes) {
  const f = document.createDocumentFragment();
  f.append(...nodes);
  return f;
}
