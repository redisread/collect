import { foreground } from "./appearance";
import { cleanup, Picker, signal, Text, UrlScheme, View } from "nsh";
import { Collapsible, Link } from "nsh/base";
import { OpmlRequestError, opmlRequest, readOpmlFile, type ImportJob, type ImportSummary } from "../../frontend/src/lib/opml-import";
import { Action } from "./Action";

const labels = { preview: "待确认", running: "导入中", completed: "已完成", ready: "可新增", pending: "待处理", processing: "抓取中", imported: "已新增", skipped: "跳过", failed: "失败" };

export function Opml(props: { onImported?: (jobIds: string[]) => Promise<boolean>; onExpired: () => void }) {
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

  function reconcileImports(recent: ImportSummary[], detail?: ImportJob) {
    if (!props.onImported) return;
    // History has no item counts. Only the selected detail can rule out zero additions.
    const ids = recent.filter(row => row.status === "completed" && row.id !== detail?.id).map(row => row.id);
    if (detail?.status === "completed" && detail.imported > 0) ids.push(detail.id);
    if (ids.length) return props.onImported(ids);
  }

  async function perform(action: () => Promise<ImportJob | null>, includeHistory = false) {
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
      const refreshed = await reconcileImports(includeHistory ? jobs() : [], job);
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
          if (jobs().some(row => row.status === "running" && row.id !== job?.id)) {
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

  function history(keepSelection = false) {
    return perform(async () => {
      retry = () => history(keepSelection);
      const recent = await opmlRequest<ImportSummary[]>("/jobs", { signal: lifetime.signal });
      if (lifetime.signal.aborted) return null;
      jobs.set(recent);
      const selected = keepSelection ? current() : null;
      const summary = recent.find(row => row.id === selected?.id);
      if (selected && selected.status !== "running" && (!summary || summary.status === selected.status)) {
        await reconcileImports(recent, selected);
        retry = () => show(selected.id);
        return null;
      }
      const id = selected?.id ?? recent[0]?.id;
      if (!id) return null;
      try { return await readJob(id); }
      catch (cause) {
        // A failed detail read does not invalidate the completions already returned by history.
        if (!lifetime.signal.aborted && !(cause instanceof OpmlRequestError && cause.status === 401)) await reconcileImports(recent);
        throw cause;
      }
    }, true);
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
