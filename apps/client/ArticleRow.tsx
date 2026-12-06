import { effect, PanResponder, Text, View, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { accent, divider, foreground, keyboardFocusRing, muted, selection } from "./appearance";
import { verticalKeys } from "./navigation";
import type { CompactArticle } from "./api";

export function ArticleRow(props: {
  article: CompactArticle;
  source?: string;
  layout?: "index" | "compact";
  selected?: boolean;
  onRef: (ref: ViewRef) => void | (() => void);
  onOpen: () => void;
  onStep?: (direction: number) => void;
  onFlag: (field: "isRead" | "isStarred") => void;
}) {
  let dragged = false;
  const pan = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderGrant: () => { dragged = true; },
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) >= 60) props.onFlag(g.dx < 0 ? "isRead" : "isStarred");
      setTimeout(() => { dragged = false; }, 0);
    },
    onPanResponderTerminate: () => { dragged = false; },
  });
  const index = () => props.layout === "index";
  const title = () => (props.article.isStarred ? "★ " : "") + props.article.title;
  // A List cell keeps its button when it starts representing a different article.
  // The owner's registration reads the current id and releases the old mapping.
  const register = (ref: ViewRef) => effect(() => props.onRef(ref));
  return <View {...pan.panHandlers} {...verticalKeys(props.onStep)}>
    <Button ref={register} onPress={() => { if (!dragged) props.onOpen(); }}
      accessibilityState={{ current: props.selected ? "page" : undefined }}
      accessibilityLabel={props.selected ? title() + "，当前文章" : title()}
      focusVisibleStyle={keyboardFocusRing()} hoverStyle={{ backgroundColor: selection() }}
      style={{ flexDirection: index() ? "row" : "column", alignItems: index() ? "center" : "stretch",
        gap: index() ? 28 : 4, paddingHorizontal: 14, paddingVertical: index() ? 16 : 12,
        borderBottomWidth: 1, borderBottomColor: divider(), borderStartWidth: 2,
        borderStartColor: props.selected ? accent() : "transparent",
        backgroundColor: props.selected ? selection() : "transparent", cursor: "pointer" }}>
      <Text style={{ flex: index() ? 1 : undefined, minWidth: 0, fontSize: index() ? 18 : 16,
        lineHeight: index() ? 28 : 24, color: props.article.isRead && !props.selected ? muted() : foreground(),
        fontWeight: props.article.isRead ? 400 : 600 }}>{title()}</Text>
      <If when={!!props.source}><Text style={{ width: index() ? 152 : undefined, fontSize: 13, lineHeight: 19, color: muted() }}>{props.source}</Text></If>
    </Button>
  </View>;
}
