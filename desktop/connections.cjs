// Opt-in connections to other apps. Everything starts off, and nothing leaves this Mac until a switch is on.
// Choices live in the profile folder, not in the page's stores, so they are never synced or exported.
const nodeFs = require('node:fs');
const path = require('node:path');
const { cleanName, createCalendar, createFocusMode, createMarker, explain, listCalendars, listShortcuts, runTool } = require('./mac-apps.cjs');
const { checkToken, createSlack } = require('./slack.cjs');
const { createTaskSources } = require('./task-sources.cjs');
const { createWebhook, webhookUrl } = require('./webhook.cjs');

const DEFAULTS = Object.freeze({
  links: false,
  webhook: false, webhookAll: false, webhookNames: true,
  focus: false, focusOn: '', focusOff: '',
  calendar: false, calendarName: '', calendarNames: true,
  slack: false, slackStatus: true, slackDnd: true, slackText: 'Focusing',
  reminders: false, todoistDone: true, remindersDone: true,
});
const NAMES = new Set(['focusOn', 'focusOff', 'calendarName']);
const statusText = v => typeof v === 'string' && v.length <= 100 && v.trim().length > 0 && !/\p{Cc}/u.test(v); // Slack takes at most 100.
const VALID = Object.fromEntries(Object.keys(DEFAULTS).map(key => [key, key === 'slackText' ? statusText : NAMES.has(key) ? v => v === '' || cleanName(v) : v => typeof v === 'boolean']));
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

/** Everything that acts on a block, plus the few things Settings can ask for. */
function createHub({ connections, secrets, blocks, markerFile, publish, run = runTool, fetch: send, timer }) {
  const last = { webhook: null, focus: null, calendar: null, slack: null };
  const settings = connections.get;
  const status = name => value => { last[name] = value; publish(api.status()); };
  const webhook = createWebhook({ settings, url: () => secrets.get('webhook'), status: status('webhook'), fetch: send, timer });
  const focus = createFocusMode({ settings, marker: createMarker({ file: markerFile }), status: status('focus'), run });
  const calendar = createCalendar({ settings, status: status('calendar'), run });
  const slack = createSlack({ settings, token: () => secrets.get('slack'), status: status('slack'), fetch: send });
  const taskSources = createTaskSources({ settings, token: () => secrets.get('todoist'), fetch: send, run });
  let stopped = false;
  blocks.listen((events, report) => {
    if (stopped) return;
    webhook.events(events);
    calendar.events(events);
    void focus.report(report);
    void slack.report(report);
  });
  const list = async (read, app) => { try { return { ok: true, ...await read(run) }; } catch (error) { return { ok: false, message: explain(error, app) }; } };
  const ACTIONS = {
    'webhook-url'(value) {
      if (value === '') { webhook.forget(); last.webhook = null; connections.change({ webhook: false }); return secrets.set('webhook', null) ? { ok: true } : { ok: false, message: 'Couldn’t remove the address. Try again.' }; }
      const url = webhookUrl(value);
      if (!url) return { ok: false, message: 'Use an address that starts with https://. Plain http:// works only on your own network.' };
      if (!secrets.set('webhook', url)) return { ok: false, message: 'Unlock your Mac Keychain to save the address.' };
      webhook.forget(); last.webhook = null;
      return { ok: true };
    },
    'webhook-test': () => webhook.test(),
    shortcuts: () => list(listShortcuts, 'Shortcuts'),
    calendars: () => list(listCalendars, 'Calendar'),
    async 'slack-token'(value) {
      if (value === '') {
        await slack.stop(); // Takes our status down while the token still works.
        last.slack = null;
        connections.change({ slack: false });
        return secrets.set('slack', null) && secrets.set('slackTeam', null) ? { ok: true } : { ok: false, message: 'Couldn’t remove the token. Try again.' };
      }
      const checked = await checkToken(value.trim(), send);
      if (!checked.ok) return checked;
      if (!secrets.set('slack', value.trim()) || !secrets.set('slackTeam', checked.team)) return { ok: false, message: 'Unlock your Mac Keychain to save the token.' };
      last.slack = null;
      return { ok: true };
    },
    async 'todoist-token'(value) {
      const token = value.trim();
      if (token) { const checked = await taskSources.check(token); if (!checked.ok) return checked; }
      return secrets.set('todoist', token || null) ? { ok: true } : { ok: false, message: token ? 'Unlock your Mac Keychain to save the token.' : 'Couldn’t remove the token. Try again.' };
    },
    ...taskSources.actions,
    async clear() {
      webhook.forget();
      const reset = connections.change({ ...DEFAULTS, focusOff: settings().focusOff });
      const released = await focus.stop();
      await slack.stop();
      for (const name of Object.keys(last)) last[name] = null;
      // If the second shortcut failed, its name stays so the next launch can still turn Do Not Disturb off.
      return secrets.clear() && reset && (!released || connections.change({ focusOff: '' })) ? { ok: true } : { ok: false, message: 'Couldn’t remove your connections. Try again.' };
    },
  };
  const api = {
    /** What Settings may show. The address itself stays here; only its host goes to the page. */
    status() {
      const url = secrets.get('webhook');
      return { webhookHost: url ? new URL(url).host : null, slackTeam: secrets.get('slack') ? secrets.get('slackTeam') ?? 'Slack' : null, todoist: !!secrets.get('todoist'), ...last };
    },
    async act(name, value = '') {
      if (typeof name !== 'string' || !Object.hasOwn(ACTIONS, name) || typeof value !== 'string' || value.length > 4096) return null;
      const result = await ACTIONS[name](value);
      publish(api.status());
      return result;
    },
    /** A switch in Settings changed: a Focus that is on may have to go off, or the other way round. */
    changed() { const report = blocks.current(); if (!report) return; void focus.report(report); void slack.report(report); },
    /** Quitting. The block is only being put away, so nothing is sent; Do Not Disturb and Slack still go off. Resolves once they have. */
    stop() { stopped = true; return Promise.all([focus.stop(), slack.stop()]); },
  };
  return api;
}
function registerConnections(ipcMain, { trusted, connections, hub, blocks }) {
  ipcMain.handle('desktop:connections-get', event => trusted(event) ? connections.get() : null);
  ipcMain.handle('desktop:connections-set', (event, patch) => {
    if (!trusted(event)) return null;
    const saved = connections.change(patch);
    if (saved) hub.changed();
    return saved;
  });
  ipcMain.handle('desktop:connections-status', event => trusted(event) ? hub.status() : null);
  ipcMain.handle('desktop:connections-act', (event, name, value) => trusted(event) ? hub.act(name, value) : null);
  ipcMain.on('desktop:block-report', (event, report) => { if (trusted(event)) blocks.update(report); });
}
module.exports = { DEFAULTS, createConnections, createHub, registerConnections };
