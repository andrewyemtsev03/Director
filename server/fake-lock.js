// Runs inside pages that testers open. Games that lock the mouse think they have it, but the real cursor is left alone.
(() => {
  if (window.__quietLock) return; window.__quietLock = true;
  let held = null;
  const tell = () => setTimeout(() => document.dispatchEvent(new Event('pointerlockchange', { bubbles: true })), 0);
  for (const P of [Document.prototype, ShadowRoot.prototype]) Object.defineProperty(P, 'pointerLockElement', { configurable: true, get: () => held });
  const lock = function () { if (held !== this) { held = this; tell(); } return Promise.resolve(); };
  const free = () => { if (held) { held = null; tell(); } };
  Element.prototype.requestPointerLock = lock;
  if ('webkitRequestPointerLock' in Element.prototype) Element.prototype.webkitRequestPointerLock = lock;
  Document.prototype.exitPointerLock = free;
  Element.prototype.requestFullscreen = () => Promise.resolve();
  addEventListener('keydown', (e) => { if (e.key === 'Escape') free(); }, true);
})();
