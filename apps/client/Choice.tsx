import { Text, View } from "nsh";
import { Select, Tab, Tabs } from "nsh/base";
import { accent, divider, foreground, keyboardFocusRing, muted, paper, selection } from "./appearance";

type Option<T extends string = string> = { value: T; title: string };

export function Choice(props: { accessibilityLabel: string; value: string; placeholder?: string; items: Option[]; disabled?: boolean; onChange: (event: { value: string }) => void }) {
  const title = () => props.items.find(item => item.value === props.value)?.title ?? props.placeholder ?? "请选择";
  return <Select accessibilityLabel={props.accessibilityLabel} value={props.value} items={props.items}
    placeholder={props.placeholder} disabled={props.disabled} onChange={({ value }) => { if (value !== null) props.onChange({ value }); }}
    style={{ minWidth: 0, maxWidth: "100%" }}
    trigger={<View focusVisibleStyle={keyboardFocusRing()} style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderColor: divider(), paddingHorizontal: 6 }}>
      <Text style={{ color: muted() }}>{props.accessibilityLabel}</Text>
      <Text style={{ flexShrink: 1, color: foreground(), fontWeight: "500" }}>{title()}</Text>
      <Text accessible={false} style={{ color: muted() }}>⌄</Text>
    </View>}
    popupStyle={{ backgroundColor: paper(), borderRadius: 8, borderWidth: 1, borderColor: divider() }}
    backdropStyle={{ backgroundColor: "#00000055" }}
    itemClass="focus:bg-zinc-200 dark:focus:bg-zinc-700 selected:font-semibold"
    itemStyle={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, color: foreground() }} />;
}

export function SectionTabs<T extends string>(props: { label: string; value: T; items: Option<T>[]; vertical?: boolean; disabled?: boolean; onChange: (value: T) => void }) {
  return <Tabs orientation={props.vertical ? "vertical" : "horizontal"} accessibilityLabel={props.label}
    style={{ flexDirection: props.vertical ? "column" : "row", flexWrap: props.vertical ? "nowrap" : "wrap", gap: 2 }}>
    <Each of={props.items} key={item => item.value}>{item =>
      <Tab accessibilityLabel={item().title} selected={props.value === item().value} disabled={props.disabled}
        onPress={() => props.onChange(item().value)} focusVisibleStyle={keyboardFocusRing()}
        style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 9, borderRadius: 6 }} selectedStyle={{ backgroundColor: selection() }}>
        <Text style={{ color: props.value === item().value ? accent() : muted() }}>{item().title}</Text>
      </Tab>
    }</Each>
  </Tabs>;
}
