import { accent, divider, foreground, inputColors, muted, paper } from "./appearance";
import { keymap, cleanup, computed, effect, Scroll, signal, Text, View, type JSX } from "nsh";
import { Input, TextView, Toolbar, type TextViewSelectionEvent } from "nsh/base";
import type { translateInBrowser } from "../../frontend/src/lib/translate-browser";
import { translateArticle, type Output } from "./translation";
import { Action } from "./Action";
import { api, data, type Annotation, type Article, type TextAnchor } from "./api";
import { anchorOf, escapedHtml, selectionResolver, markedDocument } from "./marks";

type ReadingMode = "original" | "both" | "translated";
type TranslationSource = "full" | "summary";
type ActiveTranslation = { source: TranslationSource; output: Output };
type SourceTranslations = { content: string; languages: Map<string, Output> };
export type TranslationView = {
  outputs: Record<TranslationSource, SourceTranslations>;
  active: ActiveTranslation | null;
  mode: ReadingMode;
};

function translationsFor(content: string, saved?: SourceTranslations): SourceTranslations {
  return saved?.content === content ? saved : { content, languages: new Map() };
}

// Web article detail includes the authenticated article owner; native/offline models need not.
export function documentOwner(article: Article) {
  return "userId" in article && typeof article.userId === "string" ? article.userId : undefined;
}

