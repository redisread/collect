import { foreground } from "./appearance";
import { cleanup, Picker, signal, Text, UrlScheme, View } from "nsh";
import { Collapsible, Link } from "nsh/base";
import { OpmlRequestError, opmlRequest, readOpmlFile, type ImportJob, type ImportSummary } from "../../frontend/src/lib/opml-import";
import { Action } from "./Action";

const labels = { preview: "待确认", running: "导入中", completed: "已完成", ready: "可新增", pending: "待处理", processing: "抓取中", imported: "已新增", skipped: "跳过", failed: "失败" };

type RefreshImports = (jobIds: string[]) => Promise<boolean>;
type Active = "confirming" | "verify" | "running";
// Each mounted subscriptions catalogue owns its watches, including across OPML tab changes.
const catalogueWatches = new WeakMap<RefreshImports, { active: Map<string, Active>; pending: Set<string> }>();

export function Opml(props: { onImported?: RefreshImports; onExpired: () => void }) {
  const owner = props.onImported;
  const watch = (owner && catalogueWatches.get(owner)) ?? { active: new Map<string, Active>(), pending: new Set<string>() };
  if (owner) catalogueWatches.set(owner, watch);
  const jobs = signal<ImportSummary[]>([]);
  const current = signal<ImportJob | null>(null);
  const error = signal("");
  const guidance = signal("");
  const busy = signal(false);
  const details = signal(false);
  let selectedId = "";
  const failedReads = new Map<string, string>();
  let retry: () => void = () => history();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lifetime = new AbortController();
  cleanup(() => { lifetime.abort(); clearTimeout(timer); });

  function observe(row: ImportSummary, imported?: number) {
    if (row.status === "running") watch.active.set(row.id, "running");
    else if (row.status === "completed" || (imported !== undefined && watch.active.get(row.id) === "verify")) watch.active.delete(row.id);
    if (owner && row.status === "completed") {
      // Summaries have no counts; a detail can rule out a catalogue change.
      if (imported === 0) watch.pending.delete(row.id);
      else watch.pending.add(row.id);
    }
  }

  async function reconcileImports() {
    if (!owner || !watch.pending.size) return;
    const ids = [...watch.pending];
    const refreshed = await owner(ids);
    if (refreshed) for (const id of ids) watch.pending.delete(id);
    return refreshed;
  }

  async function perform(action: () => Promise<ImportJob | null>, created = false) {
    if (busy() || lifetime.signal.aborted) return;
    clearTimeout(timer);
    busy.set(true); error.set("");
    try {
      const job = await action();
      if (lifetime.signal.aborted) return;
      if (!job) { await reconcileImports(); return; }
      const previous = current();
      const justCompleted = previous?.id === job.id && previous.status !== "completed";
      guidance.set(""); current.set(job); selectedId = job.id; retry = () => show(job.id);
      jobs.update(rows => created ? [job, ...rows].slice(0, 20) : rows.map(row => row.id === job.id ? job : row));
      observe(job, job.imported);
      const refreshed = await reconcileImports();
      if (lifetime.signal.aborted) return;
      if (job.status === "completed") {
        if (!job.imported) {
          guidance.set("此任务没有新增订阅。请查看条目明细，了解跳过或失败的原因。");
        } else {
          const result = `${justCompleted ? "已新增" : "此任务曾新增"} ${job.imported} 个订阅`;
          if (refreshed === undefined) {
            guidance.set(result + "。请返回阅读器查看当前订阅，必要时刷新列表。");
          } else {
            const next = !refreshed ? "，但订阅列表尚未刷新。请返回阅读器刷新后查看。"
              : justCompleted ? "，订阅列表已刷新。可前往「订阅」查看。" : "。可前往「订阅」查看当前列表。";
            guidance.set(result + next);
          }
        }
      }
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      if (cause instanceof OpmlRequestError && cause.status === 401) { lifetime.abort(); props.onExpired(); }
      else error.set(cause instanceof Error ? cause.message : "导入任务读取失败");
    } finally {
      if (!lifetime.signal.aborted) {
        busy.set(false);
        if (!error()) {
          if (failedReads.size) {
            error.set([...failedReads.values()][0]);
            retry = retryFailed;
          }
          const active = [...watch.active.keys()].filter(id => !failedReads.has(id));
          if (active.some(id => id !== selectedId)) timer = setTimeout(history, 1800);
          else if (active.length) timer = setTimeout(() => show(selectedId), 1800);
        }
      }
    }
  }

  function show(id: string) {
    if (busy()) return;
    if (!watch.active.has(selectedId)) failedReads.delete(selectedId);
    selectedId = id; failedReads.delete(id);
    retry = () => show(id);
    if (current()?.id !== id) current.set(null);
    void perform(() => readDetail(id));
  }

  async function readDetail(id: string) {
    if (failedReads.has(id) || watch.active.get(id) === "confirming") return null;
    try { return await opmlRequest<ImportJob>("/jobs/" + encodeURIComponent(id), { signal: lifetime.signal }); }
    catch (cause) {
      if (lifetime.signal.aborted || (cause instanceof OpmlRequestError && cause.status === 401)) throw cause;
      if (cause instanceof OpmlRequestError && cause.status === 404) {
        watch.active.delete(id);
        if (id !== selectedId) return null;
      }
      failedReads.set(id, cause instanceof Error ? cause.message : "导入任务读取失败");
      return null;
    }
  }

  function retryFailed() {
    const rereadSelected = failedReads.has(selectedId);
    failedReads.clear();
    void history(rereadSelected);
  }

  function history(rereadSelected = false) {
    return perform(async () => {
      retry = () => history(rereadSelected);
      const recent = await opmlRequest<ImportSummary[]>("/jobs", { signal: lifetime.signal });
      if (lifetime.signal.aborted) return null;
      jobs.set(recent);
      selectedId ||= recent[0]?.id ?? "";
      for (const row of recent) {
        observe(row);
        if (row.id !== selectedId && (row.status !== "preview" || !watch.active.has(row.id))) failedReads.delete(row.id);
      }
      for (const [id, state] of watch.active) {
        if (id === selectedId || state === "confirming") continue;
        const summary = recent.find(row => row.id === id);
        if (summary && !(state === "verify" && summary.status === "preview")) continue;
        const job = await readDetail(id);
        if (lifetime.signal.aborted) return null;
        if (job) observe(job, job.imported);
      }
      const selected = current(), summary = recent.find(row => row.id === selectedId);
      if (!rereadSelected && selected && selected.status !== "running" && !watch.active.has(selectedId) && (!summary || summary.status === selected.status)) {
        if (selected.status === "completed") observe(selected, selected.imported);
        return null;
      }
      return selectedId ? readDetail(selectedId) : null;
    });
  }

  function preview() {
    return perform(async () => {
      const [picked] = await Picker.pickFiles({ filters: [{ name: "OPML", extensions: ["opml", "xml"] }], maxSize: 2 * 1024 * 1024 });
      if (lifetime.signal.aborted || !picked) return null;
      current.set(null); selectedId = ""; retry = () => history();
      if (!picked.file) throw new Error("文件不能超过 2 MB");
      const xml = await readOpmlFile(picked.file);
      if (lifetime.signal.aborted) return null;
      return opmlRequest("/preview?fileName=" + encodeURIComponent(picked.name), { method: "POST", headers: { "Content-Type": "application/xml" }, body: xml });
    }, true);
  }

  function confirm() {
    const id = selectedId;
    if (watch.active.has(id) || failedReads.has(id)) return show(id);
    return perform(async () => {
      // The mutation may finish after the tab unmounts. Its catalogue must verify the outcome by GET.
      watch.active.set(id, "confirming");
      retry = () => show(id);
      try { return await opmlRequest<ImportJob>("/jobs/" + encodeURIComponent(id) + "/confirm", { method: "POST" }); }
      catch (cause) {
        if (lifetime.signal.aborted || (cause instanceof OpmlRequestError && cause.status === 401)) throw cause;
        failedReads.set(id, cause instanceof Error ? cause.message : "请重新读取任务确认导入结果");
        return null;
      } finally { if (watch.active.get(id) === "confirming") watch.active.set(id, "verify"); }
    });
  }

  void history();
  return <View style={{ gap: 12 }}>
    <Text style={{ color: foreground(), fontSize: 20, fontWeight: "bold" }}>OPML 导入与导出</Text>
    <Action primary label="选择 OPML 文件" onPress={preview} />
    <Link href={new URL("/api/opml", UrlScheme.url()!).href} accessibilityLabel="导出 OPML" style={{ minHeight: 44, justifyContent: "center" }}><Text style={{ color: foreground(), textDecorationLine: "underline" }}>导出 OPML</Text></Link>
    <If when={busy()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>正在处理…</Text></If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text><Action label="重新读取任务" onPress={() => retry()} /></If>
    <Each of={jobs()}>{job => <Action label={job().fileName + " · " + labels[job().status]} onPress={() => show(job().id)} />}</Each>
    <If when={!!current()}>
      <Text style={{ color: foreground(), fontWeight: "bold" }}>{current()?.fileName} · {current() ? labels[current()!.status] : ""}</Text>
      <Text style={{ color: foreground() }}>共 {current()?.total} 项，可新增 {current()?.ready}，已新增 {current()?.imported}，跳过 {current()?.skipped}，失败 {current()?.failed}</Text>
      <If when={!!guidance()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{guidance()}</Text></If>
      <If when={current()?.status === "preview" && !!current()?.ready}><Action label="确认导入" onPress={confirm} /></If>
      <Collapsible open={details()} content={<If when={details()}><View style={{ gap: 8 }}>
        <Each of={current()?.items ?? []}>{item => <Text style={{ color: foreground() }}>{item().title || item().feedUrl} · {labels[item().status]} {item().message ?? ""}</Text>}</Each>
      </View></If>}>
        <Action toolbar expanded={details()} label={details() ? "收起条目明细" : "查看条目明细"} onPress={() => details.set(!details())} />
      </Collapsible>
    </If>
  </View>;
}
