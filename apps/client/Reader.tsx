import { accent, divider, foreground, keyboardFocusRing, muted, selection } from "./appearance";
import { Toggle, Toolbar } from "nsh/base";
import { keymap, cleanup, fontScale, Scroll, signal, Text, View, type JSX, type ViewRef, type ScrollRef } from "nsh";
import { Application } from "nsh/desktop";
export type RenderBody = (body: JSX.Element) => JSX.Element;
import type { Article, Feed } from "./api";
import { Action } from "./Action";

export function Reader(props: { renderDocument: (renderBody: RenderBody) => JSX.Element; navigation?: { next?: () => void; settings?: () => void; onSettingsRef?: (ref: ViewRef) => void; toolsVisible: boolean; onToolsRef: (ref: ViewRef) => void; toggleTools: () => void }; immediateProgress?: boolean; compactToolbar?: boolean; article: Article; feed?: Feed; onAutoExtract:()=>void; onRef:(ref:ViewRef)=>void; onBack: () => void; onStar: () => void; onLater: () => void; onRead: () => void; onOriginal: () => void; onExtract: () => void; registerFlush: (flush: (() => void) | undefined) => void; onProgress: (id: string, value: number) => Promise<void> }) {
  const id = props.article.id;
  const percent = signal(props.article.readingProgress ?? 0);
  let scroller: ScrollRef | undefined;
  let viewport = 0;
  let content = 0;
  let restoredRange = -1;
  let expectedOffset: number | undefined;
  let dirty = false;
  let saving: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function restorePosition() {
    if (!scroller || !viewport || !content) return;
    if (percent() && content <= viewport) return;
    const range = Math.max(0, content - viewport);
    if (restoredRange === range) return;
    restoredRange = range;
    expectedOffset = range * percent() / 100;
    scroller.scrollTo({ y: expectedOffset, animated: false });
  }

  function flush() {
    clearTimeout(timer);
    if (!dirty) return saving;
    dirty = false;
    saving = props.onProgress(id, percent());
    return saving;
  }

  let previousG = 0;
  cleanup(keymap.bind("g", () => {
    if (Date.now() - previousG < 500) { expectedOffset = undefined; scroller?.scrollTo({ y: 0, animated: false }); previousG = 0; }
    else previousG = Date.now();
  }));
  cleanup(keymap.bind("shift+g", () => { expectedOffset = undefined; scroller?.scrollTo({ y: Math.max(0,content-viewport), animated: false }); }));
  props.registerFlush(flush);
  cleanup(Application.on("quit", flush));
  cleanup(() => { void flush(); props.registerFlush(undefined); });
  const starLabel = () => props.article.isStarred ? "取消收藏" : "收藏";
  function toolbar() { return <View style={{ borderBottomWidth: props.navigation ? 1 : 0, borderBottomColor: divider() }}>
    <View role="navigation" accessibilityLabel="文章导航" style={{ flexDirection: "row", flexWrap: "wrap", gap: props.navigation?.settings ? 0 : 4, alignItems: "center" }}>
      <Action toolbar={!!props.navigation} onRef={props.onRef} label="返回列表" onPress={props.onBack} />
      <Toggle pressed={props.article.isStarred} onChange={props.onStar} accessibilityLabel="收藏"
        focusVisibleStyle={keyboardFocusRing()} pressedStyle={{ backgroundColor: selection() }}
        style={{ minHeight: 44, paddingHorizontal: 8, justifyContent: "center", borderRadius: 5, cursor: "pointer" }}>
        <Text style={{ fontSize: 14, color: props.article.isStarred ? accent() : foreground() }}>{starLabel()}</Text>
      </Toggle>
      <If when={!!props.navigation?.next}><Action toolbar={!!props.navigation} label="下一篇" onPress={() => props.navigation?.next?.()} /></If>
      <If when={!!props.navigation}><Action toolbar={!!props.navigation} expanded={props.navigation?.toolsVisible} onRef={ref => props.navigation?.onToolsRef(ref)} label={props.navigation?.toolsVisible ? "收起工具" : "工具"} onPress={() => props.navigation?.toggleTools()} /></If>
      <If when={!!props.navigation?.settings}><Action toolbar label="设置" onRef={ref => props.navigation?.onSettingsRef?.(ref)} onPress={() => props.navigation?.settings?.()} /></If>
      <Text style={{ color: muted(), fontSize: 12, marginStart: "auto" }}>{percent()}%</Text>
    </View>
    <If when={!props.navigation || props.navigation.toolsVisible}>
      <Toolbar accessibilityLabel="文章工具" style={{ flexWrap: "wrap", gap: 4, alignItems: "center" }}>
        <Action toolbar={!!props.navigation} label={props.article.isReadLater ? "移出稍后读" : "加入稍后读"} onPress={props.onLater} />
        <Action toolbar={!!props.navigation} label={props.article.isRead ? "标为未读" : "标为已读"} onPress={props.onRead} />
        <Action toolbar={!!props.navigation} label="打开原文" onPress={props.onOriginal} /><Action toolbar={!!props.navigation} label="提取正文" onPress={props.onExtract} />
        <If when={!!props.feed}><Action toolbar={!!props.navigation} label={props.feed?.autoExtract ? "已启用自动抓取原文" : "为此订阅源自动抓取原文"} onPress={props.onAutoExtract}/></If>
      </Toolbar>
    </If>
  </View>; }
  return <View style={{ flex: 1, gap: 8 }}>
    <If when={!!props.compactToolbar && fontScale() > 1.3}
      else={toolbar()}>
      <Scroll testID="reader-toolbar" style={{height: 145}}>{toolbar()}</Scroll>
    </If>
    {props.renderDocument(body => (
    <Scroll style={{ flex: 1 }} ref={ref => { scroller = ref; restoredRange = -1; restorePosition(); }}
      onLayout={({ bounds }) => { viewport = bounds.size.height; restorePosition(); }}
      onWheel={() => { expectedOffset = undefined; }}
      onScrollDragStart={() => { expectedOffset = undefined; }}
      onKeyDown={() => { expectedOffset = undefined; }}
      onScroll={event => {
        const range = event.contentSize.height - event.size.height;
        if (range <= 0 || Math.abs(range - restoredRange) > 2) return;
        if (expectedOffset !== undefined) {
          if (Math.abs(event.offset.y - expectedOffset) > 2 && percent() !== 0) return;
          expectedOffset = undefined;
        }
        const next = Math.max(0, Math.min(100, Math.round(event.offset.y * 100 / range)));
        if (next === percent()) return;
        percent.set(next);
        dirty = true;
        clearTimeout(timer);
        if (props.immediateProgress) void flush();
        else timer = setTimeout(flush, 200);
      }}>
      <View style={{ gap: 16, paddingTop: props.navigation ? 16 : 4, paddingBottom: 32 }} onLayout={({ bounds }) => { content = bounds.size.height; restorePosition(); }}>
        <If when={!!props.navigation && !!props.feed}><Text style={{ color: muted(), fontSize: 13, marginTop: 8 }}>{props.feed?.title}</Text></If>
        <Text role="header" accessibilityLevel={1} style={{ color: foreground(), fontSize: props.navigation ? 28 : 24, lineHeight: props.navigation ? 38 : 32, fontWeight: 700 }}>{props.article.title}</Text>
        {body}
      </View>
    </Scroll>
    ))}
  </View>;
}
