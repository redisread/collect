import { cleanup, host, signal, Text, View } from "nsh";
import { Action } from "./Action";
import { divider, foreground, paper } from "./appearance";

type PwaState = { revision: number; install: boolean; update: boolean; applying: boolean; status: string };

export function PwaControls() {
  const state = signal<PwaState>({ revision: -1, install: false, update: false, applying: false, status: "" });
  if (host.available()) {
    let alive = true;
    const receive = (next: PwaState) => {
      if (alive && next.revision >= state().revision) state.set(next);
    };
    const stop = host.on<PwaState>("pwa.changed", receive);
    cleanup(() => { alive = false; stop(); });
    void host.call<PwaState>("pwa.state").then(receive).catch(() => {});
  }
  return <If when={state().install || state().update || !!state().status}>
    <View testID="collect-pwa" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center",
      paddingHorizontal: 8, paddingBottom: "env(safe-area-inset-bottom)", backgroundColor: paper(), borderTopWidth: 1, borderColor: divider() }}>
      <If when={state().install}><Action toolbar label="安装 Collect" onPress={() => host.post("pwa.install")} /></If>
      <If when={state().update}>
        <Action primary label="更新并刷新" disabled={state().applying} onPress={() => host.post("pwa.update")} />
        <Action toolbar label="稍后更新" disabled={state().applying} onPress={() => host.post("pwa.defer")} />
      </If>
      <Text testID="collect-pwa-status" accessibilityLiveRegion="polite"
        style={{ color: foreground(), padding: state().status ? 6 : 0, flexShrink: 1 }}>{state().status}</Text>
    </View>
  </If>;
}
