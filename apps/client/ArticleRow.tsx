import { computed, effect, PanResponder, Text, untracked, View, type ViewRef } from "nsh";
import { Button, ContextMenu, MenuItem } from "nsh/base";
import { accent, divider, foreground, keyboardFocusRing, muted, paper, selection } from "./appearance";
import { verticalKeys } from "./navigation";
import type { CompactArticle } from "./api";

function RowCommand(props: { label: string; onSelect: () => void }) {
  return <MenuItem accessibilityLabel={props.label} onSelect={props.onSelect} hoverStyle={{ backgroundColor: selection() }}
    focusStyle={{ backgroundColor: selection() }} style={{ minHeight: 42, justifyContent: "center", paddingHorizontal: 14 }}>
    <Text style={{ fontSize: 14, color: foreground() }}>{props.label}</Text>
  </MenuItem>;
}

export function ArticleRow(props: {
  article: CompactArticle;
  source?: string;
  layout?: "index" | "compact";
  selected?: boolean;
  menu?: { open: boolean; showTrigger: boolean; setOpen: (open: boolean) => void; later: () => void; original: () => void };
  onRef: (ref: ViewRef, id: string) => void | (() => void);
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
  // Rebind its ref on identity changes, not when a flag write updates the same article.
  const rowId = computed(() => props.article.id);
  const register = (ref: ViewRef) => effect(() => {
    const id = rowId();
    return untracked(() => props.onRef(ref, id));
  });
  function button() { return <Button ref={register} onPress={() => { if (!dragged) props.onOpen(); }}
      accessibilityState={{ current: props.selected ? "page" : undefined }}
      accessibilityLabel={props.selected ? title() + "，当前文章" : title()}
      focusVisibleStyle={keyboardFocusRing()} hoverStyle={{ backgroundColor: selection() }}
      style={{ flexDirection: index() ? "row" : "column", alignItems: index() ? "center" : "stretch",
        gap: index() ? 28 : 4, paddingStart: 14, paddingEnd: props.menu?.showTrigger ? 48 : 14, paddingVertical: index() ? 16 : 12,
        borderBottomWidth: 1, borderBottomColor: divider(), borderStartWidth: 2,
        borderStartColor: props.selected ? accent() : "transparent",
        backgroundColor: props.selected ? selection() : "transparent", cursor: "pointer" }}>
      <Text style={{ flex: index() ? 1 : undefined, minWidth: 0, fontSize: index() ? 18 : 16,
        lineHeight: index() ? 28 : 24, color: props.article.isRead && !props.selected ? muted() : foreground(),
        fontWeight: props.article.isRead ? 400 : 600 }}>{title()}</Text>
      <If when={!!props.source}><Text style={{ width: index() ? 152 : undefined, fontSize: 13, lineHeight: 19, color: muted() }}>{props.source}</Text></If>
    </Button>; }
  return <View {...pan.panHandlers} {...verticalKeys(props.onStep)}>
    <If when={!!props.menu} else={button()}>
      <ContextMenu open={!!props.menu?.open} onOpenChange={({ open }) => props.menu?.setOpen(open)} trigger={button()}
        popupStyle={{ minWidth: 156, paddingVertical: 4, backgroundColor: paper(), borderWidth: 1, borderColor: divider(), borderRadius: 8 }}>
        <RowCommand label={props.article.isRead ? "标为未读" : "标为已读"} onSelect={() => props.onFlag("isRead")} />
        <RowCommand label={props.article.isStarred ? "取消收藏" : "收藏"} onSelect={() => props.onFlag("isStarred")} />
        <RowCommand label={props.article.isReadLater ? "移出稍后读" : "加入稍后读"} onSelect={() => props.menu?.later()} />
        <RowCommand label="打开原文" onSelect={() => props.menu?.original()} />
      </ContextMenu>
      <If when={!!props.menu?.showTrigger}><Button accessibilityLabel={"文章操作：" + props.article.title} hasPopup expanded={!!props.menu?.open}
        focusVisibleStyle={keyboardFocusRing()} onPress={() => props.menu?.setOpen(true)}
        style={{ position: "absolute", top: 0, end: 0, width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: muted(), fontSize: 18 }}>⋯</Text>
      </Button></If>
    </If>
  </View>;
}
