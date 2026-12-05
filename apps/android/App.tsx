import { cleanup, host, mount, signal, Scroll, Text, View } from "nsh";
import { BackHandler } from "nsh/mobile";
import { Input, TextView } from "nsh/base";
import { ArticleRow } from "../client/ArticleRow";
import { Action } from "../client/Action";
import { foreground, inputColors } from "../client/appearance";
import type { Article } from "../client/api";

type Row = Article & { starVersion: number; readVersion: number };
type Page = { articles: Row[]; next: string | null };

async function call<T>(name: string, args = {}): Promise<T> {
  return JSON.parse(await host.call<string>(name, args));
}

function App() {
  const signedIn = signal(false);
  const busy = signal(false);
  const message = signal("");
  const email = signal("");
  const password = signal("");
  const rows = signal<Row[]>([]);
  const current = signal<Row | null>(null);
  const next = signal<string | null>(null);

  cleanup(BackHandler.on("press", () => {
    if (!current()) return false;
    if (!busy()) current.set(null);
    return true;
  }));

  function reset() {
    signedIn.set(false);
    current.set(null);
    rows.set([]);
    next.set(null);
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
  }

  async function change(row: Row, field: "isRead" | "isStarred") {
    const updated = await call<Row>("change", {
      id: row.id, field, value: !row[field], version: field === "isRead" ? row.readVersion : row.starVersion,
    });
    rows.set(rows().map(item => item.id === row.id ? updated : item));
    if (current()?.id === row.id) current.set({...current()!, ...updated});
  }

  void run(async () => {
    signedIn.set((await call<{signedIn: boolean}>("session")).signedIn);
    if (signedIn()) await load();
  });

  return <View style={{flex: 1, padding: 16, gap: 12}}>
    <If when={!!message()}><Text accessibilityLiveRegion="polite" style={{color: foreground()}}>{message()}</Text></If>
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
    <If when={signedIn() && !current()}>
      <Text style={{fontSize: 28, fontWeight: "bold", color: foreground()}}>文章</Text>
      <View style={{flexDirection: "row", gap: 8}}>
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
      <Scroll style={{flex: 1}}><Text style={{fontSize: 26, fontWeight: "bold", color: foreground()}}>{current()?.title}</Text>
        <TextView selectable onLinkPress={({url}) => void run(async () => { await host.call("openLink", {url}); })} styles={{root: {color: foreground()}}} document={TextView.parseHtml(current()?.content || "")}/></Scroll>
    </If>
  </View>;
}
mount(App);
