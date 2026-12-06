import { foreground } from "./appearance";
import { cleanup, Picker, signal, Text, UrlScheme, View } from "nsh";
import { Collapsible, Link } from "nsh/base";
import { OpmlRequestError, opmlRequest, readOpmlFile, type ImportJob, type ImportSummary } from "../../frontend/src/lib/opml-import";
import { Action } from "./Action";

const labels = { preview: "待确认", running: "导入中", completed: "已完成", ready: "可新增", pending: "待处理", processing: "抓取中", imported: "已新增", skipped: "跳过", failed: "失败" };

export function Opml(props: { onImported?: () => void; onExpired: () => void }) {
  const jobs = signal<ImportSummary[]>([]);
  const current = signal<ImportJob | null>(null);
  const error = signal("");
  const busy = signal(false);
  const details = signal(false);
  let retryId = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let alive = true;
  cleanup(() => { alive = false; generation++; clearTimeout(timer); });

  async function perform(action: () => Promise<ImportJob | null>) {
    if (busy()) return;
    const ticket = ++generation;
    clearTimeout(timer);
    busy.set(true); error.set("");
    try {
      const job = await action();
      if (ticket !== generation || !job) return;
      current.set(job); retryId = job.id;
      jobs.update(rows => [job, ...rows.filter(row => row.id !== job.id)].slice(0, 20));
      if (job.status === "completed") props.onImported?.();
    } catch (cause) {
      if (ticket === generation && cause instanceof OpmlRequestError && cause.status === 401) props.onExpired();
      else if (ticket === generation) error.set(cause instanceof Error ? cause.message : "导入任务读取失败");
    } finally {
      if (ticket === generation) {
        busy.set(false);
        const job = current();
        if (job?.status === "running" && !error()) timer = setTimeout(() => show(job.id), 1800);
      }
    }
  }

  function show(id: string) {
    if (busy()) return;
    retryId = id;
    if (current()?.id !== id) current.set(null);
    void perform(() => opmlRequest("/jobs/" + encodeURIComponent(id)));
  }

  function history() {
    return perform(async () => {
      const recent = await opmlRequest<ImportSummary[]>("/jobs");
      if (!alive) return null;
      jobs.set(recent);
      return recent[0] ? opmlRequest<ImportJob>("/jobs/" + encodeURIComponent(recent[0].id)) : null;
    });
  }

  function preview() {
    return perform(async () => {
      const [picked] = await Picker.pickFiles({ filters: [{ name: "OPML", extensions: ["opml", "xml"] }], maxSize: 2 * 1024 * 1024 });
      if (!alive || !picked) return null;
      current.set(null); retryId = "";
      if (!picked.file) throw new Error("文件不能超过 2 MB");
      const xml = await readOpmlFile(picked.file);
      if (!alive) return null;
      return opmlRequest("/preview?fileName=" + encodeURIComponent(picked.name), { method: "POST", headers: { "Content-Type": "application/xml" }, body: xml });
    });
  }

  void history();
  return <View style={{ gap: 12 }}>
    <Text style={{ color: foreground(), fontSize: 20, fontWeight: "bold" }}>OPML 导入与导出</Text>
    <Action primary label="选择 OPML 文件" onPress={preview} />
    <Link href={new URL("/api/opml", UrlScheme.url()!).href} accessibilityLabel="导出 OPML" style={{ minHeight: 44, justifyContent: "center" }}><Text style={{ color: foreground(), textDecorationLine: "underline" }}>导出 OPML</Text></Link>
    <If when={busy()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>正在处理…</Text></If>
    <If when={!!error()}><Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>{error()}</Text><Action label="重新读取任务" onPress={() => retryId ? show(retryId) : history()} /></If>
    <Each of={jobs()}>{job => <Action label={job().fileName + " · " + labels[job().status]} onPress={() => show(job().id)} />}</Each>
    <If when={!!current()}>
      <Text style={{ color: foreground(), fontWeight: "bold" }}>{current()?.fileName} · {current() ? labels[current()!.status] : ""}</Text>
      <Text style={{ color: foreground() }}>共 {current()?.total} 项，可新增 {current()?.ready}，已新增 {current()?.imported}，跳过 {current()?.skipped}，失败 {current()?.failed}</Text>
      <If when={current()?.status === "preview" && !!current()?.ready}><Action label="确认导入" onPress={() => perform(() => opmlRequest("/jobs/" + encodeURIComponent(current()!.id) + "/confirm", { method: "POST" }))} /></If>
      <Collapsible open={details()} content={<If when={details()}><View style={{ gap: 8 }}>
        <Each of={current()?.items ?? []}>{item => <Text style={{ color: foreground() }}>{item().title || item().feedUrl} · {labels[item().status]} {item().message ?? ""}</Text>}</Each>
      </View></If>}>
        <Action toolbar expanded={details()} label={details() ? "收起条目明细" : "查看条目明细"} onPress={() => details.set(!details())} />
      </Collapsible>
    </If>
  </View>;
}
