// Compiles native/panel.m into native/panel.node with the Mac's own clang. No dependency, no Node headers.
// The packager runs it on every Mac build (before-pack.cjs). `npm run build:native` is for running from the source tree.
const { execFileSync } = require('node:child_process');
const { rmSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const source = path.join(root, 'native', 'panel.m'), output = path.join(root, 'native', 'panel.node');

function buildNative({ exec = execFileSync, remove = rmSync } = {}) {
  remove(output, { force: true }); // An old one must not pass for this build's.
  try {
    exec('xcrun', ['clang', '-arch', 'arm64', '-mmacosx-version-min=12.0', '-bundle', '-undefined', 'dynamic_lookup',
      '-fobjc-arc', '-fvisibility=hidden', '-O2', '-Wall', '-Wextra', '-Werror', '-framework', 'AppKit', '-o', output, source], { stdio: 'inherit' });
  } catch (cause) {
    throw new Error('native/panel.node was not built. Without it a click on the floating timer brings Kitestring forward. The Mac command line tools are needed: xcode-select --install', { cause });
  }
  console.log('[build-native] native/panel.node');
}
module.exports = { buildNative };
if (require.main === module) {
  if (process.platform === 'darwin') buildNative();
  else console.log('[build-native] skipped: only the Mac app uses it');
}
