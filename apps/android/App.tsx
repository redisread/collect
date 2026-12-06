import { cleanup, host, mount, signal, Scroll, Text, View, type ScrollRef } from "nsh";
import { BackHandler } from "nsh/mobile";
import { Input, TextView } from "nsh/base";
import { ArticleRow } from "../client/ArticleRow";
import { Subscriptions } from "../client/Subscriptions";
import type { ManageTab } from "../client/navigation";
import { subscriptions } from "./subscriptions";
import { Action } from "../client/Action";
import { foreground, inputColors } from "../client/appearance";
import type { Article } from "../client/api";

type Row = Article & { starVersion: number; readVersion: number; offline?: boolean; pending?: boolean; progressPending?: boolean; removed?: boolean; conflict?: boolean };
type Page = { articles: Row[]; next: string | null; offline?: boolean; pending: boolean; progressPending?: boolean };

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
  const current = signal<Row | null>(null);
  const next = signal<string | null>(null);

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
    if (!current()) return false;
    if (!busy()) current.set(null);
    return true;
  }));

  function closeManagement() {
    managing.set(false);
    void run(() => load());
  }

  function reset() {
    managing.set(false);
    signedIn.set(false);
    current.set(null);
    pending.set(false);
    progressPending.set(false);
    offlinePage.set(false);
    rows.set([]);
    next.set(null);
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

  async function load(after = "") {
    const page = await call<Page>("articles", {after});
    rows.set(after ? [...rows(), ...page.articles] : page.articles);
    next.set(page.next);
    offlinePage.set(!!page.offline);
    pending.set(page.pending);
    progressPending.set(!!page.progressPending);
    if ((page.pending || page.progressPending) && !page.offline) await sync();
  }

  async function change(row: Row, field: "isRead" | "isStarred") {
    const updated = await call<Row>("change", {
      id: row.id, field, value: !row[field], version: field === "isRead" ? row.readVersion : row.starVersion,
    });
    updateRow(updated);
    if (updated.pending) pending.set(true);
  }

  function updateRow(updated: Partial<Row> & {id: string}) {
    if (updated.removed) {
      rows.set(rows().filter(item => item.id !== updated.id));
      if (current()?.id === updated.id) current.set(null);
      message.set("文章已删除，已从列表移除");
      return;
    }
    if (updated.conflict) message.set("文章已在其他设备修改，保留服务端收藏状态");
    rows.set(rows().map(item => item.id === updated.id ? {...item, ...updated} : item));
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
    if (signedIn()) await load();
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
      <View style={{flexDirection: "row", gap: 8}}>
        <Action label="管理订阅" onPress={() => { if (!busy()) { tab.set("feeds"); managing.set(true); } }}/>
        <Action label="刷新" onPress={() => void run(() => load())}/>
        <Action label="退出登录" onPress={() => void run(async () => { try { await call("logout"); } finally { reset(); } })}/>
      </View>
      <Scroll style={{flex: 1}}>
        <Each of={rows()} key={a => a.id}>{a =>
          <ArticleRow article={a()} onRef={() => {}} onOpen={() => void run(async () => current.set(await call<Row>("article", {id: a().id})))}
            onFlag={field => void run(() => change(a(), field))}/>
        }</Each>
        <If when={!!next()}><Action label="加载更多" onPress={() => void run(() => load(next()!))}/></If>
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
