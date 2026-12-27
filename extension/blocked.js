const title = document.getElementById("title"), detail = document.getElementById("detail"), open = document.getElementById("open");

/** Any page can link here, so only ever offer to open a normal web address. */
function target() {
  try {
    const url = new URL(location.hash.slice(1));
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch { return null; }
}

function render(active) {
  const url = target(), name = url ? url.hostname.replace(/^www\./, "") : "This site";
  title.textContent = `${name} ${active ? "can wait" : "is open again"}`;
  detail.textContent = active ? "You’re in a focus block. It opens again when the block ends or you pause." : "No focus block is running now.";
  document.title = active ? "Blocked during focus" : title.textContent;
  open.hidden = active || !url;
  open.textContent = `Open ${name}`;
}

async function check() {
  if (document.hidden) return;
  const status = await chrome.runtime.sendMessage({ type: "status" }).catch(() => null);
  if (status) render(status.active);
}

open.addEventListener("click", () => { const url = target(); if (url) location.replace(url.href); });
addEventListener("hashchange", () => { render(true); void check(); });
document.addEventListener("visibilitychange", () => void check());
render(true);
void check();
setInterval(() => void check(), 5000);
