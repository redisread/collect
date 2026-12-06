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
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    func reopen() throws -> LibraryStore {
      let container = try ModelContainer(for: Schema(versionedSchema: CollectSchema.self),
        configurations: ModelConfiguration(url: directory.appendingPathComponent("library.store")))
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
