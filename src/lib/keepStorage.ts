/**
 * Browsers may clear a site's data when the disk runs low, unless the site has asked to keep it.
 * Chrome and Safari decide quietly. Firefox shows a permission prompt, so it is left alone.
 */
export async function keepStorage(hasHistory: boolean, nav: Navigator = navigator): Promise<boolean> {
  if (!hasHistory || !nav.storage?.persist || /firefox/i.test(nav.userAgent)) return false;
  try { return await nav.storage.persisted() || await nav.storage.persist(); }
  catch { return false; }
}
