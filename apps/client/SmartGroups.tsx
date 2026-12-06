import { divider, foreground, inputColors } from "./appearance";
import { Choice } from "./Choice";
import { AlertDialog, Input } from "nsh/base";
import { cleanup, signal, Text, View } from "nsh";
import type { SmartFolderCondition, SmartFolderRules } from "../../api/src/db/schema";
import { api, RequestError, type Feed, type SmartGroup } from "./api";
import { Action } from "./Action";

const fields = { title: "标题", content: "正文", summary: "摘要", author: "作者", feedId: "订阅源" };
const operators = { contains: "包含", equals: "等于", startsWith: "开头是", endsWith: "结尾是" };
function options(values: Record<string, string>) { return Object.entries(values).map(([value,title]) => ({value,title})); }
function blank(): SmartFolderCondition { return { field: "title", operator: "contains", value: "" }; }
type Row = SmartFolderCondition & { key: number };
const fieldStyle = () => ({ height: 44, padding: 8, ...inputColors() });

export function SmartGroups(props: { feeds: Feed[]; onExpired: () => void }) {
  const groups = signal<SmartGroup[]>([]);
  const editing = signal(false);
  const id = signal("");
  const name = signal("");
  const logic = signal<"AND" | "OR">("AND");
  const conditions = signal<Row[]>([]);
  const busy = signal(false);
  const error = signal("");
  let key = 0;
  let alive = true;
  cleanup(() => { alive = false; });
  function begin(group?: SmartGroup) {
    if (busy()) return;
    error.set("");
    let rules: SmartFolderRules = { operator: "AND", conditions: [blank()] };
    if (group) {
      try { rules = JSON.parse(group.rules); if (!Array.isArray(rules.conditions)) throw new Error(); }
      catch { error.set("分组规则无法读取"); return; }
    }
    id.set(group?.id ?? ""); name.set(group?.name ?? ""); logic.set(rules.operator);
    conditions.set(rules.conditions.map(c => ({ ...c, key: ++key }))); editing.set(true);
  }
  function change(row: Row, patch: Partial<SmartFolderCondition>) {
    conditions.update(rows => rows.map(c => c.key === row.key ? { ...c, ...patch } : c));
  }
  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true); error.set("");
    try { await action(); }
    catch (cause) {
      if (cause instanceof RequestError && cause.status === 401) props.onExpired();
      else error.set(cause instanceof Error ? cause.message : "分组操作失败");
    } finally { busy.set(false); }
  }
  function save() {
    if (!name().trim() || !conditions().length || conditions().some(c => !c.value.trim())) {
      error.set("请填写分组名称和至少一条完整条件"); return;
    }
    void run(async () => {
      const rules = { operator: logic(), conditions: conditions().map(({ field, operator, value }) => ({ field, operator, value: value.trim() })) };
      const saved = await api.saveGroup(id(), name().trim(), rules);
      groups.update(items => id() ? items.map(g => g.id === saved.id ? saved : g) : [...items,saved]);
      editing.set(false);
    });
  }
  const load = () => run(async () => groups.set(await api.smartGroups()));
  void load();
  return <View style={{ gap: 16 }}>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text></If>
    <If when={!editing()}><Action primary label="创建智能分组" onPress={() => begin()} /><Action toolbar label="刷新智能分组" onPress={load} />
      <Each of={groups()}>{group => <View style={{ gap: 4 }}>
        <Text style={{ color: foreground() }}>{group().name}</Text><Action toolbar label={"编辑 " + group().name} onPress={() => begin(group())} />
        <Action toolbar label={"删除 " + group().name} onPress={() => {
          const target = group().id;
          void run(async () => {
            const result = await AlertDialog.show({ title: group().name, closeOnEscape: true,
              actions: [{ id: "cancel", label: "取消删除", role: "cancel" }, { id: "delete", label: "确认删除分组", role: "destructive" }] });
            if (!alive || result.action !== "delete") return;
            await api.removeGroup(target); groups.update(items => items.filter(g => g.id !== target));
          });
        }} />
      </View>}</Each>
    </If>
    <If when={editing() && busy()}><Text style={{ color: foreground() }}>正在保存分组…</Text></If>
    <If when={editing() && !busy()}>
      <Input accessibilityLabel="分组名称" placeholder="分组名称" value={name()} onChange={({value}) => name.set(value)} style={fieldStyle()} />
      <Choice accessibilityLabel="条件关系" value={logic()} items={[{value:"AND",title:"满足全部条件"},{value:"OR",title:"满足任一条件"}]} onChange={({value}) => logic.set(value === "OR" ? "OR" : "AND")} />
      <Each of={conditions()} key={row => row.key}>{row => <View style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: divider() }}>
        <View style={{ flexDirection: "row", gap: 5, flexWrap: "wrap" }}>
          <Choice accessibilityLabel="匹配字段" value={row().field} items={options(fields)} onChange={({value}) => {
            if (value && value in fields) change(row(), { field: value as Row["field"], value: "", operator: value === "feedId" ? "equals" : row().operator });
          }} />
          <Choice accessibilityLabel="匹配方式" value={row().operator} items={options(operators)} onChange={({value}) => {
            if (value && value in operators) change(row(), { operator: value as Row["operator"] });
          }} />
          <Action toolbar label="移除条件" onPress={() => conditions.update(rows => rows.filter(c => c.key !== row().key))} />
        </View>
        <If when={row().field === "feedId" && row().operator === "equals"} else={<Input accessibilityLabel="条件值" placeholder="条件值" value={row().value} onChange={({value}) => change(row(), {value})} style={fieldStyle()} />}>
          <Choice accessibilityLabel="匹配订阅源" value={row().value} placeholder="选择订阅源" items={props.feeds.map(f => ({value:f.id,title:f.title}))} onChange={({value}) => change(row(), {value:value ?? ""})} />
        </If>
      </View>}</Each>
      <Action label="添加条件" onPress={() => conditions.update(rows => [...rows, { ...blank(), key: ++key }])} />
      <Action primary label="保存分组" onPress={save} /><Action toolbar label="取消编辑" onPress={() => { if (!busy()) editing.set(false); }} />
    </If>
  </View>;
}
