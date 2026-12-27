const input = document.querySelector('input');
// Clicking into another app closes this panel. The words typed so far are kept for the next time it opens;
// Escape and saving clear them.
const DRAFT = 'parkDraft';
const keep = text => { try { if (text) localStorage.setItem(DRAFT, text); else localStorage.removeItem(DRAFT); } catch { /* No storage: nothing to keep. */ } };
try { input.value = (localStorage.getItem(DRAFT) ?? '').slice(0, 500); } catch { /* No storage: start empty. */ }
input.addEventListener('input', () => keep(input.value));
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!input.value.trim() || input.disabled) return;
  input.disabled = true;
  // Cleared first, because a successful save destroys this page at once; put back if it did not save.
  const text = input.value;
  const retry = () => { keep(text); input.disabled = false; input.focus(); };
  keep('');
  try { if (!await window.parking.save(text)) retry(); }
  catch { retry(); }
});
input.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); keep(''); window.parking.close(); }
  if (event.key === 'Enter' && event.isComposing) event.preventDefault();
});
window.addEventListener('focus', () => input.focus());
