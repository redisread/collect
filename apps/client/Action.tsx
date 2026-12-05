import { colorScheme } from "nsh";
import { Text, View, type ViewRef } from "nsh";

export function Action(props: { primary?: boolean; label: string; onPress: () => void; onRef?: (ref: ViewRef) => void }) {
  return <View ref={ref=>props.onRef?.(ref)} role="button" accessibilityLabel={props.label} onPress={props.onPress}
    style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: props.primary ? "#205ac1" : colorScheme() === "dark" ? "#303135" : "#eceef1" }}>
    <Text style={{ color: props.primary ? "#ffffff" : colorScheme() === "dark" ? "#edf0f4" : "#24282e" }}>{props.label}</Text>
  </View>;
}
