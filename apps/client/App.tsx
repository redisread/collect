import { Input, TextView } from "nsh/base";
import { mount, Scroll, signal, Text, View } from "nsh";
import { api, RequestError, type Article, type Feed } from "./api";

const field = { height: 48, paddingHorizontal: 12, backgroundColor: "#ffffff", borderRadius: 8 };
function Action(props: { label: string; onPress: () => void }) {
  return <View role="button" accessibilityLabel={props.label} onPress={props.onPress}
    style={{ padding: 12, borderRadius: 8, backgroundColor: "#e7ede6" }}>
    <Text style={{ color: "#244634" }}>{props.label}</Text>
  </View>;
}

function App() {
  const screen = signal<"session" | "login" | "library" | "reader">("session");
  const email = signal("");
  const password = signal("");
  const feeds = signal<Feed[]>([]);
  const articles = signal<Article[]>([]);
  const selectedFeed = signal("");
  const article = signal<Article | null>(null);
  const total = signal(0);
  const busy = signal(false);
  const error = signal("");
  let page = 1;

  function clearSession() {
    feeds.set([]);
    articles.set([]);
    article.set(null);
    selectedFeed.set("");
    password.set("");
    screen.set("login");
  }

  async function run(action: () => Promise<void>, failure: string) {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await action();
    } catch (cause) {
      if (cause instanceof RequestError && cause.status === 401 && screen() !== "login") {
        clearSession();
        error.set("登录已过期，请重新登录");
      } else {
        error.set(failure);
      }
    } finally {
      busy.set(false);
    }
  }

  async function load(feedId: string, nextPage = 1) {
    const result = await api.list(feedId, nextPage);
    selectedFeed.set(feedId);
    articles.set(nextPage === 1 ? result.articles : [...articles(), ...result.articles]);
    total.set(result.total);
    page = nextPage;
  }

  async function library() {
    screen.set("library");
    feeds.set(await api.feeds());
    await load(selectedFeed());
  }

  function restore() {
    void run(async () => {
      if ((await api.session())?.user) await library();
      else clearSession();
    }, "无法加载账户或订阅，请重试");
  }

  function login() {
    if (!email().trim() || !password()) {
      error.set("请输入邮箱和密码");
      return;
    }
    void run(async () => {
      await api.login(email().trim(), password());
      password.set("");
      await library();
    }, "登录或加载订阅失败，请检查账户和网络");
  }

  function toggleStar() {
    const current = article();
    if (!current) return;
    void run(async () => {
      const saved = await api.star(current);
      article.set(saved);
      articles.update(rows => rows.map(row => row.id === saved.id ? saved : row));
    }, "收藏状态保存失败，请重试");
  }

  restore();
  return <View style={{ flex: 1, padding: 20, gap: 12, backgroundColor: "#f7f8f4" }}>
    <Text style={{ fontSize: 26, fontWeight: "bold", color: "#244634" }}>Collect</Text>
    <If when={busy()}><Text accessibilityLiveRegion="polite">正在加载…</Text></If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite">{error()}</Text></If>
    <If when={screen() === "session" && !busy()}><Action label="重新连接" onPress={restore} /></If>
    <If when={screen() === "login"}>
      <Text>邮箱</Text>
      <Input accessibilityLabel="邮箱" value={email()} onChange={({ value }) => email.set(value)}
        autoComplete="email" autoCapitalize="none" keyboardType="email-address" style={field} />
      <Text>密码</Text>
      <Input accessibilityLabel="密码" masked value={password()} onChange={({ value }) => password.set(value)}
        autoComplete="current-password" onSubmit={login} style={field} />
      <Action label="登录" onPress={login} />
    </If>
    <If when={screen() === "library"}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Action label="刷新" onPress={() => run(library, "刷新失败，请重试")} />
        <Action label="退出登录" onPress={() => run(async () => { await api.logout(); clearSession(); }, "退出失败，请重试")} />
      </View>
      <Scroll horizontal style={{ height: 52, flexShrink: 0 }}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Action label="全部文章" onPress={() => run(() => load(""), "加载失败，请重试")} />
          <Each of={feeds()}>{feed => <Action label={feed().title} onPress={() => run(() => load(feed().id), "订阅加载失败，请重试")} />}</Each>
        </View>
      </Scroll>
      <Text style={{ fontWeight: "bold" }}>{feeds().find(f => f.id === selectedFeed())?.title ?? "全部文章"}</Text>
      <Scroll style={{ flex: 1 }}>
        <View style={{ gap: 8 }}>
          <If when={!busy() && !error() && !articles().length}><Text>暂无文章</Text></If>
          <Each of={articles()}>{row => <Action label={(row().isStarred ? "★ " : "") + row().title}
            onPress={() => run(async () => { article.set(await api.detail(row().id)); screen.set("reader"); }, "无法打开文章，请重试")} />}</Each>
          <If when={articles().length < total()}><Action label="加载更多" onPress={() => run(() => load(selectedFeed(), page + 1), "加载失败，请重试")} /></If>
        </View>
      </Scroll>
    </If>
    <If when={screen() === "reader"}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Action label="返回列表" onPress={() => { if (!busy()) { error.set(""); screen.set("library"); } }} />
        <Action label={article()?.isStarred ? "取消收藏" : "收藏"} onPress={toggleStar} />
      </View>
      <Scroll style={{ flex: 1 }}>
        <View style={{ gap: 16 }}>
          <Text style={{ fontSize: 24, fontWeight: "bold" }}>{article()?.title}</Text>
          <If when={!!article()?.content} else={<Text style={{ fontSize: 17 }}>{article()?.contentText || article()?.summary || "暂无正文"}</Text>}>
            <TextView html={article()?.content ?? ""} />
          </If>
        </View>
      </Scroll>
    </If>
  </View>;
}

mount(App);
