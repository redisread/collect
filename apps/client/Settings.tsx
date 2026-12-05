import { foreground, inputColors } from "./appearance";
import { cleanup, Image, Scroll, signal, Text, UrlScheme, View } from "nsh";
import { Input } from "nsh/base";
import { Action } from "./Action";
import { AvatarCrop } from "./AvatarCrop";
import { TranslationSettings } from "./TranslationSettings";
import { Choice } from "./Choice";
import { api, RequestError, type Preferences, type Profile, type RetentionPreview } from "./api";
import { appearance, saveAppearance } from "./appearance";

export function Settings(props: { historyOnly?: boolean; onBack: () => void; onExpired: () => void }) {
  const section = signal<"reading" | "profile" | "translation">("reading");
  const preferences = signal<Preferences | null>(null);
  const profile = signal<Profile | null>(null);
  const name = signal("");
  const days = signal(30);
  const preview = signal<RetentionPreview | null>(null);
  const png = signal("");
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
      preview.set(null);
      if (cause instanceof RequestError && cause.status === 401) props.onExpired();
      else message.set(cause instanceof Error ? cause.message : "设置加载失败，请重试");
    } finally { if (alive) busy.set(false); }
  }
  function load() {
    void run(async () => {
      profile.set(null); preferences.set(null); png.set(""); crop.set(false);
      const info = await api.profile();
      if (!alive) return;
      if (props.historyOnly) { profile.set(info); return; }
      const settings = await api.preferences(info.id);
      if (!alive) return;
      preferences.set(settings); days.set(settings.articleRetentionDays);
      profile.set(info); name.set(info.name); preview.set(null); crop.set(false); png.set("");
    });
  }
  function retain(confirmed: boolean) {
    void run(async () => {
      const impact = confirmed ? preview() : await api.previewRetention(profile()!.id, days());
      if (!alive || !impact) return;
      if (!confirmed && impact.days < impact.previousDays) { preview.set(impact); return; }
      const result = await api.saveRetention(profile()!.id, impact, confirmed);
      if (!alive) return;
      preferences.set({ ...preferences()!, ...result }); days.set(result.articleRetentionDays); preview.set(null);
    });
  }
  function avatar() {
    void run(async () => {
      const submitted = png();
      const encoded = submitted.slice("data:image/png;base64,".length);
      if (!encoded || encoded.length > Math.ceil(1048576 / 3) * 4) throw new Error("裁剪后的头像超过 1 MB");
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const saved = await api.uploadAvatar(profile()!.id, bytes);
      if (alive) {
        profile.set(saved);
        if (png() === submitted) { crop.set(false); png.set(""); }
      }
    }, "头像已保存");
  }
  load();
  return <View style={{ flex: 1, gap: 8 }}>
    <Action label="返回阅读器" onPress={() => { if (!busy()) props.onBack(); }} />
    <Text style={{ color: foreground(), fontWeight: "bold", fontSize: 22 }}>{props.historyOnly ? "翻译历史" : "个人设置"}</Text>
    <If when={busy()}><Text style={{color:foreground()}} accessibilityLiveRegion="polite">正在处理…</Text></If>
    <If when={!!message()}><Text style={{color:foreground()}} accessibilityLiveRegion="polite">{message()}</Text></If>
    <Scroll style={{ flex: 1 }}><View style={{ gap: 10 }}>
      <If when={!props.historyOnly || !profile()}><Action label="重新加载设置" onPress={load} /></If>
      <If when={props.historyOnly && !!profile()}><TranslationSettings account={profile()!.id} historyOnly onExpired={props.onExpired} /></If>
      <If when={!props.historyOnly && !!preferences() && !!profile()}>
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Action label="阅读设置" onPress={() => { if (!busy()) { crop.set(false); png.set(""); section.set("reading"); } }} />
          <Action label="翻译设置与历史" onPress={() => { if (!busy()) { crop.set(false); png.set(""); section.set("translation"); } }} />
          <Action label="个人资料" onPress={() => { if (!busy()) section.set("profile"); }} />
        </View>
        <If when={section() === "reading"}><Choice accessibilityLabel="外观" value={appearance()} items={[{value:"system",title:"跟随系统"},{value:"light",title:"浅色"},{value:"dark",title:"深色"}]}
          onChange={({value}) => { if (value === "system" || value === "light" || value === "dark") void run(() => saveAppearance(value)); }} />
        <Choice accessibilityLabel="文章排序" value={preferences()!.articleSortOrder} items={[{value:"desc",title:"最新发布优先"},{value:"asc",title:"最早发布优先"}]}
          onChange={({value}) => { if (value === "asc" || value === "desc") void run(async () => {
            const result = await api.saveSort(profile()!.id, value);
            if (alive) preferences.set({ ...preferences()!, ...result });
          }, "排序已保存"); }} />
        <Text style={{color:foreground()}}>到期文章会从账号和各设备清理，包括未读文章。收藏和稍后阅读持续保留，取消保护后至少保留 7 天。</Text>
        <Choice accessibilityLabel="文章保存期限" value={String(days())} items={[7,30,60,90].map(value => ({value:String(value),title:value+" 天"}))}
          onChange={({value}) => { if (!busy()) { days.set(Number(value)); preview.set(null); } }} />
        <If when={days() !== preferences()!.articleRetentionDays && !preview()}><Action label="保存期限" onPress={() => retain(false)} /></If>
        <If when={!!preview()}><Text style={{color:foreground()}}>预计立即清理 {preview()?.count} 篇文章。确认缩短为 {preview()?.days} 天？</Text>
          <Action label="确认并保存" onPress={() => retain(true)} /><Action label="取消缩短" onPress={() => { if (!busy()) { preview.set(null); days.set(preferences()!.articleRetentionDays); } }} /></If>
        </If>
        <If when={section() === "translation"}><TranslationSettings account={profile()!.id} onExpired={props.onExpired} /></If>
        <If when={section() === "profile"}><Text style={{color:foreground()}}>{profile()?.email}</Text>
        <Input accessibilityLabel="显示名称" value={name()} maxLength={40} readonly={busy()} onChange={({value}) => name.set(value)} style={{ height:44, padding:8, ...inputColors() }} />
        <If when={!!name().trim() && name().trim() !== profile()?.name}><Action label="保存名称" onPress={() => run(async () => {
          const saved = await api.rename(profile()!.id, name().trim()); if (alive) { profile.set(saved); name.set(saved.name); }
        }, "名称已保存")} /></If>
        <If when={!!profile()?.image}><Image src={new URL(profile()!.image!, UrlScheme.url()!).href} accessibilityLabel="当前头像" style={{width:80,height:80}} />
          <Action label="移除头像" onPress={() => run(async () => { const saved = await api.removeAvatar(profile()!.id); if (alive) profile.set(saved); }, "头像已移除")} /></If>
        <Action label={crop() ? "取消更新头像" : "更新头像"} onPress={() => { if (!busy()) { crop.set(!crop()); png.set(""); } }} />
        <If when={crop()}><If when={!!png()}><Action label="保存头像" onPress={avatar} /></If><AvatarCrop onPreview={value => { png.set(value.startsWith("data:image/png;base64,") ? value : ""); }} />
        </If></If>
      </If>
    </View></Scroll>
  </View>;
}
