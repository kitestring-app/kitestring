const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCustomAlert, validAlertWav } = require('../custom-alert.cjs');

const shipped = () => new Uint8Array(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'alerts', 'bell-focus-done.wav')));

test('keeps a valid sound at its one path, replaces it and removes it', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-alert-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'custom-alert.wav'), own = createCustomAlert({ file });
  assert.equal(own.file(), null);
  const wav = shipped();
  assert.equal(own.set(wav), true);
  assert.equal(own.file(), file);
  assert.deepEqual(new Uint8Array(fs.readFileSync(file)), wav);
  assert.equal(own.set(wav.slice(0, 100)), false);
  assert.equal(own.file(), file, 'a refused sound leaves the saved one alone');
  assert.equal(own.set(null), true);
  assert.equal(own.file(), null);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('accepts only the one WAV shape the page writes', () => {
  assert.equal(validAlertWav(shipped()), true);
  const stereo = shipped(); stereo[22] = 2;
  const renamed = shipped(); renamed[0] = 0;
  const tooLong = new Uint8Array(44 + 11 * 44100 * 2);
  for (const bad of [undefined, null, 'x', {}, [], new Uint8Array(0), new Uint8Array(500), stereo, renamed, tooLong]) assert.equal(validAlertWav(bad), false);
});
