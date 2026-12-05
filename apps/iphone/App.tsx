import { cleanup, host, mount, Scroll, signal, Text, View } from "nsh";
import { TextView } from "nsh/base";
import { Action } from "../client/Action";
import { ArticleRow } from "../client/ArticleRow";
import { Reader } from "../client/Reader";
import { foreground } from "../client/appearance";
import type { Article, Feed } from "../client/api";

type Field = "isRead" | "isStarred" | "isReadLater" | "readingProgress";
type Catalog = {
  articles: Article[];
  feeds: Feed[];
  status: string;
  articleLink?: string;
};
function App() {
  const catalog = signal<Catalog>({ articles: [], feeds: [], status: "" });
  const selected = signal<Article | null>(null);
  const error = signal("");
  const scope = signal("all");
  const limit = signal(40);
  const documentVersion = signal(0);
  let opening = 0;
  let receivedCatalog = false;
  function apply(snapshot: Catalog) {
    catalog.set(snapshot);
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
    await run(async () => {
      const item = await host.call<Article>("openArticle", { id, refreshOnly });
      if (generation === opening && (!refreshOnly || selected()?.id === id))
        selected.set(item);
    });
  }
  function close() {
    opening++;
    selected.set(null);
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
    method: "articleTools" | "openOriginal" | "enableExtraction",
    id: string,
  ) {
    void run(async () => {
      await host.call(method, { id });
    });
  }
  function rows() {
    return catalog().articles.filter(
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
    <View style={{ flex: 1, padding: 12, gap: 8 }}>
      <Text style={{ fontSize: 24, fontWeight: "bold", color: foreground() }}>
        Collect
      </Text>
      <If when={!!error()}>
        <Text style={{ color: foreground() }}>{error()}</Text>
      </If>
      <If when={!selected()}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          <Each
            of={[
              ["all", "全部"],
              ["unread", "未读"],
              ["starred", "我的收藏"],
              ["later", "稍后读"],
            ]}
          >
            {(s) => (
              <Action
                label={s()[1]}
                onPress={() => {
                  scope.set(s()[0]);
                  limit.set(40);
                }}
              />
            )}
          </Each>
          <Action
            label="同步"
            onPress={() =>
              run(async () => {
                await host.call("refresh");
              })
            }
          />
          <Action
            label="订阅与设置"
            onPress={() =>
              run(async () => {
                await host.call("showLibrary");
              })
            }
          />
        </View>
        <Text style={{ color: foreground() }}>{catalog().status}</Text>
        <Scroll style={{ flex: 1 }}>
          <View style={{ gap: 5 }}>
            <Each of={rows().slice(0, limit())} key={(a) => a.id}>
              {(a) => (
                <ArticleRow
                  article={a()}
                  onRef={() => {}}
                  onOpen={() => open(a().id)}
                  onFlag={(field) => toggle(a(), field)}
                />
              )}
            </Each>
            <If when={rows().length > limit()}>
              <Action
                label="加载更多"
                onPress={() => limit.set(limit() + 40)}
              />
            </If>
            <If when={!rows().length}>
              <Text style={{ color: foreground() }}>暂无文章</Text>
            </If>
          </View>
        </Scroll>
      </If>
      <Each
        of={selected() ? [selected()!] : []}
        key={(a) => a.id + ":" + documentVersion()}
      >
        {(a) => (
          <Reader
            article={a()}
            immediateProgress
            renderDocument={(render) =>
              render(
                <TextView
                  html={a().content || ""}
                  selectable
                  styles={{ root: { color: foreground() } }}
                />,
              )
            }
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
                if (selected()?.id === id) await open(id);
              });
            }}
          />
        )}
      </Each>
      <If when={!!selected()}>
        <Action
          label="更多阅读操作"
          onPress={() => nativeAction("articleTools", selected()!.id)}
        />
      </If>
    </View>
  );
}
mount(App);
