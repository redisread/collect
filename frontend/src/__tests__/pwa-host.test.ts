// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL as NodeURL } from "node:url";
import { runInNewContext } from "node:vm";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

let page: string;
let css: string;
let script: string;
beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "collect-pwa-host-"));
  try {
    writeFileSync(join(dir, "index.html"), '<html><head></head><body><div id="app"></div></body></html>');
    const prepare = fileURLToPath(new NodeURL("../../../scripts/prepare-nsh-pwa.mjs", import.meta.url));
    execFileSync(process.execPath, [prepare, dir]);
    page = readFileSync(join(dir, "index.html"), "utf8");
    css = readFileSync(join(dir, "collect-pwa.css"), "utf8");
    script = readFileSync(join(dir, "collect-pwa.js"), "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(page, "text/html").body.innerHTML;
  document.head.innerHTML = `<style>aside, button { display: flex } ${css}</style>`;
});
const control = (name: string) => document.querySelector<HTMLButtonElement>(`#collect-${name}`)!;
const worker = () => Object.assign(new EventTarget(), { state: "installing", postMessage: vi.fn() });
function start({ standalone = false, ios = false, controlled = true, waiting = false } = {}) {
  const events = new EventTarget();
  const mode = Object.assign(new EventTarget(), { matches: standalone });
  const reg = Object.assign(new EventTarget(), { installing: worker(), waiting: waiting ? worker() : null, update: vi.fn().mockResolvedValue(undefined) });
  const sw = Object.assign(new EventTarget(), { controller: controlled ? worker() : null, register: vi.fn().mockResolvedValue(reg) });
  const reload = vi.fn();
  runInNewContext(script, { document, location: { reload }, addEventListener: events.addEventListener.bind(events),
    navigator: { userAgent: ios ? "iPhone Version/17.0 Mobile Safari/604.1" : "", serviceWorker: sw },
    matchMedia: () => mode, isSecureContext: true });
  return { events, mode, reg, sw, reload };
}
function installEvent() {
  return Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: vi.fn().mockResolvedValue(undefined), userChoice: Promise.resolve({ outcome: "dismissed" }),
  });
}

it("keeps the packaged host and every action out of layout before JS and on an idle desktop", () => {
  expect(page).toContain('rel="stylesheet" href="/collect-pwa.css"');
  for (const name of ["pwa", "install", "update", "later"]) {
    expect(getComputedStyle(control(name)).display).toBe("none");
  }
  start();
  expect(control("pwa").hidden).toBe(true);
});

