// The install event is one-shot and can precede Wasm startup. Hand it to the
// web host when it attaches, then release these early listeners.
(() => {
  const listeners = new AbortController();
  const early = { prompt: null, installed: false, listeners };
  window.collectPwaStartup = early;
  addEventListener("beforeinstallprompt", event => {
    if (early.installed || matchMedia("(display-mode: standalone)").matches || navigator.standalone) return;
    event.preventDefault();
    early.prompt = event;
  }, { signal: listeners.signal });
  addEventListener("appinstalled", () => {
    early.installed = true;
    early.prompt = null;
  }, { signal: listeners.signal });
})();
