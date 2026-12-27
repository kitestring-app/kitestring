// Runs only on Kitestring's own web addresses. Passes on one value: when the running focus block ends.
(() => {
  const root = document.documentElement;
  const send = message => {
    // After an update or removal this copy is cut off from the extension until the tab reloads.
    try { void chrome.runtime.sendMessage({ type: "page", ...message }).catch(() => undefined); } catch { observer.disconnect(); }
  };
  const report = () => send({ until: root.dataset.focusUntil ?? null });
  const observer = new MutationObserver(report);
  observer.observe(root, { attributes: true, attributeFilter: ["data-focus-until"] });
  addEventListener("pagehide", () => send({ gone: true }));
  addEventListener("pageshow", event => { if (event.persisted) report(); });
  report();
})();
