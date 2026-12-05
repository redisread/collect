import { host } from "nsh";
import { RequestError, type Feed, type Folder } from "../client/api";
import type { SubscriptionOperations } from "../client/Subscriptions";

async function request<T>(operation: string, fields = {}): Promise<T> {
  try {
    const envelope = JSON.parse(await host.call<string>("subscription", {operation, ...fields}));
    return envelope.data;
  } catch (error) {
    const session = JSON.parse(await host.call<string>("session", {}));
    if (!session.signedIn) throw new RequestError(401, "请重新登录");
    throw error;
  }
}

export const subscriptions: SubscriptionOperations = {
  feeds: async () => (await request<Feed[]>("feeds")).filter(feed => !feed.unsubscribedAt),
  folders: () => request<Folder[]>("folders"),
  addFeed: (url, folderId) => request("addFeed", {url, folderId}),
  updateFeed: (id, changes) => request("updateFeed", {id, ...changes}),
  moveFeeds: (ids, folderId) => request("moveFeeds", {ids, folderId}),
  unsubscribe: ids => request("unsubscribe", {ids}),
  addFolder: name => request("addFolder", {name}),
  renameFolder: (id, name) => request("renameFolder", {id, name}),
  removeFolder: id => request("removeFolder", {id}),
  orderFolders: ids => request("orderFolders", {ids}),
};
