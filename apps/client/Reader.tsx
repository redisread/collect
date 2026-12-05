import { cleanup, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { Application } from "nsh/desktop";
import { TextView } from "nsh/base";
import type { Article } from "./api";
import { Action } from "./Action";

export function Reader(props: { article: Article; onBack: () => void; onStar: () => void; registerFlush: (flush: (() => void) | undefined) => void; onProgress: (id: string, value: number) => Promise<void> }) {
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

  props.registerFlush(flush);
  cleanup(Application.on("quit", flush));
  cleanup(() => { void flush(); props.registerFlush(undefined); });
  return <View style={{ flex: 1, gap: 8 }}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Action label="返回列表" onPress={props.onBack} />
      <Action label={props.article.isStarred ? "取消收藏" : "收藏"} onPress={props.onStar} />
      <Text>{percent()}%</Text>
    </View>
    <Scroll style={{ flex: 1 }} ref={ref => { scroller = ref; restorePosition(); }}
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
        timer = setTimeout(flush, 200);
      }}>
      <View style={{ gap: 16 }} onLayout={({ bounds }) => { content = bounds.size.height; restorePosition(); }}>
        <Text style={{ fontSize: 24, fontWeight: "bold" }}>{props.article.title}</Text>
        <If when={!!props.article.content} else={<Text style={{ fontSize: 17 }}>{props.article.contentText || props.article.summary || "暂无正文"}</Text>}>
          <TextView html={props.article.content ?? ""} />
        </If>
      </View>
    </Scroll>
  </View>;
}
