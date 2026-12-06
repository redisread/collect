import { api, data, RequestError } from "./api";
import type { AiProfile } from "../../frontend/src/lib/store/aiSettingsStore";
import type { TranslationHistoryResponse } from "../../frontend/src/lib/types";

export type { AiProfile };
type Providers = { profiles: AiProfile[]; activeProfileId: string | null };
export type Output = { translatedHtml: string; bilingualHtml: string; targetLang: string };
type Job = Output & {
  id: string;
  completed: number;
  total: number;
  complete: boolean;
  failed: number;
  pending: number;
  halted?: string;
  progressVersion: string;
};
const profilePath = (id: string) => "ai-profiles/" + encodeURIComponent(id);
export const translations = {
  providers: (account: string) => data<Providers>("ai-profiles", "GET", undefined, false, account),
  activate: (account: string, profileId: string | null) =>
    data("ai-profiles/active", "PUT", { profileId }, false, account),
  save: (account: string, id: string, values: object) =>
    data(id ? profilePath(id) : "ai-profiles", id ? "PUT" : "POST", values, false, account),
  remove: (account: string, id: string) => data(profilePath(id), "DELETE", undefined, false, account),
  test: (account: string, id: string) =>
    data<{ text: string }>(profilePath(id) + "/test", "POST", {}, false, account),
  language: (account: string, targetLanguage: string) =>
    data("settings/translation", "PUT", { targetLanguage }, false, account),
  history: (account: string, page: number) =>
    data<TranslationHistoryResponse>(
      "translations/history?page=" + page + "&pageSize=20",
      "GET",
      undefined,
      false,
      account,
    ),
  forget: (account: string, id: string) =>
    data("translations/history/" + encodeURIComponent(id), "DELETE", undefined, false, account),
};

export async function translateArticle(
  articleId: string,
  source: string | (() => Promise<string>),
  alive: () => boolean,
  progress: (done: number, total: number) => void,
  onDefaultFailure: (account: string, language: string, content: string) => void,
  cache?: { owner: string; outputs: ReadonlyMap<string, Output> },
) {
  const account = (await api.profile()).id;
  if (cache && cache.owner !== account) throw new Error("账号已切换，请重新打开文章");
  const targetLang = (await api.preferences(account)).translationTargetLanguage;
  if (!alive()) return null;
  const cached = cache?.outputs.get(targetLang);
  if (cached) return cached;
  const content = typeof source === "string" ? source : await source();
  if (!alive()) return null;
  const providers = await translations.providers(account);
  const profile = providers.profiles.find((p) => p.id === providers.activeProfileId);
  if (!alive()) return null;
  if (!profile) {
    try {
      return await data<Output>("translate", "POST", { articleId, content, targetLang }, false, account);
    } catch (error) {
      if (error instanceof RequestError && error.status === 502 && alive())
        onDefaultFailure(account, targetLang, content);
      throw error;
    }
  }
  let job = await data<Job>(
    "ai-translate/start",
    "POST",
    { articleId, content, targetLang, profileId: profile.id, revision: profile.revision },
    false,
    account,
  );
  let retryFailed = !!job.failed;
  while (alive() && !job.complete) {
    progress(job.completed, job.total);
    job = await data<Job>(
      "ai-translate/" + encodeURIComponent(job.id) + "/step",
      "POST",
      { completed: job.completed, progressVersion: job.progressVersion, retryFailed },
      false,
      account,
    );
    retryFailed = false;
    if (job.halted || (!job.complete && !job.pending && job.failed))
      throw new Error(job.halted || "部分段落失败，点击继续翻译重试");
  }
  return alive()
    ? { translatedHtml: job.translatedHtml, bilingualHtml: job.bilingualHtml, targetLang }
    : null;
}
