// CLI traffic stays on loopback. Never enqueue a change for a future page.
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const actions = ['start', 'pause', 'resume', 'skip', 'stop'];
const unavailable = { ok: false, reason: 'unavailable' };
const lifetime = 1400;

async function handle(req, res, request) {
  const send = (status, body = { ok: false }) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (req.headers.origin !== undefined
      || !['127.0.0.1:' + req.socket.localPort, 'localhost:' + req.socket.localPort].includes(req.headers.host)) return send(403);
  if (req.url !== '/api/timer') return send(404);
  let action = 'status';
  if (req.method === 'POST') {
    if (req.headers['x-custom-pomodoro'] !== '1') return send(403);
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 256) return send(413);
      }
      action = JSON.parse(body).action;
      if (!actions.includes(action)) return send(400);
    } catch { return send(400); }
  } else if (req.method !== 'GET') return send(405);
  try {
    const result = await request(action);
    send(result.ok ? 200 : result.reason === 'unavailable' ? 503 : 409, result);
  } catch { send(503, unavailable); }
}

function desktopServer(commands, port = 4748) {
  const server = createServer((req, res) => handle(req, res,
    cli => commands.request({ cli, expires: Date.now() + lifetime })));
  server.on('error', error => console.warn('Timer CLI unavailable', error.code));
  server.listen(port, '127.0.0.1');
  server.unref();
  return server;
}

function webBridge() {
  const owners = new Set();
  let pending;
  function reply(id, result) {
    if (!pending || id !== pending.id) return false;
    clearTimeout(pending.timeout);
    pending.resolve(result);
    pending = undefined;
    return true;
  }
  return {
    connect(stream) {
      owners.add(stream);
      stream.once('close', () => {
        owners.delete(stream);
        if (pending?.stream === stream) reply(pending.id, unavailable);
      });
    },
    request(cli) {
      // Separate browser profiles may each have a leader. Never guess which one.
      if (owners.size !== 1 || pending) return Promise.resolve(unavailable);
      const [stream] = owners;
      const id = randomUUID();
      return new Promise(resolve => {
        pending = { stream, id, resolve, timeout: setTimeout(() => reply(id, unavailable), lifetime) };
        stream.write('data: ' + JSON.stringify({ id, cli, expires: Date.now() + lifetime }) + '\n\n');
      });
    },
    reply,
  };
}
module.exports = { desktopServer, webBridge, handle };
