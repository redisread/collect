import Foundation
import SwiftData
import Testing

@testable import Collect

actor CountingTransport: HTTPTransport {
  let preview = PreviewTransport()
  private var requests: [String] = []
  func send(_ request: URLRequest) async throws -> (Data, Int) {
    requests.append(
      "\(request.httpMethod ?? "GET") \(request.url!.path)?\(request.url!.query ?? "")")
    return try await preview.send(request)
  }
  func calls() -> [String] {
    requests.filter { !$0.hasPrefix("GET /api/native/articles/") }
  }
}

actor PagedSyncTransport: HTTPTransport {
  var failSecondPage = true
  func allowCompletion() { failSecondPage = false }
  func send(_ request: URLRequest) async throws -> (Data, Int) {
    let after = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first?
      .value
    if after == "1", failSecondPage { throw URLError(.networkConnectionLost) }
    let data: [String: Any] =
      after == "0"
      ? [
        "cursor": 1, "hasMore": true,
        "articles": [
          [
            "id": "new", "feedId": "feed", "title": "New", "url": "https://example.com/new",
            "readVersion": 0, "starVersion": 0, "laterVersion": 0, "progressVersion": 0,
          ]
        ],
        "feeds": [], "folders": [], "deleted": [],
      ]
      : [
        "cursor": 2, "hasMore": false, "articles": [], "feeds": [], "folders": [],
        "deleted": [["kind": "article", "id": "new"]],
      ]
    return (try JSONSerialization.data(withJSONObject: ["success": true, "data": data]), 200)
  }
}

struct IncrementalSyncTests {
  @MainActor private func makeStore(
    _ transport: any HTTPTransport, container: ModelContainer? = nil
  ) throws -> LibraryStore {
    let container =
      try container
      ?? ModelContainer(
        for: Schema(versionedSchema: CollectSchema.self),
        configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let store = LibraryStore(
      container: container,
      api: APIClient(baseURL: URL(string: "https://example.com")!, transport: transport),
      restoreSession: false)
    store.session = SavedSession(
      token: "test", account: Account(id: "owner", name: "Owner", email: "owner@example.invalid"))
    return store
  }

  @Test @MainActor func launchRefreshesOnceAndEditsOnlyUpload() async throws {
    let transport = CountingTransport()
    let store = try makeStore(transport)
    await store.refreshOnLaunch()
    await store.refreshOnLaunch()
    await store.uploadPending()  // Reconnection with no queued changes performs no request.
    #expect(await transport.calls() == ["GET /api/native/sync?after=0"])
    store.change("sample", field: .isRead, value: 1)
    await store.uploadPending()
    #expect(
      await transport.calls() == [
        "GET /api/native/sync?after=0", "PATCH /api/native/articles/sample?",
      ])
    #expect(store.articles.first(where: { $0.id == "sample" })?.isRead == true)
    store.change("sample", field: .isRead, value: 1)
    await store.uploadPending()
    #expect(await transport.calls().count == 2)
    await store.sync()  // Explicit pull-to-refresh.
    #expect(await transport.calls().last == "GET /api/native/sync?after=1")
    let restarted = try makeStore(transport, container: store.container)
    try restarted.reloadLocal()
    await restarted.refreshOnLaunch()
    #expect(await transport.calls().last == "GET /api/native/sync?after=2")
    #expect(restarted.articles.count == 2)
  }

  @Test @MainActor func failedPageDoesNotAdvanceCursorAndDeletionReplaysSafely() async throws {
    let transport = PagedSyncTransport()
    let store = try makeStore(transport)
    await store.sync()
    #expect(store.error != nil)
    #expect(store.articles.isEmpty)
    #expect(try store.container.mainContext.fetch(FetchDescriptor<CachedCatalog>()).isEmpty)
    await transport.allowCompletion()
    await store.sync()
    #expect(store.error == nil)
    #expect(store.articles.isEmpty)
    #expect(
      try store.container.mainContext.fetch(FetchDescriptor<CachedCatalog>()).first?.syncCursor == 2
    )
    #expect(try store.container.mainContext.fetch(FetchDescriptor<CachedArticle>()).isEmpty)
  }
}

