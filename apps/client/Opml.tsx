import { foreground } from "./appearance";
import { cleanup, Picker, signal, Text, UrlScheme, View } from "nsh";
import { Collapsible, Link } from "nsh/base";
import { OpmlRequestError, opmlRequest, readOpmlFile, type ImportJob, type ImportSummary } from "../../frontend/src/lib/opml-import";
import { Action } from "./Action";

const labels = { preview: "待确认", running: "导入中", completed: "已完成", ready: "可新增", pending: "待处理", processing: "抓取中", imported: "已新增", skipped: "跳过", failed: "失败" };
const message = (cause: unknown) => cause instanceof Error ? cause.message : "导入任务读取失败";
const expired = (cause: unknown) => cause instanceof OpmlRequestError && cause.status === 401;

// One controller per mounted catalogue. The OPML tab owns its selection, not the import's lifetime.
export function createOpmlController(onExpired: () => void, onImported?: () => Promise<boolean>) {
  const active = new Map<string, "confirming" | "verify" | "running">();
  const pending = new Set<string>(), reconciled = new Set<string>();
  const failedReads = new Map<string, string>();
  const jobs = signal<ImportSummary[]>([]), current = signal<ImportJob | null>(null);
  const error = signal(""), guidance = signal(""), busy = signal(false);
  const failedRefresh = signal(new Set<string>());
  let selectedId = "", actionError = "", historyError = "";
  let visible = false, needsHistory = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lifetime = new AbortController();
  let reads = new AbortController();
  function stop() { lifetime.abort(); reads.abort(); clearTimeout(timer); }
  cleanup(stop);

  function observe(row: ImportSummary, imported?: number) {
    if (row.status === "running") active.set(row.id, "running");
    else if (row.status === "completed" || (imported !== undefined && active.get(row.id) === "verify")) active.delete(row.id);
    if (onImported && row.status === "completed") {
      // An empty detail needs no refresh; later summaries have no counts to tell us that.
      if (imported === 0) { pending.delete(row.id); reconciled.add(row.id); }
      else if (!reconciled.has(row.id)) pending.add(row.id);
    }
  }

  // A successful catalogue read covers the completions known when that read started.
  async function withSnapshot(load: () => Promise<boolean>) {
    const ids = [...pending];
    const ok = await load();
    if (ok && !lifetime.signal.aborted && ids.length) {
      for (const id of ids) { pending.delete(id); reconciled.add(id); }
      failedRefresh.set(new Set([...failedRefresh()].filter(id => pending.has(id))));
      const selected = current();
      if (selected && ids.includes(selected.id)) guidance.set(report(selected, false));
    }
    return ok;
  }

  async function reconcile() {
    if (!onImported) return;
    const ids = [...pending];
    if (!ids.length) { if (failedRefresh().size) failedRefresh.set(new Set()); return; }
    if (ids.every(id => failedRefresh().has(id))) return;
    if (!await withSnapshot(onImported) && !lifetime.signal.aborted) failedRefresh.set(new Set(ids.filter(id => pending.has(id))));
  }

  function report(job: ImportJob, justCompleted: boolean) {
    if (job.status !== "completed") return "";
    if (!job.imported) return "此任务没有新增订阅。请查看条目明细，了解跳过或失败的原因。";
    const result = `${justCompleted ? "已新增" : "此任务曾新增"} ${job.imported} 个订阅`;
    if (failedRefresh().has(job.id)) return result + "，但订阅列表尚未刷新。请返回阅读器刷新后查看。";
    if (!reconciled.has(job.id)) return result + "。请返回阅读器查看当前订阅，必要时刷新列表。";
    return result + (justCompleted ? "，订阅列表已刷新。可前往「订阅」查看。" : "。可前往「订阅」查看当前列表。");
  }

  function schedule() {
    clearTimeout(timer);
    if (lifetime.signal.aborted || busy()) return;
    error.set([actionError, historyError, ...new Set(failedReads.values())].filter(Boolean).join("\n"));
    if (needsHistory) { needsHistory = false; void history(); return; }
    const ids = [...active.keys()].filter(id => !failedReads.has(id));
    if (!ids.length && (visible || ![...pending].some(id => !failedRefresh().has(id)))) return;
    timer = setTimeout(() => visible && !historyError && ids.some(id => id !== selectedId)
      ? history() : perform(signal => readIds(ids, signal)), 1800);
  }

  async function perform(action: (signal: AbortSignal) => Promise<ImportJob | null>) {
    if (busy() || lifetime.signal.aborted) return;
    clearTimeout(timer);
    const signal = reads.signal;
    busy.set(true);
    try {
      const job = await action(signal);
      if (signal.aborted) return;
      const previous = current();
      if (job) {
        current.set(job); selectedId = job.id;
        jobs.update(rows => rows.map(row => row.id === job.id ? job : row));
        observe(job, job.imported);
      }
      const selected = current();
      const refreshingSelected = selected && pending.has(selected.id);
      await reconcile();
      if (signal.aborted) return;
      if (job) guidance.set(report(job, previous?.id === job.id && previous.status !== "completed"));
      else if (selected && refreshingSelected) guidance.set(report(selected, false));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      if (expired(cause) && !signal.aborted) { stop(); onExpired(); }
      else if (!signal.aborted) actionError = message(cause);
    } finally {
      if (!lifetime.signal.aborted) { busy.set(false); schedule(); }
    }
  }

  async function readIds(ids: string[], signal: AbortSignal) {
    let detail: ImportJob | null = null;
    for (const id of ids) {
      if (failedReads.has(id) || active.get(id) === "confirming") continue;
      try {
        const job = await opmlRequest<ImportJob>("/jobs/" + encodeURIComponent(id), { signal });
        if (signal.aborted) return null;
        if (id === selectedId) detail = job;
        else {
          jobs.update(rows => rows.map(row => row.id === job.id ? job : row));
          observe(job, job.imported);
        }
      } catch (cause) {
        if (signal.aborted || expired(cause)) throw cause;
        if (cause instanceof OpmlRequestError && cause.status === 404) {
          active.delete(id);
          if (id !== selectedId) continue;
        }
        failedReads.set(id, message(cause));
      }
    }
    return detail;
  }

  async function loadHistory(signal: AbortSignal) {
    try {
      const recent = await opmlRequest<ImportSummary[]>("/jobs", { signal });
      if (signal.aborted) return;
      jobs.set(recent); historyError = "";
      for (const row of recent) {
        observe(row);
        if (row.id !== selectedId && (row.status !== "preview" || !active.has(row.id))) failedReads.delete(row.id);
      }
      return recent;
    } catch (cause) {
      if (signal.aborted || expired(cause)) throw cause;
      historyError = message(cause);
    }
  }

  function history(retryIds: string[] = []) {
    return perform(async signal => {
      const recent = await loadHistory(signal);
      if (signal.aborted) return null;
      selectedId ||= recent?.[0]?.id ?? "";
      const ids = [...active.keys()].filter(id => {
        const row = recent?.find(row => row.id === id);
        return id !== selectedId && (!row || (active.get(id) === "verify" && row.status === "preview"));
      });
      const selected = current(), summary = recent?.find(row => row.id === selectedId);
      if (selected && selected.status !== "running" && !active.has(selectedId) && (!summary || summary.status === selected.status)) {
        if (selected.status === "completed") observe(selected, selected.imported);
      } else if (selectedId) ids.push(selectedId);
      return readIds([...new Set([...retryIds, ...ids])], signal);
    });
  }

  function retry() {
    if (busy()) return;
    actionError = ""; error.set(""); failedRefresh.set(new Set());
    const ids = [...failedReads.keys()];
    failedReads.clear();
    if (visible && (historyError || !ids.length)) return history(ids);
    if (ids.length) return perform(signal => readIds(ids, signal));
    return perform(signal => readIds([...active.keys()], signal));
  }

  function show(id: string) {
    if (busy()) return;
    if (!active.has(selectedId)) failedReads.delete(selectedId);
    selectedId = id; failedReads.delete(id); actionError = "";
    if (current()?.id !== id) current.set(null);
    return perform(signal => readIds([id], signal));
  }

  function preview() {
    return perform(async signal => {
      const [picked] = await Picker.pickFiles({ filters: [{ name: "OPML", extensions: ["opml", "xml"] }], maxSize: 2 * 1024 * 1024 });
      if (signal.aborted || !picked) return null;
      actionError = "";
      if (!picked.file) throw new Error("文件不能超过 2 MB");
      const xml = await readOpmlFile(picked.file);
      if (signal.aborted) return null;
      const job = await opmlRequest<ImportJob>("/preview?fileName=" + encodeURIComponent(picked.name), { method: "POST", headers: { "Content-Type": "application/xml" }, body: xml, signal });
      if (signal.aborted) return null;
      selectedId = job.id; current.set(job); guidance.set("");
      jobs.update(rows => [job, ...rows.filter(row => row.id !== job.id)].slice(0, 20));
      await loadHistory(signal); // The new preview is selected even if reloading history fails.
      return job;
    });
  }

  function confirm() {
    const id = selectedId;
    if (active.has(id) || failedReads.has(id)) return show(id);
    return perform(async signal => {
      active.set(id, "confirming"); actionError = "";
      try {
        const job = await opmlRequest<ImportJob>("/jobs/" + encodeURIComponent(id) + "/confirm", { method: "POST", signal: lifetime.signal });
        if (signal.aborted && !lifetime.signal.aborted) { observe(job, job.imported); await reconcile(); }
        return job;
      } catch (cause) {
        if (lifetime.signal.aborted) throw cause;
        if (expired(cause)) { stop(); onExpired(); return null; }
        if (!signal.aborted) failedReads.set(id, message(cause));
        return null;
      } finally { if (active.get(id) === "confirming") active.set(id, "verify"); }
    });
  }

  function setVisible(next: boolean) {
    if (lifetime.signal.aborted) return;
    reads.abort(); reads = new AbortController();
    visible = next; needsHistory = next;
    if (next) failedRefresh.set(new Set());
    selectedId = ""; current.set(null); jobs.set([]); guidance.set("");
    actionError = ""; historyError = ""; failedReads.clear();
    schedule();
  }
  function retryRefresh() {
    if (!pending.size) return false;
    if (!busy()) { failedRefresh.set(new Set()); void perform(async () => null); }
    return true;
  }
  return { jobs, current, busy, error, guidance, show, retry, refreshFailed: () => failedRefresh().size > 0, retryRefresh, preview, confirm, setVisible, withSnapshot };
}

export function Opml(props: { controller?: ReturnType<typeof createOpmlController>; onExpired: () => void }) {
  const controller = props.controller ?? createOpmlController(props.onExpired);
  const { jobs, current, busy, error, guidance, show, retry, preview, confirm } = controller;
  const details = signal(false);
  controller.setVisible(true);
  cleanup(() => controller.setVisible(false));
  return <View style={{ gap: 12 }}>
    <Text style={{ color: foreground(), fontSize: 20, fontWeight: "bold" }}>OPML 导入与导出</Text>
    <Action primary label="选择 OPML 文件" onPress={preview} />
    <Link href={new URL("/api/opml", UrlScheme.url()!).href} accessibilityLabel="导出 OPML" style={{ minHeight: 44, justifyContent: "center" }}><Text style={{ color: foreground(), textDecorationLine: "underline" }}>导出 OPML</Text></Link>
    <If when={busy()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>正在处理…</Text></If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text><Action label="重新读取任务" onPress={retry} /></If>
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
