import Foundation
import ImageIO
import UniformTypeIdentifiers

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
    var feeds: [FeedDTO] { store.activeFeeds }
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
    case "feeds": return try JSONSerialization.jsonObject(with: JSONEncoder().encode(store.subscriptionFeeds))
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

  func settings(_ input: Any?, files: ReaderFilePicker) async throws -> Any {
    let session = try current()
    guard let fields = input as? [String: Any], let operation = fields["operation"] as? String else { throw invalid }
    let value = fields["value"] as? String ?? ""
    func update(_ endpoint: String, _ body: [String: Any]) async throws {
      let _: EmptyResponse = try await store.api.request(endpoint, method: "PUT", token: session.token,
        body: JSONSerialization.data(withJSONObject: body))
      guard store.session?.token == session.token else { throw CancellationError() }
    }
    switch operation {
    case "get": break
    case "profile":
      let profile: Account = try await store.api.request("/api/profile", token: session.token)
      guard store.session?.token == session.token, profile.id == session.account.id else { throw CancellationError() }
      if profile != session.account { try store.applyProfile(profile, token: session.token) }
    case "retention":
      let preferences: ReaderPreferences = try await store.api.request("/api/settings", token: session.token)
      guard store.session?.token == session.token else { throw CancellationError() }
      return preferences.articleRetentionDays
    case "appearance":
      guard ["system", "light", "dark"].contains(value) else { throw invalid }
      UserDefaults.standard.set(value, forKey: "appearance")
    case "sort":
      guard ["asc", "desc"].contains(value) else { throw invalid }
      try await update("/api/settings/article-sort", ["articleSortOrder": value])
      try store.savePreferences(ReaderPreferences(articleRetentionDays: store.articleRetentionDays,
        translationTargetLanguage: store.language, articleSortOrder: value))
    case "language":
      guard ["zh-CN", "zh-TW", "en", "ja"].contains(value) else { throw invalid }
      try await update("/api/settings/translation", ["targetLanguage": value])
      try store.savePreferences(ReaderPreferences(articleRetentionDays: store.articleRetentionDays,
        translationTargetLanguage: value, articleSortOrder: store.articleSortOrder))
    case "avatarRead":
      guard let path = session.account.image else { return "" }
      let prefix = "/api/profile/avatar/"
      guard path.hasPrefix(prefix), UUID(uuidString: String(path.dropFirst(prefix.count))) != nil else { throw invalid }
      let (bytes, status) = try await store.api.raw(path, token: session.token)
      guard store.session?.token == session.token else { throw CancellationError() }
      guard status == 200, bytes.count <= 1_048_576 else { throw invalid }
      return "data:image/png;base64," + bytes.base64EncodedString()
    case "avatarSave", "avatarRemove":
      let profile: Account
      if operation == "avatarSave" {
        guard value.utf8.count <= 1_398_104, let bytes = Data(base64Encoded: value), bytes.count <= 1_048_576,
          let image = CGImageSourceCreateWithData(bytes as CFData, nil),
          CGImageSourceGetType(image) as String? == UTType.png.identifier,
          let info = CGImageSourceCopyPropertiesAtIndex(image, 0, nil) as? [CFString: Any],
          let width = info[kCGImagePropertyPixelWidth] as? Int, (1...1024).contains(width),
          info[kCGImagePropertyPixelHeight] as? Int == width, CGImageSourceGetStatus(image) == .statusComplete
        else { throw APIError(status: 400, message: "请选择有效的正方形 PNG 头像") }
        let (response, status) = try await store.api.raw("/api/profile/avatar", method: "POST", token: session.token,
          body: bytes, contentType: "image/png")
        let result = try JSONDecoder().decode(APIEnvelope<Account>.self, from: response)
        guard status == 200, let saved = result.data else { throw APIError(status: status, message: result.error ?? "头像上传失败") }
        profile = saved
      } else {
        profile = try await store.api.request("/api/profile/avatar", method: "DELETE", token: session.token)
      }
      guard store.session?.token == session.token, profile.id == session.account.id else { throw CancellationError() }
      try store.applyProfile(profile, token: session.token)
    case "name":
      let name = value.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !name.isEmpty, name.count <= 40 else { throw invalid }
      let profile: Account = try await store.api.request("/api/profile", method: "PUT", token: session.token,
        body: JSONEncoder().encode(["name": name]))
      try store.applyProfile(profile, token: session.token)
    case "retentionPreview", "retentionSave":
      guard let days = fields["days"] as? Int, [7, 30, 60, 90].contains(days) else { throw invalid }
      if operation == "retentionPreview" {
        let preview: RetentionPreview = try await store.api.request("/api/settings/retention/preview", method: "POST",
          token: session.token, body: JSONEncoder().encode(["days": days]))
        guard store.session?.token == session.token else { throw CancellationError() }
        return ["days": preview.days, "previousDays": preview.previousDays, "count": preview.count]
      }
      guard let previous = fields["previousDays"] as? Int, let confirmed = fields["confirmed"] as? Bool,
        days >= previous || confirmed else { throw invalid }
      try await update("/api/settings/retention", ["days": days, "previousDays": previous, "confirmed": confirmed])
      try store.savePreferences(ReaderPreferences(articleRetentionDays: days, translationTargetLanguage: store.language,
        articleSortOrder: store.articleSortOrder))
    case "importOPML", "confirmOPML", "refreshOPML":
      let job: ImportJob
      if operation == "importOPML" {
        let data: Data
        do { data = try await files.read() } catch is CancellationError { return NSNull() }
        guard store.session?.token == session.token else { throw CancellationError() }
        let (response, status) = try await store.api.raw("/api/opml/preview", method: "POST", token: session.token,
          body: data, contentType: "text/xml")
        let envelope = try JSONDecoder().decode(APIEnvelope<ImportJob>.self, from: response)
        guard status == 201, let received = envelope.data else { throw APIError(status: status, message: envelope.error ?? "导入失败") }
        job = received
      } else {
        let path = "/api/opml/jobs/" + (try component(value))
        let confirm = operation == "confirmOPML"
        job = try await store.api.request(path + (confirm ? "/confirm" : ""), method: confirm ? "POST" : "GET", token: session.token)
      }
      guard store.session?.token == session.token else { throw CancellationError() }
      return try JSONSerialization.jsonObject(with: JSONEncoder().encode(job))
    case "exportOPML":
      let (data, status) = try await store.api.raw("/api/opml", token: session.token)
      guard store.session?.token == session.token else { throw CancellationError() }
      guard status == 200 else { throw APIError(status: status, message: "导出失败") }
      do { try await files.write(data) } catch is CancellationError { return false }
      return true
    case "logout":
      await store.signOut()
      guard store.session == nil else { throw APIError(status: 400, message: store.error ?? "退出失败") }
      return true
    default: throw invalid
    }
    let account = try current().account
    return ["hasAvatar": account.image != nil, "name": account.name, "email": account.email, "sort": store.articleSortOrder,
      "appearance": UserDefaults.standard.string(forKey: "appearance") ?? "system",
      "language": store.language, "days": store.articleRetentionDays] as [String: Any]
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
