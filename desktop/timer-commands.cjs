const TIMER_COMMANDS = Object.freeze(['toggle', 'pause', 'skip', 'reset', 'undo', 'stop', 'stopSound', 'stopAndPause', 'beginEndHold', 'cancelEndHold']);
const validAttentionCommand = value => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 3 && value.action === 'answerAttention' && ['continue', 'stop', 'dismiss'].includes(value.choice) && typeof value.segId === 'string' && value.segId.length > 0 && value.segId.length <= 128;
const validTimerCommand = value => validAttentionCommand(value) || (typeof value === 'string' ? TIMER_COMMANDS.includes(value) : !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 2 && value.action === 'endHardSession' && typeof value.reason === 'string' && value.reason.length <= 500);
const refusal = reason => ({ ok: false, reason });

const validTimerResult = result => !!result && (result.ok === true || (result.ok === false && ['unavailable', 'hard-mode', 'hold-required', 'reason-required', 'stale-segment', 'typing-guard'].includes(result.reason)));
/** The authoritative renderer executes timerActions and returns its typed result. */
function createTimerCommands({ send, timeoutMs = 5000, valid = validTimerCommand, validResult = validTimerResult }) {
  let serial = 0;
  const pending = new Map();
  return {
    request(command, origin) {
      const cli = command && ['status', 'start', 'pause', 'resume', 'skip', 'stop'].includes(command.cli) && Number.isFinite(command.expires);
      if (!cli && !valid(command)) return Promise.resolve(refusal('invalid-command'));
      const id = ++serial;
      return new Promise(resolve => {
        const timer = setTimeout(() => { pending.delete(id); resolve(refusal('unavailable')); }, timeoutMs);
        timer.unref?.();
        pending.set(id, { resolve, timer });
        if (!send({ id, command, ...(origin ? { origin } : {}) })) { clearTimeout(timer); pending.delete(id); resolve(refusal('unavailable')); }
      });
    },
    reply(id, result) {
      if (!validResult(result)) return;
      const item = pending.get(id);
      if (!item) return;
      pending.delete(id); clearTimeout(item.timer); item.resolve(result);
    },
  };
}
module.exports = { TIMER_COMMANDS, validTimerCommand, validAttentionCommand, createTimerCommands };
