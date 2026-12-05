import { UrlScheme, type KeyEvent, type ViewRef } from "nsh";

export function verticalKeys(step?: (direction: number) => void) {
  if (!step) return {};
  return { captureKeys: ["ArrowUp", "ArrowDown"], onKeyDown: (event: KeyEvent) => {
    if (event.key === "ArrowUp") step(-1);
    if (event.key === "ArrowDown") step(1);
  } };
}

export function focusRow(ref?: ViewRef) {
  ref?.focus();
  ref?.reveal({ vertical: "nearest", animated: false });
}

export type ManageTab = "feeds" | "folders" | "opml" | "smart" | "settings" | "history";

export interface Route { feed: string; article: string; subscriptions: boolean; starred?: boolean; manage?: ManageTab; query?: string; group?: string; folder?: string; searchFilter?: string }

export function routeParams(address = UrlScheme.url() ?? "") {
  const fragment = address.indexOf("#");
  return new URLSearchParams(fragment < 0 ? "" : address.slice(fragment + 1));
}

export function readRoute(address?: string): Route {
  const params = routeParams(address);
  const tab = params.get("manage");
  return { query: params.get("q") || undefined, group: params.get("group") || undefined, folder: params.get("folder") || undefined, searchFilter: params.get("status") || undefined, manage: tab === "feeds" || tab === "folders" || tab === "opml" || tab === "smart" || tab === "settings" || tab === "history" ? tab : undefined, starred: params.get("filter") === "starred", feed: params.get("feed") ?? "", article: params.get("article") ?? "", subscriptions: params.get("view") === "feeds" };
}

export function writeRoute(route: Route, replace = false) {
  const params = new URLSearchParams();
  if (route.query) params.set("q", route.query);
  if (route.group) params.set("group", route.group);
  if (route.folder) params.set("folder", route.folder);
  if (route.searchFilter) params.set("status", route.searchFilter);
  if (route.manage) params.set("manage", route.manage);
  if (route.starred) params.set("filter", "starred");
  if (route.feed) params.set("feed", route.feed);
  if (route.article) params.set("article", route.article);
  else if (route.subscriptions) params.set("view", "feeds");
  UrlScheme.setUrl("#" + params.toString(), { history: replace ? "replace" : "push" });
}
