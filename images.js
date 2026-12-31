'use strict';
// ---------- Images ----------
// An image is part of the text: it has a line of its own, under the line it was pasted to.
// So whatever is below it moves down when it grows, and it can never cover text.
//
// In the text there is only a light stand-in that holds the space:
//   <img class="pic" data-id data-w data-h data-x>     size and distance from the left
// The picture itself is kept in note.images as { id, src } and is drawn exactly over the
// stand-in, on a layer that also carries the frame, the corner grips and the delete button.
// Every change is made to the stand-in through the browser's own editing, so Ctrl+Z covers it.
const scroller = $('scroll');
const page = $('page');
const layer = $('layer');

const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';
const PIC = '\uFFFC';   // stands for an image in the flat text
const SIDE = 12;        // same as the editor's side padding
const MIN_SIZE = 40;
let selectedImage = null;
const picturesOf = (n) => (n.images ||= []);
const standIns = () => [...editor.querySelectorAll('img.pic')];
const standIn = (id) => standIns().find(m => m.dataset.id === id);
const usedIn = (html, id) => html.includes(`data-id="${id}"`);

// What goes to disk. Pictures no longer in a note stay in memory only, so undo can bring them back.
const savedData = () => ({
  ...data,
  notes: data.notes.map(n => ({ ...n, images: picturesOf(n).filter(i => usedIn(n.html, i.id)) }))
});

function standInHtml({ id, w, h, x = 0 }) {
  const m = document.createElement('img');
  m.className = 'pic';
  m.dataset.id = id;
  m.dataset.w = Math.round(w);
  m.dataset.h = Math.round(h);
  if (x) m.dataset.x = Math.round(x);
  m.src = BLANK;
  fit(m);
  return m.outerHTML;
}
const saved = (m) => ({ id: m.dataset.id, w: +m.dataset.w || 200, h: +m.dataset.h || 150, x: +m.dataset.x || 0 });

// ----- The text as one string: <br> counts as a line break, an image as one character -----
function flatNodes(root = editor) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const out = [];
  let n;
  while ((n = w.nextNode())) {
    if (n.nodeType === 3) out.push({ node: n, text: n.data });
    else if (n.nodeName === 'BR') out.push({ node: n, text: '\n', atom: true });
    else if (n.nodeName === 'IMG') out.push({ node: n, text: PIC, atom: true });
  }
  return out;
}
const flat = (root) => flatNodes(root).map(n => n.text).join('');
const childIndex = (node) => [...node.parentNode.childNodes].indexOf(node);

