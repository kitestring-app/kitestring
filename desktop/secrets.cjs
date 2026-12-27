// Webhook addresses and access tokens, encrypted with the Mac's Keychain. The page can store one, never read one back.
const nodeFs = require('node:fs');
const path = require('node:path');

function createSecrets({ file, safeStorage, fs = nodeFs }) {
  const available = () => !!safeStorage?.isEncryptionAvailable?.() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
  let saved = null;
  function load() {
    if (saved) return saved;
    let raw;
    try { raw = fs.readFileSync(file); } catch (error) { if (error.code === 'ENOENT') return saved = {}; return null; }
    if (!available()) return null; // Locked for now. Never mistake it for empty, or a save would drop the rest.
    try {
      const value = JSON.parse(safeStorage.decryptString(raw));
      return saved = Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string'));
    } catch { return null; }
  }
  return {
    get: name => load()?.[name] ?? null,
    /** null removes it. False means nothing was changed. */
    set(name, value) {
      // An unreadable file (a new Keychain, say) can only be replaced by a fresh value. A locked one is left alone.
      if (!load() && !available()) return false;
      const next = { ...(load() ?? {}) };
      if (value === null) delete next[name]; else next[name] = value;
      try {
        if (!Object.keys(next).length) fs.rmSync(file, { force: true });
        else {
          if (!available()) return false;
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(`${file}.tmp`, safeStorage.encryptString(JSON.stringify(next)), { mode: 0o600 });
          fs.renameSync(`${file}.tmp`, file);
        }
      } catch { return false; }
      saved = next;
      return true;
    },
    clear() { saved = {}; try { fs.rmSync(file, { force: true }); return true; } catch { return false; } },
  };
}
module.exports = { createSecrets };
