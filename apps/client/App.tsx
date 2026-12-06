import { AccountForm } from "./AccountForm";
import { cleanup, mount, signal, windowSize, UrlScheme, Text, View } from "nsh";
import { api, RequestError } from "./api";
import { readRoute, writeRoute, type ManageTab } from "./navigation";
import { Subscriptions } from "./Subscriptions";
import { Settings } from "./Settings";
import { foreground, muted, paper, restoreAppearance } from "./appearance";
import { Library, type SettingsReturn } from "./Library";
import { PwaControls } from "./PwaControls";
import { Action } from "./Action";

function App() {
  const screen = signal<"session" | "login" | "library" | "manage">("session");
  const lastEmail = signal("");
  const busy = signal(false);
  const error = signal("");

  const manageTab = signal<ManageTab>(readRoute().manage ?? "feeds");
  // One in-memory round trip, not an account cache or a deep-link instruction.
  let settingsReturn: { route: string; state: SettingsReturn } | undefined;
  function openSettings(state: SettingsReturn) {
    settingsReturn = { route: JSON.stringify(readRoute()), state };
    manage("settings");
  }
  function takeSettingsReturn() {
    const saved = settingsReturn;
    settingsReturn = undefined;
    return saved?.route === JSON.stringify(readRoute()) ? saved.state : undefined;
  }
  function syncScreen() {
    const tab = readRoute().manage;
    manageTab.set(tab ?? "feeds");
    screen.set(tab ? "manage" : "library");
  }
  function manage(tab?: ManageTab, replace = false) {
    writeRoute({ ...readRoute(), manage: tab }, replace);
    manageTab.set(tab ?? "feeds");
    screen.set(tab ? "manage" : "library");
  }
  cleanup(UrlScheme.on("change", () => {
    if (screen() === "manage" || screen() === "library") syncScreen();
  }));

  function expired() { clearSession(); error.set("登录已过期，请重新登录"); }

  function clearSession() {
    settingsReturn = undefined;
    screen.set("login");
  }

  async function run(action: () => Promise<void>, failure: string) {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await action();
    } catch (cause) {
      if (cause instanceof RequestError && cause.status === 401 && screen() !== "login") {
        clearSession();
        error.set("登录已过期，请重新登录");
      } else {
        error.set(failure);
      }
    } finally {
      busy.set(false);
    }
  }

  function restore() {
    void run(async () => {
      if ((await api.session())?.user) syncScreen();
      else clearSession();
    }, "无法加载账户或订阅，请重试");
  }

  void restoreAppearance();
  restore();
  return <View style={{ flex: 1, padding: screen() === "library" ? 0 : windowSize().width < 450 ? 12 : 24, gap: screen() === "library" ? 0 : 10, backgroundColor: paper() }}>
    <If when={screen() === "login" || screen() === "session"}><Text style={{ fontSize: 26, fontWeight: 600, color: foreground() }}>Collect</Text></If>
    <If when={busy()}><Text style={{ color: muted() }} accessibilityLiveRegion="polite">正在加载…</Text></If>
    <If when={!!error()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">{error()}</Text></If>
    <If when={screen() === "session" && !busy()}><Action label="重新连接" onPress={restore} /></If>
    <If when={screen() === "login"}>
      <AccountForm initialEmail={lastEmail()} clearSessionError={() => error.set("")}
        onSignedIn={email => { lastEmail.set(email); syncScreen(); }} />
    </If>
    <If when={screen() === "library"}>
      <Library onSettings={openSettings} takeSettingsReturn={takeSettingsReturn} onManage={() => manage("feeds")} onExpired={expired}
        onLogout={() => run(async () => { await api.logout(); writeRoute({ feed: "", article: "", subscriptions: false }, true); clearSession(); }, "退出失败，请重试")} />
    </If>
    <If when={screen() === "manage" && manageTab() === "history"}><Settings historyOnly onBack={() => manage(undefined, true)} onExpired={expired} /></If>
    <If when={screen() === "manage" && manageTab() === "settings"}><Settings onBack={() => manage(undefined, true)} onExpired={expired} /></If>
    <If when={screen() === "manage" && manageTab() !== "settings" && manageTab() !== "history"}><Subscriptions tab={manageTab()} onTab={tab => manage(tab, true)} onBack={() => manage(undefined, true)} onExpired={expired} /></If>
    <PwaControls />
  </View>;
}

mount(App);
