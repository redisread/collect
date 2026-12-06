export function createHost(player) {
  const early = window.collectPwaStartup;
  early?.listeners.abort();
  delete window.collectPwaStartup;
  const displayMode = matchMedia("(display-mode: standalone)");
  const standalone = () => displayMode.matches || navigator.standalone;
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const shareInstall = isSecureContext && appleMobile && /Safari\//.test(navigator.userAgent);
  const sw = navigator.serviceWorker;
  let prompt = early?.prompt;
  let installed = early?.installed ?? false;
  let offered, deferred;
  let applying = false;
  let status = "";
  let revision = 0;

  function snapshot() {
    return { revision, install: !installed && !standalone() && !!(prompt || shareInstall), update: !!offered, applying, status };
  }
  function changed() {
    revision++;
    player.hostEvent("pwa.changed", snapshot());
  }
  displayMode.addEventListener("change", () => { status = ""; changed(); });
  addEventListener("beforeinstallprompt", event => {
    if (installed || standalone()) return;
    event.preventDefault();
    prompt = event;
    status = "";
    changed();
  });
  addEventListener("appinstalled", () => {
    installed = true;
    prompt = undefined;
    status = "";
    changed();
  });

  async function install() {
    if (!snapshot().install) return;
    if (!prompt) {
      status = status ? "" : "在浏览器分享菜单中选择“添加到主屏幕”。";
      changed();
      return;
    }
    const current = prompt;
    prompt = undefined;
    try {
      // Call before yielding or notifying the renderer, while the press still
      // carries the browser's transient user activation.
      const result = current.prompt();
      changed();
      await result;
      await current.userChoice;
    } catch {
      if (!installed && !standalone()) status = "可从浏览器菜单安装 Collect。";
      changed();
    }
  }
  function offer(worker) {
    if (!worker || !sw.controller || worker === deferred || offered === worker) return;
    offered = worker;
    changed();
  }
  if (sw) {
    let previousController = sw.controller;
    sw.addEventListener("controllerchange", () => {
      if (applying) location.reload();
      else if (previousController && previousController !== sw.controller) offer(sw.controller);
      previousController = sw.controller;
    });
    sw.register("/sw.js", { updateViaCache: "none" }).then(reg => {
      offer(reg.waiting);
      function watchInstalling() {
        const next = reg.installing;
        next?.addEventListener("statechange", () => {
          if (next.state === "installed") offer(next);
        });
      }
      watchInstalling();
      reg.addEventListener("updatefound", watchInstalling);
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
      addEventListener("pageshow", () => reg.update().catch(() => {}));
    }).catch(() => { status = "离线提示暂时不可用。"; changed(); });
  }
  return {
    call(name) {
      switch (name) {
        case "pwa.state": return snapshot();
        case "pwa.install": void install(); break;
        case "pwa.update":
          if (!offered || applying) break;
          if (offered === sw.controller || offered.state === "activated") location.reload();
          else {
            offered.postMessage({ type: "SKIP_WAITING" });
            applying = true;
            changed();
          }
          break;
        case "pwa.defer":
          if (!offered || applying) break;
          deferred = offered;
          offered = undefined;
          changed();
          break;
        default: throw new Error(`Unknown PWA action: ${name}`);
      }
      return null;
    },
  };
}