private actor AddedFeedTransport: HTTPTransport {
  let preview = PreviewTransport()
  var failingPage: Int?
  private var pages: [Int] = []
  private var cursors: [String] = []
  init(failingPage: Int) { self.failingPage = failingPage }
  func allowCompletion() { failingPage = nil }
  func requestedPages() -> [Int] { pages }
  func requestedCursors() -> [String] { cursors }

  func send(_ request: URLRequest) async throws -> (Data, Int) {
    let url = request.url!
    let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let after = query.first { $0.name == "after" }?.value
    var added: [String: Any] = ["id": "added", "title": "New feed", "feedUrl": "https://example.test/rss"]
    let result: Any
    switch (request.httpMethod, url.path) {
    case ("POST", "/api/feeds"):
      if let body = request.httpBody, let fields = try JSONSerialization.jsonObject(with: body) as? [String: String] {
        added["folderId"] = fields["folderId"]
      }
      if failingPage == 2 { added["unreadCount"] = 7 }
      result = added
    case (_, "/api/native/articles"):
      guard query.contains(URLQueryItem(name: "feedId", value: "added")) else { throw URLError(.badURL) }
      let page = after == nil ? 1 : 2
      pages.append(page)
      if failingPage == page { throw URLError(.notConnectedToInternet) }
      let row = ArticleDTO(id: "added-\(page)", feedId: "added", title: "Page \(page)", url: "https://example.test/\(page)",
        readVersion: 0, starVersion: 0, laterVersion: 0, progressVersion: 0)
      result = ["articles": try JSONSerialization.jsonObject(with: JSONEncoder().encode([row])),
        "next": page == 1 ? "added-1" as Any : NSNull()]
    case (_, "/api/native/sync"):
      cursors.append(after ?? "")
      if after == "0" { return try await preview.send(request) }
      // A feed delta (and subsequently an empty delta) does not contain its older metadata pages.
      result = ["cursor": 2, "hasMore": false, "feeds": after == "1" ? [added] : [],
        "articles": [], "folders": [], "deleted": []] as [String: Any]
    default: return try await preview.send(request)
    }
    return (try JSONSerialization.data(withJSONObject: ["success": true, "data": result]), 200)
  }
}

extension IncrementalSyncTests {
  @Test(arguments: [1, 2]) @MainActor func addedFeedCountSurvivesInterruptedPagesAndRepairsOnSync(failingPage: Int) async throws {
    let transport = AddedFeedTransport(failingPage: failingPage)
    let directory = try temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    func reopen() throws -> LibraryStore {
      let container = try diskContainer(directory.appendingPathComponent("library.store"))
      return try makeStore(transport, container: container)
    }
    let initial = try reopen()
    await initial.sync()
    try initial.saveChange("sample", field: .isRead, value: 1)
    _ = try await ReaderServices(store: initial, owner: "owner").subscription([
      "operation": "addFeed", "url": "https://example.test/rss", "folderId": NSNull(),
    ])
    let expected: Int? = failingPage == 1 ? nil : 7
    func checkIncomplete(_ store: LibraryStore) throws {
      let added = try #require(store.subscriptionFeeds.first { $0.id == "added" })
      #expect(added.unreadCount == expected)
      #expect(store.subscriptionFeeds.first { $0.id == "feed" }?.unreadCount == 0)
      #expect(store.articles.first { $0.id == "sample" }?.isRead == true)
    }
    try checkIncomplete(initial)
    try initial.reloadLocal()
    try checkIncomplete(initial)
    let restarted = try reopen()
    let ownerSession = restarted.session
    restarted.session = SavedSession(token: "second", account: Account(id: "second", name: "Second", email: "second@example.invalid"))
    try restarted.reloadLocal()
    #expect(restarted.subscriptionFeeds.isEmpty)
    #expect(restarted.articles.isEmpty)
    restarted.session = ownerSession
    try restarted.reloadLocal()
    try checkIncomplete(restarted)
    await restarted.sync() // This retry still fails. A feed-only delta must not clear the marker.
    try checkIncomplete(restarted)
    #expect(await transport.requestedPages() == Array(1...failingPage) + Array(1...failingPage))
    await transport.allowCompletion()
    await restarted.sync()
    #expect(restarted.subscriptionFeeds.first { $0.id == "added" }?.unreadCount == 2)
    #expect(restarted.articles.filter { $0.feedId == "added" }.count == 2)
    #expect(restarted.subscriptionFeeds.first { $0.id == "feed" }?.unreadCount == 0)
    let recovered = try reopen()
    try recovered.reloadLocal()
    #expect(recovered.subscriptionFeeds.first { $0.id == "added" }?.unreadCount == 2)
    await recovered.sync()
    #expect(await transport.requestedPages() == Array(1...failingPage) + Array(1...failingPage) + [1, 2])
    #expect(await transport.requestedCursors() == ["0", "1", "2", "2"])
    await initial.cacheTask?.value
    await restarted.cacheTask?.value
    await recovered.cacheTask?.value
  }
}

