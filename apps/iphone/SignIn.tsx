import { host, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Action } from "../client/Action";
import {
  accent,
  foreground,
  inputColors,
  muted,
  paper,
} from "../client/appearance";

export function SignIn() {
  const registering = signal(false);
  const email = signal("");
  const password = signal("");
  const name = signal("");
  const busy = signal(false);
  const error = signal("");
  const fieldStyle = () => ({
    minHeight: 48,
    paddingHorizontal: 12,
    ...inputColors(),
  });
  const ready = () =>
    !!email().trim() && !!password() && (!registering() || !!name().trim());
  async function submit() {
    if (busy() || !ready()) return;
    if (registering() && password().length < 8) {
      error.set("密码至少需要 8 位");
      return;
    }
    busy.set(true);
    error.set("");
    try {
      await host.call("authenticate", {
        mode: registering() ? "register" : "login",
        email: email().trim(),
        password: password(),
        name: name().trim(),
      });
    } catch (failure) {
      error.set(
        failure instanceof Error ? failure.message : "无法连接，请重试",
      );
    } finally {
      busy.set(false);
    }
  }
  return (
    <Scroll keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: paper() }}>
      <View style={{ padding: 24, paddingTop: 40, gap: 14 }}>
        <Text style={{ color: muted(), fontSize: 16 }}>Collect</Text>
        <Text
          role="header"
          style={{ color: foreground(), fontSize: 32, fontWeight: 600 }}
        >
          {registering() ? "创建账号" : "登录"}
        </Text>
        <If when={registering()}>
          <Input
            accessibilityLabel="名字"
            placeholder="名字"
            autoComplete="name"
            value={name()}
            onChange={({ value }) => name.set(value)}
            style={fieldStyle()}
          />
        </If>
        <Input
          accessibilityLabel="邮箱"
          placeholder="邮箱"
          keyboardType="email-address"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect={false}
          value={email()}
          onChange={({ value }) => email.set(value)}
          style={fieldStyle()}
        />
        <Input
          accessibilityLabel="密码"
          placeholder="密码"
          masked
          autoComplete={registering() ? "new-password" : "current-password"}
          autoCapitalize="none"
          autoCorrect={false}
          value={password()}
          onChange={({ value }) => password.set(value)}
          onSubmit={() => void submit()}
          style={fieldStyle()}
        />
        <If when={!!error()}>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: foreground() }}
          >
            {error()}
          </Text>
        </If>
        <Button
          accessibilityLabel={registering() ? "创建账号" : "登录"}
          disabled={busy() || !ready()}
          busy={busy()}
          onPress={() => void submit()}
          style={{
            minHeight: 48,
            justifyContent: "center",
            alignItems: "center",
            borderWidth: 1,
            borderColor: accent(),
            borderRadius: 6,
          }}
          disabledStyle={{ opacity: 0.5 }}
        >
          <Text style={{ color: accent(), fontWeight: 600 }}>
            {busy() ? "正在连接…" : registering() ? "创建账号" : "登录"}
          </Text>
        </Button>
        <Action
          toolbar
          label={registering() ? "已有账号，登录" : "创建新账号"}
          onPress={() => {
            if (!busy()) {
              registering.set(!registering());
              password.set("");
              error.set("");
            }
          }}
        />
      </View>
    </Scroll>
  );
}
