import { Canvas, Path2D, Text, View, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { accent, foreground, keyboardFocusRing, muted, selection } from "./appearance";
import { verticalKeys } from "./navigation";

const paths = {
  library: "M3 3h3v12H3z M9 3h2v12H9z M13 4l2-1 3 11-2 1z",
  later: "M16 9a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M9 5v4l3 2",
  star: "M9 2l2.2 4.5 5 .8-3.6 3.5.9 5L9 13.5l-4.5 2.3.9-5L1.8 7.3l5-.8z",
  folder: "M2 5V3.5h5l2 2h7v9H2z",
  search: "M12.5 7.5a5 5 0 1 1-10 0 5 5 0 0 1 10 0 M11.2 11.2l4.5 4.5",
  menu: "M3 5h12 M3 9h12 M3 13h12",
  group: "M9 2l7 4-7 4-7-4z M2 10l7 4 7-4",
};

export function LibraryControl(props: {
  label: string; name?: string; icon?: keyof typeof paths; expanded?: boolean; selected?: boolean;
  fill?: boolean; nested?: boolean; compact?: boolean; onPress: () => void; onRef?: (ref: ViewRef) => void; onStep?: (direction: number) => void;
}) {
  return <View {...verticalKeys(props.onStep)} style={{ flex: props.fill ? 1 : undefined, minWidth: 0 }}>
    <Button ref={ref => props.onRef?.(ref)} accessibilityLabel={props.name ?? props.label}
      accessibilityState={{ expanded: props.expanded, current: props.selected ? "page" : undefined }}
      hoverStyle={{ backgroundColor: selection() }}
      onPress={props.onPress} focusVisibleStyle={keyboardFocusRing()}
      style={{ minWidth: 0, minHeight: props.compact ? 34 : 40,
        flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 5,
        paddingStart: props.nested ? 36 : 10, paddingEnd: 10, borderRadius: 5, cursor: "pointer",
        backgroundColor: props.selected ? selection() : "transparent" }}>
      <If when={!!props.icon}><Canvas style={{ width: 18, height: 18, flexShrink: 0 }} draw={cx => {
        cx.lineWidth = 1.5; cx.lineJoin = "round"; cx.lineCap = "round";
        cx.strokeStyle = props.selected ? accent() : muted();
        if (props.icon) cx.stroke(new Path2D(paths[props.icon]));
      }} /></If>
      <Text style={{ flexShrink: 1, fontSize: props.nested ? 13 : 14, lineHeight: 20,
        color: props.selected ? accent() : props.nested ? muted() : foreground(),
        fontWeight: props.selected || props.icon === "folder" ? 600 : 400 }}>{props.label}</Text>
      <If when={props.icon === "folder" && props.expanded !== undefined}><View style={{ flex: 1 }} /><Text style={{ color: muted(), fontSize: 16 }}>{props.expanded ? "⌄" : "›"}</Text></If>
    </Button>
  </View>;
}