enum FolderReadScenario: Sendable {
  case bulkRead, alreadyRead, movedAway, legacy
}

private actor FolderReceiptTransport: HTTPTransport {
  let added: AddedFeedTransport
  let folderRequest = AsyncStream<Void>.makeStream()
  let folderResponse = AsyncStream<Void>.makeStream()
  let emptyFolder: Bool
  var bodyAvailable = false
  func allowBody() { bodyAvailable = true }

  let scenario: FolderReadScenario
  private(set) var replayVersions: [Int] = []

  init(failingPage: Int, scenario: FolderReadScenario = .bulkRead) {
    self.scenario = scenario
    added = AddedFeedTransport(failingPage: failingPage)
    emptyFolder = failingPage == 1
  }

  func send(_ request: URLRequest) async throws -> (Data, Int) {
    let url = request.url!
    let saved: [String: Any] = ["id": "saved", "feedId": "feed", "title": "Saved story",
      "url": "https://example.test/saved", "isRead": true, "isReadLater": true,
      "readVersion": 1, "starVersion": 0, "laterVersion": 1, "progressVersion": 0]
    let result: [String: Any]
    switch url.path {
    case "/api/folders/test-folder/mark-all-read":
      folderRequest.continuation.yield(())
      for await _ in folderResponse.stream { break }
      let rows = (0..<((emptyFolder || scenario == .movedAway) ? 0 : 7)).map { index in
        ["id": "added-\(index+1)", "feedId": "added", "title": "Story", "url": "https://example.test/story",
         "isRead": true, "readVersion": 1, "starVersion": 0, "laterVersion": 0, "progressVersion": 0] as [String: Any]
      }
      var receipt: [String: Any] = ["folderId": "test-folder", "articles": rows]
      if scenario != .legacy {
        receipt["coveredFeedIds"] = scenario == .movedAway ? ["folder-feed"] : ["folder-feed", "added"]
        receipt["changedArticleIds"] = rows.compactMap { $0["id"] as? String }.filter { scenario != .alreadyRead || $0 != "added-1" }
      }
      result = receipt
    case "/api/native/sync" where url.query == "after=1":
      result = ["cursor": 2, "hasMore": false, "articles": [saved], "folders": [], "deleted": [], "feeds": []]
    case "/api/native/articles/added-1" where request.httpMethod == "PATCH":
      let fields = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
      guard let version = fields?["version"] as? Int, fields?["value"] as? Bool == false else { throw URLError(.badServerResponse) }
      replayVersions.append(version)
      let accepted = version == 1
      result = ["id": "added-1", "feedId": "added", "title": "Story", "url": "https://example.test/story",
        "isRead": !accepted, "readVersion": accepted ? 2 : 1, "starVersion": 0, "laterVersion": 0, "progressVersion": 0]
      if !accepted { return (try JSONSerialization.data(withJSONObject: ["success": false, "data": result]), 409) }
    case "/api/native/articles/saved":
      guard bodyAvailable else { throw URLError(.notConnectedToInternet) }
      result = saved.merging(["content": "<p>Saved for offline reading</p>"]) { _, new in new }
    default: return try await added.send(request)
    }
    return (try JSONSerialization.data(withJSONObject: ["success": true, "data": result]), 200)
  }
}

extension IncrementalSyncTests {
  private func temporaryDirectory() throws -> URL {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    return directory
  }

  @MainActor private func diskContainer(_ url: URL) throws -> ModelContainer {
    try ModelContainer(for: Schema(versionedSchema: CollectSchema.self), configurations: ModelConfiguration(url: url))
  }

  @MainActor private func addInterruptedFeed(_ transport: FolderReceiptTransport, container: ModelContainer? = nil,
    folderID: String? = "test-folder") async throws -> LibraryStore {
    let store = try makeStore(transport, container: container)
    await store.sync()
    _ = try await ReaderServices(store: store, owner: "owner").subscription([
      "operation": "addFeed", "url": "https://example.test/rss", "folderId": folderID as Any? ?? NSNull(),
    ])
    return store
  }

