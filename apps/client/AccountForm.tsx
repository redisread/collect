import { foreground, inputColors, muted } from "./appearance";
import { cleanup, Scroll, signal, windowSize, Text, UrlScheme, View } from "nsh";
import { Input } from "nsh/base";
import { Action } from "./Action";
import { api, RequestError } from "./api";
import { routeParams } from "./navigation";

// The email grammar used by HTML email inputs, including single-label domains.
const emailAddress = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const field = () => ({ height: 48, fontSize: 16, paddingHorizontal: 12, ...inputColors() });

export function AccountForm(props: { initialEmail: string; onSignedIn: (email: string) => void; clearSessionError: () => void }) {
  const registering = signal(routeParams().get("auth") === "register");
  const name = signal("");
  const email = signal(props.initialEmail);
  const password = signal("");
  const confirmation = signal("");
  const busy = signal(false);
  const error = signal("");

  let modeVersion = 0;
  function syncMode(address?: string) {
    const next = routeParams(address).get("auth") === "register";
    if (next === registering()) return;
    modeVersion++;
    registering.set(next);
    password.set(""); confirmation.set(""); error.set(""); props.clearSessionError();
  }
  cleanup(UrlScheme.on("change", event => syncMode(event.url)));
  cleanup(UrlScheme.on("open", event => syncMode(event.url)));

  function switchMode() {
    if (busy()) return;
    const params = routeParams();
    if (registering()) params.delete("auth");
    else params.set("auth", "register");
    UrlScheme.setUrl("#" + params.toString(), { history: "push" });
    syncMode();
  }

  async function submit() {
    if (busy()) return;
    props.clearSessionError();
    const register = registering();
    const version = modeVersion;
    const address = email().trim();
    if (register && !name().trim()) { error.set("请输入用户名"); return; }
    if (!address || !password()) { error.set("请输入邮箱和密码"); return; }
    if (register && !emailAddress.test(address)) { error.set("请输入有效的邮箱地址"); return; }
    if (register && password() !== confirmation()) { error.set("两次输入的密码不一致"); return; }
    if (register && password().length < 8) { error.set("密码至少需要 8 位"); return; }
    busy.set(true); error.set("");
    try {
      if (register) await api.register(name().trim(), address, password());
      else await api.login(address, password());
      const params = routeParams();
      if (params.has("auth")) {
        params.delete("auth");
        UrlScheme.setUrl("#" + params.toString(), { history: "replace" });
      }
      props.onSignedIn(address);
    } catch (cause) {
      if (version !== modeVersion) return;
      if (register && cause instanceof RequestError && cause.message !== "请求失败") {
        error.set(cause.message);
        return;
      }
      error.set(register ? "注册失败，请稍后重试" : "登录失败，请检查账户和网络");
    } finally { busy.set(false); }
  }

  return <Scroll style={{ flex: 1 }}><View style={{ gap: 16, width: "100%", maxWidth: 380, paddingHorizontal: 8, paddingBottom: 16, alignSelf: "center", paddingTop: Math.min(80, windowSize().height * 0.08) }}>
    <Text role="header" style={{ fontSize: 28, fontWeight: "bold", color: foreground() }}>{registering() ? "创建账号" : "登录 Collect"}</Text>
    <If when={registering()}>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 14, color: muted() }}>用户名</Text>
        <Input accessibilityLabel="用户名" value={name()} onChange={({ value }) => name.set(value)} autoComplete="name" style={field()} />
      </View>
    </If>
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: 14, color: muted() }}>邮箱</Text>
      <Input accessibilityLabel="邮箱" value={email()} onChange={({ value }) => email.set(value)}
        autoComplete="email" autoCapitalize="none" keyboardType="email-address" style={field()} />
    </View>
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: 14, color: muted() }}>密码</Text>
      <Input accessibilityLabel="密码" masked value={password()} onChange={({ value }) => password.set(value)}
        autoComplete={registering() ? "new-password" : "current-password"} onSubmit={() => { if (!registering()) void submit(); }} style={field()} />
    </View>
    <If when={registering()}>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 14, color: muted() }}>确认密码</Text>
        <Input accessibilityLabel="确认密码" masked value={confirmation()} onChange={({ value }) => confirmation.set(value)}
          autoComplete="new-password" onSubmit={submit} style={field()} />
      </View>
    </If>
    <If when={!!error()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">{error()}</Text></If>
    <If when={busy()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">正在提交…</Text></If>
    <Action primary label={registering() ? "注册" : "登录"} onPress={submit} />
    <Action toolbar label={registering() ? "去登录" : "创建新账号"} onPress={switchMode} />
  </View></Scroll>;
}
