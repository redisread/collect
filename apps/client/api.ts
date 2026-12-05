export interface Article {
  id: string;
  title: string;
  readingProgress?: number | null;
  isStarred: boolean;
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

export interface Feed {
  id: string;
  title: string;
}

export class RequestError extends Error {
  constructor(readonly status: number) {
    super("请求失败");
  }
}

async function request<T>(path: string, method = "GET", data?: object, keepalive = false): Promise<T> {
  const response = await fetch("/api/" + path, {
    method,
    keepalive,
    credentials: "same-origin",
    headers: data ? { "Content-Type": "application/json" } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!response.ok) throw new RequestError(response.status);
  return await response.json() as T;
}

async function data<T>(path: string, method = "GET", payload?: object, keepalive = false) {
  const result = await request<{success: boolean; data: T}>(path, method, payload, keepalive);
  if (!result.success) throw new Error("请求失败");
  return result.data;
}

export const api = {
  session: () => request<{user?: object} | null>("auth/get-session"),
  login: (email: string, password: string) => request("auth/sign-in/email", "POST", { email, password }),
  logout: () => request("auth/sign-out", "POST", {}),
  feeds: () => data<Feed[]>("feeds"),
  list: (feedId: string, page: number) =>
    data<{ articles: Article[]; total: number }>("articles?page=" + page + (feedId ? "&feedId=" + encodeURIComponent(feedId) : "")),
  annotations: (id: string) => data<Annotation[]>("annotations/article/" + encodeURIComponent(id)),
  createAnnotation: (articleId: string, type: Annotation["type"], content: string, textRange: TextAnchor) =>
    data<Annotation>("annotations", "POST", { articleId, type, content, textRange }),
  deleteAnnotation: (id: string) => data<{ id: string }>("annotations/" + encodeURIComponent(id), "DELETE"),
  translate: async (articleId: string, content: string) => {
    const settings = await data<{ translationTargetLanguage: string }>("settings");
    return data<{ bilingualHtml: string; targetLang: string }>("translate", "POST", {
      articleId, content, targetLang: settings.translationTargetLanguage,
    });
  },
  detail: (id: string) => data<Article>("articles/" + encodeURIComponent(id)),
  progress: (id: string, progress: number) => data<Article>("articles/" + encodeURIComponent(id) + "/progress", "PUT", { progress }, true),
  star: (article: Article) => data<Article>("articles/" + encodeURIComponent(article.id), "PUT", { isStarred: !article.isStarred }),
};
