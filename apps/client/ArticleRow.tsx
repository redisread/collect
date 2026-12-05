import { foreground, keyboardFocusRing } from "./appearance";
import { PanResponder, Text, View, colorScheme, type ViewRef } from "nsh";
import type { CompactArticle } from "./api";

export function ArticleRow(props: {
  article: CompactArticle;
  source?: string;
  selected?: boolean;
  onRef: (ref: ViewRef) => void;
  onOpen: () => void;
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
  const title = () => (props.article.isStarred ? "★ " : "") + props.article.title;
  return (
    <View
      {...pan.panHandlers}
      ref={props.onRef}
      role="button"
      focusVisibleStyle={keyboardFocusRing()}
      accessibilityLabel={props.selected ? title() + "，当前文章" : title()}
      onPress={() => {
        if (!dragged) props.onOpen();
      }}
      style={{
        padding: 14,
        gap: 5,
        borderLeftWidth: 3,
        borderLeftColor: props.selected ? (colorScheme() === "dark" ? "#2dd4bf" : "#0b6a61") : "transparent",
        borderRadius: 8,
        backgroundColor: props.selected ? (colorScheme() === "dark" ? "#303d4a" : "#e8eff7") : (colorScheme() === "dark" ? "#202122" : "#ffffff"),
      }}
    >
      <If when={!!props.source}><Text style={{ fontSize: 12, color: colorScheme() === "dark" ? "#adb6be" : "#58646e" }}>{props.source}</Text></If>
      <Text style={{ fontSize: 17, color: foreground(), fontWeight: props.article.isRead ? "normal" : "bold" }}>{title()}</Text>
    </View>
  );
}
