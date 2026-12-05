import { colorScheme } from "nsh";
import { keymap, cleanup, computed, Scroll, signal, Text, View, type JSX } from "nsh";
import { Input, TextView, type TextViewSelectionEvent } from "nsh/base";
import { translateArticle } from "./translation";
import { Action } from "./Action";
import { api, type Annotation, type Article, type TextAnchor } from "./api";
import { anchorOf, escapedHtml, selectionResolver, markedDocument } from "./marks";

export function ArticleDocument(props: { article: Article; renderBody: (body: JSX.Element) => JSX.Element }) {
  const items = signal<Annotation[]>([]);
  const selection = signal<TextAnchor | null>(null);
  const panel = signal(false);
  const note = signal("");
  const compose = signal(false);
  const busy = signal(false);
  const progress = signal("");
  const translating = signal(false);
  const bilingual = signal(false);
  const translation = signal<{ bilingualHtml: string; targetLang: string } | null>(null);
  const message = signal("");
  const listError = signal(false);
  let alive = true;
  cleanup(() => { alive = false; });
  const articleId = props.article.id;
  const html = computed(() => props.article.content || escapedHtml(props.article.contentText || props.article.summary || "暂无正文"));
  const source = () => bilingual() ? translation()?.targetLang ?? "translation" : "original";
  const document = computed(() => TextView.parseHtml(bilingual() ? translation()!.bilingualHtml : html()));
  const plain = computed(() => TextView.plainText(document()));
  const resolveSelection = computed(() => selectionResolver(document(), plain()));
  const marked = computed(() => markedDocument(document(), plain(), items(), source()));

  async function load() {
    if (busy()) return;
    busy.set(true);
    try { const rows = await api.annotations(articleId); if (alive) { items.set(rows); listError.set(false); } }
    catch { if (alive) listError.set(true); }
    finally { if (alive) busy.set(false); }
  }
  void load();

  function selected(event: TextViewSelectionEvent) {
    if (compose()) return;
    if (!event.text.trim()) { selection.set(null); return; }
    const range = resolveSelection()(event.text, event.start);
    if (!range || range.end <= range.start) { selection.set(null); message.set("无法定位选区，请重新选择"); return; }
    const prefix = "nsh:" + source() + ":";
    selection.set({ start: prefix + range.start, end: prefix + range.end, text: plain().slice(range.start, range.end) });
    message.set("");
  }

  function resetSelection() {
    selection.set(null); compose.set(false); note.set("");
  }

  async function save(type: Annotation["type"]) {
    const range = selection();
    if (!range || busy() || (type === "note" && !note().trim())) return;
    busy.set(true);
    message.set("");
    try {
      const saved = await api.createAnnotation(articleId, type, type === "note" ? note().trim() : range.text, range);
      if (alive) { items.update(rows => [...rows, saved]); resetSelection(); }
    } catch { if (alive) message.set("标注保存失败，请重试"); }
    finally { if (alive) busy.set(false); }
  }

  async function remove(id: string) {
    if (busy()) return;
    busy.set(true); message.set("");
    try { await api.deleteAnnotation(id); if (alive) items.update(rows => rows.filter(row => row.id !== id)); }
    catch { if (alive) message.set("删除失败，请重试"); }
    finally { if (alive) busy.set(false); }
  }

  async function toggleTranslation() {
    if (translating() || compose()) return;
    resetSelection(); message.set("");
    if (bilingual()) { bilingual.set(false); return; }
    if (translation()) { bilingual.set(true); return; }
    translating.set(true);
    try {
      const result = await translateArticle(articleId, html(), () => alive, (done,total) => progress.set(done + "/" + total));
      if (!result) return;
      if (!result.bilingualHtml) throw new Error("empty translation");
      if (alive) {
        // The Worker adds translation-text spans. NSH needs an explicit break in place of the Web stylesheet.
        translation.set({ ...result, bilingualHtml: result.bilingualHtml.replaceAll(
          '<span class="translation-text"', '<br><span style="color:#52675b" class="translation-text"',
        ) });
        if (!selection() && !compose()) bilingual.set(true);
      }
    } catch (e) { if (alive) message.set(e instanceof Error ? e.message : "翻译失败，请重试"); }
    finally { if (alive) translating.set(false); }
  }

  cleanup(keymap.bind("t", toggleTranslation));
  return <View style={{ gap: 6, flex: 1 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      <Action label={translating() ? "正在翻译 " + progress() : bilingual() ? "查看原文" : progress() && !translation() ? "继续翻译" : "双语阅读"} onPress={toggleTranslation} />
      <Action label={(panel() ? "收起标注" : "标注") + "（" + items().length + "）"} onPress={() => panel.set(!panel())} />
    </View>
    <If when={listError()}><Action label="重新加载标注" onPress={load} /></If>
    <If when={!!message()}><Text accessibilityLiveRegion="polite">{message()}</Text></If>
    <If when={panel()}>
      <Scroll style={{ maxHeight: 160 }}><View style={{ gap: 6 }}>
      <If when={!items().length && !busy() && !listError()}><Text>暂无标注</Text></If>
      <Each of={items()} key={item => item.id}>{item => <View style={{ gap: 4 }}>
        <Text>{anchorOf(item())?.text ?? item().content}</Text>
        <If when={item().type === "note"}><Text>{item().content}</Text></If>
        <Action label="删除标注" onPress={() => remove(item().id)} />
      </View>}</Each>
      </View></Scroll>
    </If>
    {props.renderBody(<TextView document={marked()} selectable onSelectionChange={selected} />)}
    <If when={!!selection()}>
      <View style={{ position: "absolute", bottom: 4, left: 4, right: 4, padding: 10, gap: 4, backgroundColor: colorScheme() === "dark" ? "#272d29" : "#ffffff", borderRadius: 8 }}>
      <Text style={{ numberOfLines: 2 }}>选中：{selection()?.text}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <If when={!compose()}><Action label="划线" onPress={() => save("highlight")} /><Action label="写批注" onPress={() => compose.set(true)} /></If>
        <Action label="取消" onPress={resetSelection} />
      </View>
      <If when={compose()}>
        <Input accessibilityLabel="批注内容" placeholder="批注内容" value={note()} onChange={({ value }) => note.set(value)} style={{ height: 44, backgroundColor: colorScheme() === "dark" ? "#272d29" : "#ffffff", padding: 8 }} />
        <Action label="保存批注" onPress={() => save("note")} />
      </If>
      </View>
    </If>
  </View>;
}
