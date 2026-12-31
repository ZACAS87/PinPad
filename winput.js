// Small window onto Windows' own keyboard and mouse state. PinPad needs it because
// it has to know about Shift while another app has the focus.
// Exports null when it isn't available (not Windows, or the native call can't load).
let api = null;
if (process.platform === 'win32') {
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    koffi.struct('PINPAD_POINT', { x: 'long', y: 'long' });
    const GetAsyncKeyState = user32.func('short __stdcall GetAsyncKeyState(int vKey)');
    const GetCursorPos = user32.func('int __stdcall GetCursorPos(_Out_ PINPAD_POINT *p)');
    const WindowFromPoint = user32.func('intptr_t __stdcall WindowFromPoint(PINPAD_POINT p)');
    const GetAncestor = user32.func('intptr_t __stdcall GetAncestor(intptr_t hwnd, unsigned int flags)');
    const GA_ROOT = 2;

    api = {
      // Is this key held down right now?
      isDown: (vk) => (GetAsyncKeyState(vk) & 0x8000) !== 0,
      // Held now, or tapped since we last asked (so quick taps between checks aren't missed).
      wasHit: (vk) => (GetAsyncKeyState(vk) & 0x8001) !== 0,
      // Is the window under the mouse this one, and not another window covering it?
      isUnderMouse(handle) {
        const p = {};
        if (!GetCursorPos(p)) return true;
        const root = GetAncestor(WindowFromPoint(p), GA_ROOT);
        const own = handle.length === 8 ? handle.readBigInt64LE(0) : BigInt(handle.readInt32LE(0));
        return BigInt(root) === own;
      }
    };
  } catch { api = null; }
}
module.exports = api;
