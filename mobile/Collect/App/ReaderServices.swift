import Foundation

@MainActor
struct ReaderServices {
  let store: LibraryStore
  let owner: String

  private var invalid: APIError { APIError(status: 400, message: "无效的阅读操作") }

  private func current() throws -> SavedSession {
    guard let saved = store.session, saved.account.id == owner else { throw CancellationError() }
    return saved
  }

  private func component(_ id: String) throws -> String {
    guard !id.isEmpty, id != ".", id != "..",
      let path = id.addingPercentEncoding(
        withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.")))
    else { throw invalid }
    return path
  }

  func subscription(_ input: Any?) async throws -> Any {
    let saved = try current()
    guard let values = input as? [String: Any], let operation = values["operation"] as? String
    else { throw invalid }
    let feeds = store.activeFeeds
    let folders = store.folders
    func folderID() throws -> String? {
      if values["folderId"] is NSNull { return nil }
      guard let id = values["folderId"] as? String, folders.contains(where: { $0.id == id }) else {
        throw invalid
      }
      return id
    }
    func ids(in allowed: [String]) throws -> [String] {
      guard let ids = values["ids"] as? [String], !ids.isEmpty,
        ids.count == Set(ids).count, Set(ids).isSubset(of: Set(allowed))
      else { throw invalid }
      return ids
    }
    func name(_ key: String = "name") throws -> String {
      guard let name = (values[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
        !name.isEmpty, name.count <= 200
      else { throw invalid }
      return name
    }
    let id = values["id"] as? String ?? ""
    switch operation {
    case "feeds": return try JSONSerialization.jsonObject(with: JSONEncoder().encode(feeds))
    case "folders": return try JSONSerialization.jsonObject(with: JSONEncoder().encode(folders))
    case "addFeed":
      guard let value = values["url"] as? String, let url = URL(string: value),
        ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.host != nil
      else { throw invalid }
      var fields = ["url": value]
      fields["folderId"] = try folderID()
      try await store.command("/api/feeds", method: "POST", fields: fields)
    case "updateFeed":
      guard feeds.contains(where: { $0.id == id }) else { throw invalid }
      var fields = [String: Any]()
      if values["title"] != nil { fields["title"] = try name("title") }
      if let enabled = values["autoExtract"] as? Bool { fields["autoExtract"] = enabled }
      guard !fields.isEmpty else { throw invalid }
      let updated: FeedDTO = try await store.api.request(
        "/api/feeds/" + component(id), method: "PUT",
        token: saved.token, body: JSONSerialization.data(withJSONObject: fields))
      guard store.session?.token == saved.token else { throw CancellationError() }
      try store.applyFeed(updated)
    case "moveFeeds": try await store.moveSubscriptions(ids(in: feeds.map(\.id)), to: folderID())
    case "unsubscribe": try await store.unsubscribe(ids(in: feeds.map(\.id)))
    case "addFolder":
      try await store.command("/api/folders", method: "POST", fields: ["name": name()])
    case "renameFolder", "removeFolder":
      guard folders.contains(where: { $0.id == id }) else { throw invalid }
      let rename = operation == "renameFolder"
      try await store.command(
        "/api/folders/" + component(id), method: rename ? "PUT" : "DELETE",
        fields: rename ? ["name": name()] : [:])
    case "orderFolders":
      let ordered = try ids(in: folders.map(\.id))
      guard ordered.count == folders.count else { throw invalid }
      try await store.reorderFolders(ordered)
    case "readFolder":
      guard folders.contains(where: { $0.id == id }) else { throw invalid }
      try await store.markFolderRead(id)
    case "readFeed":
      guard feeds.contains(where: { $0.id == id }) else { throw invalid }
      store.markFeedRead(id)
      await store.uploadPending()
    default: throw invalid
    }
    guard store.session?.token == saved.token else { throw CancellationError() }
    return true
  }

  func annotation(_ input: Any?) async throws -> Any {
    let saved = try current()
    guard let values = input as? [String: Any], let id = values["id"] as? String,
      store.records[id]?.owner == owner
    else { throw invalid }
    func request(_ path: String, _ method: String = "GET", _ fields: [String: Any]? = nil)
      async throws -> Any
    {
      let body = try fields.map { try JSONSerialization.data(withJSONObject: $0) }
      let (data, status) = try await store.api.raw(
        path, method: method, token: saved.token, body: body)
      guard store.session?.token == saved.token, store.records[id]?.owner == owner else {
        throw CancellationError()
      }
      guard (200..<300).contains(status),
        let envelope = try JSONSerialization.jsonObject(with: data) as? [String: Any],
        envelope["success"] as? Bool == true, let value = envelope["data"]
      else {
        throw APIError(status: status, message: "标注操作失败")
      }
      return value
    }
    let listPath = "/api/annotations/article/" + (try component(id))
    switch values["operation"] as? String {
    case "list": return try await request(listPath)
    case "create":
      guard let type = values["type"] as? String, ["note", "highlight"].contains(type),
        let content = values["content"] as? String,
        let range = values["textRange"] as? [String: String]
      else { throw invalid }
      return try await request(
        "/api/annotations", "POST",
        ["articleId": id, "type": type, "content": content, "textRange": range])
    case "delete":
      guard let annotation = values["annotationId"] as? String,
        let items = try await request(listPath) as? [[String: Any]],
        items.contains(where: { $0["id"] as? String == annotation })
      else { throw invalid }
      return try await request("/api/annotations/" + component(annotation), "DELETE")
    default: throw invalid
    }
  }
}
