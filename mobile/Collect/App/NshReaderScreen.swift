import NativeShell
import SwiftUI

private enum ReaderDestination: Identifiable {
  case library
  case tools(String)
  var id: String {
    switch self {
    case .library: "library"
    case .tools(let id): "article/" + id
    }
  }
}

struct NshReaderScreen: View {
  @Environment(LibraryStore.self) private var store
  let owner: String
  @State private var destination: ReaderDestination?
  @State private var toolsRevision = 0
  @State private var articleLink: URL?
  @State private var failure: String?

  var body: some View {
    Group {
      if let failure {
        ContentUnavailableView("无法打开阅读器", systemImage: "book.closed", description: Text(failure))
        Button("打开资料库") { destination = .library }
      } else {
        ReaderSurface(
          store: store, owner: owner, revision: store.catalogRevision,
          status: store.status, imageRevision: BackgroundDownloads.shared.revision,
          toolsRevision: toolsRevision, articleLink: $articleLink, failure: $failure,
          present: { destination = $0 })
      }
    }
    .onOpenURL { url in
      if url.scheme == "collect", url.host == "article" {
        destination = nil
        articleLink = url
      }
    }
    .sheet(item: $destination, onDismiss: { toolsRevision &+= 1 }) { item in
      switch item {
      case .library: LibraryView()
      case .tools(let id): NavigationStack { ReaderView(articleID: id) }
      }
    }
  }
}

private struct ReaderSurface: UIViewRepresentable {
  let store: LibraryStore
  let owner: String
  let revision: Int
  let status: String
  let imageRevision: Int
  let toolsRevision: Int
  final class Coordinator {
    var imageRevision: Int?
    var toolsRevision: Int?
    var revision: Int?
    var status: String?
  }
  func makeCoordinator() -> Coordinator { Coordinator() }

  @Binding var articleLink: URL?
  @Binding var failure: String?
  let present: (ReaderDestination) -> Void

  func row(_ article: ArticleDTO) -> [String: Any] {
    [
      "id": article.id, "title": article.title, "feedId": article.feedId, "url": article.url,
      "summary": article.summary ?? "", "publishedAt": article.publishedAt ?? "",
      "isRead": article.isRead ?? false, "isStarred": article.isStarred ?? false,
      "isReadLater": article.isReadLater ?? false, "readingProgress": article.readingProgress ?? 0,
    ]
  }

  func catalog() -> [String: Any] {
    var snapshot: [String: Any] = [
      "articles": store.articles.map(row), "status": store.status,
      "feeds": store.feeds.map {
        ["id": $0.id, "title": $0.title, "autoExtract": $0.autoExtract ?? false] as [String: Any]
      },
    ]
    if let id = articleLink?.lastPathComponent, store.records[id]?.owner == owner {
      snapshot["articleLink"] = id
    }
    return snapshot
  }

  func checkAccount() throws {
    guard store.session?.account.id == owner else { throw APIError(status: 401, message: "请重新登录") }
  }

  func record(_ data: Any?) throws -> CachedArticle {
    try checkAccount()
    guard let id = (data as? [String: Any])?["id"] as? String,
      let record = store.records[id], record.owner == owner
    else { throw APIError(status: 404, message: "文章已移除") }
    return record
  }

  func makeUIView(context: Context) -> NshAppView {
    let view = NshAppView()
    view.onError = { message in Task { @MainActor in failure = message } }
    view.handle("library") { _ in
      try checkAccount()
      return catalog()
    }
    view.handle("refresh") { _ in
      try checkAccount()
      await store.sync()
      return true
    }
    view.handle("showLibrary") { _ in
      try checkAccount()
      present(.library)
      return true
    }
    view.handle("articleTools") { data in
      present(.tools(try record(data).decode().id))
      return true
    }
    view.handle("openOriginal") { data in
      let item = try record(data).decode()
      guard let url = URL(string: item.url),
        ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
        url.host != nil
      else { throw APIError(status: 400, message: "原文地址无效") }
      return await UIApplication.shared.open(url)
    }
    view.handle("extractArticle") { data in
      try await store.extractArticle(record(data).decode().id)
      return true
    }
    view.handle("enableExtraction") { data in
      try await store.enableAutomaticExtraction(record(data).decode().feedId)
      return true
    }
    view.handle("openArticle") { data in
      let id = try record(data).articleID
      let refreshOnly = (data as? [String: Any])?["refreshOnly"] as? Bool == true
      if articleLink?.lastPathComponent == id { articleLink = nil }
      do { try await store.prepareArticle(id, extract: true) } catch {
        if try record(data).bodyHTML == nil { throw error }
      }
      let cached = try record(data)
      if !refreshOnly {
        try store.saveChange(id, field: .isRead, value: 1)
        Task { await store.uploadPending() }
      }
      guard let current = store.articles.first(where: { $0.id == id }) else {
        throw CocoaError(.fileNoSuchFile)
      }
      var result = row(current)
      result["content"] = CacheFiles.inlineImages(cached.bodyHTML ?? "", record: cached)
      return result
    }
    view.handle("changeArticle") { data in
      let id = try record(data).decode().id
      guard let values = data as? [String: Any], let name = values["field"] as? String,
        let field = ArticleField(rawValue: name), let value = values["value"] as? Int,
        (field == .readingProgress ? 0...100 : 0...1).contains(value)
      else { throw APIError(status: 400, message: "阅读状态无效") }
      try store.saveChange(id, field: field, value: value)
      if field == .readingProgress {
        store.scheduleProgressUpload()
      } else {
        Task { await store.uploadPending() }
      }
      return true
    }
    do {
      guard
        let url = Bundle.main.url(
          forResource: "bundle", withExtension: "nshc", subdirectory: "ReaderBundle")
      else { throw CocoaError(.fileNoSuchFile) }
      try view.loadBundle(at: url)
    } catch { Task { @MainActor in failure = error.localizedDescription } }
    return view
  }

  func updateUIView(_ view: NshAppView, context: Context) {
    guard store.session?.account.id == owner else { return }
    let previous = context.coordinator
    if revision != previous.revision || status != previous.status {
      previous.revision = revision
      previous.status = status
      view.send("catalog", catalog())
    }
    if previous.toolsRevision != nil && previous.toolsRevision != toolsRevision {
      view.send("resumeDocument")
    } else if previous.imageRevision != nil && previous.imageRevision != imageRevision {
      view.send("refreshImages")
    }
    previous.toolsRevision = toolsRevision
    previous.imageRevision = imageRevision
    if let link = articleLink, store.records[link.lastPathComponent]?.owner == owner {
      view.send("article", link.lastPathComponent)
    }
  }
}
