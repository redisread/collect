import { Scroll, signal, View } from "nsh";
import { Action } from "./Action";

export function Choice(props: { accessibilityLabel: string; value: string; placeholder?: string; items: {value: string; title: string}[]; onChange: (event: { value: string }) => void }) {
  const expanded = signal(false);
  return <View style={{ gap: 4 }}>
    <Action label={props.accessibilityLabel + "：" + (props.items.find(item => item.value === props.value)?.title ?? props.placeholder ?? "请选择")}
      onPress={() => expanded.set(!expanded())} />
    <If when={expanded()}>
      <Scroll style={{ maxHeight: 160 }}><View style={{ gap: 3 }}>
        <Each of={props.items} key={item => item.value}>{item =>
          <Action label={item().title} onPress={() => { props.onChange({ value: item().value }); expanded.set(false); }} />
        }</Each>
      </View></Scroll>
    </If>
  </View>;
}
