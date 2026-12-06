import Foundation
import SwiftData
import Testing

@testable import Collect

struct SubscriptionManagementTests {
  @Test @MainActor func disclosureCountsUseCompleteLocalMetadataAndPendingReads() async throws {
    let container = try ModelContainer(for: Schema(versionedSchema: CollectSchema.self),
      configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let transport = CountingTransport()
    let store = LibraryStore(container: container,
      api: APIClient(baseURL: URL(string: "https://example.test")!, transport: transport), restoreSession: false)
    store.session = SavedSession(token: "fixture", account: Account(id: "owner", name: "Owner", email: "owner@example.test"))
    let feeds = [
      FeedDTO(id: "filed", title: "Filed", folderId: "folder", feedUrl: "https://example.test/f"),
      FeedDTO(id: "loose", title: "Loose", feedUrl: "https://example.test/u", unreadCount: 0),
    ]
    let cache = CachedCatalog(owner: "owner", feeds: try JSONEncoder().encode(feeds), folders: Data("[]".utf8))
    container.mainContext.insert(cache)
    let article = ArticleDTO(id: "article", feedId: "loose", title: "Story", url: "https://example.test/story",
      readVersion: 0, starVersion: 0, laterVersion: 0, progressVersion: 0)
    for owner in ["owner", "other"] { container.mainContext.insert(try CachedArticle(owner: owner, article: article)) }
    try container.mainContext.save()
    let services = ReaderServices(store: store, owner: "owner")
    func catalog() async throws -> [FeedDTO] {
      let response = try await services.subscription(["operation": "feeds"])
      return try JSONDecoder().decode([FeedDTO].self, from: JSONSerialization.data(withJSONObject: response))
    }
    try store.reloadLocal()
    let partial = try await catalog()
    #expect(partial.map(\.id) == ["filed", "loose"])
    #expect(partial.map(\.unreadCount) == [nil, 0])

    cache.syncCursor = 1
    try container.mainContext.save()
    try store.reloadLocal()
    let complete = try await catalog()
    #expect(complete.map(\.folderId) == ["folder", nil])
    #expect(complete.map(\.unreadCount) == [0, 1])
    try store.saveChange("article", field: .isRead, value: 1)
    #expect(try await catalog().map(\.unreadCount) == [0, 0])
    try store.saveChange("article", field: .isRead, value: 0)
    #expect(try await catalog().map(\.unreadCount) == [0, 1])
    #expect(await transport.calls().isEmpty)
  }

  @Test @MainActor func sharedManagementRejectsStaleAccountAndUnknownFeed() async throws {
    let transport = CountingTransport()
    let container = try ModelContainer(for: Schema(versionedSchema: CollectSchema.self),
      configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let store = LibraryStore(container: container,
      api: APIClient(baseURL: URL(string:"https://example.test")!, transport: transport), restoreSession:false)
    store.session = SavedSession(token:"fixture-a", account: Account(id:"a",name:"A",email:"a@example.test"))
    await store.sync()
    let services = ReaderServices(store:store,owner:"a")
    let baseline = await transport.calls()
    do {
      _ = try await services.subscription(["operation":"unsubscribe","ids":["unknown"]])
      Issue.record("Accepted an unknown subscription")
    } catch is APIError {}
    store.session = SavedSession(token:"fixture-b", account: Account(id:"b",name:"B",email:"b@example.test"))
    do {
      _ = try await services.subscription(["operation":"unsubscribe","ids":["feed"]])
      Issue.record("Accepted a stale account")
    } catch is CancellationError {}
    do {
      _ = try await services.annotation(["operation":"list","id":"sample"])
      Issue.record("Read annotations for a stale account")
    } catch is CancellationError {}
    #expect(await transport.calls() == baseline)
  }

  @Test @MainActor func unsubscribeUploadsProtectionAndKeepsSavedBody() async throws {
    let container = try ModelContainer(
      for: Schema(versionedSchema: CollectSchema.self),
      configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let store = LibraryStore(
      container: container,
      api: APIClient(baseURL: URL(string: "https://example.com")!, transport: PreviewTransport()),
      restoreSession: false)
    store.session = SavedSession(
      token: "test", account: Account(id: "owner", name: "Owner", email: "owner@example.invalid"))
    await store.sync()
    try await store.prepareArticle("sample")
    let body = store.records["sample"]?.bodyHTML
    store.change("sample", field: .isStarred, value: 1)
    try await store.unsubscribe(["feed"])
    #expect(store.activeFeeds.map(\.id) == ["folder-feed"])
    #expect(store.articles.first(where: { $0.id == "sample" })?.isStarred == true)
    #expect(store.records["sample"]?.bodyHTML == body)
    #expect(store.feeds.first(where: { $0.id == "feed" })?.title == "阅读笔记")
    try await store.unsubscribe(["folder-feed"])
    #expect(store.records["folder-article"] == nil)
    #expect(store.activeFeeds.isEmpty)
    #expect(try container.mainContext.fetchCount(FetchDescriptor<PendingChange>()) == 0)
  }

  @Test @MainActor func failedOfflineUploadPreventsUnsubscribe() async throws {
    let container = try ModelContainer(
      for: Schema(versionedSchema: CollectSchema.self),
      configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let initial = LibraryStore(
      container: container,
      api: APIClient(baseURL: URL(string: "https://example.com")!, transport: PreviewTransport()),
      restoreSession: false)
    let session = SavedSession(
      token: "test", account: Account(id: "owner", name: "Owner", email: "owner@example.invalid"))
    initial.session = session
    await initial.sync()
    initial.change("sample", field: .isStarred, value: 1)
    let offline = LibraryStore(
      container: container,
      api: APIClient(baseURL: URL(string: "https://example.com")!, transport: OfflineTransport()),
      restoreSession: false)
    offline.session = session
    try offline.reloadLocal()
    await #expect(throws: APIError.self) { try await offline.unsubscribe(["feed"]) }
    #expect(offline.activeFeeds.count == 2)
    #expect(offline.articles.first(where: { $0.id == "sample" })?.isStarred == true)
    #expect(try container.mainContext.fetchCount(FetchDescriptor<PendingChange>()) == 1)
  }

  @Test @MainActor func movesAndOrdersWithoutLibraryRefresh() async throws {
    let transport = CountingTransport()
    let container = try ModelContainer(
      for: Schema(versionedSchema: CollectSchema.self),
      configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let store = LibraryStore(
      container: container,
      api: APIClient(baseURL: URL(string: "https://example.com")!, transport: transport),
      restoreSession: false)
    store.session = SavedSession(
      token: "test", account: Account(id: "owner", name: "Owner", email: "owner@example.invalid"))
    await store.sync()
    try await store.moveSubscriptions(["feed"], to: "test-folder")
    #expect(store.feeds.first(where: { $0.id == "feed" })?.folderId == "test-folder")
    try await store.command("/api/folders", method: "POST", fields: ["name": "New"])
    try await store.reorderFolders(["new-folder-1", "test-folder"])
    #expect(store.folders.map(\.name) == ["New", "测试目录"])
    try await store.command("/api/folders/test-folder", method: "DELETE")
    #expect(store.feeds.allSatisfy { $0.folderId == nil })
    #expect(store.articles.count == 2)
    #expect(await transport.calls().filter { $0.contains("/api/native/sync") }.count == 1)
  }
}
