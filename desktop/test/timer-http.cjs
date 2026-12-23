const { test } = require('node:test');
const assert = require('node:assert/strict');
const { desktopServer, webBridge } = require('../timer-http.cjs');
const { createTimerCommands } = require('../timer-commands.cjs');
const { EventEmitter, once } = require('node:events');

test('loopback timer enforces host, origin, header, allowlist and returns the IPC reply', async t => {
  const sent = [];
  const commands = createTimerCommands({ send(payload) {
    sent.push(payload.command);
    queueMicrotask(() => commands.reply(payload.id, { ok: true, timer: { status: 'running' } }));
    return true;
  } });
  const server = desktopServer(commands, 0);
  await once(server, 'listening');
  t.after(() => server.close());
  assert.equal(server.address().address, '127.0.0.1');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/timer';
  const post = (action, headers = {}) => fetch(url, { method: 'POST', headers: { 'X-Custom-Pomodoro': '1', ...headers }, body: JSON.stringify({ action }) });
  assert.equal((await post('start', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await post('stop', { 'X-Custom-Pomodoro': '0' })).status, 403);
  assert.equal((await post('endHardSession')).status, 400);
  assert.deepEqual(await (await fetch(url)).json(), { ok: true, timer: { status: 'running' } });
  for (const action of ['start','pause','resume','skip','stop']) assert.equal((await post(action)).status, 200);
  assert.deepEqual(sent.map(c => c.cli), ['status','start','pause','resume','skip','stop']);
});

test('web commands require a connected owner, matching reply and no replay', async () => {
  const bridge = webBridge();
  const stream = new EventEmitter();
  const sent = [];
  stream.write = line => sent.push(JSON.parse(line.slice(6)));
  assert.equal((await bridge.request('stop')).ok, false);
  bridge.connect(stream);
  const pending = bridge.request('pause');
  assert.equal(bridge.reply('wrong', {ok:true}), false);
  assert.equal(bridge.reply(sent[0].id, {ok:false, reason:'hard-mode'}), true);
  assert.equal((await pending).reason, 'hard-mode');
  assert.equal(bridge.reply(sent[0].id, {ok:true}), false);
  const waiting = bridge.request('start');
  stream.emit('close');
  assert.equal((await waiting).ok, false);
  assert.equal((await bridge.request('start')).ok, false);
});
