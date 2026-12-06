import {
  cleanup,
  computed,
  host,
  mount,
  List,
  setAccessibilityFocus,
  signal,
  Storage,
  Text,
  View,
  type ListRef,
  type ViewRef,
} from "nsh";
import { Input, Toolbar } from "nsh/base";
import { SectionTabs } from "../client/Choice";
import { SignIn } from "./SignIn";
import { Settings } from "./Settings";
import { ArticleDocument } from "../client/ArticleDocument";
import { Subscriptions } from "../client/Subscriptions";
import type { ManageTab } from "../client/navigation";
import type { Output } from "../client/translation";
import { documentServices, subscriptions } from "./services";
type ReaderArticle = Article & { translation?: Output };

import { Action } from "../client/Action";
import { ArticleRow } from "../client/ArticleRow";
import { Reader } from "../client/Reader";
import {
  divider,
  foreground,
  inputColors,
  muted,
  paper,
} from "../client/appearance";
import type { Article, Feed } from "../client/api";

type Field = "isRead" | "isStarred" | "isReadLater" | "readingProgress";
type Catalog = {
  articles: Article[];
  feeds: (Feed & { unreadCount?: number | null })[];
  folders: { id: string; name: string }[];
  status: string;
  articleLink?: string;
};
function Library() {
  const settingsOpen = signal(false);
  const catalog = signal<Catalog>({
    articles: [],
    feeds: [],
    folders: [],
    status: "",
  });
  const feedsById = computed(() => new Map(catalog().feeds.map((feed) => [feed.id, feed])));
  const directory = {
    ...subscriptions,
    feeds: async () => (await subscriptions.feeds()).map((feed) => ({
      ...feed,
      // A read receipt can arrive while this folder is expanded.
      get unreadCount() {
        const current = feedsById().get(feed.id);
        return current ? current.unreadCount : feed.unreadCount;
      },
    })),
  };
  const selected = signal<ReaderArticle | null>(null);
  const error = signal("");
  const scope = signal("all");
  const managing = signal(false);
  const tab = signal<ManageTab>("feeds");
  const searching = signal(false);
  const query = signal("");
  const matches = signal<Set<string> | null>(null);
  let searchGeneration = 0;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => {
    clearTimeout(searchTimer);
    searchGeneration++;
  });
  function search(text: string) {
    if (text !== query()) retained.set(null);
    query.set(text);
    clearTimeout(searchTimer);
    const ticket = ++searchGeneration;
    if (!text.trim()) {
      matches.set(null);
      return;
    }
    searchTimer = setTimeout(
      () =>
        void run(async () => {
          const ids = await host.call<string[]>("searchLibrary", {
            query: text.trim(),
          });
          if (ticket === searchGeneration) matches.set(new Set(ids));
        }),
      150,
    );
  }
  const toolsVisible = signal(false);
  const browse = signal<{ type: "feed" | "folder"; id: string | null } | null>(
    null,
  );
  const scopeKey = () =>
    browse() ? JSON.stringify([browse()!.type, browse()!.id]) : scope();
  const preferences = signal<Record<string, boolean>>({});
  const hideRead = () =>
    scope() !== "unread" && preferences()[scopeKey()] === true;
  const retained = signal<string | null>(null);
  const storageKey = (key: string) => "collect.iphone.hideRead.v1." + key;
  async function readPreference() {
    const key = scopeKey();
    if (Object.hasOwn(preferences(), key) || scope() === "unread") return;
    try {
      const value = await Storage.getItem(storageKey(key));
      if (!Object.hasOwn(preferences(), key))
        preferences.set({ ...preferences(), [key]: value === "true" });
    } catch {
      /* Device storage may be unavailable; filtering still works in memory. */
    }
  }
  void readPreference();
  function setHideRead(value: boolean) {
    const key = scopeKey();
    retained.set(null);
    preferences.set({ ...preferences(), [key]: value });
    void run(async () => {
      await Storage.setItem(storageKey(key), String(value));
    });
  }
  let list: ListRef | undefined;
  let settingsButton: ViewRef | undefined;
  const rowRefs = new Map<string, ViewRef>();
  const pageSize = 40;
  const limit = signal(pageSize);
  const rowMenu = signal<string | null>(null);
  const bookmark = signal<{
    id?: string;
    index: number;
    offset: number;
    focus?: string;
    rowsAfterAnchor: number;
  } | null>(null);
  let restoring = false;
  let focusAfterLayout: string | undefined;
  function focus(ref?: ViewRef) {
    if (ref) {
      ref.focus();
      setAccessibilityFocus(ref);
    }
  }
  function registerRow(id: string, ref: ViewRef) {
    rowRefs.set(id, ref);
    if (focusAfterLayout === id) {
      focusAfterLayout = undefined;
      focus(ref);
    }
    return () => {
      if (rowRefs.get(id) === ref) rowRefs.delete(id);
    };
  }
  async function measureBookmark(focusId?: string) {
    focusAfterLayout = undefined;
    const items = rows();
    const position = await list?.measureScrollPosition().catch(() => null);
    const index = position?.index ?? 0;
    return {
      id: items[index]?.id,
      index,
      offset: position?.offset ?? 0,
      focus: focusId,
      rowsAfterAnchor: Math.max(0, Math.min(limit(), items.length) - index - 1),
    };
  }
  function restore() {
    const position = returnPosition();
    if (!restoring || !position || !list) return;
    restoring = false;
    limit.set(renderLimit());
    bookmark.set(null);
    if (position.index >= 0)
      list.scrollToIndex({
        index: position.index,
        viewOffset: -position.offset,
        animated: false,
      });
    if (!position.focus) focus(settingsButton);
    else if (rowRefs.has(position.focus)) focus(rowRefs.get(position.focus));
    else focusAfterLayout = position.focus;
  }
  let navigation: string[] = [];
  const documentVersion = signal(0);
  let opening = 0;
  let receivedCatalog = false;
  function apply(snapshot: Catalog) {
    catalog.set(snapshot);
    if (query()) search(query());
    const current = selected();
    if (current) {
      const row = snapshot.articles.find((a) => a.id === current.id);
      selected.set(
        row ? { ...current, ...row, content: current.content } : null,
      );
    }
  }
  async function run(action: () => Promise<void>) {
    error.set("");
    try {
      await action();
    } catch (e) {
      error.set(e instanceof Error ? e.message : "操作失败");
    }
  }
  async function open(id: string, refreshOnly = false) {
    const generation = refreshOnly ? opening : ++opening;
    if (!refreshOnly) {
      if (!selected()) {
        navigation = rows().map((row) => row.id);
        if (!managing() && !settingsOpen()) {
          const position = await measureBookmark(id);
          if (generation !== opening) return;
          bookmark.set(position);
        }
      }
      managing.set(false);
      settingsOpen.set(false);
      toolsVisible.set(false);
    }
    await run(async () => {
      const item = await host.call<ReaderArticle>("openArticle", {
        id,
        refreshOnly,
      });
      if (generation === opening && (!refreshOnly || selected()?.id === id)) {
        if (!refreshOnly) retained.set(id);
        selected.set(item);
      }
    });
  }
  function close() {
    opening++;
    restoring = !!bookmark();
    selected.set(null);
    toolsVisible.set(false);
  }
  function change(id: string, field: Field, value: number) {
    return run(async () => {
      await host.call("changeArticle", { id, field, value });
    });
  }
  function toggle(row: Article, field: "isRead" | "isStarred" | "isReadLater") {
    return change(row.id, field, row[field] ? 0 : 1);
  }
  function nativeAction(
    method: "shareArticle" | "openOriginal" | "enableExtraction",
    id: string,
  ) {
    void run(async () => {
      await host.call(method, { id });
    });
  }
  function libraryTitle() {
    const filter = browse();
    if (!filter) return "Collect";
    if (filter.type === "feed")
      return (
        catalog().feeds.find((feed) => feed.id === filter.id)?.title ??
        "订阅文章"
      );
    return filter.id === null
      ? "未分类"
      : (catalog().folders.find((folder) => folder.id === filter.id)?.name ??
          "文件夹");
  }
  const scopedRows = computed(() => {
    const filter = browse();
    const feedIds =
      filter?.type === "folder"
        ? new Set(
            catalog()
              .feeds.filter((feed) => (feed.folderId ?? null) === filter.id)
              .map((feed) => feed.id),
          )
        : null;
    const articles = catalog().articles.filter(
      (a) =>
        (!filter ||
          (feedIds ? feedIds.has(a.feedId) : a.feedId === filter.id)) &&
        (!matches() || matches()!.has(a.id)),
    );
    return articles.filter(
      (a) =>
        scope() === "all" ||
        (scope() === "unread" && !a.isRead) ||
        (scope() === "starred" && a.isStarred) ||
        (scope() === "later" && a.isReadLater),
    );
  });
  const rows = computed(() =>
    hideRead()
      ? scopedRows().filter((row) => !row.isRead || row.id === retained())
      : scopedRows(),
  );
  const returnPosition = computed(() => {
    const saved = bookmark();
    if (!saved) return null;
    const items = rows();
    const anchor = items.findIndex((item) => item.id === saved.id);
    const index = anchor < 0 ? Math.min(saved.index, items.length - 1) : anchor;
    const focusIndex = saved.focus
      ? items.findIndex((item) => item.id === saved.focus)
      : -1;
    // Keep the previously rendered rows below the anchor so scrolling can restore its offset.
    const end = Math.min(
      items.length,
      Math.max(index + saved.rowsAfterAnchor + 1, focusIndex + 1),
    );
    return {
      index,
      offset: saved.offset,
      focus: saved.focus && items[focusIndex < 0 ? index : focusIndex]?.id,
      end,
    };
  });
  const renderLimit = () =>
    Math.max(limit(), Math.ceil((returnPosition()?.end ?? 0) / pageSize) * pageSize);
  const filteredEmpty = () =>
    hideRead() && scopedRows().length > 0 && rows().length === 0;
  cleanup(
    host.on<Catalog>("catalog", (snapshot) => {
      receivedCatalog = true;
      apply(snapshot);
    }),
  );
  cleanup(
    host.on("refreshImages", () => {
      const id = selected()?.id;
      if (id) void open(id, true);
    }),
  );
  cleanup(
    host.on("resumeDocument", () => {
      const id = selected()?.id;
      if (id)
        void open(id, true).then(() => {
          if (selected()?.id === id) documentVersion.set(documentVersion() + 1);
        });
    }),
  );
  cleanup(
    host.on<string>("article", (id) => {
      void open(id);
    }),
  );
  void run(async () => {
    const snapshot = await host.call<Catalog>("library");
    if (!receivedCatalog) apply(snapshot);
    if (snapshot.articleLink && !opening) void open(snapshot.articleLink);
  });
  return (
    <View
      style={{
        flex: 1,
        paddingHorizontal: 16,
        paddingVertical: 8,
        gap: 6,
        backgroundColor: paper(),
      }}
    >
      <If when={settingsOpen()}>
        <Settings
          onBack={() => {
            restoring = !!bookmark();
            settingsOpen.set(false);
          }}
        />
      </If>
      <If when={!!error()}>
        <Text style={{ color: foreground() }}>{error()}</Text>
      </If>
      <If when={managing()}>
        <Subscriptions
          tab={tab()}
          onTab={(value) => tab.set(value)}
          operations={directory}
          onExpired={() => error.set("请重新登录")}
          onBack={() => managing.set(false)}
          onBrowse={(type, id) => {
            search("");
            searching.set(false);
            retained.set(null);
            browse.set({ type, id });
            scope.set("all");
            void readPreference();
            limit.set(pageSize);
            managing.set(false);
          }}
          onMarkRead={(type, id) =>
            host.call("subscription", {
              operation: type === "feed" ? "readFeed" : "readFolder",
              id,
            })
          }
        />
      </If>
      <If when={!selected() && !managing() && !settingsOpen()}>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 4,
          }}
        >
          <Text
            role="header"
            style={{
              flex: 1,
              color: foreground(),
              fontSize: 28,
              fontWeight: 600,
            }}
          >
            {libraryTitle()}
          </Text>
          <Action
            toolbar
            label="管理订阅"
            onPress={() => {
              tab.set("feeds");
              managing.set(true);
            }}
          />
          <Action
            toolbar
            label="设置"
            onRef={(ref) => {
              settingsButton = ref;
            }}
            onPress={() =>
              void run(async () => {
                const generation = ++opening;
                const position = await measureBookmark();
                if (generation === opening) {
                  bookmark.set(position);
                  settingsOpen.set(true);
                }
              })
            }
          />
        </View>
        <SectionTabs
          label="文章范围"
          value={browse() ? "" : scope()}
          items={[
            { value: "all", title: "全部" },
            { value: "unread", title: "未读" },
            { value: "starred", title: "我的收藏" },
            { value: "later", title: "稍后读" },
          ]}
          onChange={(value) => {
            search("");
            searching.set(false);
            retained.set(null);
            browse.set(null);
            scope.set(value);
            void readPreference();
            limit.set(pageSize);
          }}
        />
        <Toolbar
          accessibilityLabel="文章工具"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: 2,
            borderBottomWidth: 1,
            borderColor: divider(),
          }}
        >
          <Action
            toolbar
            label={searching() ? "收起搜索" : "搜索文章"}
            onPress={() => {
              searching.set(!searching());
              if (!searching()) search("");
            }}
          />
          <If when={scope() !== "unread"}>
            <Action
              toolbar
              label={hideRead() ? "显示已读" : "隐藏已读"}
              onPress={() => setHideRead(!hideRead())}
            />
          </If>
          <Action
            toolbar
            label="同步"
            onPress={() =>
              run(async () => {
                await host.call("refresh");
              })
            }
          />
        </Toolbar>
        <If when={searching()}>
          <Input
            accessibilityLabel="搜索标题、摘要或缓存正文"
            placeholder="搜索标题、摘要或缓存正文"
            value={query()}
            onChange={({ value }) => search(value)}
            style={{ height: 44, padding: 8, ...inputColors() }}
          />
        </If>
        <If when={!!catalog().status}>
          <Text style={{ color: muted(), fontSize: 13 }}>
            {catalog().status}
          </Text>
        </If>
        <List
          testID="iphone-article-list"
          ref={(ref) => {
            list = ref;
          }}
          onLayout={restore}
          each={rows().slice(0, renderLimit())}
          keyExtractor={(article) => article.id}
          estimatedItemSize={68}
          style={{ flex: 1 }}
          empty={
            <View>
              <Text style={{ color: muted(), paddingVertical: 16 }}>
                {filteredEmpty() ? "暂无未读文章" : "暂无文章"}
              </Text>
              <If when={filteredEmpty()}>
                <Action label="显示全部" onPress={() => setHideRead(false)} />
              </If>
            </View>
          }
          footer={
            <If when={rows().length > renderLimit()}>
              <Action
                toolbar
                label="加载更多"
                onPress={() => limit.set(renderLimit() + pageSize)}
              />
            </If>
          }
        >
          {(article) => (
            <ArticleRow
              article={article()}
              layout="compact"
              source={feedsById().get(article().feedId)?.title}
              onRef={(ref, id) => registerRow(id, ref)}
              menu={{
                open: rowMenu() === article().id,
                showTrigger: true,
                setOpen: (open) => {
                  if (open) rowMenu.set(article().id);
                  else if (rowMenu() === article().id) rowMenu.set(null);
                },
                later: () => toggle(article(), "isReadLater"),
                original: () => nativeAction("openOriginal", article().id),
              }}
              onOpen={() => open(article().id)}
              onFlag={(field) => toggle(article(), field)}
            />
          )}
        </List>
      </If>
      <If when={!!selected()}>
        <Toolbar
          accessibilityLabel="阅读工具"
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}
        >
          <Action
            toolbar
            label={toolsVisible() ? "收起阅读操作" : "更多阅读操作"}
            onPress={() => toolsVisible.set(!toolsVisible())}
          />
          <If when={toolsVisible()}>
            <Action
              label="分享"
              onPress={() => nativeAction("shareArticle", selected()!.id)}
            />
          </If>
          <If
            when={
              navigation.indexOf(selected()!.id) >= 0 &&
              navigation.indexOf(selected()!.id) < navigation.length - 1
            }
          >
            <Action
              label="下一篇"
              onPress={() =>
                open(navigation[navigation.indexOf(selected()!.id) + 1])
              }
            />
          </If>
        </Toolbar>
      </If>
      <Each
        of={selected() ? [{ ...selected()!, revision: documentVersion() }] : []}
        key={(a) => a.id + ":" + a.revision}
      >
        {(a) => (
          <Reader
            article={a()}
            compactToolbar
            immediateProgress
            renderDocument={(renderBody) => (
              <ArticleDocument
                article={a()}
                services={documentServices(a().id)}
                showTools={toolsVisible()}
                initialTranslation={a().translation}
                renderBody={renderBody}
              />
            )}
            feed={feedsById().get(a().feedId)}
            onAutoExtract={() => nativeAction("enableExtraction", a().id)}
            onRef={() => {}}
            registerFlush={() => {}}
            onProgress={(id, value) => change(id, "readingProgress", value)}
            onBack={close}
            onStar={() => toggle(a(), "isStarred")}
            onRead={() => toggle(a(), "isRead")}
            onLater={() => toggle(a(), "isReadLater")}
            onOriginal={() => nativeAction("openOriginal", a().id)}
            onExtract={() => {
              const id = a().id;
              void run(async () => {
                await host.call("extractArticle", { id });
                if (selected()?.id === id) {
                  await open(id, true);
                  if (selected()?.id === id)
                    documentVersion.set(documentVersion() + 1);
                }
              });
            }}
          />
        )}
      </Each>
    </View>
  );
}
function App() {
  const session = signal<boolean | null>(null);
  const error = signal("");
  void host
    .call<boolean>("sessionState")
    .then((value) => session.set(value))
    .catch(() => error.set("无法读取账号状态"));
  return (
    <View style={{ flex: 1, backgroundColor: paper() }}>
      <If when={!!error()}>
        <Text style={{ color: foreground() }}>{error()}</Text>
      </If>
      <If when={session() === false}>
        <SignIn />
      </If>
      <If when={session() === true}>
        <Library />
      </If>
    </View>
  );
}
mount(App);