  @Test(arguments: [1, 2], [false, true]) @MainActor func folderReceiptResolvesIncompleteCount(failingPage: Int, movedIntoFolderRemotely: Bool) async throws {
    let transport = FolderReceiptTransport(failingPage: failingPage)
    let directory = try temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = directory.appendingPathComponent("library.store")
    let store = try await addInterruptedFeed(transport, container: diskContainer(url),
      folderID: movedIntoFolderRemotely ? nil : "test-folder")
    #expect(store.subscriptionFeeds.first { $0.id == "added" }?.unreadCount == (failingPage == 1 ? nil : 7))
    let receipt = Task { try await store.markFolderRead("test-folder") }
    for await _ in transport.folderRequest.stream { break }
    transport.folderResponse.continuation.yield(())
    try await receipt.value
    await store.cacheTask?.value
    let restarted = try makeStore(transport, container: diskContainer(url))
    try restarted.reloadLocal()
    let added = try #require(restarted.subscriptionFeeds.first { $0.id == "added" })
    #expect(added.unreadCount == 0)
    #expect(restarted.subscriptionFeeds.first { $0.id == "feed" }?.unreadCount == 1)
  }

  @Test(arguments: [false, true]) @MainActor func pendingUnreadSurvivesFolderReceipt(hasBaseline: Bool) async throws {
    let transport = FolderReceiptTransport(failingPage: 2)
    let store = try await addInterruptedFeed(transport)
    if !hasBaseline {
      let catalog = try #require(store.container.mainContext.fetch(FetchDescriptor<CachedCatalog>()).first)
      catalog.syncCursor = nil
      try store.container.mainContext.save()
      try store.reloadLocal()
    }
    let receipt = Task { try await store.markFolderRead("test-folder") }
    for await _ in transport.folderRequest.stream { break }
    try store.saveChange("added-1", field: .isRead, value: 1)
    try store.saveChange("added-1", field: .isRead, value: 0)
    let replayStarted = AsyncStream<Void>.makeStream()
    let replay = Task { @MainActor in
      replayStarted.continuation.yield(())
      await store.uploadPending()
    }
    for await _ in replayStarted.stream { break }
    transport.folderResponse.continuation.yield(())
    try await receipt.value
    await replay.value
    try store.reloadLocal()
    #expect(try store.container.mainContext.fetchCount(FetchDescriptor<PendingChange>()) == 0)
    #expect(store.conflicts.isEmpty)
    #expect(store.subscriptionFeeds.first { $0.id == "added" }?.unreadCount == 1)
  }

