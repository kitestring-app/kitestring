// Compiles native/panel.m into native/panel.node with the Mac's own clang. No dependency, no Node headers.
const { execFileSync } = require('node:child_process');
const { rmSync } = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const source = path.join(root, 'native', 'panel.m'), output = path.join(root, 'native', 'panel.node');
rmSync(output, { force: true });
if (process.platform !== 'darwin') console.log('[build-native] skipped: only the Mac app uses it');
else {
  try {
    execFileSync('xcrun', ['clang', '-arch', 'arm64', '-mmacosx-version-min=12.0', '-bundle', '-undefined', 'dynamic_lookup',
      '-fobjc-arc', '-fvisibility=hidden', '-O2', '-Wall', '-Wextra', '-Werror', '-framework', 'AppKit', '-o', output, source], { stdio: 'inherit' });
    console.log('[build-native] native/panel.node');
  } catch (error) {
    // The app works without it, so a Mac without the command line tools can still build. CI sets REQUIRE_NATIVE.
    if (process.env.REQUIRE_NATIVE) throw error;
    console.warn('[build-native] WARNING: not built. A click on the floating timer or the pill will bring Kitestring forward. Install the tools with: xcode-select --install');
  }
}
