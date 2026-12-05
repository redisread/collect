import { UrlScheme } from "nsh";

export type ManageTab = "feeds" | "folders" | "opml";

export interface Route { feed: string; article: string; subscriptions: boolean; starred?: boolean; manage?: ManageTab }

export function readRoute(address = UrlScheme.url() ?? ""): Route {
  const params = new URLSearchParams(address.split("#")[1] ?? "");
  const tab = params.get("manage");
  return { manage: tab === "feeds" || tab === "folders" || tab === "opml" ? tab : undefined, starred: params.get("filter") === "starred", feed: params.get("feed") ?? "", article: params.get("article") ?? "", subscriptions: params.get("view") === "feeds" };
}

export function writeRoute(route: Route, replace = false) {
  const params = new URLSearchParams();
  if (route.manage) params.set("manage", route.manage);
  if (route.starred) params.set("filter", "starred");
  if (route.feed) params.set("feed", route.feed);
  if (route.article) params.set("article", route.article);
  else if (route.subscriptions) params.set("view", "feeds");
  UrlScheme.setUrl("#" + params.toString(), { history: replace ? "replace" : "push" });
}
