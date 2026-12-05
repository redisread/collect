import { colorScheme } from "nsh";
import { Text, View } from "nsh";

export function Action(props: { label: string; onPress: () => void }) {
  return <View role="button" accessibilityLabel={props.label} onPress={props.onPress}
    style={{ padding: 12, borderRadius: 8, backgroundColor: colorScheme() === "dark" ? "#304136" : "#e7ede6" }}>
    <Text style={{ color: colorScheme() === "dark" ? "#d8eddd" : "#244634" }}>{props.label}</Text>
  </View>;
}
