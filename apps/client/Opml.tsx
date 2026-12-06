import { foreground } from "./appearance";
import { cleanup, Picker, signal, Text, UrlScheme, View } from "nsh";
import { Collapsible, Link } from "nsh/base";
import { OpmlRequestError, opmlRequest, readOpmlFile, type ImportJob, type ImportSummary } from "../../frontend/src/lib/opml-import";
import { Action } from "./Action";

const labels = { preview: "待确认", running: "导入中", completed: "已完成", ready: "可新增", pending: "待处理", processing: "抓取中", imported: "已新增", skipped: "跳过", failed: "失败" };

type RefreshImports = (jobIds: string[]) => Promise<boolean>;
// Each mounted subscriptions catalogue owns its watches, including across OPML tab changes.
const catalogueWatches = new WeakMap<RefreshImports, { running: Set<string>; pending: Set<string> }>();

export function Opml(props: { onImported?: RefreshImports; onExpired: () => void }) {
  const owner = props.onImported;
  const watch = (owner && catalogueWatches.get(owner)) ?? { running: new Set<string>(), pending: new Set<string>() };
  if (owner) catalogueWatches.set(owner, watch);
  const jobs = signal<ImportSummary[]>([]);
  const current = signal<ImportJob | null>(null);
  const error = signal("");
  const guidance = signal("");
  const busy = signal(false);
  const details = signal(false);
  let retry: () => void = () => history();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lifetime = new AbortController();
  cleanup(() => { lifetime.abort(); clearTimeout(timer); });

  function readJob(id: string) {
    return opmlRequest<ImportJob>("/jobs/" + encodeURIComponent(id), { signal: lifetime.signal });
  }

  function observe(row: ImportSummary, imported?: number) {
    if (row.status === "running") watch.running.add(row.id);
    else watch.running.delete(row.id);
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

  async function perform(action: () => Promise<ImportJob | null>) {
    if (busy() || lifetime.signal.aborted) return;
    clearTimeout(timer);
    busy.set(true); error.set("");
    try {
      const job = await action();
      if (lifetime.signal.aborted || !job) return;
      const previous = current();
      const justCompleted = previous?.id === job.id && previous.status !== "completed";
      guidance.set(""); current.set(job); retry = () => show(job.id);
      jobs.update(rows => [job, ...rows.filter(row => row.id !== job.id)].slice(0, 20));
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
      if (cause instanceof OpmlRequestError && cause.status === 401) props.onExpired();
      else error.set(cause instanceof Error ? cause.message : "导入任务读取失败");
    } finally {
      if (!lifetime.signal.aborted) {
        busy.set(false);
        const job = current();
        if (!error()) {
          if ([...watch.running].some(id => id !== job?.id)) {
            timer = setTimeout(() => history(true), 1800);
          } else if (job?.status === "running") timer = setTimeout(() => show(job.id), 1800);
        }
      }
    }
  }

  function show(id: string) {
    if (busy()) return;
    retry = () => show(id);
    if (current()?.id !== id) current.set(null);
    void perform(() => readJob(id));
  }

  async function readDisplacedJobs(recent: ImportSummary[], selectedId?: string) {
    // The selected detail has its own read. Only fetch other watches missing from the latest 20.
    for (const id of watch.running) {
      if (id === selectedId || recent.some(row => row.id === id)) continue;
      try {
        const job = await readJob(id);
        if (lifetime.signal.aborted) return;
        observe(job, job.imported);
      } catch (cause) {
        if (lifetime.signal.aborted) return;
        if (!(cause instanceof OpmlRequestError && cause.status === 404)) throw cause;
        watch.running.delete(id);
      }
    }
  }

  function history(keepSelection = false) {
    return perform(async () => {
      retry = () => history(keepSelection);
      const recent = await opmlRequest<ImportSummary[]>("/jobs", { signal: lifetime.signal });
      if (lifetime.signal.aborted) return null;
      jobs.set(recent);
      for (const row of recent) observe(row);
      const selected = keepSelection ? current() : null;
      const id = selected?.id ?? recent[0]?.id;
      const summary = recent.find(row => row.id === id);
      try {
        await readDisplacedJobs(recent, id);
        if (lifetime.signal.aborted) return null;
        if (selected && selected.status !== "running" && (!summary || summary.status === selected.status)) {
          observe(selected, selected.imported);
          retry = () => show(selected.id);
        } else if (id) return await readJob(id);
      } catch (cause) {
        // One failed detail read does not invalidate completions already observed in this batch.
        if (!lifetime.signal.aborted && !(cause instanceof OpmlRequestError && cause.status === 401)) await reconcileImports();
        throw cause;
      }
      await reconcileImports();
      return null;
    });
  }

  function preview() {
    return perform(async () => {
      const [picked] = await Picker.pickFiles({ filters: [{ name: "OPML", extensions: ["opml", "xml"] }], maxSize: 2 * 1024 * 1024 });
      if (lifetime.signal.aborted || !picked) return null;
      current.set(null); retry = () => history();
      if (!picked.file) throw new Error("文件不能超过 2 MB");
      const xml = await readOpmlFile(picked.file);
      if (lifetime.signal.aborted) return null;
      return opmlRequest("/preview?fileName=" + encodeURIComponent(picked.name), { method: "POST", headers: { "Content-Type": "application/xml" }, body: xml });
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
      <If when={current()?.status === "preview" && !!current()?.ready}><Action label="确认导入" onPress={() => perform(() => opmlRequest("/jobs/" + encodeURIComponent(current()!.id) + "/confirm", { method: "POST" }))} /></If>
      <Collapsible open={details()} content={<If when={details()}><View style={{ gap: 8 }}>
        <Each of={current()?.items ?? []}>{item => <Text style={{ color: foreground() }}>{item().title || item().feedUrl} · {labels[item().status]} {item().message ?? ""}</Text>}</Each>
      </View></If>}>
        <Action toolbar expanded={details()} label={details() ? "收起条目明细" : "查看条目明细"} onPress={() => details.set(!details())} />
      </Collapsible>
    </If>
  </View>;
}
