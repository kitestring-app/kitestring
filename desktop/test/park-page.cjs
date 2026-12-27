const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'park.js'), 'utf8');

/** Opens the capture page over storage that outlives it, as the app's own does. */
function open(storage, save = async () => true) {
  const on = target => (name, fn) => { target[name] = fn; };
  const input = { value: '', disabled: false, focus() {}, handlers: {} }, form = { handlers: {} }, closed = [];
  input.addEventListener = on(input.handlers); form.addEventListener = on(form.handlers);
  vm.runInNewContext(source, {
    document: { querySelector: name => name === 'input' ? input : form },
    window: { parking: { save, close: () => closed.push(true) }, addEventListener() {} },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
  });
  return { input, closed, type(text) { input.value = text; input.handlers.input(); }, submit: () => form.handlers.submit({ preventDefault() {} }), key: key => input.handlers.keydown({ key, preventDefault() {} }) };
}
test('a half-typed thought is still there after clicking into another app', () => {
  const storage = new Map();
  open(storage).type('Ask Sam about the');
  assert.equal(open(storage).input.value, 'Ask Sam about the');
});
test('Escape and a successful save both leave the next capture empty', async () => {
  const storage = new Map();
  const first = open(storage); first.type('never mind'); first.key('Escape');
  assert.equal(first.closed.length, 1);
  assert.equal(open(storage).input.value, '');
  const saved = [];
  const second = open(storage, async text => { saved.push(text); return true; });
  second.type('Buy milk'); await second.submit();
  assert.deepEqual(saved, ['Buy milk']);
  assert.equal(open(storage).input.value, '');
});
test('a thought that could not be saved stays in the box and in the draft', async () => {
  for (const save of [async () => false, async () => { throw new Error('gone'); }]) {
    const storage = new Map();
    const page = open(storage, save);
    page.type('Call home'); await page.submit();
    assert.equal(page.input.disabled, false);
    assert.equal(open(storage).input.value, 'Call home');
  }
});
