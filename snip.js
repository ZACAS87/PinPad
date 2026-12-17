'use strict';
const api = window.snip;
const box = document.getElementById('box');
const dim = document.getElementById('dim');
let start = null;
let rect = null;

api.getImage().then((url) => { document.getElementById('shot').src = url; });

function draw(x1, y1, x2, y2) {
  const x = Math.min(x1, x2), y = Math.min(y1, y2);
  const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
  rect = { x, y, w, h };
  Object.assign(box.style, { display: 'block', left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
  const sf = window.devicePixelRatio || 1;
  dim.textContent = `${Math.round(w * sf)} × ${Math.round(h * sf)}`;
  dim.style.top = y < 28 ? '4px' : '-24px';
}

document.addEventListener('mousedown', (e) => {
  if (e.button === 2) { api.cancel(); return; }
  if (e.button !== 0) return;
  start = { x: e.clientX, y: e.clientY };
  document.body.classList.add('dragging');
  draw(start.x, start.y, start.x, start.y);
});
document.addEventListener('mousemove', (e) => {
  if (start) draw(start.x, start.y, e.clientX, e.clientY);
});
document.addEventListener('mouseup', (e) => {
  if (!start || e.button !== 0) return;
  start = null;
  if (rect && rect.w > 4 && rect.h > 4) {
    api.done({ ...rect, vw: window.innerWidth, vh: window.innerHeight });
  } else {
    // A click without a drag: start over.
    box.style.display = 'none';
    document.body.classList.remove('dragging');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') api.cancel();
  if (e.key === 'Enter') api.done(null);
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
