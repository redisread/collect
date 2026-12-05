import { accent, keyboardFocusRing, selection } from "./appearance";
import { colorScheme } from "nsh";
import { Text, View, type ViewRef } from "nsh";

export function Action(props: { expanded?: boolean; primary?: boolean; toolbar?: boolean; label: string; onPress: () => void; onRef?: (ref: ViewRef) => void }) {
  const primaryForeground = () => colorScheme() === "dark" ? "#102622" : "#ffffff";
  return <View ref={ref=>props.onRef?.(ref)} role="button" accessibilityState={props.expanded === undefined ? undefined : { expanded: props.expanded }}
    focusVisibleStyle={keyboardFocusRing(props.primary ? primaryForeground() : undefined)}
    accessibilityLabel={props.label} onPress={props.onPress}
    style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: props.toolbar ? 6 : 12, paddingVertical: 8, borderRadius: props.toolbar ? 5 : 10, cursor: "pointer", backgroundColor: props.toolbar ? (props.expanded ? selection() : "transparent") : props.primary ? (colorScheme() === "dark" ? "#2dd4bf" : "#0b6a61") : colorScheme() === "dark" ? "#303135" : "#eceef1" }}>
    <Text style={{ color: props.toolbar ? accent() : props.primary ? primaryForeground() : colorScheme() === "dark" ? "#edf0f4" : "#24282e" }}>{props.label}</Text>
  </View>;
}
