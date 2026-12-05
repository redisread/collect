import { foreground, inputColors } from "./appearance";
import { cleanup, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { SUPPORTED_LANGUAGES } from "../../api/src/config/languages";
import type { TranslationHistoryResponse } from "../../frontend/src/lib/types";
import { api, RequestError } from "./api";
import { Action } from "./Action";
import { Choice } from "./Choice";
import { translations, type AiProfile } from "./translation";

export function TranslationSettings(props: { historyOnly?: boolean; account: string; onExpired: () => void }) {
  const account = props.account;
  const language = signal("");
  const profiles = signal<AiProfile[]>([]);
  const active = signal("");
  const history = signal<TranslationHistoryResponse | null>(null);
  const form = signal(false),
    editing = signal<AiProfile | null>(null);
  const kind = signal<AiProfile["kind"]>("openai-compatible");
  const name = signal(""),
    model = signal(""),
    url = signal(""),
    key = signal("");
  const confirm = signal(""),
    message = signal(""),
    busy = signal(false);
  let alive = true;
  cleanup(() => {
    alive = false;
    key.set("");
  });
  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    message.set("");
    try {
      await action();
    } catch (e) {
      if (!alive) return;
      if (e instanceof RequestError && e.status === 401) props.onExpired();
      else message.set(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      if (alive) busy.set(false);
    }
  }
  async function services() {
    const result = await translations.providers(account);
    if (alive) {
      profiles.set(result.profiles);
      active.set(result.activeProfileId ?? "");
    }
  }
  async function page(n: number) {
    const result = await translations.history(account, n);
    if (alive) history.set(result);
  }
  function load() {
    return run(async () => {
      if (props.historyOnly) { await page(1); return; }
      const settings = await api.preferences(account);
      if (alive) language.set(settings.translationTargetLanguage);
      await Promise.all([services(), page(1)]);
    });
  }
  function edit(profile?: AiProfile) {
    editing.set(profile ?? null);
    name.set(profile?.name ?? "");
    model.set(profile?.model ?? "");
    url.set(profile?.baseUrl ?? "");
    key.set("");
    kind.set(profile?.kind ?? "openai-compatible");
    confirm.set("");
    form.set(true);
  }
  function save() {
    return run(async () => {
      const old = editing();
      if (
        !name().trim() ||
        !url().trim() ||
        !model().trim() ||
        (!key() && (!old || old.baseUrl !== url().trim()))
      )
        throw new Error("请填写名称、服务地址、模型和所需密钥");
      await translations.save(account, old?.id ?? "", {
        name: name().trim(),
        kind: kind(),
        baseUrl: url().trim(),
        model: model().trim(),
        apiKey: key() || undefined,
        revision: old?.revision,
        updatedAt: old?.updatedAt,
      });
      if (alive) {
        key.set("");
        form.set(false);
      }
      await services();
    });
  }
  void load();
  return (
    <View style={{ gap: 8 }}>
      <If when={busy()}>
        <Text style={{ color: foreground() }}>正在处理…</Text>
      </If>
      <If when={!!message()}>
        <Text style={{ color: foreground() }} accessibilityLiveRegion="polite">{message()}</Text>
      </If>
      <Action label={props.historyOnly ? "刷新翻译历史" : "刷新翻译设置"} onPress={load} />
      <If when={!busy()}>
        <If when={!props.historyOnly}><Choice
          accessibilityLabel="翻译目标语言"
          value={language()}
          items={SUPPORTED_LANGUAGES.map((l) => ({ value: l.code, title: l.label }))}
          onChange={({ value }) =>
            run(async () => {
              await translations.language(account, value);
              if (alive) language.set(value);
            })
          }
        />
        <Choice
          accessibilityLabel="翻译服务"
          value={active()}
          items={[
            { value: "", title: "默认翻译" },
            ...profiles().map((p) => ({ value: p.id, title: p.name })),
          ]}
          onChange={({ value }) =>
            run(async () => {
              await translations.activate(account, value || null);
              await services();
            })
          }
        />
        <If when={!form()}>
          <Action label="添加翻译服务" onPress={() => edit()} />
          <Each of={profiles()} key={(p) => p.id}>
            {(p) => (
              <View style={{ gap: 4 }}>
                <Text style={{ color: foreground() }}>
                  {p().name} · {p().model}
                </Text>
                <Action label={"编辑 " + p().name} onPress={() => edit(p())} />
                <Action
                  label={"测试 " + p().name}
                  onPress={() =>
                    run(async () => {
                      const result = await translations.test(account, p().id);
                      if (alive) message.set(result.text);
                    })
                  }
                />
                <Action label={"删除 " + p().name} onPress={() => confirm.set(p().id)} />
                <If when={confirm() === p().id}>
                  <Action
                    label="确认删除服务"
                    onPress={() =>
                      run(async () => {
                        await translations.remove(account, p().id);
                        confirm.set("");
                        await services();
                      })
                    }
                  />
                  <Action label="取消删除" onPress={() => confirm.set("")} />
                </If>
              </View>
            )}
          </Each>
        </If>
        <If when={form()}>
          <Choice
            accessibilityLabel="服务类型"
            value={kind()}
            items={[
              { value: "openai-compatible", title: "OpenAI 兼容" },
              { value: "deepseek", title: "DeepSeek" },
            ]}
            onChange={({ value }) => {
              kind.set(value === "deepseek" ? "deepseek" : "openai-compatible");
              if (value === "deepseek") {
                url.set("https://api.deepseek.com");
                if (!name()) name.set("DeepSeek");
                model.set("deepseek-flash");
              }
            }}
          />
          <Input style={inputColors()}
            accessibilityLabel="服务名称"
            placeholder="服务名称"
            value={name()}
            onChange={({ value }) => name.set(value)}
          />
          <Input style={inputColors()}
            accessibilityLabel="服务地址"
            placeholder="HTTPS API 地址"
            value={url()}
            onChange={({ value }) => url.set(value)}
          />
          <Input style={inputColors()}
            accessibilityLabel="模型名称"
            placeholder="模型名称"
            value={model()}
            onChange={({ value }) => model.set(value)}
          />
          <Input style={inputColors()}
            accessibilityLabel="API 密钥"
            placeholder={editing() ? "留空保留已有密钥" : "API 密钥"}
            masked
            value={key()}
            onChange={({ value }) => key.set(value)}
          />
          <Action label="保存翻译服务" onPress={save} />
          <Action
            label="取消编辑"
            onPress={() => {
              key.set("");
              form.set(false);
            }}
          />
        </If>
        </If><If when={!!history()}>
          <Text style={{ color: foreground() }}>翻译历史 · 共 {history()?.total} 条</Text>
          <Each of={history()?.items ?? []} key={(r) => r.id}>
            {(r) => (
              <View>
                <Text style={{ color: foreground() }}>
                  {r().articleTitle || "未命名文章"} · {r().targetLang} · {r().translatedAt}
                </Text>
                <Action label="删除记录" onPress={() => confirm.set(r().id)} />
                <If when={confirm() === r().id}>
                  <Action
                    label="确认删除记录"
                    onPress={() =>
                      run(async () => {
                        await translations.forget(account, r().id);
                        confirm.set("");
                        await page(
                          Math.min(history()!.page, Math.max(1, Math.ceil((history()!.total - 1) / 20))),
                        );
                      })
                    }
                  />
                  <Action label="取消删除" onPress={() => confirm.set("")} />
                </If>
              </View>
            )}
          </Each>
          <If when={(history()?.page ?? 1) > 1}>
            <Action label="上一页记录" onPress={() => run(() => page(history()!.page - 1))} />
          </If>
          <If when={(history()?.page ?? 1) * 20 < (history()?.total ?? 0)}>
            <Action label="下一页记录" onPress={() => run(() => page(history()!.page + 1))} />
          </If>
        </If>
      </If>
    </View>
  );
}
