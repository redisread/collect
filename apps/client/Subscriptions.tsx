import { accent, divider, foreground, inputColors, keyboardFocusRing, muted, paper, selection } from "./appearance";
import { AlertDialog, type AlertDialogOptions, Button, Checkbox, Collapsible, Input, Radio, RadioGroup, Switch } from "nsh/base";
import { cleanup, effect, Scroll, signal, Text, untracked, View } from "nsh";
import { Action } from "./Action";
import { Choice, SectionTabs } from "./Choice";
import { api, RequestError, type Feed, type Folder } from "./api";
import type { ManageTab } from "./navigation";
import { SmartGroups } from "./SmartGroups";
import { createOpmlController, Opml } from "./Opml";

function Field(props: { label: string; value: string; onChange: (value: string) => void }) {
  return <Input accessibilityLabel={props.label} placeholder={props.label} value={props.value}
    onChange={({ value }) => props.onChange(value)} style={{ height: 44, padding: 8, ...inputColors() }} />;
}

type CatalogFeed = Feed & { unreadCount?: number | null };
type Browse = (type: "feed" | "folder", id: string | null) => void;

function FolderDisclosure(props: { id: string | null; name: string; feeds: CatalogFeed[]; onBrowse: Browse }) {
  const open = signal(false);
  const count = () => props.feeds.reduce<number | null>((sum, feed) =>
    sum !== null && typeof feed.unreadCount === "number" ? sum + feed.unreadCount : null, 0);
  return <Collapsible open={open()} content={<If when={open()}><View style={{ paddingStart: 16 }}>
    <Each of={props.feeds} key={feed => feed.id}>{feed =>
      <Button accessibilityLabel={"阅读 " + feed().title} accessibilityDescription={feed().unreadCount == null ? undefined : `${feed().unreadCount} 篇未读`}
        onPress={() => props.onBrowse("feed", feed().id)} focusVisibleStyle={keyboardFocusRing()}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8 }}>
        <Text style={{ flex: 1, color: foreground() }}>{feed().title}</Text>
        <If when={feed().unreadCount != null}><Text style={{ color: muted() }}>{feed().unreadCount}</Text></If>
      </Button>
    }</Each>
    <If when={!props.feeds.length}><Text style={{ color: muted() }}>暂无订阅</Text></If>
  </View></If>}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Button accessibilityLabel={props.id === null ? "阅读未分类" : "阅读 " + props.name}
        accessibilityDescription={count() === null ? undefined : `${count()} 篇未读`}
        onPress={() => props.onBrowse("folder", props.id)} focusVisibleStyle={keyboardFocusRing()}
        style={{ flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8 }}>
        <Text style={{ flex: 1, fontWeight: "600", color: foreground() }}>{props.name}</Text>
        <If when={count() !== null}><Text style={{ color: muted() }}>{count()}</Text></If>
      </Button>
      <Button accessibilityLabel={(open() ? "收起" : "展开") + props.name + "的订阅"} expanded={open()}
        onPress={() => open.set(!open())} focusVisibleStyle={keyboardFocusRing()}
        style={{ width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: muted() }}>{open() ? "⌄" : "›"}</Text>
      </Button>
    </View>
  </Collapsible>;
}

