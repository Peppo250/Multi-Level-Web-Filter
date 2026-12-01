// Runs in the page's own JS world. Marks script-initiated popups (window.open) so the background worker can
// tell them apart from tabs the user opens by clicking a link. It does not block anything itself.
(() => {
  const orig = window.open;
  if (typeof orig !== "function" || orig.__mlwfWrapped) return;
  const wrapped = function (...args) {
    let url = "";
    try { url = args[0] ? new URL(String(args[0]), location.href).href : ""; } catch {}
    try { document.dispatchEvent(new CustomEvent("__mlwf_window_open", { detail: url })); } catch {}
    return orig.apply(this, args);
  };
  wrapped.__mlwfWrapped = true;
  try { window.open = wrapped; } catch {}
})();
