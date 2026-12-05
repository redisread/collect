import { accent, divider, foreground, keyboardFocusRing, muted, selection } from "./appearance";
import { PanResponder, Text, View, colorScheme, type ViewRef } from "nsh";
import { verticalKeys } from "./navigation";
import type { CompactArticle } from "./api";

export function ArticleRow(props: {
  article: CompactArticle;
  source?: string;
  layout?: "index" | "compact";
  selected?: boolean;
  onRef: (ref: ViewRef) => void;
  onOpen: () => void;
  onStep?: (direction: number) => void;
  onFlag: (field: "isRead" | "isStarred") => void;
}) {
  let dragged = false;
  const pan = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderGrant: () => {
      dragged = true;
    },
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) >= 60) props.onFlag(g.dx < 0 ? "isRead" : "isStarred");
      setTimeout(() => {
        dragged = false;
      }, 0);
    },
    onPanResponderTerminate: () => {
      dragged = false;
    },
  });
  const index = () => props.layout === "index";
  const title = () => (props.article.isStarred ? "★ " : "") + props.article.title;
  return (
    <View
      {...pan.panHandlers}
      {...verticalKeys(props.onStep)}
      ref={props.onRef}
      role="button"
      focusVisibleStyle={keyboardFocusRing()}
      accessibilityState={props.selected ? { current: "page" } : undefined}
      accessibilityLabel={props.selected ? title() + "，当前文章" : title()}
      onPress={() => {
        if (!dragged) props.onOpen();
      }}
      style={props.layout ? {
        flexDirection: index() ? "row" : "column", alignItems: index() ? "center" : "stretch",
        gap: index() ? 28 : 4, paddingHorizontal: 12, paddingVertical: index() ? 18 : 12,
        borderBottomWidth: 1, borderBottomColor: divider(), borderStartWidth: 3,
        borderStartColor: props.selected ? accent() : "transparent", backgroundColor: props.selected ? selection() : "transparent", cursor: "pointer",
      } : {
        padding: 14,
        gap: 5,
        borderLeftWidth: 3,
        borderLeftColor: props.selected ? (colorScheme() === "dark" ? "#2dd4bf" : "#0b6a61") : "transparent",
        borderRadius: 8,
        backgroundColor: props.selected ? (colorScheme() === "dark" ? "#303d4a" : "#e8eff7") : (colorScheme() === "dark" ? "#202122" : "#ffffff"),
      }}
    >
      <Text style={{ flex: index() ? 1 : undefined, minWidth: 0,
        fontSize: index() ? 18 : 17, lineHeight: index() ? 28 : props.layout ? 24 : undefined,
        color: foreground(), fontWeight: props.article.isRead ? 400 : props.layout ? 650 : 700 }}>{title()}</Text>
      <If when={!!props.source}><Text style={{ width: index() ? 152 : undefined, fontSize: 13, lineHeight: 19, color: muted() }}>{props.source}</Text></If>
    </View>
  );
}