export type SubscriptionOperations = {
  feeds: () => Promise<CatalogFeed[]>;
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
type SubscriptionCatalog = { feeds: CatalogFeed[]; folders: Folder[] };
export function Subscriptions(props: { catalog?: SubscriptionCatalog; operations?: SubscriptionOperations; onBrowse?: Browse; onMarkRead?: (type: "feed" | "folder", id: string) => Promise<unknown>; tab: ManageTab; onTab: (tab: ManageTab) => void; onBack: () => void; onExpired: () => void }) {
  const service = props.operations ?? api;
  const search = signal("");
  const fetched = signal<SubscriptionCatalog>({ feeds: [], folders: [] });
  const feeds = () => (props.catalog ?? fetched()).feeds;
  const folders = () => (props.catalog ?? fetched()).folders;
  const selected = signal<string[]>([]);
  const target = signal<string | null>(null);
  const name = signal("");
  const url = signal("");
  const editing = signal("");
  const error = signal("");
  const loadError = signal("");
  const busy = signal(false);

  let alive = true;
  cleanup(() => { alive = false; });

  effect(() => {
    const sources = feeds(), groups = folders();
    untracked(() => {
      const remaining = selected().filter(id => sources.some(feed => feed.id === id));
      if (remaining.length !== selected().length) selected.set(remaining);
      if (target() && !groups.some(folder => folder.id === target())) target.set(null);
      const entries = props.tab === "folders" ? groups : sources;
      if (editing() && !entries.some(entry => entry.id === editing())) { editing.set(""); name.set(""); }
    });
  });
  async function reload(reason: "catalogue" | "saved" | "import" = "catalogue") {
    try {
      if (!props.catalog) {
        const [sources, groups] = await Promise.all([service.feeds(), service.folders()]);
        if (!alive) return false;
        fetched.set({ feeds: sources, folders: groups });
      }
      loadError.set("");
      return true;
    } catch (cause) {
      if (!alive) return false;
      if (cause instanceof RequestError && cause.status === 401) props.onExpired();
      else if (reason !== "import") {
        // The import controller owns its retry warning until it knows which jobs added feeds.
        loadError.set(reason === "saved" ? "操作已保存，重新加载订阅失败，请刷新" : cause instanceof Error ? cause.message : "订阅列表加载失败，请重试");
      }
      return false;
    }
  }
  async function refreshCatalogue(reason: "catalogue" | "import" = "catalogue") {
    if (!alive || busy()) return false;
    busy.set(true);
    try { return await reload(reason); }
    finally { busy.set(false); }
  }
  async function run(action: () => Promise<unknown>, mutation = true, confirmation?: AlertDialogOptions) {
    if (busy()) return false;
    busy.set(true); error.set("");
    try {
      if (confirmation) {
        const result = await AlertDialog.show(confirmation);
        if (!alive || result.action !== "remove") return false;
      }
      await action();
      if (mutation) {
        editing.set(""); name.set("");
        return await (imports ? imports.withSnapshot(() => reload("saved")) : reload("saved"));
      }
      return true;
    } catch (cause) {
      if (!alive) return false;
      if (cause instanceof RequestError && cause.status === 401) props.onExpired();
      else error.set(cause instanceof Error ? cause.message : "操作失败，请重试");
      return false;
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
  const initialLoad = refreshCatalogue();
  const imports = props.operations ? undefined : createOpmlController(props.onExpired, async () => {
    await initialLoad;
    return refreshCatalogue("import");
  });
  return <View style={{ flex: 1, width: "100%", maxWidth: 760, alignSelf: "center", gap: 8 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center" }}>
      <Text role="header" style={{ color: foreground(), fontSize: 24, fontWeight: "bold" }}>管理订阅</Text>
      <Action toolbar label="返回阅读器" onPress={() => { if (!busy()) props.onBack(); }} />
    </View>
    <SectionTabs label="管理订阅" value={props.tab} disabled={busy()} onChange={chooseTab}
      items={props.operations ? [{value:"feeds",title:"订阅"},{value:"folders",title:"文件夹"}] :
        [{value:"feeds",title:"订阅"},{value:"folders",title:"文件夹"},{value:"smart",title:"智能分组"},{value:"opml",title:"OPML"}]} />
    <If when={busy()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>正在处理…</Text></If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text></If>
    <If when={!!loadError() || !!imports?.refreshFailed()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{loadError() || "订阅列表尚未刷新，请重试。"}</Text><Action label="刷新管理列表" onPress={() => { if (!imports?.retryRefresh()) void refreshCatalogue(); }} /></If>
    <If when={props.tab !== "opml" && !!imports?.error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{imports?.error()}</Text><Action label="重新读取导入任务" onPress={() => imports?.retry()} /></If>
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
        <If when={!!props.onBrowse}><FolderDisclosure id={null} name="未分类" feeds={feeds().filter(feed => feed.folderId == null)} onBrowse={props.onBrowse!} /></If>
        <Each of={folders()} key={folder => folder.id}>{folder => <View style={{ gap: 5 }}>
          <If when={!!props.onBrowse} else={<Text style={{ color: foreground() }}>{folder().name}</Text>}>
            <FolderDisclosure id={folder().id} name={folder().name} feeds={feeds().filter(feed => feed.folderId === folder().id)} onBrowse={props.onBrowse!} />
            <If when={!!props.onMarkRead}><Action label={"全部标为已读 " + folder().name} onPress={()=>run(()=>props.onMarkRead!("folder",folder().id), false)} /></If>
          </If>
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
      <If when={props.tab === "opml"}><Opml onExpired={props.onExpired} controller={imports} /></If>
    </View></Scroll>
  </View>;
}
