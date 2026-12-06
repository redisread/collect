import { cleanup, host, mount, List, signal, Text, View } from "nsh";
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
  feeds: Feed[];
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
  const selected = signal<ReaderArticle | null>(null);
  const error = signal("");
  const scope = signal("all");
  const managing = signal(false);
  const tab = signal<ManageTab>("feeds");
  const searching = signal(false);
  const query = signal("");
  const matches = signal<Set<string> | null>(null);
  const hideRead = signal(false);
  let searchGeneration = 0;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => {
    clearTimeout(searchTimer);
    searchGeneration++;
  });
  function search(text: string) {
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
  let navigation: string[] = [];
  const limit = signal(40);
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
    if (!refreshOnly) {
      if (!selected()) navigation = rows().map((row) => row.id);
      managing.set(false);
      settingsOpen.set(false);
      toolsVisible.set(false);
    }
    const generation = refreshOnly ? opening : ++opening;
    await run(async () => {
      const item = await host.call<ReaderArticle>("openArticle", {
        id,
        refreshOnly,
      });
      if (generation === opening && (!refreshOnly || selected()?.id === id))
        selected.set(item);
    });
  }
  function close() {
    opening++;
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
  function rows() {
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
        (!hideRead() || !a.isRead) &&
        (!matches() || matches()!.has(a.id)),
    );
    return articles.filter(
      (a) =>
        scope() === "all" ||
        (scope() === "unread" && !a.isRead) ||
        (scope() === "starred" && a.isStarred) ||
        (scope() === "later" && a.isReadLater),
    );
  }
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
        <Settings onBack={() => settingsOpen.set(false)} />
      </If>
      <If when={!!error()}>
        <Text style={{ color: foreground() }}>{error()}</Text>
      </If>
      <If when={managing()}>
        <Subscriptions
          tab={tab()}
          onTab={(value) => tab.set(value)}
          operations={subscriptions}
          onExpired={() => error.set("请重新登录")}
          onBack={() => managing.set(false)}
          onBrowse={(type, id) => {
            search("");
            searching.set(false);
            hideRead.set(false);
            browse.set({ type, id });
            scope.set("all");
            limit.set(40);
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
          <Action toolbar label="设置" onPress={() => settingsOpen.set(true)} />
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
            hideRead.set(false);
            browse.set(null);
            scope.set(value);
            limit.set(40);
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
          <Action
            toolbar
            label={hideRead() ? "显示已读" : "隐藏已读"}
            onPress={() => hideRead.set(!hideRead())}
          />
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
          each={rows().slice(0, limit())}
          keyExtractor={(article) => article.id}
          estimatedItemSize={68}
          style={{ flex: 1 }}
          empty={
            <Text style={{ color: muted(), paddingVertical: 16 }}>
              暂无文章
            </Text>
          }
          footer={
            <If when={rows().length > limit()}>
              <Action
                toolbar
                label="加载更多"
                onPress={() => limit.set(limit() + 40)}
              />
            </If>
          }
        >
          {(article) => (
            <ArticleRow
              article={article()}
              layout="compact"
              source={
                catalog().feeds.find((feed) => feed.id === article().feedId)
                  ?.title
              }
              onRef={() => {}}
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
            feed={catalog().feeds.find((f) => f.id === a().feedId)}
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
