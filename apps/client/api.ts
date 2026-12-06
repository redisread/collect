import type { CompactArticle } from "../../api/src/lib/article-list";
export type { CompactArticle } from "../../api/src/lib/article-list";
import type { SmartFolderRules } from "../../api/src/db/schema";
import type { Route } from "./navigation";

export interface Article {
  id: string;
  title: string;
  readVersion?: number;
  starVersion?: number;
  readingProgress?: number | null;
  isStarred: boolean;
  feedId: string;
  isRead: boolean;
  isReadLater: boolean;
  url: string;
  content?: string | null;
  contentText?: string | null;
  summary?: string | null;
}

export interface TextAnchor { start: string; end: string; text: string }
export interface Annotation {
  id: string;
  type: "highlight" | "note";
  content: string;
  textRange: string | TextAnchor | null;
  color?: string | null;
}

export interface SmartGroup { id: string; name: string; rules: string }

export interface Folder { id: string; name: string }

export interface Feed {
  folderId: string | null;
  unsubscribedAt: string | null;
  feedUrl: string;
  autoExtract: boolean;
  id: string;
  title: string;
}

export class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message = "请求失败") {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, method = "GET", data?: object, keepalive = false, account?: string): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    keepalive,
    credentials: "same-origin",
    headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...(account ? { "X-Collect-Account": account } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as {error?: unknown; message?: unknown} | null;
    const message = typeof result?.error === "string" ? result.error : result?.message;
    throw new RequestError(response.status, typeof message === "string" ? message : undefined);
  }
  return await response.json() as T;
}

export async function data<T>(path: string, method = "GET", payload?: object, keepalive = false, account?: string) {
  const result = await request<{success: boolean; data: T}>(path, method, payload, keepalive, account);
  if (!result.success) throw new Error("请求失败");
  return result.data;
}

export interface Preferences { articleSortOrder: "asc" | "desc"; articleRetentionDays: number; translationTargetLanguage: string }
export interface Profile { id: string; name: string; email: string; image: string | null }
export interface RetentionPreview { days: number; previousDays: number; count: number }

export const api = {
  preferences: (account: string) => data<Preferences>("settings", "GET", undefined, false, account),
  saveSort: (account: string, articleSortOrder: Preferences["articleSortOrder"]) => data<Pick<Preferences,"articleSortOrder">>("settings/article-sort", "PUT", { articleSortOrder }, false, account),
  previewRetention: (account: string, days: number) => data<RetentionPreview>("settings/retention/preview", "POST", { days }, false, account),
  saveRetention: (account: string, preview: RetentionPreview, confirmed: boolean) => data<Pick<Preferences,"articleRetentionDays">>("settings/retention", "PUT", { days: preview.days, previousDays: preview.previousDays, confirmed }, false, account),
  profile: () => data<Profile>("profile"),
  rename: (account: string, name: string) => data<Profile>("profile", "PUT", { name }, false, account),
  removeAvatar: (account: string) => data<Profile>("profile/avatar", "DELETE", undefined, false, account),
  uploadAvatar: async (account: string, bytes: Uint8Array) => {
    const response = await fetch("/api/profile/avatar", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "image/png", "X-Collect-Account": account }, body: new Uint8Array(bytes).buffer });
    const result = await response.json() as { success: boolean; data: Profile; error?: string };
    if (!response.ok || !result.success) throw new RequestError(response.status, result.error || "头像上传失败");
    return result.data;
  },
  session: () => request<{user?: object} | null>("auth/get-session"),
  login: (email: string, password: string) => request("auth/sign-in/email", "POST", { email, password }),
  register: (name: string, email: string, password: string) =>
    request("auth/sign-up/email", "POST", { name, email, password }),
  logout: () => request("auth/sign-out", "POST", {}),
  feeds: async () => (await data<Feed[]>("feeds")).filter(feed => !feed.unsubscribedAt),
  folders: () => data<Folder[]>("folders"),
  addFeed: (url: string, folderId: string | null) => data<Feed>("feeds", "POST", { url, folderId }),
  updateFeed: (id: string, changes: { title?: string; autoExtract?: boolean }) => data<Feed>("feeds/" + encodeURIComponent(id), "PUT", changes),
  moveFeeds: (ids: string[], folderId: string | null) => data("feeds/batch/move", "POST", { ids, folderId }),
  unsubscribe: (ids: string[]) => data("feeds/batch/unsubscribe", "POST", { ids }),
  addFolder: (name: string) => data<Folder>("folders", "POST", { name }),
  renameFolder: (id: string, name: string) => data<Folder>("folders/" + encodeURIComponent(id), "PUT", { name }),
  removeFolder: (id: string) => data("folders/" + encodeURIComponent(id), "DELETE"),
  orderFolders: (ids: string[]) => data("folders/reorder", "POST", { ids }),
  smartGroups: () => data<SmartGroup[]>("smart-folders"),
  saveGroup: (id: string, name: string, rules: SmartFolderRules) =>
    data<SmartGroup>(id ? "smart-folders/" + encodeURIComponent(id) : "smart-folders", id ? "PUT" : "POST", { name, rules }),
  removeGroup: (id: string) => data("smart-folders/" + encodeURIComponent(id), "DELETE"),
  list: (source: Route, page: number) => {
    const params = new URLSearchParams({ page: String(page), view: "compact" });
    if (source.feed) params.set("feedId", source.feed);
    if (source.folder) params.set("folderId", source.folder);
    if (source.searchFilter || source.starred) params.set("filter", source.searchFilter || "starred");
    if (source.searchFilter === "unread" && source.article) params.set("includeId", source.article);
    if (source.query) params.set("q", source.query);
    const path = source.group ? "smart-folders/" + encodeURIComponent(source.group) + "/articles" :
      source.query ? "articles/search" : "articles";
    return data<{ articles: CompactArticle[]; total: number }>(path + "?" + params);
  },
  annotations: (id: string) => data<Annotation[]>("annotations/article/" + encodeURIComponent(id)),
  createAnnotation: (articleId: string, type: Annotation["type"], content: string, textRange: TextAnchor) =>
    data<Annotation>("annotations", "POST", { articleId, type, content, textRange }),
  deleteAnnotation: (id: string) => data<{ id: string }>("annotations/" + encodeURIComponent(id), "DELETE"),
  detail: (id: string) => data<Article>("articles/" + encodeURIComponent(id)),
  progress: (id: string, progress: number) => data<Pick<Article, "id" | "readingProgress">>("articles/" + encodeURIComponent(id) + "/progress?view=progress", "PUT", { progress }, true),
  flag: (article: CompactArticle, field: "isRead" | "isStarred" | "isReadLater") => data<Article>("articles/" + encodeURIComponent(article.id), "PUT", { [field]: !article[field] }),
  extract: (id: string) => data<Pick<Article,"content">>("articles/" + encodeURIComponent(id) + "/extract", "POST", {}),
};
