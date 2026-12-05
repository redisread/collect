import { colorScheme } from "nsh";
import { Text, View, type ViewRef } from "nsh";

export function Action(props: { primary?: boolean; label: string; onPress: () => void; onRef?: (ref: ViewRef) => void }) {
  return <View ref={ref=>props.onRef?.(ref)} role="button" accessibilityLabel={props.label} onPress={props.onPress}
    style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: props.primary ? (colorScheme() === "dark" ? "#2dd4bf" : "#0b6a61") : colorScheme() === "dark" ? "#303135" : "#eceef1" }}>
    <Text style={{ color: props.primary ? (colorScheme() === "dark" ? "#102622" : "#ffffff") : colorScheme() === "dark" ? "#edf0f4" : "#24282e" }}>{props.label}</Text>
  </View>;
}
