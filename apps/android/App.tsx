import { cleanup, computed, host, mount, signal, Scroll, Text, View, type ScrollRef } from "nsh";
import { BackHandler } from "nsh/mobile";
import { Input, TextView } from "nsh/base";
import { ArticleRow } from "../client/ArticleRow";
import { Subscriptions } from "../client/Subscriptions";
import type { ManageTab } from "../client/navigation";
import { subscriptions } from "./subscriptions";
import { Action } from "../client/Action";
import { foreground, inputColors } from "../client/appearance";
import type { Article, Feed, Folder, SmartGroup } from "../client/api";

type Row = Article & { starVersion: number; readVersion: number; offline?: boolean; pending?: boolean; progressPending?: boolean; removed?: boolean; conflict?: boolean };
type Page = { articles: Row[]; next: string | null; offline?: boolean; pending: boolean; progressPending?: boolean };
type SearchPage = { articles: Row[]; total: number; page: number; pageSize: number; query: string };
type Collection<T> = { success: boolean; data: T[]; offline?: boolean };

async function call<T>(name: string, args = {}): Promise<T> {
  return JSON.parse(await host.call<string>(name, args));
}

function App() {
  const managing = signal(false);
  const tab = signal<ManageTab>("feeds");
  const signedIn = signal(false);
  const busy = signal(false);
  const message = signal("");
  const email = signal("");
  const password = signal("");
  const rows = signal<Row[]>([]);
  const searchRows = signal<Row[]>([]);
  const searchOpen = signal(false);
  const searchQuery = signal("");
  const searchError = signal("");
  const searchSubmitted = signal(false);
  const searchReloading = signal(false);
  const searchNeedsReload = signal(false);
  const searchPageNumber = signal(1);
  const searchTotal = signal(0);
  let searchGeneration = 0;
  const current = signal<Row | null>(null);
  const next = signal<string | null>(null);
  const feeds = signal<Feed[]>([]);
  const folders = signal<Folder[]>([]);
  const smartGroups = signal<SmartGroup[]>([]);
  const selectedFeedId = signal("");
  const selectedFolderId = signal<string | null>(null);
  const selectedGroupId = signal("");
  const groupPage = signal(0);
  const groupTotal = signal(0);
  const groupError = signal("");
  const groupRetryPage = signal<number | null>(null);
  const groupDirectoryError = signal("");
  const directoryOpen = signal(false);
  const collapsedFolders = signal(new Set<string>());
  const directorySections = computed(() => [...folders(), {id: "", name: "未分类"}].map(folder => ({
    ...folder,
    collapsed: collapsedFolders().has(folder.id),
    feeds: feeds().filter(feed => (feed.folderId ?? "") === folder.id),
  })));

  const pending = signal(false);
  const progressPending = signal(false);
  const offlinePage = signal(false);
  let replaying = false;
  const retry = setInterval(() => {
    if ((pending() || progressPending()) && signedIn() && !busy() && !replaying) {
      replaying = true;
      void sync().catch(async error => {
        if (!(await call<{signedIn: boolean}>("session")).signedIn) reset();
        message.set(error instanceof Error ? error.message : "同步失败，请重试");
      }).finally(() => { replaying = false; });
    }
  }, 5000);
  cleanup(() => clearInterval(retry));

  cleanup(BackHandler.on("press", () => {
    if (managing()) { closeManagement(); return true; }
    if (current()) { if (!busy()) current.set(null); return true; }
    if (searchOpen()) { if (!busy()) closeSearch(); return true; }
    return false;
  }));

  function closeManagement() {
    managing.set(false);
    void run(refreshList);
  }

  function clearDirectory() {
    feeds.set([]);
    folders.set([]);
    smartGroups.set([]);
    selectedFeedId.set("");
    selectedFolderId.set(null);
    selectedGroupId.set("");
    groupPage.set(0);
    groupTotal.set(0);
    groupError.set("");
    groupRetryPage.set(null);
    groupDirectoryError.set("");
    directoryOpen.set(false);
    collapsedFolders.set(new Set());
  }

  function reset() {
    managing.set(false);
    signedIn.set(false);
    current.set(null);
    closeSearch();
    pending.set(false);
    progressPending.set(false);
    offlinePage.set(false);
    rows.set([]);
    next.set(null);
    clearDirectory();
    email.set("");
    password.set("");
  }

  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    message.set("");
    try { await action(); }
    catch (error) {
      if (!(await call<{signedIn: boolean}>("session").catch(() => ({signedIn: false}))).signedIn) reset();
      message.set(error instanceof Error ? error.message : "操作失败，请重试");
    } finally { busy.set(false); }
  }

  async function load(after = "", feedId = selectedFeedId(), folderId = selectedFolderId()) {
    const scope = folderId !== null ? {folderId} : feedId ? {feedId} : {};
    const page = await call<Page>("articles", {after, ...scope});
    rows.set(after ? [...rows(), ...page.articles] : page.articles);
    next.set(page.next);
    offlinePage.set(!!page.offline);
    pending.set(page.pending);
    progressPending.set(!!page.progressPending);
    if ((page.pending || page.progressPending) && !page.offline) await sync();
  }

  async function refreshSmartGroups(): Promise<boolean> {
    let items: SmartGroup[];
    try {
      const result = await call<Collection<SmartGroup>>("smartGroups");
      items = result.data;
      groupDirectoryError.set("");
    } catch (error) {
      groupDirectoryError.set(error instanceof Error ? error.message : "智能分组加载失败，请重试");
      throw error;
    }
    smartGroups.set(items);
    const selected = selectedGroupId();
    if (!selected || items.some(group => group.id === selected)) return false;
    selectedGroupId.set("");
    groupPage.set(0);
    groupTotal.set(0);
    groupError.set("");
    groupRetryPage.set(null);
    rows.set([]);
    next.set(null);
    offlinePage.set(false);
    message.set("此智能分组已删除，已返回全部文章");
    return true;
  }

  async function loadSmartGroup(groupId = selectedGroupId(), pageNumber = 1) {
    if (!groupId) return;
    groupError.set("");
    try {
      const result = await call<{articles: Row[]; total: number; page: number; pageSize: number}>(
        "smartGroupArticles", {groupId, page: pageNumber},
      );
      if (selectedGroupId() !== groupId) return;
      rows.set(pageNumber === 1 ? result.articles : [...new Map([...rows(), ...result.articles].map(row => [row.id, row])).values()]);
      groupPage.set(pageNumber);
      groupRetryPage.set(null);
      groupTotal.set(result.total);
      next.set(null);
      offlinePage.set(false);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "智能分组加载失败，请重试";
      groupError.set(detail);
      groupRetryPage.set(pageNumber);
      message.set(detail);
      throw error;
    }
  }

  function selectSmartGroup(groupId: string) {
    void run(async () => {
      closeSearch();
      selectedFeedId.set("");
      selectedFolderId.set(null);
      selectedGroupId.set(groupId);
      rows.set([]);
      next.set(null);
      groupPage.set(0);
      groupTotal.set(0);
      groupError.set("");
      groupRetryPage.set(null);
      offlinePage.set(false);
      message.set("");
      directoryOpen.set(false);
      await loadSmartGroup(groupId, 1);
    });
  }

  async function loadMoreSmartGroup() {
    if (busy() || groupError() || !selectedGroupId() || rows().length >= groupTotal()) return;
    await run(() => loadSmartGroup(selectedGroupId(), groupPage() + 1));
  }

  function rangeLabel() {
    const folderId = selectedFolderId();
    if (folderId !== null) return folderId === "" ? "未分类" : folders().find(folder => folder.id === folderId)?.name ?? "所选文件夹";
    if (selectedFeedId()) return feeds().find(feed => feed.id === selectedFeedId())?.title ?? "所选订阅";
    return "全部订阅";
  }

  function closeSearch() {
    searchGeneration++;
    searchOpen.set(false);
    searchQuery.set("");
    searchRows.set([]);
    searchPageNumber.set(1);
    searchTotal.set(0);
    searchError.set("");
    searchSubmitted.set(false);
    searchReloading.set(false);
    searchNeedsReload.set(false);
    message.set("");
  }

  function searchScope() {
    const folderId = selectedFolderId();
    return folderId !== null ? {folderId} : selectedFeedId() ? {feedId: selectedFeedId()} : {};
  }

  async function reloadSearchResults() {
    if (searchReloading() || !searchOpen() || !searchSubmitted() || !searchQuery().trim()) return;
    const query = searchQuery().trim();
    const scope = searchScope();
    const ticket = ++searchGeneration;
    const pagesToRestore = searchPageNumber();
    const articles: Row[] = [];
    let total = 0;
    let lastPage = 0;
    searchReloading.set(true);
    searchNeedsReload.set(true);
    searchError.set("");
    try {
      for (let page = 1; page <= pagesToRestore; page++) {
        const result = await call<SearchPage>("search", {query, page, ...scope});
        if (ticket !== searchGeneration || !searchOpen()) return;
        articles.push(...result.articles);
        total = result.total;
        lastPage = page;
        if (articles.length >= total || result.articles.length === 0) break;
      }
      searchRows.set(articles);
      searchPageNumber.set(lastPage);
      searchTotal.set(total);
      searchNeedsReload.set(false);
    } catch (error) {
      if (ticket !== searchGeneration || !searchOpen()) return;
      if (!(await call<{signedIn: boolean}>("session").catch(() => ({signedIn: false}))).signedIn) { reset(); return; }
      searchError.set(error instanceof Error ? error.message : "联网搜索失败，请重试");
    } finally {
      if (ticket === searchGeneration) searchReloading.set(false);
    }
  }

  async function submitSearch(pageNumber = 1) {
    if (!searchQuery().trim()) { searchError.set("请输入关键词"); return; }
    if (busy() || searchReloading()) return;
    if (pageNumber > 1 && searchNeedsReload()) { await reloadSearchResults(); return; }
    const query = searchQuery().trim();
    const ticket = ++searchGeneration;
    busy.set(true);
    message.set("");
    searchError.set("");
    searchSubmitted.set(true);
    try {
      const result = await call<SearchPage>("search", {query, page: pageNumber, ...searchScope()});
      if (ticket !== searchGeneration || !searchOpen()) return;
      searchRows.set(pageNumber === 1 ? result.articles : [...searchRows(), ...result.articles]);
      searchPageNumber.set(pageNumber);
      searchTotal.set(result.total);
      if (pageNumber === 1) searchNeedsReload.set(false);
      directoryOpen.set(false);
    } catch (error) {
      if (ticket !== searchGeneration || !searchOpen()) return;
      if (!(await call<{signedIn: boolean}>("session").catch(() => ({signedIn: false}))).signedIn) { reset(); return; }
      const detail = error instanceof Error ? error.message : "联网搜索失败，请重试";
      searchError.set(detail);
    } finally { busy.set(false); }
  }

  function openSearch() {
    if (busy()) return;
    searchGeneration++;
    searchOpen.set(true);
    searchQuery.set("");
    searchRows.set([]);
    searchPageNumber.set(1);
    searchTotal.set(0);
    searchError.set("");
    searchSubmitted.set(false);
    searchReloading.set(false);
    searchNeedsReload.set(false);
  }

  function changeSearchRange() { closeSearch(); }

  async function loadDirectory(open = true): Promise<boolean> {
    const [feedList, folderList] = await Promise.all([
      call<Collection<Feed>>("subscription", {operation: "feeds"}),
      call<Collection<Folder>>("subscription", {operation: "folders"}),
    ]);
    const selectedFolder = selectedFolderId();
    const folderMissing = selectedFolder !== null && selectedFolder !== ""
      && !folderList.data.some(folder => folder.id === selectedFolder);
    // An incomplete offline catalog cannot confirm deletion. Keep the last
    // confirmed directory visible so its title matches the retained scope.
    if (folderMissing && (feedList.offline || folderList.offline)) {
      if (open) directoryOpen.set(true);
      message.set("文件夹信息未确认，已保留当前筛选");
      return false;
    }
    feeds.set(feedList.data.filter(feed => !feed.unsubscribedAt));
    folders.set(folderList.data);
    if (open) directoryOpen.set(true);
    if (!folderMissing) return false;
    selectedFolderId.set(null);
    selectedFeedId.set("");
    rows.set([]);
    next.set(null);
    offlinePage.set(false);
    closeSearch();
    return true;
  }

  async function refreshList() {
    let removedGroup = false;
    try { removedGroup = await refreshSmartGroups(); } catch {}
    if (selectedGroupId()) {
      await loadSmartGroup(selectedGroupId(), 1);
      return;
    }
    if (removedGroup) { await load(); return; }
    // The article cache remains useful when this account has never opened the
    // subscription directory. Keep the last known directory and still attempt
    // the selected article scope if refreshing its metadata is unavailable.
    let removedFolder = false;
    try { removedFolder = await loadDirectory(false); } catch {}
    await load();
    if (removedFolder) message.set("此文件夹已不存在，已返回全部文章");
  }

  function toggleDirectory() {
    if (directoryOpen()) { directoryOpen.set(false); return; }
    void run(async () => {
      let removedGroup = false;
      try { removedGroup = await refreshSmartGroups(); } catch {}
      const removedFolder = await loadDirectory();
      if (removedGroup || removedFolder) {
        await load();
        if (removedFolder) message.set("此文件夹已不存在，已返回全部文章");
      }
    });
  }

  function selectFeed(feedId: string) {
    void run(async () => {
      changeSearchRange();
      selectedFeedId.set(feedId);
      selectedFolderId.set(null);
      selectedGroupId.set("");
      groupPage.set(0); groupTotal.set(0); groupError.set("");
      rows.set([]);
      next.set(null);
      offlinePage.set(false);
      message.set("");
      directoryOpen.set(false);
      await load("", feedId);
    });
  }

  function selectFolder(folderId: string) {
    void run(async () => {
      changeSearchRange();
      selectedFeedId.set("");
      selectedGroupId.set("");
      groupPage.set(0); groupTotal.set(0); groupError.set("");
      selectedFolderId.set(folderId);
      rows.set([]);
      next.set(null);
      offlinePage.set(false);
      message.set("");
      directoryOpen.set(false);
      await load("", "", folderId);
    });
  }

  function showAllArticles() {
    changeSearchRange();
    const hadSelection = !!selectedGroupId() || !!selectedFeedId() || selectedFolderId() !== null;
    selectedGroupId.set("");
    groupPage.set(0); groupTotal.set(0); groupError.set("");
    if (hadSelection) selectFeed("");
  }

  function toggleFolder(id: string) {
    const next = new Set(collapsedFolders());
    if (next.has(id)) next.delete(id); else next.add(id);
    collapsedFolders.set(next);
  }

  async function change(row: Row, field: "isRead" | "isStarred") {
    const updated = await call<Row>("change", {
      id: row.id, field, value: !row[field], version: field === "isRead" ? (row.readVersion ?? 0) : (row.starVersion ?? 0),
    });
    updateRow(updated);
    if (updated.pending) pending.set(true);
  }

  function updateRow(updated: Partial<Row> & {id: string}) {
    if (updated.removed) {
      rows.set(rows().filter(item => item.id !== updated.id));
      searchRows.set(searchRows().filter(item => item.id !== updated.id));
      if (current()?.id === updated.id) current.set(null);
      if (searchOpen()) void reloadSearchResults();
      message.set("文章已删除，已从列表移除");
      return;
    }
    if (updated.conflict) message.set("文章已在其他设备修改，保留服务端收藏状态");
    rows.set(rows().map(item => item.id === updated.id ? {...item, ...updated} : item));
    searchRows.set(searchRows().map(item => item.id === updated.id ? {...item, ...updated} : item));
    if (current()?.id === updated.id) current.set({...current()!, ...updated});
  }

  async function sync() {
    const result = await call<{rows: Row[]; pending: boolean; progressPending?: boolean; progress?: Row[]; syncConfirmed?: boolean}>("sync");
    if (result.syncConfirmed) {
      offlinePage.set(false);
      message.set("");
    }
    result.rows.forEach(updateRow);
    pending.set(result.pending);
    result.progress?.forEach(updateRow);
    progressPending.set(!!result.progressPending);
  }

  void run(async () => {
    signedIn.set((await call<{signedIn: boolean}>("session")).signedIn);
    if (signedIn()) {
      try { await refreshSmartGroups(); } catch {}
      await load();
    }
  });

  return <View style={{flex: 1, padding: 16, gap: 12}}>
    <If when={!!message()}><Text accessibilityLiveRegion="polite" style={{color: foreground()}}>{message()}</Text></If>
    <If when={signedIn() && !managing() && (current() ? current()?.offline : offlinePage())}><Text style={{color: foreground()}}>正在阅读离线缓存</Text></If>
    <If when={pending() && !managing()}><Text style={{color: foreground()}}>收藏已保存在本机，等待同步</Text></If>
    <If when={busy()}><Text style={{color: foreground()}}>加载中…</Text></If>
    <If when={!signedIn()}>
      <Text style={{fontSize: 28, fontWeight: "bold", color: foreground()}}>登录 Collect</Text>
      <Input accessibilityLabel="邮箱" placeholder="邮箱" value={email()} autoCapitalize="none"
        keyboardType="email-address" onChange={({value}) => email.set(value)} style={{...inputColors(), minHeight: 48}}/>
      <Input accessibilityLabel="密码" placeholder="密码" masked value={password()}
        onChange={({value}) => password.set(value)} style={{...inputColors(), minHeight: 48}}/>
      <Action primary label="登录" onPress={() => void run(async () => {
        await call("login", {email: email().trim(), password: password()});
        password.set(""); signedIn.set(true); await load();
      })}/>
    </If>
    <If when={signedIn() && managing()}>
      <Subscriptions operations={{...subscriptions, unsubscribe: async ids => {
        await subscriptions.unsubscribe(ids);
        pending.set(false);
      }}} tab={tab()} onTab={value => tab.set(value)}
        onBack={closeManagement} onExpired={reset}/>
    </If>
    <If when={signedIn() && !current() && !managing()}>
      <Text style={{fontSize: 28, fontWeight: "bold", color: foreground()}}>文章</Text>
      <View style={{flexDirection: "row", flexWrap: "wrap", gap: 8}}>
        <Action label="管理订阅" onPress={() => { if (!busy()) { tab.set("feeds"); managing.set(true); } }}/>
        <Action label="订阅与智能分组" expanded={directoryOpen()} onPress={toggleDirectory}/>
        <Action label="搜索文章" expanded={searchOpen()} onPress={openSearch}/>
        <Action label="刷新" onPress={() => void run(refreshList)}/>
        <Action label="退出登录" onPress={() => void run(async () => { try { await call("logout"); } finally { reset(); } })}/>
      </View>
      <If when={searchOpen()}>
        <Text style={{color: foreground()}}>搜索范围：{rangeLabel()}</Text>
        <Input accessibilityLabel="搜索关键词" placeholder="搜索标题、正文或摘要" value={searchQuery()}
          onChange={({value}) => {
            searchGeneration++;
            searchQuery.set(value); searchRows.set([]); searchPageNumber.set(1); searchTotal.set(0);
            searchError.set(""); searchSubmitted.set(false); searchReloading.set(false); searchNeedsReload.set(false);
          }} onSubmit={() => void submitSearch(1)}
          style={{...inputColors(), minHeight: 48}}/>
        <View style={{flexDirection: "row", gap: 8}}>
          <Action primary label="搜索" onPress={() => void submitSearch(1)}/>
          <Action label="退出搜索" onPress={closeSearch}/>
        </View>
        <If when={!!searchError()}><Text accessibilityLiveRegion="polite" style={{color: foreground()}}>{searchError()}</Text></If>
        <If when={searchSubmitted() && !searchError()}><Text style={{color: foreground()}}>搜索结果：{searchTotal()} 篇</Text></If>
        <If when={searchSubmitted() && searchRows().length === 0 && searchTotal() === 0 && !searchError()}><Text style={{color: foreground()}}>没有匹配的文章</Text></If>
      </If>
      <If when={directoryOpen()}>
        <Scroll style={{maxHeight: 240}}>
          <If when={!!groupDirectoryError()}><Text style={{color: foreground()}}>{groupDirectoryError()}</Text></If>
          <Action label="刷新智能分组" onPress={() => void run(async () => {
            const removed = await refreshSmartGroups();
            if (removed) await load();
          })}/>
          <Action primary={!selectedGroupId() && !selectedFeedId() && selectedFolderId() === null} label="全部文章" onPress={showAllArticles}/>
          <If when={smartGroups().length > 0}><Text style={{color: foreground(), fontWeight: "bold", paddingVertical: 6}}>智能分组</Text></If>
          <Each of={smartGroups()} key={group => group.id}>{group =>
            <Action primary={selectedGroupId() === group().id} label={group().name} onPress={() => selectSmartGroup(group().id)}/>
          }</Each>
          <Each of={directorySections()} key={folder => (folder.id || "uncategorized") + (folder.collapsed ? ":collapsed" : ":expanded")}>{folder => {
            const folderId = folder().id;
            const collapsed = folder().collapsed;
            return <View style={{gap: 4, paddingVertical: 4}}>
              <View style={{flexDirection: "row", gap: 4, alignItems: "center"}}>
                <View style={{flex: 1}}><Action label={(collapsed ? "展开 " : "折叠 ") + (folder().name || "未分类")}
                  expanded={!collapsed} onPress={() => toggleFolder(folderId)}/></View>
                <Action primary={selectedFolderId() === folderId} label="查看"
                  onPress={() => selectFolder(folderId)}/>
              </View>
              <If when={!collapsed}>
                <Each of={folder().feeds} key={feed => feed.id}>{feed =>
                  <Action primary={selectedFeedId() === feed().id} label={feed().title}
                    onPress={() => selectFeed(feed().id)}/>
                }</Each>
              </If>
            </View>;
          }}</Each>
        </Scroll>
      </If>
      <Text style={{color: foreground()}}>{selectedGroupId() ? smartGroups().find(group => group.id === selectedGroupId())?.name ?? "智能分组" : selectedFolderId() === "" ? "未分类" : selectedFolderId() !== null ? folders().find(folder => folder.id === selectedFolderId())?.name ?? "文件夹信息不可用" : selectedFeedId() ? feeds().find(feed => feed.id === selectedFeedId())?.title ?? "订阅文章" : "全部文章"}</Text>
      <If when={!!selectedGroupId()}><Text style={{color: foreground()}}>{groupTotal()} 篇</Text></If>
      <If when={!!groupError()}>
        <Action label="重试加载智能分组" onPress={() => void run(() => loadSmartGroup(selectedGroupId(), groupRetryPage() ?? Math.max(1, groupPage() + 1)))}/>
        <Action label="刷新智能分组" onPress={() => void run(async () => {
          const removed = await refreshSmartGroups();
          if (removed) await load();
          else if (selectedGroupId()) await loadSmartGroup(selectedGroupId(), 1);
        })}/>
      </If>
      <Scroll style={{flex: 1}}>
        <Each of={searchOpen() ? searchRows() : rows()} key={a => a.id}>{a =>
          <ArticleRow article={a()} onRef={() => {}} onOpen={() => void run(async () => current.set(await call<Row>("article", {id: a().id})))}
            onFlag={field => void run(() => change(a(), field))}/>
        }</Each>
        <If when={!searchOpen() && rows().length === 0 && offlinePage()}><Text style={{color: foreground()}}>此订阅没有可用的离线文章</Text></If>
        <If when={!searchOpen() && rows().length === 0 && !offlinePage() && !groupError()}><Text style={{color: foreground()}}>暂无文章</Text></If>
        <If when={!searchOpen() && selectedGroupId() && rows().length < groupTotal() && !groupError()}><Action label="加载更多" onPress={loadMoreSmartGroup}/></If>
        <If when={!searchOpen() && !selectedGroupId() && !!next()}><Action label="加载更多" onPress={() => void run(() => load(next()!, selectedFeedId(), selectedFolderId()))}/></If>
        <If when={searchOpen() && searchReloading()}><Text accessibilityLiveRegion="polite" style={{color: foreground()}}>正在恢复搜索结果…</Text></If>
        <If when={searchOpen() && searchNeedsReload() && !searchReloading()}>
          <Action label="重试恢复搜索结果" onPress={() => void reloadSearchResults()}/>
        </If>
        <If when={searchOpen() && !searchNeedsReload() && !searchReloading() && searchRows().length > 0 && searchRows().length < searchTotal()}>
          <Action label="加载更多搜索结果" onPress={() => void submitSearch(searchPageNumber() + 1)}/>
        </If>
      </Scroll>
    </If>
    <If when={!!current()}>
      <View style={{flexDirection: "row", gap: 8}}>
        <Action label="返回列表" onPress={() => { if (!busy()) current.set(null); }}/>
        <Action label={current()?.isStarred ? "取消收藏" : "收藏"} onPress={() => void run(() => change(current()!, "isStarred"))}/>
      </View>
      <Reader article={current()!} onProgress={row => updateRow(row)} />
    </If>
  </View>;

  function Reader(props: {article: Row; onProgress: (row: Row) => void}) {
    const article = props.article;
    const percent = signal(article.readingProgress ?? 0);
    let scroller: ScrollRef | undefined;
    let viewport = 0;
    let content = 0;
    let restoredRange = -1;
    let expectedOffset: number | undefined;
    let writing = false;
    let queued: number | undefined;
    async function persist(value: number) {
      queued = value;
      progressPending.set(true);
      if (writing) return;
      writing = true;
      try {
        while (queued !== undefined) {
          const nextValue = queued;
          queued = undefined;
          const row = await call<Row>("progress", {id: article.id, value: nextValue});
          percent.set(row.readingProgress ?? nextValue);
          props.onProgress(row);
          progressPending.set(!!row.progressPending);
        }
      } catch (error) {
        message.set(error instanceof Error ? error.message : "阅读进度保存失败");
      } finally { writing = false; }
    }
    function restore() {
      if (!scroller || !viewport || !content) return;
      const range = Math.max(0, content - viewport);
      if (restoredRange === range) return;
      restoredRange = range;
      expectedOffset = range * percent() / 100;
      scroller.scrollTo({y: expectedOffset, animated: false});
    }
    return <Scroll style={{flex: 1}} ref={ref => { scroller = ref; restoredRange = -1; restore(); }}
      onLayout={({bounds}) => {viewport = bounds.size.height; restore();}}
      onScrollDragStart={() => {expectedOffset = undefined;}}
      onScroll={event => {
        const range = event.contentSize.height - event.size.height;
        if (range <= 0 || Math.abs(range - restoredRange) > 2) return;
        if (expectedOffset !== undefined) {
          if (Math.abs(event.offset.y - expectedOffset) > 2 && percent() !== 0) return;
          expectedOffset = undefined;
        }
        const value = Math.max(0, Math.min(100, Math.round(event.offset.y * 100 / range)));
        if (value === percent()) return;
        percent.set(value);
        void persist(value);
      }}>
      <View style={{gap: 16}} onLayout={({bounds}) => {content = bounds.size.height; restore();}}>
        <Text style={{fontSize: 26, fontWeight: "bold", color: foreground()}}>{article.title}</Text>
        <Text style={{color: foreground()}}>{percent()}%</Text>
        <TextView selectable onLinkPress={({url}) => void run(async () => { await host.call("openLink", {url}); })}
          styles={{root: {color: foreground()}}} document={TextView.parseHtml(article.content || "")}/>
      </View>
    </Scroll>;
  }
}
mount(App);
