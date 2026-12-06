import { host, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Action } from "../client/Action";
import { PhotoAvatar } from "./PhotoAvatar";
import { Choice } from "../client/Choice";
import {
  divider,
  foreground,
  inputColors,
  muted,
  selection,
} from "../client/appearance";

type Preferences = {
  hasAvatar: boolean;
  name: string;
  email: string;
  appearance: string;
  sort: string;
  days: number;
  language: string;
};
type ImportJob = {
  id: string;
  status: string;
  total: number;
  imported: number;
  skipped: number;
  failed: number;
};
type Preview = { days: number; previousDays: number; count: number };
const languages = [
  { value: "zh-CN", title: "简体中文" },
  { value: "zh-TW", title: "繁體中文" },
  { value: "en", title: "English" },
  { value: "ja", title: "日本語" },
];
const periods = [7, 30, 60, 90].map((days) => ({
  value: String(days),
  title: days === 7 ? "一周" : `${days} 天`,
}));
const appearances = [
  { value: "system", title: "跟随系统" },
  { value: "light", title: "浅色" },
  { value: "dark", title: "深色" },
];

export function Settings(props: { onBack: () => void }) {
  const prefs = signal<Preferences | null>(null);
  const page = signal<"main" | "profile" | "retention">("main");
  const sortOpen = signal(false);
  const job = signal<ImportJob | null>(null);
  const logout = signal(false);
  const name = signal("");
  const days = signal(30);
  const preview = signal<Preview | null>(null);
  const busy = signal(false);
  const message = signal("");
  const send = <T,>(operation: string, fields = {}) =>
    host.call<T>("settings", { operation, ...fields });
  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    message.set("");
    try {
      await action();
    } catch (e) {
      message.set(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      busy.set(false);
    }
  }
  function update(operation: string, value: string) {
    void run(async () => {
      prefs.set(await send<Preferences>(operation, { value }));
    });
  }
  async function saveRetention(confirmed: boolean) {
    const result = confirmed
      ? preview()
      : await send<Preview>("retentionPreview", { days: days() });
    if (!result) return;
    if (!confirmed && result.days < result.previousDays) {
      preview.set(result);
      return;
    }
    prefs.set(
      await send<Preferences>("retentionSave", { ...result, confirmed }),
    );
    preview.set(null);
    message.set("保存期限已同步");
  }
  function back() {
    if (busy()) return;
    if (page() === "main") props.onBack();
    else {
      page.set("main");
      preview.set(null);
      message.set("");
    }
  }
  const load = () =>
    run(async () => {
      prefs.set(await send<Preferences>("get"));
    });
  void load();
  return (
    <Scroll keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
      <View style={{ gap: 10, paddingBottom: 24 }}>
        <Action
          toolbar
          label={page() === "main" ? "返回阅读器" : "返回设置"}
          onPress={back}
        />
        <Text
          role="header"
          style={{ fontSize: 28, fontWeight: 600, color: foreground() }}
        >
          {page() === "profile"
            ? "个人资料"
            : page() === "retention"
              ? "文章保存期限"
              : "设置"}
        </Text>
        <If when={!!message()}>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: foreground() }}
          >
            {message()}
          </Text>
        </If>
        <If when={!prefs() && !busy()}>
          <Action label="重新加载设置" onPress={() => void load()} />
        </If>
        <If when={!!prefs() && page() === "main"}>
          <Text style={{ color: muted() }}>{prefs()?.email}</Text>
          <Action
            label="个人资料"
            onPress={() => {
              const cached = prefs()!.name;
              name.set(cached);
              page.set("profile");
              void run(async () => {
                const current = await send<Preferences>("profile");
                prefs.set(current);
                if (name() === cached) name.set(current.name);
              });
            }}
          />
          <Text style={{ color: muted() }}>外观</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
            <Each of={appearances} key={(mode) => mode.value}>
              {(mode) => (
                <Button
                  testID={"appearance-" + mode().value}
                  accessibilityLabel={mode().title}
                  selected={prefs()?.appearance === mode().value}
                  disabled={busy()}
                  style={{
                    minHeight: 44,
                    justifyContent: "center",
                    paddingHorizontal: 12,
                    borderRadius: 6,
                  }}
                  selectedStyle={{ backgroundColor: selection() }}
                  onPress={() => update("appearance", mode().value)}
                >
                  <Text style={{ color: foreground() }}>{mode().title}</Text>
                </Button>
              )}
            </Each>
          </View>
          <Action
            expanded={sortOpen()}
            label={
              "文章排序, " +
              (prefs()?.sort === "asc" ? "最早发布优先" : "最新发布优先")
            }
            onPress={() => sortOpen.set(!sortOpen())}
          />
          <If when={sortOpen()}>
            <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
              <Action
                toolbar
                label="最新发布优先"
                onPress={() => {
                  sortOpen.set(false);
                  update("sort", "desc");
                }}
              />
              <Action
                toolbar
                label="最早发布优先"
                onPress={() => {
                  sortOpen.set(false);
                  update("sort", "asc");
                }}
              />
            </View>
          </If>
          <Choice
            accessibilityLabel="翻译语言"
            items={languages}
            value={prefs()?.language ?? "zh-CN"}
            disabled={busy()}
            onChange={({ value }) => update("language", value)}
          />
          <Action
            label="文章保存期限"
            onPress={() => {
              days.set(prefs()!.days);
              page.set("retention");
              void run(async () => {
                const current = await send<number>("retention");
                days.set(current);
                prefs.set({ ...prefs()!, days: current });
              });
            }}
          />
          <Text style={{ color: muted() }}>订阅文件</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            <Action
              toolbar
              label="导入 OPML"
              onPress={() =>
                void run(async () => {
                  const imported = await send<ImportJob | null>("importOPML");
                  if (imported) job.set(imported);
                })
              }
            />
            <Action
              toolbar
              label="导出 OPML"
              onPress={() =>
                void run(async () => {
                  await send("exportOPML");
                })
              }
            />
          </View>
          <If when={!!job()}>
            <Text style={{ color: foreground() }}>
              {job()?.total} 个条目 · 已导入 {job()?.imported} · 跳过{" "}
              {job()?.skipped} · 失败 {job()?.failed}
            </Text>
            <If when={job()?.status === "completed"}>
              <Text accessibilityLiveRegion="polite" style={{ color: foreground() }}>
                导入完成，请返回阅读器点按“同步”刷新订阅列表。
              </Text>
            </If>
            <Action
              label={job()?.status === "preview" ? "确认导入" : "刷新导入进度"}
              onPress={() =>
                void run(async () => {
                  const current = job()!;
                  job.set(
                    await send<ImportJob>(
                      current.status === "preview"
                        ? "confirmOPML"
                        : "refreshOPML",
                      { value: current.id },
                    ),
                  );
                })
              }
            />
          </If>
          <View style={{ borderTopWidth: 1, borderColor: divider() }}>
            <Action toolbar label="退出登录" onPress={() => logout.set(true)} />
          </View>
          <If when={logout()}>
            <Text style={{ color: foreground() }}>
              退出当前账号？尚未同步的修改将在下次登录后继续同步。
            </Text>
            <Action
              label="确认退出"
              onPress={() =>
                void run(async () => {
                  await send("logout");
                })
              }
            />
            <Action label="取消退出" onPress={() => logout.set(false)} />
          </If>
        </If>
        <If when={page() === "profile"}>
          <Text style={{ color: muted() }}>{prefs()?.email}</Text>
          <Input
            accessibilityLabel="显示名称"
            placeholder="显示名称"
            value={name()}
            maxLength={40}
            onChange={({ value }) => name.set(value)}
            style={{ minHeight: 44, padding: 8, ...inputColors() }}
          />
          <Action
            label="保存名称"
            onPress={() => {
              if (name().trim())
                void run(async () => {
                  prefs.set(
                    await send<Preferences>("name", { value: name().trim() }),
                  );
                  name.set(prefs()!.name);
                  message.set("已保存");
                });
            }}
          />
          <PhotoAvatar
            hasAvatar={prefs()?.hasAvatar ?? false}
            onSaved={(hasAvatar) => prefs.set({ ...prefs()!, hasAvatar })}
          />
        </If>
        <If when={page() === "retention"}>
          <Choice
            accessibilityLabel="保存期限"
            value={String(days())}
            items={periods}
            disabled={busy()}
            onChange={({ value }) => {
              days.set(Number(value));
              preview.set(null);
            }}
          />
          <Text style={{ color: muted() }}>
            从首次采集起计算，到期清理普通文章，包括未读文章。收藏和稍后阅读持续保留，取消保护后至少保留
            7 天。
          </Text>
          <If when={!preview() && days() !== prefs()?.days}>
            <Action
              label="保存期限"
              onPress={() => void run(() => saveRetention(false))}
            />
          </If>
          <If when={!!preview()}>
            <Text style={{ color: foreground() }}>
              预计清理 {preview()?.count} 篇文章，确认缩短期限？
            </Text>
            <Action
              label="确认并保存"
              onPress={() => void run(() => saveRetention(true))}
            />
            <Action label="取消" onPress={() => preview.set(null)} />
          </If>
        </If>
      </View>
    </Scroll>
  );
}
