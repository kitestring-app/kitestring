const fs = require('node:fs');
const path = require('node:path');

// The renderer sends one shape only (src/audio/customAlert.ts): 16-bit mono PCM at 44.1 kHz, ten seconds at most.
const RATE = 44100;
const HEADER = 44;
const MAX_BYTES = HEADER + 10 * RATE * 2;

function validAlertWav(value) {
  if (!(value instanceof Uint8Array) || value.length <= HEADER || value.length > MAX_BYTES || value.length % 2) return false;
  const b = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return b.toString('latin1', 0, 4) === 'RIFF' && b.readUInt32LE(4) === b.length - 8 && b.toString('latin1', 8, 16) === 'WAVEfmt ' &&
    b.readUInt32LE(16) === 16 && b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1 && b.readUInt32LE(24) === RATE &&
    b.readUInt32LE(28) === RATE * 2 && b.readUInt16LE(32) === 2 && b.readUInt16LE(34) === 16 &&
    b.toString('latin1', 36, 40) === 'data' && b.readUInt32LE(40) === b.length - HEADER;
}

/** Keeps the person's own alarm sound at one fixed path, so the renderer never names a file. */
function createCustomAlert({ file }) {
  return {
    set(value) {
      try {
        if (value === null) { fs.rmSync(file, { force: true }); return true; }
        if (!validAlertWav(value)) return false;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, value, { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
        return true;
      } catch { return false; }
    },
    /** The path to play, or null when there is nothing saved. */
    file() { try { return fs.statSync(file).size > HEADER ? file : null; } catch { return null; } },
  };
}
module.exports = { createCustomAlert, validAlertWav };