  @Test(arguments: [FolderReadScenario.legacy, .bulkRead], [false, true])
  @MainActor func folderReadUsesCoverageOfPersistedCatalog(scenario: FolderReadScenario, hasCursor: Bool) async throws {
    let directory = try temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = directory.appendingPathComponent("library.store")
    let transport = FolderReceiptTransport(failingPage: 2, scenario: scenario)
    let store = try makeStore(transport, container: diskContainer(url))
    let context = store.container.mainContext
    let feeds = Data("""
      [{"id":"added","title":"Known","feedUrl":"/known","folderId":"test-folder","unreadCount":7},
       {"id":"folder-feed","title":"Unknown","feedUrl":"/unknown","folderId":"test-folder"},
       {"id":"complete","title":"Empty","feedUrl":"/empty","folderId":"test-folder","unreadCount":5,"metadataIncomplete":false},
       {"id":"outside","title":"Outside","feedUrl":"/outside","unreadCount":9}]
      """.utf8)
    let folders = Data(#"[{"id":"test-folder","name":"Folder"}]"#.utf8)
    for owner in ["owner", "other"] {
      let catalog = CachedCatalog(owner: owner, feeds: feeds, folders: folders)
      if owner == "owner", hasCursor { catalog.syncCursor = 1 }
      context.insert(catalog)
    }
    let unread = ArticleDTO(id: "added-1", feedId: "added", title: "Story", url: "https://example.test/story",
      readVersion: 0, starVersion: 0, laterVersion: 0, progressVersion: 0)
    context.insert(try CachedArticle(owner: "owner", article: unread))
    try context.save()
    try store.reloadLocal()
    func count(_ library: LibraryStore, _ id: String) throws -> Int? {
      try #require(library.subscriptionFeeds.first { $0.id == id }).unreadCount
    }
    #expect(try count(store, "added") == (hasCursor ? 1 : 7))
    #expect(try count(store, "folder-feed") == (hasCursor ? 0 : nil))
    #expect(try count(store, "complete") == 0)
    // Buffer the response and let the ordinary management operation consume it.
    transport.folderResponse.continuation.yield(())
    _ = try await ReaderServices(store: store, owner: "owner").subscription(["operation": "readFolder", "id": "test-folder"])
    let expected: Int? = hasCursor || scenario == .bulkRead ? 0 : nil
    let afterReceipt = try count(store, "added")
    #expect(afterReceipt == expected)
    let reopened = try makeStore(transport, container: diskContainer(url))
    try reopened.reloadLocal()
    let afterReopen = try count(reopened, "added")
    #expect(afterReopen == expected)
    #expect(try count(reopened, "folder-feed") == expected)
    #expect(try count(reopened, "outside") == (hasCursor ? 0 : 9))
    #expect(try count(reopened, "complete") == 0)
    let complete = try #require(reopened.feeds.first { $0.id == "complete" })
    #expect(complete.metadataIncomplete == false && complete.unreadCount == 5)
    reopened.session = SavedSession(token: "other", account: Account(id: "other", name: "Other", email: "other@example.test"))
    try reopened.reloadLocal()
    #expect(try count(reopened, "added") == 7)
    #expect(try count(reopened, "folder-feed") == nil)
  }

  @Test(arguments: [FolderReadScenario.movedAway, .legacy]) @MainActor func unattestedFeedStillRepairs(scenario: FolderReadScenario) async throws {
    let transport = FolderReceiptTransport(failingPage: 2, scenario: scenario)
    let store = try await addInterruptedFeed(transport)
    let receipt = Task { try await store.markFolderRead("test-folder") }
    for await _ in transport.folderRequest.stream { break }
    transport.folderResponse.continuation.yield(())
    try await receipt.value
    try store.reloadLocal()
    let feed = try #require(store.feeds.first { $0.id == "added" })
    #expect(feed.metadataIncomplete == true)
    let visible = try #require(store.subscriptionFeeds.first { $0.id == "added" })
    #expect(visible.unreadCount == (scenario == .movedAway ? 7 : nil))
    await transport.added.allowCompletion()
    await store.sync()
    #expect(await transport.added.requestedPages() == [1, 2, 1, 2])
    #expect(store.feeds.first { $0.id == "added" }?.metadataIncomplete != true)
  }

  @Test(arguments: [FolderReadScenario.alreadyRead, .legacy]) @MainActor func unprovenReadConflictsWithPendingUnread(scenario: FolderReadScenario) async throws {
    let transport = FolderReceiptTransport(failingPage: 2, scenario: scenario)
    let store = try await addInterruptedFeed(transport)
    let receipt = Task { try await store.markFolderRead("test-folder") }
    for await _ in transport.folderRequest.stream { break }
    try store.saveChange("added-1", field: .isRead, value: 1)
    try store.saveChange("added-1", field: .isRead, value: 0)
    transport.folderResponse.continuation.yield(())
    try await receipt.value
    await store.uploadPending()
    #expect(await transport.replayVersions == [0])
    #expect(store.conflicts.count == 1)
    #expect(store.articles.first { $0.id == "added-1" }?.isRead == true)
    #expect(try store.container.mainContext.fetchCount(FetchDescriptor<PendingChange>()) == 0)
  }

  @Test(arguments: [false, true]) @MainActor func changedCatalogDuringFolderReceipt(moved: Bool) async throws {
    let transport = FolderReceiptTransport(failingPage: 2)
    let store = try await addInterruptedFeed(transport)
    let receipt = Task { try await store.markFolderRead("test-folder") }
    for await _ in transport.folderRequest.stream { break }
    var update = try #require(store.feeds.first { $0.id == "added" })
    if moved {
      update.folderId = nil
      update.unreadCount = 4
    } else {
      update.title = "Renamed"
      update.unreadCount = nil
    }
    try store.applyFeed(update)
    transport.folderResponse.continuation.yield(())
    try await receipt.value
    try store.reloadLocal()
    let visible = try #require(store.subscriptionFeeds.first { $0.id == "added" })
    #expect(visible.unreadCount == (moved ? 4 : nil))
  }

  @Test(arguments: [false, true]) @MainActor func failedFeedRepairStillCachesSavedBody(unchangedSync: Bool) async throws {
    let transport = FolderReceiptTransport(failingPage: 1)
    let directory = try temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = directory.appendingPathComponent("library.store")
    let initial = try await addInterruptedFeed(transport, container: diskContainer(url))
    await initial.cacheTask?.value
    let store = try makeStore(transport, container: diskContainer(url))
    try store.reloadLocal()
    if unchangedSync {
      await store.sync()
      await store.cacheTask?.value
      #expect(store.records["saved"]?.bodyHTML == nil)
    }
    await transport.allowBody()
    await store.sync()
    #expect(store.articles.first { $0.id == "saved" }?.isReadLater == true)
    await store.cacheTask?.value
    let offline = try makeStore(OfflineTransport(), container: diskContainer(url))
    try offline.reloadLocal()
    #expect(offline.records["saved"]?.bodyHTML == "<p>Saved for offline reading</p>")
    #expect(try #require(offline.feeds.first { $0.id == "added" }).metadataIncomplete == true)
  }
}

actor PausingSyncTransport: HTTPTransport {
  private var started = false
  private var waiting: CheckedContinuation<Void, Never>?
  private var release: CheckedContinuation<Void, Never>?
  private var tokens: [String] = []
  func waitForStart() async {
    if started { return }
    await withCheckedContinuation { waiting = $0 }
  }
  func resume() {
    release?.resume()
    release = nil
  }
  func sentTokens() -> [String] { tokens }
  func send(_ request: URLRequest) async throws -> (Data, Int) {
    tokens.append(request.value(forHTTPHeaderField: "Authorization") ?? "")
    if !started {
      started = true
      waiting?.resume()
      waiting = nil
      await withCheckedContinuation { release = $0 }
    }
    return (
      Data(
        "{\"success\":true,\"data\":{\"cursor\":0,\"hasMore\":false,\"articles\":[],\"feeds\":[],\"folders\":[],\"deleted\":[]}}"
          .utf8), 200
    )
  }
}

extension IncrementalSyncTests {
  @Test @MainActor func accountSwitchWaitsForOldPullThenLoadsNewAccount() async throws {
    let transport = PausingSyncTransport()
    let store = try makeStore(transport)
    let oldPull = Task { await store.refreshOnLaunch() }
    await transport.waitForStart()
    store.session = SavedSession(
      token: "new", account: Account(id: "new-owner", name: "New", email: "new@example.invalid"))
    try store.reloadLocal()
    let newPull = Task { await store.refreshOnLaunch() }
    await transport.resume()
    await oldPull.value
    await newPull.value
    #expect(await transport.sentTokens() == ["Bearer test", "Bearer new"])
    let catalogs = try store.container.mainContext.fetch(FetchDescriptor<CachedCatalog>())
    #expect(catalogs.map(\.owner) == ["new-owner"])
  }
}

actor BodyRaceTransport: HTTPTransport {
  private var bodyStarted = false
  private var waiter: CheckedContinuation<Void, Never>?
  private var release: CheckedContinuation<Void, Never>?
  func waitForBody() async {
    if bodyStarted { return }
    await withCheckedContinuation { waiter = $0 }
  }
  func resumeBody() {
    release?.resume()
    release = nil
  }
  private func article(version: Int) -> [String: Any] {
    [
      "id": "a", "feedId": "f", "title": "Article", "url": "https://example.com/a",
      "readVersion": 0,
      "starVersion": 0, "laterVersion": 0, "progressVersion": 0, "contentVersion": version,
      "isRead": true, "isExtracted": true, "content": "<p>Version \(version)</p>",
    ]
  }
  func send(_ request: URLRequest) async throws -> (Data, Int) {
    let data: [String: Any]
    if request.url!.path == "/api/native/sync" {
      let version = request.url!.query == "after=0" ? 1 : 2
      data = [
        "cursor": version, "hasMore": false, "articles": [article(version: version)], "feeds": [],
        "folders": [], "deleted": [],
      ]
    } else {
      let version = bodyStarted ? 2 : 1
      if !bodyStarted {
        bodyStarted = true
        waiter?.resume()
        waiter = nil
        await withCheckedContinuation { release = $0 }
      }
      data = article(version: version)
    }
    return (try JSONSerialization.data(withJSONObject: ["success": true, "data": data]), 200)
  }
}

extension IncrementalSyncTests {
  @Test @MainActor func delayedOldBodyCannotOverwriteNewContentVersion() async throws {
    let transport = BodyRaceTransport()
    let store = try makeStore(transport)
    await store.sync()
    let oldBody = Task { try await store.prepareArticle("a") }
    await transport.waitForBody()
    await store.sync()
    #expect(try store.records["a"]?.decode().contentVersion == 2)
    await transport.resumeBody()
    try await oldBody.value
    #expect(store.records["a"]?.bodyHTML == nil)
    try await store.prepareArticle("a")
    #expect(store.records["a"]?.bodyHTML == "<p>Version 2</p>")
  }
}
