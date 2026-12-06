import { accent, divider, foreground, inputColors, keyboardFocusRing, muted, paper, selection } from "./appearance";
import { AlertDialog, type AlertDialogOptions, Checkbox, Input, Radio, RadioGroup, Switch } from "nsh/base";
import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Action } from "./Action";
import { Choice, SectionTabs } from "./Choice";
import { api, RequestError, type Feed, type Folder } from "./api";
import type { ManageTab } from "./navigation";
import { SmartGroups } from "./SmartGroups";
import { Opml } from "./Opml";

function Field(props: { label: string; value: string; onChange: (value: string) => void }) {
  return <Input accessibilityLabel={props.label} placeholder={props.label} value={props.value}
    onChange={({ value }) => props.onChange(value)} style={{ height: 44, padding: 8, ...inputColors() }} />;
}

export type SubscriptionOperations = {
  feeds: () => Promise<Feed[]>;
  folders: () => Promise<Folder[]>;
  addFeed: (url: string, folderId: string | null) => Promise<unknown>;
  updateFeed: (id: string, changes: { title?: string; autoExtract?: boolean }) => Promise<unknown>;
  moveFeeds: (ids: string[], folderId: string | null) => Promise<unknown>;
  unsubscribe: (ids: string[]) => Promise<unknown>;
  addFolder: (name: string) => Promise<unknown>;
  renameFolder: (id: string, name: string) => Promise<unknown>;
  removeFolder: (id: string) => Promise<unknown>;
  orderFolders: (ids: string[]) => Promise<unknown>;
};
export function Subscriptions(props: { operations?: SubscriptionOperations; onBrowse?: (type: "feed" | "folder", id: string | null) => void; onMarkRead?: (type: "feed" | "folder", id: string) => Promise<unknown>; tab: ManageTab; onTab: (tab: ManageTab) => void; onBack: () => void; onExpired: () => void }) {
  const service = props.operations ?? api;
  const search = signal("");
  const feeds = signal<Feed[]>([]);
  const folders = signal<Folder[]>([]);
  const selected = signal<string[]>([]);
  const target = signal<string | null>(null);
  const name = signal("");
  const url = signal("");
  const editing = signal("");
  const error = signal("");
  const busy = signal(false);

  let alive = true;
  cleanup(() => { alive = false; });

  async function reload() {
    const [sources, groups] = await Promise.all([service.feeds(), service.folders()]);
    feeds.set(sources); folders.set(groups);
    selected.update(ids => ids.filter(id => sources.some(feed => feed.id === id)));
    if (!groups.some(folder => folder.id === target())) target.set(null);
  }
  async function run(action: () => Promise<unknown>, mutation = true, confirmation?: AlertDialogOptions) {
    if (busy()) return;
    busy.set(true); error.set("");
    try {
      if (confirmation) {
        const result = await AlertDialog.show(confirmation);
        if (!alive || result.action !== "remove") return;
      }
      await action();
      if (mutation) {
        editing.set(""); name.set("");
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
    props.onTab(next); editing.set(""); name.set(""); error.set("");
  }
  function edit(id: string, title: string) {
    if (busy()) return;
    editing.set(id); name.set(title);
  }
  function reorder(id: string, delta: number) {
    const ids = folders().map(f => f.id);
    const index = ids.indexOf(id), next = index + delta;
    if (index < 0 || next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    void run(() => service.orderFolders(ids));
  }
  function confirmRemoval(title: string, description: string, remove: string, cancel: string, action: () => Promise<unknown>) {
    return run(action, true, { title, description, closeOnEscape: true,
      actions: [{ id: "cancel", label: cancel, role: "cancel" }, { id: "remove", label: remove, role: "destructive" }] });
  }
  void run(reload, false);
  return <View style={{ flex: 1, width: "100%", maxWidth: 760, alignSelf: "center", gap: 8 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center" }}>
      <Text role="header" style={{ color: foreground(), fontSize: 24, fontWeight: "bold" }}>管理订阅</Text>
      <Action toolbar label="返回阅读器" onPress={() => { if (!busy()) props.onBack(); }} />
    </View>
    <SectionTabs label="管理订阅" value={props.tab} disabled={busy()} onChange={chooseTab}
      items={props.operations ? [{value:"feeds",title:"订阅"},{value:"folders",title:"文件夹"}] :
        [{value:"feeds",title:"订阅"},{value:"folders",title:"文件夹"},{value:"smart",title:"智能分组"},{value:"opml",title:"OPML"}]} />
    <If when={busy()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>正在处理…</Text></If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text><Action label="刷新管理列表" onPress={() => run(reload, false)} /></If>
    <Scroll style={{ flex: 1 }}><View style={{ gap: 16, paddingBottom: 16 }}>
      <If when={props.tab === "feeds"}>
        <Field label="订阅地址" value={url()} onChange={v => url.set(v)} />
        <If when={folders().length > 3} else={
          <View style={{ gap: 4 }}>
            <Text style={{ color: muted() }}>目标文件夹</Text>
            <RadioGroup accessibilityLabel="目标文件夹" style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              <Each of={[{ id: null, name: "未分类" }, ...folders()]} key={folder => folder.id ?? ""}>{folder =>
                <Radio checked={target() === folder().id} accessibilityLabel={folder().name} onChange={() => target.set(folder().id)}
                  focusVisibleStyle={keyboardFocusRing()} checkedStyle={{ backgroundColor: selection() }}
                  style={{ minHeight: 44, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 10, borderRadius: 6 }}>
                  <Text style={{ color: target() === folder().id ? accent() : muted() }}>{folder().name}</Text>
                </Radio>
              }</Each>
            </RadioGroup>
          </View>
        }>
          <Choice accessibilityLabel="目标文件夹" value={target() ?? ""}
            items={[{ value: "", title: "未分类" }, ...folders().map(folder => ({ value: folder.id, title: folder.name }))]}
            onChange={({ value }) => target.set(value || null)} />
        </If>
        <Action primary label="添加订阅" onPress={() => {
          const address = url().trim();
          if (!address) { error.set("请输入订阅地址"); return; }
          void run(async () => { await service.addFeed(address, target()); url.set(""); });
        }} />
        <If when={selected().length > 0}>
          <Text style={{ color: foreground() }}>已选 {selected().length} 个订阅</Text>
          <Action label="移入目标文件夹" onPress={() => run(() => service.moveFeeds(selected(), target()))} />
          <Action label="退订所选" onPress={() => {
            const ids = selected();
            void confirmRemoval("退订所选", "退订后保留收藏和稍后读，其他文章会移除。", "确认退订", "取消退订", () => service.unsubscribe(ids));
          }} />
        </If>
        <Field label="搜索订阅名称或地址" value={search()} onChange={v=>search.set(v)} />
        <Each of={feeds().filter(feed => (feed.title+" "+feed.feedUrl).toLowerCase().includes(search().trim().toLowerCase()))} key={feed => feed.id}>{feed => <View style={{ gap: 4, borderTopWidth: 1, borderColor: divider(), paddingTop: 10 }}>
          <Checkbox checked={selected().includes(feed().id)} disabled={busy()} accessibilityLabel={(selected().includes(feed().id) ? "取消选择 " : "选择 ") + feed().title}
            style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10 }} focusVisibleStyle={keyboardFocusRing()}
            indicatorStyle={{ width: 20, height: 20, alignItems: "center", justifyContent: "center", borderRadius: 4, borderWidth: 1, borderColor: muted(), backgroundColor: selected().includes(feed().id) ? selection() : "transparent" }}
            indicator={<Text style={{ color: accent() }}>{selected().includes(feed().id) ? "✓" : ""}</Text>}
            onChange={({ checked }) => {
              if (checked && selected().length >= 50) { error.set("每次最多选择 50 个订阅"); return; }
              selected.update(ids => checked ? [...ids, feed().id] : ids.filter(id => id !== feed().id));
            }}>
            <Text style={{ flexShrink: 1, color: foreground(), fontWeight: "600" }}>{feed().title}</Text>
          </Checkbox>
          <Text style={{ color: muted(), fontSize: 13 }}>{folders().find(f => f.id === feed().folderId)?.name ?? "未分类"} · {feed().feedUrl}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <If when={!!props.onBrowse}><Action toolbar label={"阅读 " + feed().title} onPress={()=>props.onBrowse?.("feed", feed().id)} />
              <Action toolbar label={"全部标为已读 " + feed().title} onPress={()=>run(()=>props.onMarkRead!("feed",feed().id), false)} /></If>
            <Action toolbar label={"重命名 " + feed().title} onPress={() => edit(feed().id, feed().title)} />
            <Switch accessibilityLabel={(feed().autoExtract ? "关闭" : "开启") + "全文提取 " + feed().title} checked={feed().autoExtract} disabled={busy()}
              style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }} focusVisibleStyle={keyboardFocusRing()}
              trackStyle={{ width: 34, height: 20, borderRadius: 10, padding: 2, backgroundColor: feed().autoExtract ? accent() : muted(), alignItems: feed().autoExtract ? "flex-end" : "flex-start" }}
              thumbStyle={{ width: 16, height: 16, borderRadius: 8, backgroundColor: paper() }}
              onChange={({ checked }) => run(() => service.updateFeed(feed().id, { autoExtract: checked }))}>
              <Text style={{ color: foreground() }}>全文提取</Text>
            </Switch>
          </View>
          <If when={editing() === feed().id}>
            <Field label="订阅名称" value={name()} onChange={v => name.set(v)} />
            <Action label="保存订阅名称" onPress={() => run(() => service.updateFeed(feed().id, { title: name().trim() }))} />
          </If>
        </View>}</Each>
      </If>
      <If when={props.tab === "folders"}>
        <If when={!editing()}>
          <Field label="新文件夹名称" value={name()} onChange={v => name.set(v)} />
          <Action primary label="创建文件夹" onPress={() => run(() => service.addFolder(name().trim()))} />
        </If>
        <If when={!!props.onBrowse}><Action label="阅读未分类" onPress={()=>props.onBrowse?.("folder",null)} /></If>
        <Each of={folders()} key={folder => folder.id}>{folder => <View style={{ gap: 5 }}>
          <If when={!!props.onBrowse}><Action label={"阅读 " + folder().name} onPress={()=>props.onBrowse?.("folder",folder().id)} />
            <Action label={"全部标为已读 " + folder().name} onPress={()=>run(()=>props.onMarkRead!("folder",folder().id), false)} /></If>
          <Text style={{ color: foreground() }}>{folder().name}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
            <Action toolbar label={"重命名 " + folder().name} onPress={() => edit(folder().id, folder().name)} />
            <Action toolbar label={"上移 " + folder().name} onPress={() => reorder(folder().id, -1)} />
            <Action toolbar label={"下移 " + folder().name} onPress={() => reorder(folder().id, 1)} />
            <Action toolbar label={"删除 " + folder().name} onPress={() => {
              const id = folder().id;
              void confirmRemoval(folder().name, "删除文件夹后，订阅归入未分类。", "确认删除文件夹", "保留文件夹", () => service.removeFolder(id));
            }} />
          </View>
          <If when={editing() === folder().id}>
            <Field label="文件夹名称" value={name()} onChange={v => name.set(v)} />
            <Action label="保存文件夹名称" onPress={() => run(() => service.renameFolder(folder().id, name().trim()))} />
            <Action label="取消重命名" onPress={() => edit("", "")} />
          </If>
        </View>}</Each>
      </If>
      <If when={props.tab === "smart"}><SmartGroups feeds={feeds()} onExpired={props.onExpired} /></If>
      <If when={props.tab === "opml"}><Opml onExpired={props.onExpired} onImported={() => run(reload, false)} /></If>
    </View></Scroll>
  </View>;
}
