// Browser install and lifecycle events belong to the NSH Web host.
const host = document.getElementById("collect-pwa");
const install = document.getElementById("collect-install");
const update = document.getElementById("collect-update");
const later = document.getElementById("collect-later");
const status = document.getElementById("collect-pwa-status");
const displayMode = matchMedia("(display-mode: standalone)");
const standalone = () => displayMode.matches || navigator.standalone;
const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const shareInstall = isSecureContext && appleMobile && /Safari\//.test(navigator.userAgent);
let installed = false;
let prompt;
let offered;
let applying = false;

function render() {
  install.hidden = installed || standalone() || !(prompt || shareInstall);
  update.hidden = later.hidden = !offered;
  host.hidden = install.hidden && update.hidden && !status.textContent;
}
render();
displayMode.addEventListener("change", () => {
  status.textContent = "";
  render();
});
addEventListener("beforeinstallprompt", (event) => {
  if (installed || standalone()) return;
  event.preventDefault();
  prompt = event;
  status.textContent = "";
  render();
});
install.onclick = async () => {
  if (!prompt) {
    status.textContent = status.textContent ? "" : "在浏览器分享菜单中选择“添加到主屏幕”。";
    return;
  }
  const current = prompt;
  prompt = undefined;
  render();
  try {
    await current.prompt();
    await current.userChoice;
  } catch {
    if (!installed && !standalone()) status.textContent = "可从浏览器菜单安装 Collect。";
    render();
  }
};
addEventListener("appinstalled", () => {
  installed = true;
  prompt = undefined;
  status.textContent = "";
  render();
});

if ("serviceWorker" in navigator) {
  const sw = navigator.serviceWorker;
  let previousController = sw.controller;
  let deferred;
  function offer(worker) {
    if (!worker || !sw.controller || worker === deferred) return;
    offered = worker;
    render();
  }
  sw.addEventListener("controllerchange", () => {
    if (applying) location.reload();
    else if (previousController && previousController !== sw.controller) offer(sw.controller);
    previousController = sw.controller;
  });
  sw.register("/sw.js", { updateViaCache: "none" }).then((reg) => {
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
  }).catch(() => {
    status.textContent = "离线提示暂时不可用。";
    render();
  });
  update.onclick = () => {
    if (offered && (offered === sw.controller || offered.state === "activated")) {
      location.reload();
    } else if (offered && !applying) {
      applying = true;
      update.disabled = later.disabled = true;
      offered.postMessage({ type: "SKIP_WAITING" });
    }
  };
  later.onclick = () => {
    deferred = offered;
    offered = undefined;
    render();
  };
}
