import { cleanup, Scroll, signal, Text, UrlScheme, View } from "nsh";
import { Input } from "nsh/base";
import { Action } from "./Action";
import { api } from "./api";

const field = { height: 48, paddingHorizontal: 12, backgroundColor: "#ffffff", borderRadius: 8 };

function authParams(address = UrlScheme.url() ?? "") {
  return new URLSearchParams(address.split("#")[1] ?? "");
}

export function AccountForm(props: { onSignedIn: () => void; onEdit: () => void }) {
  const registering = signal(authParams().get("auth") === "register");
  const name = signal("");
  const email = signal("");
  const password = signal("");
  const confirmation = signal("");
  const busy = signal(false);
  const error = signal("");

  function syncMode(address?: string) {
    const next = authParams(address).get("auth") === "register";
    if (next === registering()) return;
    registering.set(next);
    password.set(""); confirmation.set(""); error.set(""); props.onEdit();
  }
  cleanup(UrlScheme.on("change", event => syncMode(event.url)));
  cleanup(UrlScheme.on("open", event => syncMode(event.url)));

  function switchMode() {
    if (busy()) return;
    const params = authParams();
    if (registering()) params.delete("auth");
    else params.set("auth", "register");
    UrlScheme.setUrl("#" + params.toString(), { history: "push" });
    syncMode();
  }

  async function submit() {
    if (busy()) return;
    props.onEdit();
    const register = registering();
    if (register && !name().trim()) { error.set("请输入用户名"); return; }
    if (!email().trim() || !password()) { error.set("请输入邮箱和密码"); return; }
    if (register && password() !== confirmation()) { error.set("两次输入的密码不一致"); return; }
    if (register && password().length < 8) { error.set("密码至少需要 8 位"); return; }
    busy.set(true); error.set("");
    try {
      if (register) await api.register(name().trim(), email().trim(), password());
      else await api.login(email().trim(), password());
      const params = authParams();
      if (params.has("auth")) {
        params.delete("auth");
        UrlScheme.setUrl("#" + params.toString(), { history: "replace" });
      }
      props.onSignedIn();
    } catch {
      error.set(register ? "注册失败，请检查邮箱或尝试登录" : "登录失败，请检查账户和网络");
    } finally { busy.set(false); }
  }

  return <Scroll style={{ flex: 1 }}><View style={{ gap: 12 }}>
    <If when={registering()}>
      <Text>用户名</Text>
      <Input accessibilityLabel="用户名" value={name()} onChange={({ value }) => name.set(value)} autoComplete="name" style={field} />
    </If>
    <Text>邮箱</Text>
    <Input accessibilityLabel="邮箱" value={email()} onChange={({ value }) => email.set(value)}
      autoComplete="email" autoCapitalize="none" keyboardType="email-address" style={field} />
    <Text>密码</Text>
    <Input accessibilityLabel="密码" masked value={password()} onChange={({ value }) => password.set(value)}
      autoComplete={registering() ? "new-password" : "current-password"} onSubmit={() => { if (!registering()) void submit(); }} style={field} />
    <If when={registering()}>
      <Text>确认密码</Text>
      <Input accessibilityLabel="确认密码" masked value={confirmation()} onChange={({ value }) => confirmation.set(value)}
        autoComplete="new-password" onSubmit={submit} style={field} />
    </If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite">{error()}</Text></If>
    <If when={busy()}><Text accessibilityLiveRegion="polite">正在提交…</Text></If>
    <Action label={registering() ? "注册" : "登录"} onPress={submit} />
    <Action label={registering() ? "去登录" : "创建新账号"} onPress={switchMode} />
  </View></Scroll>;
}
