// Browser install and lifecycle events belong to the NSH Web host.
const install = document.getElementById("collect-install");
const update = document.getElementById("collect-update");
const later = document.getElementById("collect-later");
const status = document.getElementById("collect-pwa-status");
let prompt,
  waiting,
  applying = false;
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
if (
  !standalone &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
)
  install.hidden = false;
addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  prompt = event;
  install.hidden = false;
});
install.onclick = async () => {
  if (!prompt) {
    status.textContent = "在浏览器分享菜单中选择“添加到主屏幕”。";
    return;
  }
  const current = prompt;
  prompt = undefined;
  install.hidden = true;
  try {
    await current.prompt();
    await current.userChoice;
  } catch {
    status.textContent = "可从浏览器菜单安装 Collect。";
  }
};
addEventListener("appinstalled", () => {
  install.hidden = true;
  status.textContent = "";
});
if ("serviceWorker" in navigator) {
  function offer(worker) {
    if (!worker || !navigator.serviceWorker.controller) return;
    waiting = worker;
    update.hidden = later.hidden = false;
  }
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (applying) location.reload();
    else if (hadController) offer(navigator.serviceWorker.controller);
    hadController = true;
  });
  navigator.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then((reg) => {
      offer(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const next = reg.installing;
        next?.addEventListener("statechange", () => {
          if (next.state === "installed") offer(next);
        });
      });
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
      addEventListener("pageshow", () => reg.update().catch(() => {}));
    })
    .catch(() => {
      status.textContent = "离线提示暂时不可用。";
    });
  update.onclick = () => {
    if (waiting?.state === "activated") {
      location.reload();
      return;
    }
    if (waiting) {
      applying = true;
      waiting.postMessage({ type: "SKIP_WAITING" });
    }
  };
  later.onclick = () => {
    update.hidden = later.hidden = true;
  };
}
