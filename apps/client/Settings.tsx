import { cleanup, Scroll, signal, Text, UrlScheme, View, windowSize } from "nsh";
import { AlertDialog, Avatar, Input } from "nsh/base";
import { Opml } from "./Opml";
import { Action } from "./Action";
import { AvatarCrop } from "./AvatarCrop";
import { TranslationSettings } from "./TranslationSettings";
import { Choice, SectionTabs } from "./Choice";
import { api, RequestError, type Preferences, type Profile } from "./api";
import { appearance, foreground, inputColors, muted, saveAppearance } from "./appearance";

export function Settings(props: { historyOnly?: boolean; onBack: () => void; onExpired: () => void }) {
  const section = signal<"reading" | "profile" | "translation" | "opml">("reading");
  const preferences = signal<Preferences | null>(null);
  const profile = signal<Profile | null>(null);
  const name = signal("");
  const days = signal(30);
  const png = signal<Blob | null>(null);
  const crop = signal(false);
  const busy = signal(false);
  const message = signal("");
  let alive = true;
  cleanup(() => { alive = false; });

  async function run(action: () => Promise<void>, success = "") {
    if (busy()) return;
    busy.set(true); message.set("");
    try { await action(); if (alive) message.set(success); }
    catch (cause) {
      if (!alive) return;
      if (cause instanceof RequestError && cause.status === 401) props.onExpired();
      else message.set(cause instanceof Error ? cause.message : "设置加载失败，请重试");
    } finally { if (alive) busy.set(false); }
  }
  function load() {
    void run(async () => {
      profile.set(null); preferences.set(null); png.set(null); crop.set(false);
      const info = await api.profile();
      if (!alive) return;
      if (props.historyOnly) { profile.set(info); return; }
      const settings = await api.preferences(info.id);
      if (!alive) return;
      preferences.set(settings); days.set(settings.articleRetentionDays);
      profile.set(info); name.set(info.name); crop.set(false); png.set(null);
    });
  }
  function retain() {
    void run(async () => {
      const impact = await api.previewRetention(profile()!.id, days());
      if (!alive) return;
      const shorter = impact.days < impact.previousDays;
      if (shorter) {
        const result = await AlertDialog.show({ title: "保存期限", description: `预计立即清理 ${impact.count} 篇文章。确认缩短为 ${impact.days} 天？`,
          actions: [{ id: "cancel", label: "取消缩短", role: "cancel" }, { id: "save", label: "确认并保存", role: "destructive" }], closeOnEscape: true });
        if (!alive) return;
        if (result.action !== "save") { days.set(preferences()!.articleRetentionDays); return; }
      }
      const result = await api.saveRetention(profile()!.id, impact, shorter);
      if (alive) { preferences.set({ ...preferences()!, ...result }); days.set(result.articleRetentionDays); }
    });
  }
  function avatar() {
    void run(async () => {
      const submitted = png();
      if (!submitted || submitted.size > 1048576) throw new Error("裁剪后的头像超过 1 MB");
      const saved = await api.uploadAvatar(profile()!.id, new Uint8Array(await submitted.arrayBuffer()));
      if (alive) {
        profile.set(saved);
        if (png() === submitted) { crop.set(false); png.set(null); }
      }
    }, "头像已保存");
  }
  const sidebar = () => !props.historyOnly && windowSize().width >= 720;
  const tabs = (vertical: boolean) => <SectionTabs label="个人设置" value={section()} disabled={busy()} vertical={vertical}
    items={[{ value: "profile", title: "个人资料" }, { value: "reading", title: "阅读设置" },
      { value: "translation", title: "翻译设置与历史" }, { value: "opml", title: "订阅导入导出" }]}
    onChange={value => { if (value !== "profile") { crop.set(false); png.set(null); } section.set(value); }} />;
  load();
  return <View style={{ flex: 1, width: "100%", maxWidth: sidebar() ? 920 : 680, alignSelf: "center", gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
      <Text role="header" style={{ color: foreground(), fontWeight: "bold", fontSize: 24 }}>{props.historyOnly ? "翻译历史" : "个人设置"}</Text>
      <Action toolbar label="返回阅读器" onPress={() => { if (!busy()) props.onBack(); }} />
    </View>
    <If when={busy()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">正在处理…</Text></If>
    <If when={!!message()}><Text style={{ color: foreground() }} accessibilityLiveRegion="polite">{message()}</Text></If>
    <View style={{ flex: 1, minHeight: 0, flexDirection: sidebar() ? "row" : "column", gap: sidebar() ? 28 : 8 }}>
      <If when={!props.historyOnly && !!preferences() && !!profile()}>
        <If when={sidebar()} else={tabs(false)}><View style={{ width: 164 }}>{tabs(true)}</View></If>
      </If>
      <Scroll style={{ flex: 1, minWidth: 0 }}><View style={{ gap: 16, paddingBottom: 20 }}>
      <If when={props.historyOnly && !!profile()}><TranslationSettings account={profile()!.id} historyOnly onExpired={props.onExpired} /></If>
      <If when={!props.historyOnly && !!preferences() && !!profile()}>
        <If when={section() === "reading"}><Choice disabled={busy()} accessibilityLabel="外观" value={appearance()} items={[{value:"system",title:"跟随系统"},{value:"light",title:"浅色"},{value:"dark",title:"深色"}]}
          onChange={({value}) => { if (value === "system" || value === "light" || value === "dark") void run(() => saveAppearance(value)); }} />
        <Choice disabled={busy()} accessibilityLabel="文章排序" value={preferences()!.articleSortOrder} items={[{value:"desc",title:"最新发布优先"},{value:"asc",title:"最早发布优先"}]}
          onChange={({value}) => { if (value === "asc" || value === "desc") void run(async () => {
            const result = await api.saveSort(profile()!.id, value);
            if (alive) preferences.set({ ...preferences()!, ...result });
          }, "排序已保存"); }} />
        <View style={{ gap: 6 }}>
          <Choice disabled={busy()} accessibilityLabel="文章保存期限" value={String(days())} items={[7,30,60,90].map(value => ({value:String(value),title:value+" 天"}))}
            onChange={({value}) => days.set(Number(value))} />
          <Text style={{ color: muted() }}>到期文章会从账号和各设备清理，包括未读文章。收藏和稍后阅读持续保留，取消保护后至少保留 7 天。</Text>
        </View>
        <If when={days() !== preferences()!.articleRetentionDays}><Action primary label="保存期限" onPress={retain} /></If>
        </If>
        <If when={section() === "opml"}><Opml onExpired={props.onExpired} /></If>
        <If when={section() === "translation"}><TranslationSettings account={profile()!.id} onExpired={props.onExpired} /></If>
        <If when={section() === "profile"}><Text style={{ color: foreground() }}>{profile()?.email}</Text>
        <Input accessibilityLabel="显示名称" value={name()} maxLength={40} readonly={busy()} onChange={({value}) => name.set(value)} style={{ height:44, padding:8, ...inputColors() }} />
        <If when={!!name().trim() && name().trim() !== profile()?.name}><Action label="保存名称" onPress={() => run(async () => {
          const saved = await api.rename(profile()!.id, name().trim()); if (alive) { profile.set(saved); name.set(saved.name); }
        }, "名称已保存")} /></If>
        <If when={!!profile()?.image}><Avatar src={new URL(profile()!.image!, UrlScheme.url()!).href} name={profile()?.name} accessibilityLabel="当前头像" style={{width:80,height:80,borderRadius:40,overflow:"hidden"}} />
          <Action label="移除头像" onPress={() => run(async () => { const saved = await api.removeAvatar(profile()!.id); if (alive) profile.set(saved); }, "头像已移除")} /></If>
        <Action label={crop() ? "取消更新头像" : "更新头像"} onPress={() => { if (!busy()) { crop.set(!crop()); png.set(null); } }} />
        <If when={crop()}><AvatarCrop onPreview={value => png.set(value)} /><If when={!!png()}><Action primary label="保存头像" onPress={avatar} /></If>
        </If></If>
      </If>
      <If when={!props.historyOnly || !profile()}><Action toolbar label="重新加载设置" onPress={load} /></If>
      </View></Scroll>
    </View>
  </View>;
}
