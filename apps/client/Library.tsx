import { compactArticle } from "../../api/src/lib/compact-article";
import { divider, foreground, muted, paper, sidebar } from "./appearance";
import { cleanup, computed, keymap, List, type ListRef, Scroll, signal, Storage, Text, UrlScheme, View, windowSize } from "nsh";
import { Collapsible, Link, ResizablePanel, ResizablePanelGroup, Toolbar } from "nsh/base";
import { api, data, type Article, type CompactArticle, type Feed, type Folder, type SmartGroup, RequestError } from "./api";
import { LibraryControl } from "./LibraryControl";
import { ArticleRow } from "./ArticleRow";
import { openUrl, PanResponder, type ViewRef } from "nsh";
import { Action } from "./Action";
import { SearchForm } from "./SearchForm";
import { translateInBrowser } from "../../frontend/src/lib/translate-browser";
import { ArticleDocument, documentOwner, type TranslationView } from "./ArticleDocument";
import { Reader } from "./Reader";
import { focusRow, readRoute, writeRoute, type Route } from "./navigation";

export type SettingsReturn = { direct: boolean; reader?: { article: string; owner: string; view?: TranslationView } };

export function Library(props: { onExpired: () => void; onLogout: () => void; onManage: () => void; onSettings: (state: SettingsReturn) => void; takeSettingsReturn: () => SettingsReturn | undefined }) {
  const route = signal(readRoute());
  const feeds = signal<Feed[]>([]);
  const groups = signal<SmartGroup[]>([]);
  const searching = signal(false);
  const menu = signal(false);
  const rowMenu = signal("");
  const originalLink = signal("");
  let originalRequest = 0;
  const readerTools = signal(false);
  let searchTrigger: ViewRef | undefined;
  let menuTrigger: ViewRef | undefined;
  let toolsTrigger: ViewRef | undefined;
  let returnFocus = "";
  const removedIndex = signal<number | null>(null);
  const folders = signal<Folder[]>([]);
  const articles = signal<CompactArticle[]>([]);
  const active = signal<Article | null>(null);
  const total = signal(0);
  const loading = signal(false);
  const error = signal("");
  const wide = () => windowSize().width >= 900;
  let returning = props.takeSettingsReturn();
  let focusSettings = !!returning?.direct && !wide();
  let restoredView: TranslationView | undefined;
  let readView: (() => TranslationView | undefined) | undefined;
  function attachSettings(ref: ViewRef) {
    if (!focusSettings || wide()) return;
    focusSettings = false;
    ref.focus();
  }
  const inColumns = () => wide() && !!route().article;
  const railWidth = () => Math.max(188, Math.min(248, windowSize().width * 0.17));
  // Disclosure belongs to the signed-in library instance and survives route changes.
  const collapsed = signal(new Set<string>());
  function toggleFolder(id: string) {
    const next = new Set(collapsed());
    if (next.has(id)) next.delete(id); else next.add(id);
    collapsed.set(next);
  }
  const feedById = computed(() => new Map(feeds().map(feed => [feed.id, feed])));
  const sections = computed(() => {
    const byFolder = new Map<string, Feed[]>();
    for (const feed of feeds()) {
      const key = feed.folderId ?? "";
      const siblings = byFolder.get(key);
      if (siblings) siblings.push(feed);
      else byFolder.set(key, [feed]);
    }
    return [...folders(), { id: "", name: "未分类" }].map(folder => ({ ...folder, feeds: byFolder.get(folder.id) ?? [] }));
  });
  function scopeKey(r: Route) {
    if (r.query) return "query:" + r.query;
    if (r.group) return "group:" + r.group;
    if (r.feed) return "feed:" + r.feed;
    if (r.folder) return "folder:" + r.folder;
    return r.searchFilter || (r.starred ? "starred" : "all");
  }
  const links = computed(() => [
    { key: "all", icon: "library" as const, label: "全部文章", open: () => list("", false) },
    { key: "read_later", icon: "later" as const, label: "稍后读", open: () => go({ feed: "", article: "", subscriptions: false, searchFilter: "read_later" }) },
    { key: "starred", icon: "star" as const, label: "我的收藏", open: () => list("", true) },
    ...groups().map(g => ({ key: "group:" + g.id, icon: "group" as const, label: g.name,
      open: () => go({ group: g.id, feed: "", article: "", subscriptions: false }) })),
  ]);
  const currentScope = computed(() => scopeKey(route()));
  function listTitle() {
    const r = route();
    if (r.query) return "搜索：" + r.query;
    const link = links().find(item => item.key === currentScope());
    if (link) return link.label;
    if (r.group) return "智能分组";
    if (r.feed) return feeds().find(f => f.id === r.feed)?.title ?? "订阅";
    if (r.folder) return folders().find(f => f.id === r.folder)?.name ?? "文件夹";
    return "未读";
  }
  const directoryRefs = new Map<string, ViewRef>();
  const directoryOrder = computed(() => [...links().map(link => link.key), ...sections().flatMap(folder => [
    "disclose:" + folder.id, ...(folder.id ? ["folder:" + folder.id] : []),
    ...(collapsed().has(folder.id) ? [] : folder.feeds.map(feed => "feed:" + feed.id)),
  ])]);
  function directoryFocus(id: string) {
    return {
      onRef: (ref: ViewRef) => { directoryRefs.set(id, ref); },
      onStep: (delta: number) => {
        const order = directoryOrder();
        focusRow(directoryRefs.get(order[order.indexOf(id) + delta]));
      },
    };
  }
  let generation = 0;
  let loadedFeed: string | undefined;
  let page = 1;
  const help = signal(false), dragging = signal("");
  const dropZones = new Map<string, ViewRef>();
  let pendingDetailFocus = "";
  let detailFocus: ViewRef | undefined;
  const rowFocus = new Map<string, ViewRef>();
  let articleList: ListRef | undefined;
  let fullyVisible = new Set<string>();
  let pendingRowFocus = "";
  function showRow(id: string, focus: boolean) {
    pendingRowFocus = "";
    const ref = rowFocus.get(id);
    if (!fullyVisible.has(id)) {
      const index = articles().findIndex(row => row.id === id);
      if (index < 0) return;
      articleList?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
    }
    if (focus && ref) focusRow(ref);
    else if (focus) pendingRowFocus = id;
  }
  function registerRow(id: string, ref: ViewRef) {
    rowFocus.set(id, ref);
    if (pendingRowFocus === id) {
      pendingRowFocus = "";
      focusRow(ref);
    }
    return () => {
      if (rowFocus.get(id) !== ref) return;
      rowFocus.delete(id);
      if (rowMenu() === id) rowMenu.set("");
    };
  }
  function moveRowFocus(id: string, direction: number) {
    const rows = articles();
    const next = rows[rows.findIndex(row => row.id === id) + direction];
    if (next) showRow(next.id, true);
  }
  function column(index: number) {
    if (index === 1) {
      if (!wide()) go({...route(),article:"",subscriptions:true});
      directoryRefs.get("all")?.focus();
    } else if (index === 2) {
      if (!wide()) list();
      showRow(active()?.id ?? articles()[0]?.id ?? "", true);
    } else if (active()) detailFocus?.focus();
    else if (articles()[0]) { pendingDetailFocus = articles()[0].id; open(pendingDetailFocus); }
  }
  let savingStar = false;
  function feedGesture(id: string) {
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) + Math.abs(g.dx) > 10,
      onPanResponderGrant: () => dragging.set(id),
      onPanResponderTerminate: () => dragging.set(""),
      onPanResponderRelease: async (_, g) => {
        try {
          for (const [folder, ref] of dropZones) {
            const rect = await ref.measure();
            if (!rect || !alive) continue;
            const {x,y} = rect.pagePosition;
            if (g.moveX < x || g.moveY < y || g.moveX > x + rect.bounds.size.width || g.moveY > y + rect.bounds.size.height) continue;
            await api.moveFeeds([id], folder || null); if (alive) await refresh(); break;
          }
        } catch (cause) { failed(cause,"移动订阅失败"); }
        finally { dragging.set(""); }
      },
    }).panHandlers;
  }
  let writes = Promise.resolve();
  let alive = true;
  let flushReader: (() => void) | undefined;

  function failed(cause: unknown, message: string) {
    if (!alive) return;
    if (cause instanceof RequestError && cause.status === 401) props.onExpired();
    else error.set(message);
  }

  function progressPrefix(id: string) {
    return "collect:pending-progress:" + encodeURIComponent(id) + ":";
  }

  function saveProgress(id: string, value: number, replayedKeys: string[] = []) {
    // Each write owns its key. A slow response in another tab cannot delete this revision.
    const key = progressPrefix(id) + Date.now() + ":" + crypto.randomUUID();
    const superseded = Storage.keys().then(keys => keys.filter(record => record.startsWith(progressPrefix(id)) && record <= key)).catch(() => []);
    const stored = Storage.setItem(key, String(value)).catch(() => {});
    writes = writes.then(async () => {
      await stored;
      await api.progress(id, value);
      await Promise.all([...new Set([key, ...replayedKeys, ...await superseded])].map(record => Storage.removeItem(record)));
    }).catch(cause => failed(cause, "阅读进度保存失败"));
    return writes;
  }

  async function pendingProgress(id: string) {
    const keys = (await Storage.keys()).filter(key => key.startsWith(progressPrefix(id))).sort();
    const newest = keys.at(-1);
    if (!newest) return null;
    const value = await Storage.getItem(newest);
    if (value === null || !/^(?:100|[1-9]?[0-9])$/.test(value)) return null;
    return { value: Number(value), keys };
  }

  async function show(target: Route, refresh = false) {
    if (route().article && !target.article && !target.subscriptions) returnFocus = route().article;
    if (target.article !== route().article) {
      focusSettings = false;
      returning = undefined;
      restoredView = undefined;
      readView = undefined;
      readerTools.set(false);
      removedIndex.set(null);
    }
    menu.set(false);
    rowMenu.set("");
    originalLink.set("");
    originalRequest++;
    pendingRowFocus = "";
    const returningToUnread = !!route().article && !target.article && target.searchFilter === "unread";
    const ticket = ++generation;
    if (pendingDetailFocus !== target.article) pendingDetailFocus = "";
    route.set(target);
    if (active()?.id !== target.article) {
      flushReader?.();
      active.set(null);
    }
    const scope = JSON.stringify([target.feed, !!target.starred, target.query, target.group, target.folder, target.searchFilter]);
    const loadList = refresh || returningToUnread || loadedFeed !== scope;
    if (loadedFeed !== scope) { articles.set([]); total.set(0); loadedFeed = undefined; }
    loading.set(true);
    error.set("");
    try {
      if (loadList) {
        const result = await api.list(target, 1);
        if (ticket !== generation) return;
        articles.set(result.articles);
        total.set(result.total);
        loadedFeed = scope;
        page = 1;
      }
      if (target.article && (refresh || active()?.id !== target.article)) {
        await writes;
        const item = await api.detail(target.article);
        if (ticket !== generation) return;
        // The detail endpoint has confirmed this session can read this article.
        const pending = await pendingProgress(item.id).catch(() => null);
        if (ticket !== generation) return;
        if (pending) {
          item.readingProgress = pending.value;
          void saveProgress(item.id, pending.value, pending.keys);
        }
        if (returning?.reader) {
          const saved = returning.reader;
          if (saved.article === item.id && saved.owner === documentOwner(item)) restoredView = saved.view;
          else focusSettings = false;
          returning = undefined;
        }
        active.set(item);
        articles.update(rows=>rows.map(row=>row.id===item.id ? {...row,isRead:item.isRead} : row));
        if (target.searchFilter === "unread") {
          const result = await api.list(target, 1);
          if (ticket !== generation) return;
          articles.set(result.articles);
          total.set(result.total);
          page = 1;
        }
      }
    } catch (cause) {
      if (ticket === generation && target.article && cause instanceof RequestError && cause.status === 404) {
        go({ ...target, article: "" }, true);
      } else if (ticket === generation) failed(cause, "加载失败，请刷新重试");
    } finally {
      if (ticket === generation) {
        loading.set(false);
        if (wide() && target.article) {
          showRow(target.article, false);
        }
        if (returnFocus && !target.article && !target.subscriptions) {
          const id = articles().some(item => item.id === returnFocus) ? returnFocus : articles()[0]?.id;
          returnFocus = "";
          if (id) setTimeout(() => {
            if (alive && generation === ticket && !route().article) showRow(id, true);
          }, 0);
        }
      }
    }
  }

  function go(target: Route, replace = false) {
    const old = route();
    if (old.query === target.query && old.group === target.group && old.folder === target.folder && old.searchFilter === target.searchFilter && !!old.starred === !!target.starred && old.feed === target.feed && old.article === target.article && old.subscriptions === target.subscriptions) return;
    writeRoute(target, replace);
    void show(target);
  }

  function list(feed?: string, starred = false) {
    go(feed === undefined ? { ...route(), article: "", subscriptions: false } : { feed, starred, article: "", subscriptions: false });
  }
  function open(id: string) { pendingDetailFocus = id; go({ ...route(), article: id, subscriptions: false }); }

  async function more() {
    if (loading()) return;
    const ticket = generation;
    if (error() === "加载下一页失败，请重试") error.set("");
    loading.set(true);
    try {
      const result = await api.list(route(), page + 1);
      if (ticket === generation) { articles.update(rows => [...rows, ...result.articles]); total.set(result.total); page++; }
    } catch (cause) {
      if (ticket === generation) failed(cause, "加载下一页失败，请重试");
    } finally {
      if (ticket === generation) loading.set(false);
    }
  }

  async function flag(field: "isRead" | "isStarred" | "isReadLater", item: CompactArticle | null = active()) {
    if (!item || savingStar) return;
    savingStar = true;
    try {
      const saved = await api.flag(item, field);
      if (!alive) return;
      if (active()?.id === saved.id) active.set(saved);
      articles.update(rows => rows.map(row => row.id === saved.id ? compactArticle(saved) : row));
      if (route().starred || route().searchFilter) {
        const ticket = generation;
        const previousIndex = articles().findIndex(row => row.id === saved.id);
        const result = await api.list(route(), 1);
        if (ticket === generation) {
          const filter = route().starred ? "starred" : route().searchFilter;
          if (active()?.id === saved.id) {
            const removed = (filter === "starred" && !saved.isStarred) ||
              (filter === "read_later" && !saved.isReadLater);
            if (!removed) removedIndex.set(null);
            else if (previousIndex >= 0) removedIndex.set(previousIndex);
          }
          articles.set(result.articles);
          total.set(result.total);
          page = 1;
        }
      }
    } catch (cause) { failed(cause, "文章状态保存失败"); }
    finally { savingStar = false; }
  }
  async function extract() {
    const item = active();
    if (!item || loading()) return;
    const ticket = generation;
    loading.set(true); error.set("");
    try {
      const extracted = await api.extract(item.id);
      if (ticket === generation && active()?.id === item.id) active.set({ ...active()!, content: extracted.content });
    } catch (cause) { if (ticket === generation) failed(cause, "正文提取失败"); }
    finally { if (ticket === generation) loading.set(false); }
  }
  async function autoExtract() {
    const feed = feeds().find(f => f.id === active()?.feedId);
    if (!feed || feed.autoExtract) return;
    try {
      const saved = await api.updateFeed(feed.id, {autoExtract:true});
      if (alive) feeds.update(items=>items.map(item=>item.id===saved.id ? saved : item));
    } catch (cause) { failed(cause,"自动提取设置保存失败"); }
  }
  async function openOriginal(id: string) {
    const ticket = ++originalRequest;
    originalLink.set("");
    try {
      // The compact index has no URL. Unlike api.detail, this authenticated read
      // neither marks the article read nor extracts content unless requested.
      const article = active()?.id === id ? active()! : await data<{ url: string }>("native/articles/" + encodeURIComponent(id));
      if (!alive || ticket !== originalRequest) return;
      const url = new URL(article.url);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("无效的原文链接");
      const { opened } = await openUrl(url.href);
      if (!opened && alive && ticket === originalRequest) originalLink.set(url.href);
    } catch (cause) { if (ticket === originalRequest) failed(cause, "无法打开原文，请重试"); }
  }
  function original() { if (active()) void openOriginal(active()!.id); }
  async function settings(direct: boolean) {
    flushReader?.(); await writes;
    if (!alive) return;
    const item = active(), owner = item && documentOwner(item);
    props.onSettings({ direct, reader: item && owner ? { article: item.id, owner, view: readView?.() } : undefined });
  }
  async function edge(last: boolean) {
    const ticket = generation;
    while (last && articles().length < total() && !loading()) {
      const before = articles().length; await more();
      if (ticket !== generation || before === articles().length) return;
    }
    const item = articles().at(last ? -1 : 0);
    if (item) open(item.id);
  }

  async function refresh() {
    void show(route(), true);
    await Promise.all([
      api.feeds().then(sources => {
        if (!alive) return;
        feeds.set(sources);
        if (route().feed && !sources.some(feed => feed.id === route().feed)) go({ ...route(), feed: "" }, true);
      }).catch(cause => failed(cause, "订阅加载失败，请刷新")),
      api.folders().then(items => { if (alive) folders.set(items); })
        .catch(cause => failed(cause, "文件夹加载失败，请刷新")),
      api.smartGroups().then(items => {
        if (!alive) return;
        groups.set(items);
        if (route().group && !items.some(g => g.id === route().group)) go({ feed: "", article: "", subscriptions: false }, true);
      }).catch(cause => failed(cause, "智能分组加载失败，请刷新")),
    ]);
  }

  async function step(delta: number) {
    if (loading() || searching()) return;
    const ticket = generation;
    const id = route().article;
    let index = articles().findIndex(row => row.id === id);
    const removed = removedIndex();
    if (id && index < 0 && removed !== null) {
      const next = delta > 0 ? removed : removed - 1;
      while (next >= articles().length && next < total()) {
        const before = articles().length;
        await more();
        if (ticket !== generation || before === articles().length) return;
      }
      if (articles()[next]) open(articles()[next].id);
      return;
    }
    // A deep link can open an article beyond the currently loaded page.
    while (id && index < 0 && articles().length < total()) {
      const before = articles().length;
      await more();
      if (generation !== ticket || articles().length === before) return;
      index = articles().findIndex(row => row.id === id);
    }
    if (id && index < 0) return;
    const next = index < 0 ? 0 : index + delta;
    if (next === articles().length && next < total()) await more();
    if (generation === ticket && articles()[next]) open(articles()[next].id);
  }

  cleanup(UrlScheme.on("change", address => { void show(readRoute(address.url)); }));
  cleanup(keymap.bind("j", () => step(1)));
  cleanup(keymap.bind("k", () => step(-1)));
  cleanup(keymap.bind("s", () => { if (!searching()) void flag("isStarred"); }));
  for (const [key, action] of [
    ["m", () => flag("isRead")], ["l", () => flag("isReadLater")], ["o",original], ["e",extract],
    ["r",refresh], ["shift+6",()=>edge(false)], ["shift+4",()=>edge(true)],
    ["shift+/",()=>help.set(!help())],
    ["1",()=>column(1)], ["2",()=>column(2)], ["3",()=>column(3)],
  ] as const) cleanup(keymap.bind(key, () => { if (!searching()) void action(); }));
  function openSearch() {
    menu.set(false);
    readerTools.set(false);
    searching.set(true);
  }
  function closeSearch() {
    searching.set(false);
    if (wide() || !route().article) searchTrigger?.focus();
    else detailFocus?.focus();
  }
  cleanup(keymap.bind("/", openSearch));
  cleanup(keymap.bind("escape", () => {
    if (rowMenu()) rowMenu.set("");
    else if (searching()) closeSearch();
    else if (menu()) {
      menu.set(false);
      if (wide() || !route().article) menuTrigger?.focus();
      else detailFocus?.focus();
    } else if (readerTools()) {
      readerTools.set(false);
      toolsTrigger?.focus();
    } else if (help()) help.set(false);
    else list();
  }));
  cleanup(() => { alive = false; generation++; });
  void refresh();

  return <View style={{ flex: 1, minHeight: 0, backgroundColor: paper() }}>
    <If when={wide() || !route().article || menu()}>
      <View role="navigation" accessibilityLabel="资料库工具" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", minHeight: wide() ? 54 : 48, paddingHorizontal: wide() ? 22 : 6,
        borderBottomWidth: 1, borderBottomColor: divider(), gap: 2 }}>
        <If when={wide()}><Text style={{ flex: 1, color: foreground(), fontSize: 24, fontWeight: 750, letterSpacing: -1 }}>Collect</Text></If>
        <LibraryControl icon="search" label="搜索文章" expanded={searching()} onRef={ref => { searchTrigger = ref; }}
          onPress={() => searching() ? closeSearch() : openSearch()} />
        <If when={!wide() && !route().article}>
          <LibraryControl icon="folder" label={route().subscriptions ? "返回列表" : "选择订阅"} onPress={() => route().subscriptions ? list() : go({ ...route(), article: "", subscriptions: true })} />
        </If>
        <If when={!wide()}><Action toolbar label="设置" onRef={attachSettings} onPress={() => settings(true)} /></If>
        <LibraryControl icon="menu" name="更多选项" label={wide() ? "更多选项" : "更多"} expanded={menu()} onRef={ref => { menuTrigger = ref; }}
          onPress={() => { searching.set(false); readerTools.set(false); menu.set(!menu()); }} />
      </View>
    </If>
    <If when={menu()}><Toolbar accessibilityLabel="更多选项" style={{ flexWrap: "wrap", gap: 6, paddingHorizontal: 8 }}>
      <Action label="快捷键" onPress={()=>help.set(!help())} />
      <Action label="刷新" onPress={refresh} />
      <Action label="管理订阅" onPress={async () => { flushReader?.(); await writes; props.onManage(); }} />
      <Action label="个人设置" onPress={() => settings(false)} />
      <Action label="退出登录" onPress={async () => { flushReader?.(); await writes; props.onLogout(); }} />
    </Toolbar></If>
    <If when={help()}><Text style={{ color: foreground() }}>J / K 上下篇，^ / $ 第一篇或末篇，gg / G 正文顶部或底部，M 已读，S 收藏，L 稍后读，O 原文，E 提取，T 翻译，V 切换原文、译文和双语，R 刷新，/ 搜索，1 / 2 / 3 切换栏，Esc 返回，? 帮助。</Text></If>
    <If when={searching()}><SearchForm route={route()} feeds={feeds()} folders={folders()} onSearch={next => {
      searching.set(false); go(next);
    }} onCancel={closeSearch} /></If>
    <If when={!!error()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">{error()}</Text></If>
    <If when={!!originalLink()}><View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", paddingHorizontal: 12 }}>
      <Text accessibilityLiveRegion="polite" style={{ color: muted() }}>浏览器未能打开新标签页。</Text>
      <Link href={originalLink()} accessibilityLabel="前往原文" style={{ padding: 8 }}><Text style={{ color: foreground(), textDecorationLine: "underline" }}>前往原文</Text></Link>
      <Action toolbar label="关闭提示" onPress={() => originalLink.set("")} />
    </View></If>
    <ResizablePanelGroup style={{ flex: 1, minHeight: 0 }} handleStyle={{ backgroundColor: divider() }} handleAccessibilityLabel="调整栏宽">
      <ResizablePanel visible={wide() || route().subscriptions} size={wide() ? railWidth() : undefined} minSize={wide() ? 184 : 0} fixed={wide()}>
        <If when={wide() || route().subscriptions}><View role="navigation" accessibilityLabel="资料库" style={{ flex: 1, paddingHorizontal: 12, paddingTop: wide() ? 20 : 8, backgroundColor: sidebar() }}>
          <Scroll style={{ flex: 1 }}><View style={{ paddingBottom: 20 }}>
            <Each of={links()} key={link => link.key}>{link => <LibraryControl {...directoryFocus(link().key)}
              icon={link().icon} label={link().label} selected={currentScope() === link().key} onPress={() => link().open()} />}</Each>
            <Text style={{ color: muted(), marginTop: 24, marginBottom: 6, paddingHorizontal: 10, fontSize: 13, fontWeight: 600 }}>订阅</Text>
            <Each of={sections()} key={folder => folder.id}>{folder => <Collapsible open={!collapsed().has(folder().id)}
              content={<View><Each of={folder().feeds} key={feed => feed.id}>{feed => <View {...feedGesture(feed().id)}>
                <LibraryControl {...directoryFocus("feed:" + feed().id)} nested compact={wide()} selected={currentScope() === "feed:" + feed().id} label={feed().title}
                  onPress={() => { if (!dragging()) list(feed().id, false); }} />
              </View>}</Each></View>}>
              <View ref={ref => dropZones.set(folder().id, ref)} style={{ flexDirection: "row", alignItems: "center" }}>
                <LibraryControl {...directoryFocus("disclose:" + folder().id)} fill icon="folder" label={folder().name} name={folder().name + "文件夹"}
                  expanded={!collapsed().has(folder().id)} onPress={() => toggleFolder(folder().id)} />
                <If when={!!folder().id}><LibraryControl {...directoryFocus("folder:" + folder().id)} compact label="查看" name={"查看文件夹：" + folder().name}
                  selected={currentScope() === "folder:" + folder().id} onPress={() => go({feed:"",folder:folder().id,article:"",subscriptions:false})} /></If>
              </View>
            </Collapsible>}</Each>
          </View></Scroll>
        </View></If>
      </ResizablePanel>
      <ResizablePanel visible={wide() || (!route().article && !route().subscriptions)} minSize={inColumns() ? 212 : 0}
        size={inColumns() ? Math.min(368, windowSize().width * 0.25) : undefined} fixed={inColumns()}>
        <View style={{ flex: 1, minWidth: 0, paddingHorizontal: inColumns() || !wide() ? 8 : 32 }}>
          <View style={{ flex: 1, width: "100%", maxWidth: 1000, alignSelf: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 12, paddingHorizontal: 15, paddingTop: wide() ? 24 : 16,
            paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: divider() }}>
            <Text style={{ flex: 1, minWidth: 0, color: foreground(), fontSize: wide() && !inColumns() ? 30 : 22, fontWeight: 700 }}>{listTitle()}</Text>
            <If when={total() > 0}><Text style={{ fontSize: 13, color: muted() }}>{total()} 篇</Text></If>
          </View>
          <List each={articles()} ref={ref => { articleList = ref; }} keyExtractor={row => row.id}
            estimatedItemSize={inColumns() || !wide() ? 70 : 60} style={{ flex: 1 }}
            viewabilityConfig={{ itemVisibleThreshold: 1 }} onViewableItemsChange={({ viewableItems }) => {
              fullyVisible = new Set(viewableItems.map(item => item.key));
            }}
            empty={<If when={!loading() && !error()}><View style={{ padding: 16, gap: 8, alignItems: "flex-start" }}>
              <Text style={{ color: muted() }}>{route().searchFilter === "unread" ? "暂无未读文章" : "暂无文章"}</Text>
              <If when={route().searchFilter === "unread"}><Action label="显示全部" onPress={() => go({ ...route(), article: "", searchFilter: undefined })} /></If>
            </View></If>}
            footer={<If when={articles().length < total()}><Action toolbar label="加载更多" onPress={more} /></If>}>
            {row => <ArticleRow layout={wide() && !inColumns() ? "index" : "compact"} selected={route().article === row().id}
              source={feedById().get(row().feedId)?.title} onRef={(ref, id) => registerRow(id, ref)} article={row()}
              menu={{ open: rowMenu() === row().id, showTrigger: !wide(), setOpen: open => {
                if (open) rowMenu.set(row().id);
                else if (rowMenu() === row().id) rowMenu.set("");
              }, later: () => flag("isReadLater", row()), original: () => openOriginal(row().id) }}
              onStep={direction => moveRowFocus(row().id, direction)} onFlag={field => flag(field, row())} onOpen={() => open(row().id)} />}
          </List>
          </View>
        </View>
      </ResizablePanel>
      <ResizablePanel visible={!!route().article} minSize={wide() ? 320 : 0}>
        <View style={{ flex: 1, minWidth: 0, paddingHorizontal: wide() ? 24 : 12, paddingVertical: wide() ? 20 : 8 }}>
          <View style={{ flex: 1, width: "100%", maxWidth: 780, alignSelf: "center" }}>
          <Each of={active() ? [active()!] : []} key={item => item.id + ":" + (item.content ?? "")}>{item =>
            <Reader renderDocument={renderBody=><ArticleDocument browserTranslate={translateInBrowser} restoredView={restoredView}
              registerView={read => { readView = read; restoredView = undefined; }} hideTools={!readerTools()} article={item()} renderBody={renderBody}/>} navigation={{
              next: (removedIndex() ?? (articles().findIndex(a => a.id === item().id) + 1)) < total() ? () => { void step(1); } : undefined,
              settings: wide() ? undefined : () => settings(true), onSettingsRef: attachSettings,
              toolsVisible: readerTools(),
              onToolsRef: ref => { toolsTrigger = ref; },
              toggleTools: () => { searching.set(false); menu.set(false); readerTools.set(!readerTools()); },
            }} onRef={ref=>{detailFocus=ref; if (pendingDetailFocus === item().id) { pendingDetailFocus=""; ref.focus(); }}} feed={feeds().find(f=>f.id===item().feedId)} onAutoExtract={autoExtract} article={item()} onStar={()=>flag("isStarred")} onRead={()=>flag("isRead")} onLater={()=>flag("isReadLater")} onOriginal={original} onExtract={extract} onBack={() => list()} onProgress={saveProgress} registerFlush={flush => { flushReader = flush; }} />
          }</Each>
          <If when={!active()}>
            <Text style={{ color: foreground() }}>{loading() ? "正在加载…" : "无法打开文章"}</Text>
            <If when={!!route().article && !loading()}><Action label="重试" onPress={() => { void show(route(), true); }} /></If>
            <If when={!!route().article}><Action label="返回列表" onPress={() => list()} /></If>
          </If>
          </View>
        </View>
      </ResizablePanel>
    </ResizablePanelGroup>
  </View>;
}
