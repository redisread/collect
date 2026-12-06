import { colorScheme, Text, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { accent, foreground, keyboardFocusRing, selection, sidebar } from "./appearance";

export function Action(props: {
  expanded?: boolean;
  disabled?: boolean;
  primary?: boolean;
  toolbar?: boolean;
  label: string;
  onPress: () => void;
  onRef?: (ref: ViewRef) => void;
}) {
  const ink = () => props.primary ? (colorScheme() === "dark" ? "#171916" : "#ffffff") : foreground();
  return <Button ref={ref => props.onRef?.(ref)} expanded={props.expanded} disabled={props.disabled} disabledStyle={{ opacity: 0.5 }}
    accessibilityLabel={props.label} onPress={props.onPress}
    activeStyle={{ opacity: 0.72 }} focusVisibleStyle={keyboardFocusRing(props.primary ? ink() : undefined)}
    style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: props.toolbar ? 8 : 12,
      paddingVertical: 7, borderRadius: 6, cursor: "pointer",
      backgroundColor: props.primary ? accent() : props.toolbar ? (props.expanded ? selection() : "transparent") : sidebar() }}>
    <Text style={{ color: ink(), fontSize: 14, lineHeight: 20, fontWeight: props.primary ? 600 : 500 }}>{props.label}</Text>
  </Button>;
}
