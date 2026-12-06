import { foreground, inputColors } from "./appearance";
import { Choice } from "./Choice";
import { Input } from "nsh/base";
import { cleanup, keymap, signal, Text, View } from "nsh";
import type { Feed, Folder } from "./api";
import type { Route } from "./navigation";
import { Action } from "./Action";

export function SearchForm(props: { route: Route; feeds: Feed[]; folders: Folder[]; onSearch: (route: Route) => void; onCancel: () => void }) {
  const query = signal(props.route.query ?? "");
  const scope = signal(props.route.feed ? "feed:" + props.route.feed : props.route.folder ? "folder:" + props.route.folder : "all");
  const status = signal(props.route.searchFilter ?? (props.route.starred ? "starred" : "all"));
  const error = signal("");
  cleanup(keymap.bind("escape", props.onCancel, { when: "always" }));
  function submit() {
    if (!query().trim()) { error.set("请输入关键词"); return; }
    props.onSearch({ feed: scope().startsWith("feed:") ? scope().slice(5) : "", folder: scope().startsWith("folder:") ? scope().slice(7) : undefined,
      article: "", subscriptions: false, query: query().trim(), searchFilter: status() === "all" ? undefined : status() });
  }
  return <View style={{ gap: 8 }}>
    <Input autoFocus accessibilityLabel="搜索关键词" placeholder="搜索标题、正文或摘要" value={query()} onChange={({value}) => query.set(value)} onSubmit={submit}
      style={{ height: 44, padding: 10, ...inputColors() }} />
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      <Choice accessibilityLabel="搜索范围" value={scope()} items={[{value:"all",title:"所有订阅"},
        ...props.folders.map(f => ({value:"folder:" + f.id,title:f.name})), ...props.feeds.map(f => ({value:"feed:" + f.id,title:f.title}))]}
        onChange={({value}) => scope.set(value ?? "all")} />
      <Choice accessibilityLabel="文章状态" value={status()} items={[{value:"all",title:"不限状态"},{value:"unread",title:"未读"},{value:"starred",title:"已收藏"},{value:"read_later",title:"稍后读"}]}
        onChange={({value}) => status.set(value ?? "all")} />
    </View>
    <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
      <Action primary label="查找" onPress={submit} /><Action toolbar label="关闭搜索" onPress={props.onCancel} />
    </View>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text></If>
  </View>;
}
