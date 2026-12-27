let binding;
function load() {
  if (binding === undefined) {
    try { binding = require('./native/panel.node'); }
    catch (error) { binding = null; console.warn('[panel] a click on a floating window may bring Kitestring forward:', error?.code ?? error?.message); }
  }
  return binding;
}
/**
 * Lets a `type: 'panel'` window take clicks while the app you are working in stays in front. See native/panel.m for why
 * Electron's own panel does not on macOS 27. Without the helper the window still works, it just comes forward on a click.
 */
function stayBehind(window, { platform = process.platform, native = load } = {}) {
  if (platform !== 'darwin') return false;
  try { return native()?.preventActivation(window.getNativeWindowHandle()) === true; } catch { return false; }
}
module.exports = { stayBehind };
