import { foreground } from "./appearance";
import { PanResponder, Text, View, colorScheme, type ViewRef } from "nsh";
import type { Article } from "./api";

export function ArticleRow(props: {
  article: Article;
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
      accessibilityLabel={title()}
      onPress={() => {
        if (!dragged) props.onOpen();
      }}
      style={{
        padding: 12,
        borderRadius: 8,
        backgroundColor: colorScheme() === "dark" ? "#304136" : "#e7ede6",
      }}
    >
      <Text style={{ color: foreground(), fontWeight: props.article.isRead ? "normal" : "bold" }}>{title()}</Text>
    </View>
  );
}
