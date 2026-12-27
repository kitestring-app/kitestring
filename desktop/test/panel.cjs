const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { stayBehind } = require('../panel.cjs');
const { buildNative } = require('../scripts/build-native.cjs');
const { build } = require('../package.json');
const handle = Buffer.alloc(8);
const window = { getNativeWindowHandle: () => handle };

test('a panel is handed to the native helper on the Mac only', () => {
  const seen = [];
  const native = () => ({ preventActivation: value => { seen.push(value); return true; } });
  assert.equal(stayBehind(window, { platform: 'darwin', native }), true);
  assert.deepEqual(seen, [handle]);
  assert.equal(stayBehind(window, { platform: 'linux', native }), false);
  assert.equal(seen.length, 1);
});

test('a missing, refusing or failing helper never stops a window from opening', () => {
  assert.equal(stayBehind(window, { platform: 'darwin', native: () => null }), false);
  assert.equal(stayBehind(window, { platform: 'darwin', native: () => ({ preventActivation: () => false }) }), false);
  assert.equal(stayBehind(window, { platform: 'darwin', native: () => ({ preventActivation() { throw new Error('gone'); } }) }), false);
  assert.equal(stayBehind({}, { platform: 'darwin', native: () => ({ preventActivation: () => true }) }), false);
});

test('the packager itself builds the helper and ships it outside the archive, where macOS can load it', () => {
  assert.equal(build.beforePack, 'scripts/before-pack.cjs');
  assert.ok(build.files.includes('native/panel.node'));
  assert.deepEqual(build.asarUnpack, ['native/panel.node']);
});

test('a helper that does not compile stops the build, and an old one is removed first', () => {
  const steps = [];
  const remove = file => steps.push(path.basename(file));
  buildNative({ remove, exec: tool => steps.push(tool) });
  assert.deepEqual(steps, ['panel.node', 'xcrun']);
  assert.throws(() => buildNative({ remove, exec() { throw new Error('no clang'); } }), /panel\.node was not built.*xcode-select --install/);
});

test('the private call is looked up before it is used', () => {
  const source = readFileSync(path.join(__dirname, '..', 'native', 'panel.m'), 'utf8');
  assert.ok(source.indexOf('respondsToSelector:setter') < source.indexOf('objc_msgSend)(window'));
  assert.match(source, /respondsToSelector:setter/);
});
