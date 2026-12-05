import { colorScheme } from "nsh";
import { Text, View, type ViewRef } from "nsh";

export function Action(props: { label: string; onPress: () => void; onRef?: (ref: ViewRef) => void }) {
  return <View ref={ref=>props.onRef?.(ref)} role="button" accessibilityLabel={props.label} onPress={props.onPress}
    style={{ padding: 12, borderRadius: 8, backgroundColor: colorScheme() === "dark" ? "#304136" : "#e7ede6" }}>
    <Text style={{ color: colorScheme() === "dark" ? "#d8eddd" : "#244634" }}>{props.label}</Text>
  </View>;
}
