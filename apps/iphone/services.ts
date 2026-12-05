import { host } from "nsh";
import type { Feed, Folder } from "../client/api";
import type { SubscriptionOperations } from "../client/Subscriptions";
import type { DocumentServices } from "../client/ArticleDocument";

function edit(operation: string, values: object) {
  return host.call("subscription", { operation, ...values });
}

export const subscriptions: SubscriptionOperations = {
  feeds: () => host.call<Feed[]>("subscription", { operation: "feeds" }),
  folders: () => host.call<Folder[]>("subscription", { operation: "folders" }),
  addFeed: (url, folderId) => edit("addFeed", { url, folderId }),
  updateFeed: (id, changes) => edit("updateFeed", { id, ...changes }),
  moveFeeds: (ids, folderId) => edit("moveFeeds", { ids, folderId }),
  unsubscribe: (ids) => edit("unsubscribe", { ids }),
  addFolder: (name) => edit("addFolder", { name }),
  renameFolder: (id, name) => edit("renameFolder", { id, name }),
  removeFolder: (id) => edit("removeFolder", { id }),
  orderFolders: (ids) => edit("orderFolders", { ids }),
};

export function documentServices(id: string): DocumentServices {
  return {
    annotations: () => host.call("annotation", { operation: "list", id }),
    createAnnotation: (_, type, content, textRange) =>
      host.call("annotation", {
        operation: "create",
        id,
        type,
        content,
        textRange,
      }),
    deleteAnnotation: (annotationId) =>
      host.call("annotation", { operation: "delete", id, annotationId }),
    translate: () => host.call("translateArticle", { id }),
  };
}