export interface DocumentServices {
  annotations: typeof api.annotations;
  createAnnotation: typeof api.createAnnotation;
  deleteAnnotation: typeof api.deleteAnnotation;
  translate: (articleId: string) => Promise<Output>;
}
export function ArticleDocument(props: { browserTranslate?: typeof translateInBrowser; services?: DocumentServices; initialTranslation?: Output; restoredView?: TranslationView; registerView?: (read: () => TranslationView | undefined) => void; showTools?: boolean; hideTools?: boolean; article: Article; renderBody: (body: JSX.Element) => JSX.Element }) {
  const items = signal<Annotation[]>([]);
  const selection = signal<TextAnchor | null>(null);
  const panel = signal(false);
  const note = signal("");
  const compose = signal(false);
  const busy = signal(false);
  const progress = signal("");
  const pausing = signal(false);
  const translating = signal(false);
  const restored = props.restoredView;
  const owner = documentOwner(props.article);
  const extracted = signal("");
  const fullHtml = () => extracted() || props.article.content || (props.article.contentText ? escapedHtml(props.article.contentText) : "");
  const summaryHtml = () => props.article.summary ? escapedHtml(props.article.summary) : "";
  // Bodyless detail cannot establish whether a previously extracted full source has changed.
  const outputs = {
    full: translationsFor(fullHtml() || restored?.outputs.full.content || "", restored?.outputs.full),
    summary: translationsFor(summaryHtml(), restored?.outputs.summary),
  };
  function currentEntry(entry?: ActiveTranslation | null) {
    if (!entry || (entry.source === "summary" && fullHtml())) return null;
    return outputs[entry.source].languages.get(entry.output.targetLang) === entry.output ? entry : null;
  }
  const active = signal<ActiveTranslation | null>(currentEntry(restored?.active));
  const translation = () => active()?.output;
  const view = signal<ReadingMode>(active() && restored ? restored.mode : "original");
  function observeSource(source: TranslationSource, content: string) {
    outputs[source] = translationsFor(content, outputs[source]);
    if (active() && !currentEntry(active())) {
      view.set("original");
      active.set(null);
    }
  }
  function useOutput(output: Output, source: TranslationSource) {
    outputs[source].languages.set(output.targetLang, output);
    active.set({ output, source });
  }
  props.registerView?.(() => outputs.full.languages.size || outputs.summary.languages.size ? { outputs, active: active(), mode: view() } : undefined);
  effect(() => {
    const cached = props.initialTranslation;
    if (cached) useOutput(cached, "full");
  });
  const fallback = signal<{account: string; language: string; source: TranslationSource; content: string} | null>(null);
  const summaryAllowed = signal(false);
  let controller: AbortController | undefined;
  const message = signal("");
  const listError = signal(false);
  let alive = true;
  cleanup(() => { alive = false; controller?.abort(); });
  const annotations = props.services ?? api;
  const articleId = props.article.id;
  const html = computed(() => fullHtml() || summaryHtml() || escapedHtml("暂无正文"));
  const source = () => view() === "original" ? "original" : (view() === "translated" ? "translated:" : "") + translation()!.targetLang;
  const bilingual = computed(() => translation()?.bilingualHtml.replaceAll('<span class="translation-text"', '<br><span class="translation-text"') ?? "");
  const document = computed(() => TextView.parseHtml(view() === "both" ? bilingual() : view() === "translated" ? translation()!.translatedHtml : html()));
  const plain = computed(() => TextView.plainText(document()));
  const resolveSelection = computed(() => selectionResolver(document(), plain()));
  const marked = computed(() => markedDocument(document(), plain(), items(), source()));

  async function load() {
    if (busy()) return;
    busy.set(true);
    try { const rows = await annotations.annotations(articleId); if (alive) { items.set(rows); listError.set(false); } }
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
      const saved = await annotations.createAnnotation(articleId, type, type === "note" ? note().trim() : range.text, range);
      if (alive) { items.update(rows => [...rows, saved]); resetSelection(); }
    } catch { if (alive) message.set("标注保存失败，请重试"); }
    finally { if (alive) busy.set(false); }
  }

  async function remove(id: string) {
    if (busy()) return;
    busy.set(true); message.set("");
    try { await annotations.deleteAnnotation(id); if (alive) items.update(rows => rows.filter(row => row.id !== id)); }
    catch { if (alive) message.set("删除失败，请重试"); }
    finally { if (alive) busy.set(false); }
  }

  function switchView(next: "original" | "both" | "translated") {
    if (compose() || !translation()) return;
    resetSelection(); view.set(next);
  }

  async function toggleTranslation(browser = false, summary = false) {
    if (translating() || compose()) return;
    resetSelection(); message.set("");
    if (translation() && (view() !== "original" || props.services)) { switchView(view() === "original" ? "both" : "original"); return; }
    translating.set(true);
    const request = new AbortController();
    controller = request;
    const current = () => alive && !request.signal.aborted;
    const retry = browser ? fallback() : null;
    const source: TranslationSource = retry?.source ?? (summary ? "summary" : "full");
    const knownContent = source === "summary" ? summaryHtml() : fullHtml();
    if (knownContent) observeSource(source, knownContent);
    async function sourceHtml() {
      if (knownContent) return knownContent;
      if (source === "full") {
        try {
          const item = await api.extract(articleId);
          if (!current()) return "";
          if (!item.content) throw new Error("未提取到正文");
          extracted.set(item.content);
          observeSource("full", item.content);
          summaryAllowed.set(false);
          return item.content;
        } catch (error) {
          if (current()) summaryAllowed.set(!!props.article.summary);
          throw error;
        }
      }
      throw new Error("暂无摘要");
    }
    try {
      let result: Output | null;
      if (props.services) { result = await props.services.translate(articleId); }
      else if (retry && retry.content === outputs[source].content && props.browserTranslate) {
        const value = await props.browserTranslate(retry.content, retry.language, request.signal);
        if (!current()) return;
        result = value;
        await data("translations/history","POST",{articleId,targetLang:retry.language,sourceLang:value.detectedLang},false,retry.account);
      } else {
        fallback.set(null);
        result = await translateArticle(articleId, sourceHtml, current, (done,total) => progress.set(done + "/" + total),
          (account, language, content) => fallback.set({ account, language, content, source }), owner ? { owner, outputs: outputs[source].languages } : undefined);
      }
      if (!current() || !result) return;
      if (!result.bilingualHtml) throw new Error("没有可显示的译文");
      useOutput(result, source);
      fallback.set(null); summaryAllowed.set(false);
      if (!selection() && !compose()) view.set("both");
    } catch (error) { if (current()) message.set(error instanceof Error ? error.message : "翻译失败，请重试"); }
    finally { if (alive && controller === request) { translating.set(false); pausing.set(false); if (request.signal.aborted) message.set("已暂停，可继续翻译"); } }
  }

  cleanup(keymap.bind("t", () => toggleTranslation()));
  cleanup(keymap.bind("v", () => switchView(view() === "original" ? "translated" : view() === "translated" ? "both" : "original")));
  function tools() { return <View style={{gap:6}}>
    <Toolbar accessibilityLabel="阅读与标注" style={{ flexWrap: "wrap", gap: 6 }}>
      <Action toolbar label={translating() ? "正在翻译 " + progress() : view() !== "original" ? "查看原文" : progress() && !translation() ? "继续翻译" : "双语阅读"} onPress={()=>toggleTranslation()} />
      <If when={translating() && !!progress()}><Action label={pausing() ? "正在保存已开始的段落…" : "暂停翻译"} onPress={() => { pausing.set(true); controller?.abort(); }} /></If>
      <If when={!!fallback() && !translating()}><Action label="通过浏览器重试" onPress={()=>toggleTranslation(true)} /></If>
      <If when={summaryAllowed() && !translating()}><Action label="仅翻译摘要" onPress={()=>toggleTranslation(false,true)} /></If>
      <If when={!!translation()}><Action label="只看译文" onPress={()=>switchView("translated")} /><Action label="双语对照" onPress={()=>switchView("both")} /></If>
      <Action toolbar expanded={panel()} label={(panel() ? "收起标注" : "标注") + "（" + items().length + "）"} onPress={() => panel.set(!panel())} />
    </Toolbar>
    <If when={listError()}><Action label="重新加载标注" onPress={load} /></If>
    <If when={!!message()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">{message()}</Text></If>
    <If when={panel()}>
      <Scroll style={{ maxHeight: 160 }}><View style={{ gap: 6 }}>
      <If when={!items().length && !busy() && !listError()}><Text style={{ color: foreground() }}>暂无标注</Text></If>
      <Each of={items()} key={item => item.id}>{item => <View style={{ gap: 4 }}>
        <Text style={{ color: foreground() }}>{anchorOf(item())?.text ?? item().content}</Text>
        <If when={item().type === "note"}><Text style={{ color: foreground() }}>{item().content}</Text></If>
        <Action label="删除标注" onPress={() => remove(item().id)} />
      </View>}</Each>
      </View></Scroll>
    </If>
  </View>; }
  function body() {
    return props.renderBody(<TextView styles={{
      root: { color: foreground(), fontSize: 17, lineHeight: 28 },
      paragraph: { marginBottom: 12 }, link: { color: accent() }, blockquote: { color: muted() },
    }} document={marked()} selectable onSelectionChange={selected} />);
  }
  return <View style={{ gap: 6, flex: 1 }}>
    <If when={props.showTools === undefined && !props.hideTools}>{tools()}</If>
    <If when={props.showTools === true} else={body()}>
      <Scroll style={{flex:1}}>{tools()}</Scroll>
    </If>

    <If when={!!selection()}>
      <View style={{ position: "absolute", bottom: 4, left: 4, right: 4, padding: 10, gap: 4, backgroundColor: paper(), borderWidth: 1, borderColor: divider(), borderRadius: 8 }}>
      <Text style={{ color: foreground(), numberOfLines: 2 }}>选中：{selection()?.text}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <If when={!compose()}><Action label="划线" onPress={() => save("highlight")} /><Action label="写批注" onPress={() => compose.set(true)} /></If>
        <Action label="取消" onPress={resetSelection} />
      </View>
      <If when={compose()}>
        <Input accessibilityLabel="批注内容" placeholder="批注内容" value={note()} onChange={({ value }) => note.set(value)} style={{ height: 44, ...inputColors(), padding: 8 }} />
        <Action label="保存批注" onPress={() => save("note")} />
      </If>
      </View>
    </If>
  </View>;
}