// jsdom does not lay out boxes. Measure the packaged styles in an actual 320px viewport.
const chrome = [process.env.CHROME_BIN, "/usr/bin/google-chrome", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(path => path && existsSync(path));
// Let the child deadline fire first, with a margin for parsing and profile cleanup on CI.
const chromeTimeoutMs = 20_000;
it.skipIf(!chrome)("reserves space for wrapped actions at 320px and follows the reader's appearance", { timeout: chromeTimeoutMs + 5_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "collect-pwa-layout-"));
  try {
    const host = control("pwa").outerHTML;
    const child = `<style>html,body{height:100%;margin:0;overflow:hidden} #app{position:fixed;inset:0} ${css}</style>
      <div id="app"><div class="nsh-root"></div></div>${host}`;
    const file = join(dir, "layout.html");
    writeFileSync(file, `<meta charset="utf-8"><iframe style="width:320px;height:568px;border:0"></iframe><output></output>
      <script>
        const frame = document.querySelector('iframe');
        frame.onload = () => {
          const doc = frame.contentDocument, win = frame.contentWindow;
          const host = doc.querySelector('#collect-pwa'), app = doc.querySelector('#app');
          const buttons = [...host.querySelectorAll('button')];
          host.hidden = false;
          for (const b of buttons) b.hidden = false;
          const rect = host.getBoundingClientRect();
          const visible = buttons.every(b => {
            const r = b.getBoundingClientRect();
            return r.width > 0 && r.height >= 44 && r.left >= 0 && r.right <= 320 && r.top >= rect.top && r.bottom <= 568;
          });
          const background = () => win.getComputedStyle(host).backgroundColor;
          const light = background();
          doc.querySelector('.nsh-root').classList.add('nsh-dark');
          document.querySelector('output').textContent = JSON.stringify({ visible, width: win.innerWidth,
            appBottom: app.getBoundingClientRect().bottom, top: rect.top, bottom: rect.bottom,
            fits: host.scrollWidth === host.clientWidth, light, dark: background() });
        };
        frame.srcdoc = ${JSON.stringify(child)};
      </script>`);
    const output = execFileSync(chrome!, ["--headless", "--disable-gpu", "--disable-background-networking",
      "--no-first-run", "--no-default-browser-check", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND",
      `--user-data-dir=${join(dir, "profile")}`, "--dump-dom", pathToFileURL(file).href],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: chromeTimeoutMs });
    const result = JSON.parse(new DOMParser().parseFromString(output, "text/html").querySelector("output")!.textContent!);
    expect(result).toMatchObject({ width: 320, visible: true, fits: true, bottom: 568,
      light: "rgb(246, 246, 248)", dark: "rgb(22, 23, 24)" });
    expect(result.appBottom).toBe(result.top);
    expect(result.appBottom).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reveals only install for a prompt, consumes it once and ignores prompts after installation", () => {
  const { events } = start();
  const event = installEvent();
  events.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(control("pwa").hidden).toBe(false);
  expect(control("install").hidden).toBe(false);
  expect(getComputedStyle(control("update")).display).toBe("none");
  expect(getComputedStyle(control("later")).display).toBe("none");
  control("install").click();
  expect(event.prompt).toHaveBeenCalledOnce();
  expect(control("pwa").hidden).toBe(true);
  events.dispatchEvent(new Event("appinstalled"));
  events.dispatchEvent(installEvent());
  expect(control("pwa").hidden).toBe(true);
});

it("provides share instructions in the iOS browser and hides installation in standalone mode", () => {
  const { events, mode } = start({ ios: true });
  expect(control("install").hidden).toBe(false);
  control("install").click();
  expect(control("pwa-status").textContent).toContain("添加到主屏幕");
  mode.matches = true;
  mode.dispatchEvent(new Event("change"));
  events.dispatchEvent(installEvent());
  expect(control("pwa").hidden).toBe(true);
});

it("defers a waiting update without activating or reloading, and offers a subsequent update", async () => {
  const { reg, sw, reload } = start({ waiting: true });
  await vi.waitFor(() => expect(control("update").hidden).toBe(false));
  expect(control("later").hidden).toBe(false);
  control("later").click();
  expect(control("pwa").hidden).toBe(true);
  sw.controller = reg.waiting;
  sw.dispatchEvent(new Event("controllerchange"));
  expect(reg.waiting!.postMessage).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(control("pwa").hidden).toBe(true);
  reg.installing = worker();
  reg.dispatchEvent(new Event("updatefound"));
  reg.installing.state = "installed";
  reg.installing.dispatchEvent(new Event("statechange"));
  control("update").click();
  expect(reg.installing.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "SKIP_WAITING" });
  expect(reload).not.toHaveBeenCalled();
  sw.controller = reg.installing;
  sw.dispatchEvent(new Event("controllerchange"));
  expect(reload).toHaveBeenCalledOnce();
});

it("keeps first activation silent and lets the user reload after another tab activates an update", async () => {
  const { sw, reg, reload } = start({ controlled: false });
  await Promise.resolve();
  reg.installing.state = "installed";
  reg.installing.dispatchEvent(new Event("statechange"));
  sw.controller = reg.installing;
  sw.dispatchEvent(new Event("controllerchange"));
  expect(control("pwa").hidden).toBe(true);
  sw.controller = worker();
  sw.dispatchEvent(new Event("controllerchange"));
  expect(control("update").hidden).toBe(false);
  expect(reload).not.toHaveBeenCalled();
  control("update").click();
  expect(reload).toHaveBeenCalledOnce();
  expect(sw.controller.postMessage).not.toHaveBeenCalled();
});
