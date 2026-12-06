// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const source = (name: string) => readFileSync(new NodeURL(`../../../apps/client/web/${name}.js`, import.meta.url), "utf8");
const bootstrap = source("bootstrap");
const module = source("pwa").replace("export function createHost", "function createHost");
const worker = () => Object.assign(new EventTarget(), { state: "installing", postMessage: vi.fn() });
function start({ standalone = false, ios = false, controlled = true, waiting = false } = {}) {
  const events = new EventTarget();
  const mode = Object.assign(new EventTarget(), { matches: standalone });
  const reg = Object.assign(new EventTarget(), { installing: worker(), waiting: waiting ? worker() : null, update: vi.fn().mockResolvedValue(undefined) });
  const sw = Object.assign(new EventTarget(), { controller: controlled ? worker() : null, register: vi.fn().mockResolvedValue(reg) });
  const reload = vi.fn(), hostEvent = vi.fn();
  const globals = { window: {}, document, AbortController, location: { reload }, addEventListener: events.addEventListener.bind(events),
    navigator: { userAgent: ios ? "iPhone Version/17.0 Mobile Safari/604.1" : "", serviceWorker: sw },
    matchMedia: () => mode, isSecureContext: true, player: { hostEvent } };
  runInNewContext(bootstrap, globals);
  function attach() {
    const host = runInNewContext(`${module}\ncreateHost(player)`, globals);
    return { call: (action: string) => host.call(`pwa.${action}`), state: () => host.call("pwa.state") };
  }
  return { attach, events, mode, reg, sw, reload, hostEvent };
}
function installEvent() {
  return Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: vi.fn().mockResolvedValue(undefined), userChoice: Promise.resolve({ outcome: "dismissed" }),
  });
}

it("hands off an early prompt once and ignores subsequent prompts after installation", () => {
  const { attach, events, hostEvent } = start();
  const event = installEvent();
  events.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  const host = attach();
  expect(host.state()).toMatchObject({ install: true, update: false, status: "" });
  host.call("install"); host.call("install");
  expect(event.prompt).toHaveBeenCalledOnce();
  expect(hostEvent).toHaveBeenLastCalledWith("pwa.changed", host.state());
  events.dispatchEvent(new Event("appinstalled"));
  events.dispatchEvent(installEvent());
  expect(host.state().install).toBe(false);
});

it("offers a fresh prompt after startup and reports an installation failure", async () => {
  const { attach, events } = start();
  const host = attach();
  expect(host.state()).toMatchObject({ install: false, update: false, status: "" });
  const event = installEvent();
  event.prompt.mockRejectedValueOnce(new Error());
  events.dispatchEvent(event);
  host.call("install");
  await vi.waitFor(() => expect(host.state().status).toContain("浏览器菜单"));
});

it("toggles iOS share guidance, clears it in standalone and ignores early prompts there", () => {
  const { attach, events, mode } = start({ ios: true });
  const host = attach();
  host.call("install");
  expect(host.state().status).toContain("添加到主屏幕");
  host.call("install");
  expect(host.state().status).toBe("");
  host.call("install");
  mode.matches = true;
  mode.dispatchEvent(new Event("change"));
  events.dispatchEvent(installEvent());
  expect(host.state()).toMatchObject({ install: false, status: "" });
  const standalone = start({ ios: true, standalone: true });
  const event = installEvent();
  standalone.events.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  expect(standalone.attach().state().install).toBe(false);
});

it("defers a worker across activation and applies a later update only once", async () => {
  const { attach, reg, sw, reload } = start({ waiting: true });
  const host = attach();
  await vi.waitFor(() => expect(host.state().update).toBe(true));
  host.call("defer");
  sw.controller = reg.waiting;
  sw.dispatchEvent(new Event("controllerchange"));
  expect(reg.waiting!.postMessage).not.toHaveBeenCalled();
  expect(host.state().update).toBe(false);
  expect(reload).not.toHaveBeenCalled();
  reg.installing = worker();
  reg.dispatchEvent(new Event("updatefound"));
  reg.installing.state = "installed";
  reg.installing.dispatchEvent(new Event("statechange"));
  host.call("update"); host.call("update"); host.call("defer");
  expect(reg.installing.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "SKIP_WAITING" });
  expect(host.state()).toMatchObject({ applying: true, update: true });
  sw.controller = reg.installing;
  sw.dispatchEvent(new Event("controllerchange"));
  expect(reload).toHaveBeenCalledOnce();
});

it("keeps the first controller silent and lets the user reload after another tab activates a worker", async () => {
  const { attach, reg, sw, reload } = start({ controlled: false });
  const host = attach();
  await Promise.resolve();
  reg.installing.state = "installed";
  reg.installing.dispatchEvent(new Event("statechange"));
  sw.controller = reg.installing;
  sw.dispatchEvent(new Event("controllerchange"));
  expect(host.state().update).toBe(false);
  sw.controller = worker();
  sw.dispatchEvent(new Event("controllerchange"));
  expect(host.state().update).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  host.call("update");
  expect(reload).toHaveBeenCalledOnce();
  expect(sw.controller.postMessage).not.toHaveBeenCalled();
});
