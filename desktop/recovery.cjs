/**
 * What to do when the dashboard's page dies. One crash is replaced at once. A page that dies again and again would
 * otherwise be reopened for ever, flashing up over whatever the person is doing, so after a few tries we stop and ask.
 */
function createCrashGuard({ limit = 3, withinMs = 60_000, now = Date.now } = {}) {
  let crashes = [];
  return {
    /** Records a crash. True while it is still reasonable to reopen without asking. */
    retry() {
      const at = now();
      crashes = [...crashes.filter(time => at - time < withinMs), at];
      return crashes.length < limit;
    },
    reset() { crashes = []; },
  };
}

/**
 * Notices that the installed app was replaced while this copy kept running. The old copy goes on serving a mix of old
 * code and new files, and opening the new app only brings the old one forward, so the update seems not to have worked.
 */
function createUpdateWatch({ file, fs }) {
  const stamp = () => { try { const { ino, size, mtimeMs } = fs.statSync(file); return `${ino}:${size}:${mtimeMs}`; } catch { return null; } };
  const started = stamp();
  // A missing file is an install in progress, not an update to start.
  return { replaced: () => { const current = stamp(); return started !== null && current !== null && current !== started; } };
}
module.exports = { createCrashGuard, createUpdateWatch };
