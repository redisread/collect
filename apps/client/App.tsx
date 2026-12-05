import { AccountForm } from "./AccountForm";
import { cleanup, colorScheme, mount, signal, windowSize, UrlScheme, Text, View } from "nsh";
import { api, RequestError } from "./api";
import { readRoute, writeRoute, type ManageTab } from "./navigation";
import { Subscriptions } from "./Subscriptions";
import { Settings } from "./Settings";
import { foreground, restoreAppearance } from "./appearance";
import { Library } from "./Library";
import { Action } from "./Action";

function App() {
  const screen = signal<"session" | "login" | "library" | "manage">("session");
  const lastEmail = signal("");
  const busy = signal(false);
  const error = signal("");

  const manageTab = signal<ManageTab>(readRoute().manage ?? "feeds");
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
  return <View style={{ flex: 1, padding: screen() === "library" ? 0 : windowSize().width < 450 ? 12 : 24, gap: screen() === "library" ? 0 : 10, backgroundColor: colorScheme() === "dark" ? "#161718" : "#f6f6f8" }}>
    <If when={screen() !== "library"}><Text style={{ fontSize: 26, fontWeight: "bold", color: colorScheme() === "dark" ? "#f4f5f6" : "#22252a" }}>Collect</Text></If>
    <If when={busy()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">正在加载…</Text></If>
    <If when={!!error()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">{error()}</Text></If>
    <If when={screen() === "session" && !busy()}><Action label="重新连接" onPress={restore} /></If>
    <If when={screen() === "login"}>
      <AccountForm initialEmail={lastEmail()} clearSessionError={() => error.set("")}
        onSignedIn={email => { lastEmail.set(email); syncScreen(); }} />
    </If>
    <If when={screen() === "library"}>
      <Library onSettings={() => manage("settings")} onManage={() => manage("feeds")} onExpired={expired}
        onLogout={() => run(async () => { await api.logout(); writeRoute({ feed: "", article: "", subscriptions: false }, true); clearSession(); }, "退出失败，请重试")} />
    </If>
    <If when={screen() === "manage" && manageTab() === "history"}><Settings historyOnly onBack={() => manage(undefined, true)} onExpired={expired} /></If>
    <If when={screen() === "manage" && manageTab() === "settings"}><Settings onBack={() => manage(undefined, true)} onExpired={expired} /></If>
    <If when={screen() === "manage" && manageTab() !== "settings" && manageTab() !== "history"}><Subscriptions tab={manageTab()} onTab={tab => manage(tab, true)} onBack={() => manage(undefined, true)} onExpired={expired} /></If>
  </View>;
}

mount(App);
