// Opt-in connections to other apps. Everything starts off, and nothing leaves this Mac until a switch is on.
// Choices live in the profile folder, not in the page's stores, so they are never synced or exported.
const nodeFs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({ links: false });
const VALID = { links: v => typeof v === 'boolean' };
const isObj = value => !!value && typeof value === 'object' && !Array.isArray(value);

function createConnections({ file, fs = nodeFs, log = console.error }) {
  let saved = { ...DEFAULTS };
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of Object.keys(DEFAULTS)) if (isObj(stored) && Object.hasOwn(stored, key) && VALID[key](stored[key])) saved[key] = stored[key];
  } catch { /* First run, or an unreadable file: everything stays off. */ }
  return {
    get: () => ({ ...saved }),
    /** Returns the saved choices, or null when the change was refused or could not be written. */
    change(patch) {
      if (!isObj(patch) || !Object.keys(patch).length || !Object.keys(patch).every(key => Object.hasOwn(VALID, key) && VALID[key](patch[key]))) return null;
      const next = { ...saved, ...patch };
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
      } catch (error) { log(`Could not save connections: ${error.code ?? 'error'}`); return null; }
      saved = next;
      return { ...saved };
    },
  };
}
function registerConnections(ipcMain, { trusted, connections }) {
  ipcMain.handle('desktop:connections-get', event => trusted(event) ? connections.get() : null);
  ipcMain.handle('desktop:connections-set', (event, patch) => trusted(event) ? connections.change(patch) : null);
}
module.exports = { DEFAULTS, createConnections, registerConnections };
