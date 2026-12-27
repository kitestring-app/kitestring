const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCustomAlert, validAlertWav } = require('../custom-alert.cjs');
const { createNativeServices } = require('../native-services.cjs');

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

// The whole path inside the main process with real files. The page only arms the alarm, so this is what rings with the window closed.
test('an armed alarm plays the chosen file itself, and Signature once that file is removed', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-alert-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const alertsDir = path.join(__dirname, '..', '..', 'public', 'alerts');
  const own = createCustomAlert({ file: path.join(dir, 'custom-alert.wav') });
  const chosen = shipped();
  for (let i = 44; i < chosen.length; i += 2) chosen[i] ^= 0x55; // Unlike every bundled sound.
  assert.equal(own.set(chosen), true);
  let time = 1_000_000;
  const played = [];
  const services = createNativeServices({
    Notification: class { static isSupported() { return false; } },
    powerSaveBlocker: { start: () => 1, stop() {}, isStarted: () => false },
    execFile: (command, args) => { if (command === '/usr/bin/afplay') played.push(new Uint8Array(fs.readFileSync(args.at(-1)))); return { kill() {} }; },
    stateFile: path.join(dir, 'alarm.json'), alertsDir, attention() {}, showWindow() {}, customAlert: own.file,
    now: () => time, setTimer: () => 1, clearTimer() {}, readJSON: () => null, writeJSON() {},
  });
  const ring = () => {
    assert.equal(services.arm({ at: time + 1000, kind: 'focus-done', volume: 0.7, speak: false, alertSound: 'custom' }), true);
    time += 1000; services.check();
    return played.at(-1);
  };
  assert.deepEqual(ring(), chosen);
  for (const name of fs.readdirSync(alertsDir)) assert.notDeepEqual(new Uint8Array(fs.readFileSync(path.join(alertsDir, name))), chosen, name);
  own.set(null);
  assert.deepEqual(ring(), new Uint8Array(fs.readFileSync(path.join(alertsDir, 'signature-focus-done.wav'))));
  assert.equal(played.length, 2);
});