function flatIndex(container, offset) {
  const r = document.createRange();
  r.setStart(container, offset);
  let i = 0;
  for (const { node, text, atom } of flatNodes()) {
    if (node === container) return i + (atom ? 0 : offset);
    const at = atom ? [node.parentNode, childIndex(node)] : [node, 0];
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
  for (const { node, text, atom } of nodes) {
    const end = i + text.length;
    if (!started && a < end) {
      atom ? r.setStartBefore(node) : r.setStart(node, a - i);
      started = true;
    }
    if (started && b <= end) {
      atom ? r.setEndAfter(node) : r.setEnd(node, b - i);
      return r;
    }
    i = end;
  }
  return null;
}
function selectFlat(a, b) {
  const r = flatRange(a, b);
  if (!r) return;
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function setCursor(p) {
  const s = getSelection();
  let i = 0;
  for (const { node, text, atom } of flatNodes()) {
    if (p < i + text.length || (p === i + text.length && !atom && !text.endsWith('\n'))) {
      if (atom) s.collapse(node.parentNode, childIndex(node));
      else s.collapse(node, p - i);
      return;
    }
    i += text.length;
  }
  s.selectAllChildren(editor);
  s.collapseToEnd();
}
// The line around p, without its line break.
function lineAt(p, text = flat()) {
  const start = p > 0 ? text.lastIndexOf('\n', p - 1) + 1 : 0;
  let stop = text.indexOf('\n', p);
  if (stop < 0) stop = text.length;
  return { start, stop, text: text.slice(start, stop) };
}
const isPicLine = (t) => t.includes(PIC);
// A line break at the very end only holds the last, empty line open. It isn't a line itself.
const textEnd = (text) => (text.endsWith('\n') ? text.length - 1 : text.length);

function exec(command, value) {
  selectImage(null);
  return document.execCommand(command, false, value);
}

// ----- Size on screen -----
// The scrollbar's width is always left out, so an image can't make it flicker on and off.
const room = () => Math.max(MIN_SIZE, scroller.offsetWidth - 10 - SIDE * 2);

// A narrow window shrinks an image on screen, not in the saved note.
function fit(m, g = saved(m)) {
  const k = Math.min(1, room() / g.w);
  const w = Math.max(1, Math.round(g.w * k)), h = Math.max(1, Math.round(g.h * k));
  const x = Math.max(0, Math.min(Math.round(g.x), Math.floor(room() - w)));
  const put = (name, v) => { if (m.getAttribute(name) !== String(v)) m.setAttribute(name, v); };
  put('width', w);
  put('height', h);
  if (x) put('hspace', x); else m.removeAttribute('hspace');
}

// ----- Drawing -----
function layoutImages() {
  if (!data || !opened) return;
  const pictures = new Map(picturesOf(current()).map(i => [i.id, i.src]));
  const shots = new Map([...layer.querySelectorAll('.shot')].map(el => [el.dataset.id, el]));
  const all = standIns();
  if (!busy) all.forEach(m => fit(m));
  const base = page.getBoundingClientRect();
  for (const m of all) {
    const id = m.dataset.id;
    const el = shots.get(id) || newShot(id, pictures.get(id));
    shots.delete(id);
    if (el.classList.contains('dragging')) continue;
    const r = m.getBoundingClientRect();
    place(el, { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height });
  }
  for (const [id, el] of shots) {
    if (id === selectedImage) selectedImage = null;
    el.remove();
  }
}
let busy = false;        // an image is being resized or moved with the mouse
function place(el, g) {
  el.style.left = g.x + 'px';
  el.style.top = g.y + 'px';
  el.style.width = g.w + 'px';
  el.style.height = g.h + 'px';
}
function newShot(id, src) {
  const el = document.createElement('div');
  el.className = 'shot';
  el.dataset.id = id;
  const img = document.createElement('img');
  if (src) img.src = src;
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
  return el;
}
new ResizeObserver(layoutImages).observe(editor);
editor.addEventListener('input', layoutImages);

function selectImage(id) {
  if (id === selectedImage) return;
  selectedImage = id;
  for (const el of layer.querySelectorAll('.shot')) el.classList.toggle('selected', el.dataset.id === id);
}
// Called when a note is opened.
function openImages() {
  selectedImage = null;
  layer.textContent = '';
  layoutImages();
}
function imageChanged() {
  layoutImages();
  updateCount();
  scheduleSave();
}

// ----- Adding, changing, deleting -----
async function measure(src) {
  const img = new Image();
  img.src = src;
  try { await img.decode(); return { w: img.naturalWidth || 200, h: img.naturalHeight || 150 }; } catch { return { w: 200, h: 150 }; }
}
function fitted({ w, h }) {
  const k = Math.min(1, room() / w);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
const pasteTarget = () => flatSelection()?.[1] ?? flat().length;

// Puts an image on a line of its own under the line at p (or on that line, if it's empty).
async function addImage(src, p) {
  const n = current();
  const size = fitted(await measure(src));
  const id = uid();
  picturesOf(n).push({ id, src });
  const html = standInHtml({ id, ...size });
  if (current() !== n) {   // you switched notes meanwhile: it still belongs to the first one
    n.html += (n.html ? '\n' : '') + html + '\n\n';
    scheduleSave();
    return;
  }
  editor.focus({ preventScroll: true });
  const text = flat();
  const end = textEnd(text);
  const from = p = Math.min(p, end);
  let line = lineAt(p, text);
  // Images already under this line stay first.
  if (!isPicLine(line.text) && line.text) {
    while (line.stop < end) {
      const next = lineAt(line.stop + 1, text);
      if (!isPicLine(next.text)) break;
      line = next;
    }
  }
  const last = line.stop >= end;
  // At the end of the note, a line is left below for the cursor, so you can type on under the
  // image. The closing line break is replaced along with it, as the browser may drop it.
  const at = line.text ? line.stop : line.start;
  if (last && at < text.length) selectFlat(at, text.length);
  else setCursor(at);
  exec('insertHTML', (line.text ? '\n' : '') + html + (last ? '\n\n' : line.text ? '' : '\n'));
  // On an empty line, the image takes it and the line you were on is right below.
  setCursor(!line.text ? at + 2 : last ? at + 3 : from);
  imageChanged();
  layer.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
}

const flatIndexOf = (m) => flatIndex(m.parentNode, childIndex(m));

function changeImage(id, g) {
  const m = standIn(id);
  if (!m) return;
  const keep = flatSelection();
  editor.focus({ preventScroll: true });
  const at = flatIndexOf(m);
  selectFlat(at, at + 1);
  document.execCommand('insertHTML', false, standInHtml({ ...saved(m), ...g }));
  setCursor(keep ? keep[1] : at + 1);
  imageChanged();
}
// Removes the image together with its line.
function deleteImage(id) {
  const m = standIn(id);
  if (!m) return;
  editor.focus({ preventScroll: true });
  const keep = flatSelection()?.[1] ?? 0;
  const text = flat();
  const at = flatIndexOf(m);
  const alone = lineAt(at, text).text === PIC;
  const a = alone && at > 0 ? at - 1 : at;
  const b = alone && at === 0 && at + 1 < textEnd(text) ? at + 2 : at + 1;
  selectFlat(a, b);
  exec('delete');
  setCursor(keep >= b ? keep - (b - a) : Math.min(keep, a));
  imageChanged();
}
// Moves an image's line in front of the line that starts at `to`. All in one undo step: the
// piece of text between the old and the new place is put back in its new order.
function moveImage(id, to, x) {
  const m = standIn(id);
  const text = flat();
  const own = lineAt(flatIndexOf(m), text);
  if (own.text !== PIC || to === null || (to >= own.start && to <= own.stop + 1)) { changeImage(id, { x }); return; }
  editor.focus({ preventScroll: true });
  const end = textEnd(text);
  const up = to < own.start;
  const a = up ? to : own.start;
  const b = up ? own.stop : Math.min(to - 1, end);
  const piece = document.createElement('div');
  piece.append(flatRange(a, b).cloneContents());
  piece.querySelector(`[data-id="${id}"]`).remove();
  // Take the line break that belonged to the image's line out of the rest.
  const nodes = flatNodes(piece).filter(q => q.text);
  const q = up ? nodes[nodes.length - 1] : nodes[0];
  if (q.atom) q.node.remove();
  else q.node.data = up ? q.text.slice(0, -1) : q.text.slice(1);
  const html = standInHtml({ ...saved(m), x });
  selectFlat(a, b);
  document.execCommand('insertHTML', false, up ? html + '\n' + piece.innerHTML : piece.innerHTML + '\n' + html);
  setCursor(up ? a + 1 : b);
  imageChanged();
}

// ----- Keeping text off an image's line -----
// Typing next to an image goes to a line of its own instead: below it, or above it if the
// cursor was in front of it.
function leaveImageLine() {
  const sel = flatSelection();
  if (!sel || sel[0] !== sel[1]) return;
  const text = flat();
  const line = lineAt(sel[0], text);
  if (!isPicLine(line.text)) return;
  if (text.slice(line.start, sel[0]).includes(PIC)) {
    setCursor(line.stop);
    exec('insertLineBreak');
  } else {
    exec('insertHTML', '\n');
    setCursor(sel[0]);
  }
}
editor.addEventListener('beforeinput', (e) => {
  selectImage(null);
  if (e.inputType !== 'insertText' || !e.data || e.isComposing) return;
  const sel = flatSelection();
  if (!sel || sel[0] !== sel[1] || !isPicLine(lineAt(sel[0]).text)) return;
  e.preventDefault();
  leaveImageLine();
  exec('insertText', e.data);
});
// Backspace or Delete towards an image selects it first; pressing again deletes it.
function deleteTowardsImage(back) {
  const sel = flatSelection();
  if (!sel || sel[0] !== sel[1]) return false;
  const p = sel[0], text = flat();
  const near = back ? p - 1 : p;
  let at = -1;
  if (text[near] === PIC) at = near;
  else if (text[near] === '\n') {
    const mine = lineAt(p, text).text;
    const other = back ? near - 1 : near + 1;
    if (text[other] === PIC && mine) at = other;
    else if (isPicLine(mine) && text[other] !== undefined && text[other] !== '\n') return true;   // would pull text up beside it
  }
  if (at < 0) return false;
  selectImage(flatNodesAt(at)?.dataset.id);
  return true;
}
function flatNodesAt(p) {
  let i = 0;
  for (const { node, text } of flatNodes()) {
    if (p < i + text.length) return node;
    i += text.length;
  }
  return null;
}

// ----- Mouse: select, resize, move -----
const dropLine = document.createElement('div');
dropLine.id = 'dropline';

// The places an image can be dropped: in front of each line, and after the last one.
function dropPlaces() {
  const text = flat(), nodes = flatNodes(), end = textEnd(text);
  const base = page.getBoundingClientRect().top;
  const out = [];
  let bottom = parseFloat(getComputedStyle(editor).paddingTop);
  for (let s = 0; s <= end;) {
    const { stop } = lineAt(s, text);
    const rects = [...(flatRange(s, Math.max(stop, Math.min(s + 1, text.length)), nodes)?.getClientRects() || [])];
    const top = rects.length ? Math.min(...rects.map(r => r.top)) - base : bottom;
    out.push({ to: s, y: (top + bottom) / 2 });
    if (rects.length) bottom = Math.max(...rects.map(r => r.bottom)) - base;
    s = stop + 1;
  }
  out.push({ to: end + 1, y: bottom + 2 });
  return out;
}

layer.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.shot');
  if (!el || e.button !== 0) return;
  e.preventDefault();
  const id = el.dataset.id;
  const m = standIn(id);
  selectImage(id);
  editor.focus({ preventScroll: true });
  if (!m || e.target.closest('.shot-x')) return;

  const corner = e.target.dataset.corner;
  const base = page.getBoundingClientRect();
  const box = m.getBoundingClientRect();
  const start = { x: +m.getAttribute('hspace') || 0, y: box.top - base.top, w: box.width, h: box.height };
  const at = (ev) => ({ x: ev.clientX, y: ev.clientY + scroller.scrollTop });
  const from = at(e);
  let g = start, moved = false, places = null, target = null;
  el.setPointerCapture(e.pointerId);

  const move = (ev) => {
    const q = at(ev), dx = q.x - from.x, dy = q.y - from.y;
    if (!moved && Math.hypot(dx, dy) < 3) return;
    if (!moved && !corner) { places = dropPlaces(); el.classList.add('dragging'); layer.append(dropLine); }
    moved = busy = true;
    const r = scroller.getBoundingClientRect();
    if (ev.clientY < r.top + 16) scroller.scrollTop -= 12;
    if (ev.clientY > r.bottom - 16) scroller.scrollTop += 12;

    if (corner) {
      const west = corner[1] === 'w', north = corner[0] === 'n';
      let w = start.w + (west ? -dx : dx), h = start.h + (north ? -dy : dy);
      if (!ev.ctrlKey) {               // proportions stay locked; Ctrl frees them
        const k = Math.min(Math.max(w / start.w, h / start.h, MIN_SIZE / Math.min(start.w, start.h)), room() / start.w);
        w = start.w * k; h = start.h * k;
      } else {
        w = Math.min(room(), Math.max(MIN_SIZE, w)); h = Math.max(MIN_SIZE, h);
      }
      g = { w, h, x: Math.max(0, Math.min(west ? start.x + start.w - w : start.x, room() - w)) };
      fit(m, g);                       // the text below moves along straight away
      layoutImages();
      return;
    }
    const x = Math.max(0, Math.min(start.x + dx, room() - start.w));
    g = { ...start, x: x < 10 ? 0 : x };
    place(el, { x: SIDE + g.x, y: start.y + dy, w: start.w, h: start.h });
    // A sideways drag only shifts it. Further up or down, it goes to the nearest gap between lines.
    target = null;
    if (Math.abs(dy) > 14) {
      const y = q.y - r.top;
      target = places.reduce((a, b) => (Math.abs(b.y - y) < Math.abs(a.y - y) ? b : a));
      dropLine.style.top = target.y - 1 + 'px';
    }
    dropLine.classList.toggle('hidden', !target);
  };
  const end = () => {
    for (const t of ['pointermove', 'pointerup', 'pointercancel']) el.removeEventListener(t, t === 'pointermove' ? move : end);
    busy = false;
    el.classList.remove('dragging');
    dropLine.remove();
    if (moved) {
      fit(m);                          // back to how it was, so that undo returns to it
      if (corner) changeImage(id, g);
      else moveImage(id, target ? target.to : null, g.x);
      selectImage(id);
    }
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
const pictureOf = (id) => picturesOf(current()).find(i => i.id === id)?.src;
// Double-click an image to see it full size.
layer.addEventListener('dblclick', (e) => {
  const el = e.target.closest('.shot');
  if (!el || e.target.closest('.shot-x')) return;
  $('viewer-img').src = pictureOf(el.dataset.id);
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
  const done = () => { e.preventDefault(); e.stopPropagation(); };
  if (e.ctrlKey && !e.altKey && (k === 'z' || k === 'y')) {
    done();
    editor.focus({ preventScroll: true });
    selectImage(null);
    document.execCommand(k === 'y' || e.shiftKey ? 'redo' : 'undo');
    // Undo leaves what it brought back selected. With an image in there, that can't be seen, and
    // the next letter typed would wipe it out.
    const sel = flatSelection();
    if (sel && sel[0] !== sel[1] && flat().slice(...sel).includes(PIC)) setCursor(sel[0]);
    imageChanged();
    if (e.shiftKey) api.sendShiftChord();
    return;
  }
  if (e.ctrlKey) return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selectedImage) { done(); deleteImage(selectedImage); }
    else if (editor.contains(document.activeElement) && deleteTowardsImage(e.key === 'Backspace')) done();
  } else if (e.key === 'Escape') selectImage(null);
}, true);

// Copy or cut the selected image.
for (const type of ['copy', 'cut']) {
  document.addEventListener(type, (e) => {
    if (!selectedImage || !getSelection().isCollapsed) return;
    e.preventDefault();
    e.stopPropagation();
    const src = pictureOf(selectedImage);
    if (src) api.copyImage(src);
    if (type === 'cut') deleteImage(selectedImage);
  }, true);
}

// ----- Notes from older versions -----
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

// 1.5 and 1.6 kept images beside the text, with a position ({ p, x, w, h, gap }) and blank lines
// to make room. Gives each a line of its own there and takes those blank lines out again.
function attachImages(n, root) {
  const old = picturesOf(n).filter(i => i.p !== undefined && !usedIn(n.html, i.id));
  const lh = data.fontSize * 1.5;
  const put = (at, drop, before, i, after) => {
    const nodes = flatNodes(root);
    const r = drop ? flatRange(at, at + drop, nodes) : at < flat(root).length ? flatRange(at, at + 1, nodes) : null;
    const t = document.createElement('template');
    t.innerHTML = standInHtml({ id: i.id, w: i.w, h: i.h, x: Math.max(0, i.x - SIDE) });
    const parts = [before, t.content.firstChild, after].filter(Boolean);
    if (!r) { root.append(...parts); return; }
    if (drop) r.deleteContents(); else r.collapse(true);
    const f = document.createDocumentFragment();
    f.append(...parts);
    r.insertNode(f);
  };
  // From the bottom up, so earlier positions stay valid.
  for (const i of old.map((v, k) => [v, k]).sort((a, b) => b[0].p - a[0].p || b[1] - a[1]).map(q => q[0])) {
    const text = flat(root);
    const p = Math.min(i.p, textEnd(text));
    const line = lineAt(p, text);
    const at = line.text ? line.stop : line.start;
    // Blank lines the image was sitting on.
    const max = i.gap || Math.ceil((i.h + 12) / lh);
    const from = line.text ? line.stop + 1 : line.start;
    let blank = 0;
    while (blank < max && text[from + blank] === '\n') blank++;
    const last = from + blank >= textEnd(text);
    if (line.text) {
      if (blank) put(from, blank, null, i, last && !text.slice(from + blank) ? '\n\n' : '\n');
      else put(at, 0, '\n', i, line.stop >= text.length ? '\n\n' : null);
    } else put(at, blank, null, i, last && !text.slice(from + blank) ? '\n\n' : '\n');
  }
  n.images = picturesOf(n).map(({ id, src }) => ({ id, src }));
}
// Before 1.5 the pictures were in the text itself.
async function takeOutPictures(n, root) {
  for (const img of [...root.querySelectorAll('img:not(.pic)')]) {
    const src = img.getAttribute('src') || '';
    const size = fitted(await measure(src));
    const id = uid();
    picturesOf(n).push({ id, src });
    const text = flatNodes(root).filter(q => q.node.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING).map(q => q.text).join('');
    const rest = flatNodes(root).some(q => q.node !== img && q.text && img.compareDocumentPosition(q.node) & Node.DOCUMENT_POSITION_FOLLOWING);
    const t = document.createElement('template');
    t.innerHTML = standInHtml({ id, ...size });
    img.replaceWith(...[text && !text.endsWith('\n') ? '\n' : '', t.content.firstChild, rest ? '\n' : '\n\n'].filter(Boolean));
  }
}
async function updateOldNotes() {
  const blocks = (n) => /<(div|p)\b/i.test(n.html);
  const inText = (n) => (n.html.match(/<img\b/gi) || []).length > (n.html.match(/<img class="pic"/g) || []).length;
  const beside = (n) => picturesOf(n).some(i => i.p !== undefined);
  if (!data.notes.some(n => blocks(n) || inText(n) || beside(n))) return false;
  await api.backupNotes().catch(() => {});   // a failed copy must not keep PinPad from opening
  const parse = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content; };
  for (const n of data.notes) {
    if (blocks(n)) {
      const old = flat(parse(n.html));
      n.html = withoutBlocks(n.html);
      // The new line breaks shift positions: keep each image after the same characters.
      const now = flat(parse(n.html));
      for (const i of picturesOf(n)) {
        if (i.p === undefined) continue;
        let chars = old.slice(0, i.p).replace(/\n/g, '').length, p = 0;
        while (p < now.length && (chars > 0 || (now[p] === '\n' && old[i.p] && old[i.p] !== '\n'))) { if (now[p] !== '\n') chars--; p++; }
        i.p = p;
      }
    }
    if (!inText(n) && !beside(n)) continue;
    const root = document.createElement('div');
    root.append(parse(n.html));
    if (beside(n)) attachImages(n, root);
    await takeOutPictures(n, root);
    root.normalize();
    n.html = root.innerHTML;
  }
  return true;
}

// ----- Export -----
// The exported page gets the real pictures, on the same lines as in the note.
function exportHtml() {
  const copy = editor.cloneNode(true);
  for (const m of copy.querySelectorAll('img.pic')) {
    const g = saved(m);
    const k = Math.min(1, 900 / g.w);
    const img = document.createElement('img');
    img.src = pictureOf(g.id) || BLANK;
    img.width = Math.round(g.w * k);
    img.height = Math.round(g.h * k);
    if (g.x) img.hspace = Math.round(Math.min(g.x, 900 - img.width));
    m.replaceWith(img);
  }
  return copy.innerHTML;
}
