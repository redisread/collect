import { foreground, inputColors } from "./appearance";
import { colorScheme } from "nsh";
import { Input } from "nsh/base";
import { Scroll, signal, Text, View } from "nsh";
import { Action } from "./Action";
import { api, RequestError, type Feed, type Folder } from "./api";
import type { ManageTab } from "./navigation";
import { SmartGroups } from "./SmartGroups";
import { Opml } from "./Opml";

function Field(props: { label: string; value: string; onChange: (value: string) => void }) {
  return <Input accessibilityLabel={props.label} placeholder={props.label} value={props.value}
    onChange={({ value }) => props.onChange(value)} style={{ height: 44, padding: 8, ...inputColors() }} />;
}

export function Subscriptions(props: { tab: ManageTab; onTab: (tab: ManageTab) => void; onBack: () => void; onExpired: () => void }) {
  const feeds = signal<Feed[]>([]);
  const folders = signal<Folder[]>([]);
  const selected = signal<string[]>([]);
  const target = signal<string | null>(null);
  const name = signal("");
  const url = signal("");
  const editing = signal("");
  const confirm = signal("");
  const error = signal("");
  const busy = signal(false);

  async function reload() {
    const [sources, groups] = await Promise.all([api.feeds(), api.folders()]);
    feeds.set(sources); folders.set(groups);
    selected.update(ids => ids.filter(id => sources.some(feed => feed.id === id)));
    if (!groups.some(folder => folder.id === target())) target.set(null);
  }
  async function run(action: () => Promise<unknown>, mutation = true) {
    if (busy()) return;
    busy.set(true); error.set("");
    try {
      await action();
      if (mutation) {
        confirm.set(""); editing.set(""); name.set("");
        try { await reload(); }
        catch (cause) {
          if (cause instanceof RequestError && cause.status === 401) throw cause;
          error.set("操作已保存，重新加载订阅失败，请刷新");
        }
      }
    } catch (cause) {
      if (cause instanceof RequestError && cause.status === 401) props.onExpired();
      else error.set(cause instanceof Error ? cause.message : "操作失败，请重试");
    }
    finally { busy.set(false); }
  }
  function chooseTab(next: ManageTab) {
    if (busy()) return;
    props.onTab(next); editing.set(""); confirm.set(""); name.set(""); error.set("");
  }
  function edit(id: string, title: string) {
    if (busy()) return;
    editing.set(id); name.set(title); confirm.set("");
  }
  function reorder(id: string, delta: number) {
    const ids = folders().map(f => f.id);
    const index = ids.indexOf(id), next = index + delta;
    if (index < 0 || next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    void run(() => api.orderFolders(ids));
  }
  void run(reload, false);
  return <View style={{ flex: 1, gap: 8 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      <Action label="返回阅读器" onPress={() => { if (!busy()) props.onBack(); }} />
      <Action label="订阅" onPress={() => chooseTab("feeds")} />
      <Action label="文件夹" onPress={() => chooseTab("folders")} />
      <Action label="智能分组" onPress={() => chooseTab("smart")} />
      <Action label="OPML" onPress={() => chooseTab("opml")} />
    </View>
    <If when={busy()}><Text style={{color:foreground()}}>正在处理…</Text></If>
    <If when={!!error()}><Text style={{color:foreground()}}>{error()}</Text><Action label="刷新管理列表" onPress={() => run(reload, false)} /></If>
    <Scroll style={{ flex: 1 }}><View style={{ gap: 10 }}>
      <If when={props.tab === "feeds"}>
        <Field label="订阅地址" value={url()} onChange={v => url.set(v)} />
        <Text style={{color:foreground()}}>目标文件夹：{folders().find(f => f.id === target())?.name ?? "未分类"}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          <Action label="未分类" onPress={() => target.set(null)} />
          <Each of={folders()}>{folder => <Action label={folder().name} onPress={() => target.set(folder().id)} />}</Each>
        </View>
        <Action label="添加订阅" onPress={() => {
          const address = url().trim();
          if (!address) { error.set("请输入订阅地址"); return; }
          void run(async () => { await api.addFeed(address, target()); url.set(""); });
        }} />
        <If when={selected().length > 0}>
          <Text style={{color:foreground()}}>已选 {selected().length} 个订阅</Text>
          <Action label="移入目标文件夹" onPress={() => run(() => api.moveFeeds(selected(), target()))} />
          <Action label="退订所选" onPress={() => confirm.set("unsubscribe")} />
          <If when={confirm() === "unsubscribe"}>
            <Text style={{color:foreground()}}>退订后保留收藏和稍后读，其他文章会移除。</Text>
            <Action label="确认退订" onPress={() => run(() => api.unsubscribe(selected()))} />
            <Action label="取消退订" onPress={() => confirm.set("")} />
          </If>
        </If>
        <Each of={feeds()} key={feed => feed.id}>{feed => <View style={{ gap: 4 }}>
          <Action label={(selected().includes(feed().id) ? "取消选择 " : "选择 ") + feed().title} onPress={() => {
            if (busy()) return;
            if (!selected().includes(feed().id) && selected().length >= 50) { error.set("每次最多选择 50 个订阅"); return; }
            confirm.set("");
            selected.update(ids => ids.includes(feed().id) ? ids.filter(id => id !== feed().id) : [...ids, feed().id]);
          }} />
          <Text style={{color:foreground()}}>{folders().find(f => f.id === feed().folderId)?.name ?? "未分类"} · {feed().feedUrl}</Text>
          <Action label={"重命名 " + feed().title} onPress={() => edit(feed().id, feed().title)} />
          <Action label={(feed().autoExtract ? "关闭" : "开启") + "全文提取 " + feed().title} onPress={() => run(() => api.updateFeed(feed().id, { autoExtract: !feed().autoExtract }))} />
          <If when={editing() === feed().id}>
            <Field label="订阅名称" value={name()} onChange={v => name.set(v)} />
            <Action label="保存订阅名称" onPress={() => run(() => api.updateFeed(feed().id, { title: name().trim() }))} />
          </If>
        </View>}</Each>
      </If>
      <If when={props.tab === "folders"}>
        <If when={!editing()}>
          <Field label="新文件夹名称" value={name()} onChange={v => name.set(v)} />
          <Action label="创建文件夹" onPress={() => run(() => api.addFolder(name().trim()))} />
        </If>
        <Each of={folders()} key={folder => folder.id}>{folder => <View style={{ gap: 5 }}>
          <Text style={{color:foreground()}}>{folder().name}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <Action label={"重命名 " + folder().name} onPress={() => edit(folder().id, folder().name)} />
            <Action label={"上移 " + folder().name} onPress={() => reorder(folder().id, -1)} />
            <Action label={"下移 " + folder().name} onPress={() => reorder(folder().id, 1)} />
            <Action label={"删除 " + folder().name} onPress={() => confirm.set(folder().id)} />
          </View>
          <If when={editing() === folder().id}>
            <Field label="文件夹名称" value={name()} onChange={v => name.set(v)} />
            <Action label="保存文件夹名称" onPress={() => run(() => api.renameFolder(folder().id, name().trim()))} />
            <Action label="取消重命名" onPress={() => edit("", "")} />
          </If>
          <If when={confirm() === folder().id}>
            <Text style={{color:foreground()}}>删除文件夹后，订阅归入未分类。</Text>
            <Action label="确认删除文件夹" onPress={() => run(() => api.removeFolder(folder().id))} />
            <Action label="保留文件夹" onPress={() => confirm.set("")} />
          </If>
        </View>}</Each>
      </If>
      <If when={props.tab === "smart"}><SmartGroups feeds={feeds()} onExpired={props.onExpired} /></If>
      <If when={props.tab === "opml"}><Opml onExpired={props.onExpired} onImported={() => run(reload, false)} /></If>
    </View></Scroll>
  </View>;
}
