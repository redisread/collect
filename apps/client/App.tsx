import { colorScheme } from "nsh";
import { Input } from "nsh/base";
import { cleanup, mount, signal, UrlScheme, Text, View } from "nsh";
import { api, RequestError } from "./api";
import { readRoute, writeRoute, type ManageTab } from "./navigation";
import { Subscriptions } from "./Subscriptions";
import { Settings } from "./Settings";
import { restoreAppearance } from "./appearance";
import { Library } from "./Library";
import { Action } from "./Action";

const field = () => ({ height: 48, paddingHorizontal: 12, backgroundColor: colorScheme() === "dark" ? "#272d29" : "#ffffff", borderRadius: 8 });
function App() {
  const screen = signal<"session" | "login" | "library" | "manage">("session");
  const email = signal("");
  const password = signal("");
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
    password.set("");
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

  function login() {
    if (!email().trim() || !password()) {
      error.set("请输入邮箱和密码");
      return;
    }
    void run(async () => {
      await api.login(email().trim(), password());
      password.set("");
      syncScreen();
    }, "登录或加载订阅失败，请检查账户和网络");
  }

  void restoreAppearance();
  restore();
  return <View style={{ flex: 1, padding: 20, gap: 12, backgroundColor: colorScheme() === "dark" ? "#171c19" : "#f7f8f4" }}>
    <Text style={{ fontSize: 26, fontWeight: "bold", color: colorScheme() === "dark" ? "#d8eddd" : "#244634" }}>Collect</Text>
    <If when={busy()}><Text accessibilityLiveRegion="polite">正在加载…</Text></If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite">{error()}</Text></If>
    <If when={screen() === "session" && !busy()}><Action label="重新连接" onPress={restore} /></If>
    <If when={screen() === "login"}>
      <Text>邮箱</Text>
      <Input accessibilityLabel="邮箱" value={email()} onChange={({ value }) => email.set(value)}
        autoComplete="email" autoCapitalize="none" keyboardType="email-address" style={field()} />
      <Text>密码</Text>
      <Input accessibilityLabel="密码" masked value={password()} onChange={({ value }) => password.set(value)}
        autoComplete="current-password" onSubmit={login} style={field()} />
      <Action label="登录" onPress={login} />
    </If>
    <If when={screen() === "library"}>
      <Library onSettings={() => manage("settings")} onManage={() => manage("feeds")} onExpired={expired}
        onLogout={() => run(async () => { await api.logout(); writeRoute({ feed: "", article: "", subscriptions: false }, true); clearSession(); }, "退出失败，请重试")} />
    </If>
    <If when={screen() === "manage" && manageTab() === "settings"}><Settings onBack={() => manage(undefined, true)} onExpired={expired} /></If>
    <If when={screen() === "manage" && manageTab() !== "settings"}><Subscriptions tab={manageTab()} onTab={tab => manage(tab, true)} onBack={() => manage(undefined, true)} onExpired={expired} /></If>
  </View>;
}

mount(App);
