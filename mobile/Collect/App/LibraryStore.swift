import Foundation
import Observation
import SwiftData
import WidgetKit

@MainActor @Observable
final class LibraryStore {
  let container: ModelContainer
  let api: APIClient
  var session: SavedSession?
  var articles: [ArticleDTO] = []
  var feeds: [FeedDTO] = []
  var folders: [FolderDTO] = []
  var activeFeeds: [FeedDTO] { feeds.filter { $0.unsubscribedAt == nil } }
  // reloadLocal includes a key, even for zero, only when local metadata covers the feed.
  private var unreadByFeed: [String: Int] = [:]
  var subscriptionFeeds: [FeedDTO] {
    activeFeeds.map { feed in
      var result = feed
      result.unreadCount = unreadByFeed[feed.id] ?? feed.unreadCount
      result.metadataIncomplete = nil
      return result
    }
  }
  private(set) var catalogRevision = 0
  @ObservationIgnored private var progressUpload: Task<Void, Never>?
  var status = ""
  var error: String?
  var conflicts: [String] = []
  var isSyncing = false
  private(set) var cacheTask: Task<Void, Never>?
  private var cacheRequested = false
  private var refreshTask: Task<Void, Never>?
  private var catalogGeneration = 0
  private var launchSession: String?
  private var folderReadTask: Task<Void, Error>?
  private var uploadTask: Task<Void, Never>?
  private var uploadRequested = false
  var records: [String: CachedArticle] = [:]
  private let cacheLimit: Int
  var articleSortOrder = "desc"
  var articleRetentionDays = 30
  var language = UserDefaults.standard.string(forKey: "translationLanguage") ?? "zh-CN"
  private var context: ModelContext { container.mainContext }

  init(
    container: ModelContainer, api: APIClient, restoreSession: Bool = true,
    defaults: UserDefaults = .standard
  ) {
    self.container = container
    self.api = api
    cacheLimit = defaults.object(forKey: "offlineLimit") as? Int ?? 100
    defaults.removeObject(forKey: "offlinePaused")
    do {
      session = restoreSession ? try SessionVault.read() : nil
      try reloadLocal()
    } catch { self.error = error.localizedDescription }
  }

  func authenticate(email: String, password: String, name: String?) async {
    do {
      let result = try await api.authenticate(email: email, password: password, name: name)
      let saved = SavedSession(token: result.token, account: result.user)
      try SessionVault.save(saved)
      session = saved
      try reloadLocal()
    } catch { self.error = error.localizedDescription }
  }

  func signOut() async {
    guard let saved = session else { return }
    do {
      let (_, status) = try await api.raw(
        "/api/native/session", method: "DELETE", token: saved.token)
      guard (200..<300).contains(status) || status == 401 else {
        throw APIError(status: status, message: "退出失败，请重试")
      }
      try SessionVault.clear()
      session = nil
      articles = []
      unreadByFeed = [:]
      feeds = []
      folders = []
      records = [:]
      conflicts = []
      await BackgroundDownloads.shared.cancelAll()
      try WidgetSnapshot.empty.write()
      WidgetCenter.shared.reloadAllTimelines()
    } catch { self.error = error.localizedDescription }
  }

  func reloadLocal() throws {
    guard let owner = session?.account.id else { return }
    articleRetentionDays = UserDefaults.standard.object(forKey: "retention-\(owner)") as? Int ?? 30
    let stored = try context.fetch(
      FetchDescriptor<CachedArticle>(predicate: #Predicate { $0.owner == owner }))
    let changes = try pending(owner)
    records = Dictionary(uniqueKeysWithValues: stored.map { ($0.articleID, $0) })
    var values = try stored.map { try $0.decode() }
    var counts: [String: Int] = [:]
    for index in values.indices {
      for change in changes where change.articleID == values[index].id {
        if let field = ArticleField(rawValue: change.field) {
          values[index].set(field, value: change.value)
        }
      }
      if values[index].isRead != true { counts[values[index].feedId, default: 0] += 1 }
    }
    articleSortOrder = "desc"
    let cachedCatalog = try catalog(owner)
    if let catalog = cachedCatalog {
      conflicts = catalog.notices
      feeds = try JSONDecoder().decode([FeedDTO].self, from: catalog.feeds)
      folders = try JSONDecoder().decode([FolderDTO].self, from: catalog.folders)
      if let data = catalog.preferences {
        let preferences = try JSONDecoder().decode(ReaderPreferences.self, from: data)
        articleRetentionDays = preferences.articleRetentionDays
        language = preferences.translationTargetLanguage
        articleSortOrder = preferences.articleSortOrder == "asc" ? "asc" : "desc"
      }
    } else {
      feeds = []
      folders = []
      conflicts = []
    }
    let needsAccountBaseline = cachedCatalog?.syncCursor == nil
    var knownCounts: [String: Int] = [:]
    for feed in feeds {
      let incomplete = feed.metadataIncomplete ?? needsAccountBaseline
      if !incomplete { knownCounts[feed.id] = counts[feed.id, default: 0] }
    }
    unreadByFeed = knownCounts
    articles = values.sorted { left, right in
      let leftDate = left.publicationDate
      let rightDate = right.publicationDate
      if (leftDate == nil) != (rightDate == nil) { return leftDate != nil }
      if leftDate == rightDate {
        return articleSortOrder == "asc" ? left.id < right.id : left.id > right.id
      }
      return articleSortOrder == "asc"
        ? (leftDate ?? .distantPast) < (rightDate ?? .distantPast)
        : (leftDate ?? .distantPast) > (rightDate ?? .distantPast)
    }
    catalogRevision &+= 1
    let last = stored.filter { $0.readAt != nil }.max {
      ($0.readAt ?? .distantPast) < ($1.readAt ?? .distantPast)
    }
    let lastArticle = articles.first { $0.id == last?.articleID }
    let snapshot = WidgetSnapshot(
      unread: counts.values.reduce(0, +),
      recent: articles.prefix(4).map { .init(id: $0.id, title: $0.title) },
      continueReading: lastArticle.map { .init(id: $0.id, title: $0.title) }, updatedAt: .now)
    try snapshot.write()
    WidgetCenter.shared.reloadAllTimelines()
  }

  private func recordConflict(_ message: String, owner: String) throws {
    let catalog = try context.fetch(
      FetchDescriptor<CachedCatalog>(predicate: #Predicate { $0.owner == owner })
    ).first
    catalog?.notices.append(message)
    conflicts.append(message)
  }

  func clearConflicts() {
    guard let owner = session?.account.id else { return }
    do {
      let catalog = try context.fetch(
        FetchDescriptor<CachedCatalog>(predicate: #Predicate { $0.owner == owner })
      ).first
      catalog?.notices = []
      try context.save()
      conflicts = []
    } catch { self.error = error.localizedDescription }
  }

  private func pending(_ owner: String) throws -> [PendingChange] {
    try context.fetch(
      FetchDescriptor<PendingChange>(
        predicate: #Predicate { $0.owner == owner }, sortBy: [SortDescriptor(\.createdAt)]))
  }

  func change(_ id: String, field: ArticleField, value: Int) {
    do { try saveChange(id, field: field, value: value) }
    catch { self.error = error.localizedDescription }
  }

  func saveChange(_ id: String, field: ArticleField, value: Int) throws {
    guard let owner = session?.account.id, let record = records[id], record.owner == owner,
      let index = articles.firstIndex(where: { $0.id == id })
    else { throw CocoaError(.fileNoSuchFile) }
    guard articles[index].value(for: field) != value else { return }
    let fieldName = field.rawValue
    let changes = FetchDescriptor<PendingChange>(predicate: #Predicate {
      $0.owner == owner && $0.articleID == id && $0.field == fieldName
    })
    if let existing = try context.fetch(changes).first {
      existing.value = value
    } else {
      context.insert(PendingChange(owner: owner, articleID: id, field: field, value: value,
        version: try record.decode().version(for: field)))
    }
    if field == .isRead && value == 1 { record.readAt = .now }
    try context.save()
    if field == .readingProgress {
      articles[index].set(field, value: value)
    } else {
      try reloadLocal()
    }
  }

  func scheduleProgressUpload() {
    progressUpload?.cancel()
    let account = session?.account.id
    progressUpload = Task {
      do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
      if account == session?.account.id { await uploadPending() }
    }
  }

  private func flush(_ saved: SavedSession) async throws {
    for item in try pending(saved.account.id) {
      try Task.checkCancellation()
      guard session?.token == saved.token, let field = ArticleField(rawValue: item.field) else {
        return
      }
      let sentValue = item.value
      let value: Any = field == .readingProgress ? sentValue : sentValue != 0
      let body = try JSONSerialization.data(withJSONObject: [
        "field": field.rawValue, "value": value, "version": item.version,
      ])
      let (data, code) = try await api.raw(
        "/api/native/articles/\(item.articleID)", method: "PATCH", token: saved.token, body: body)
      guard session?.token == saved.token else { return }
      if code == 404 {
        try recordConflict("一篇文章已被删除，修改未同步", owner: saved.account.id)
        context.delete(item)
        if let record = records.removeValue(forKey: item.articleID) { context.delete(record) }
        try context.save()
        continue
      }
      let result = try JSONDecoder().decode(APIEnvelope<ArticleDTO>.self, from: data)
      guard code == 409 || (200..<300).contains(code), let current = result.data else {
        throw APIError(status: code, message: result.error ?? "同步失败")
      }
      try mergeArticle(current, owner: saved.account.id)
      let acknowledged = code != 409 || current.value(for: field) == sentValue
      if !acknowledged {
        try recordConflict("\(current.title) 已在其他设备修改，保留服务端状态", owner: saved.account.id)
        context.delete(item)
      } else if item.value != sentValue {
        item.version = current.version(for: field)
      } else {
        context.delete(item)
      }
      try context.save()
    }
  }

  func refreshOnLaunch() async {
    guard let token = session?.token, launchSession != token else { return }
    launchSession = token
    await refreshTask?.value
    guard session?.token == token else { return }
    await sync()
  }

  /// Upload local edits without fetching the library. Concurrent callers share the same task.
  func uploadPending() async {
    // A pending read created during a bulk read needs the receipt's version before replay.
    while let folderReadTask { _ = await folderReadTask.result }
    uploadRequested = true
    if let uploadTask {
      await uploadTask.value
      return
    }
    let task = Task { @MainActor in
      defer { uploadTask = nil }
      repeat {
        uploadRequested = false
        guard let saved = session else { return }
        do {
          guard !(try pending(saved.account.id)).isEmpty else { continue }
          try await flush(saved)
          guard session?.token == saved.token else { continue }
          try reloadLocal()
        } catch {
          self.error = error.localizedDescription
          return
        }
      } while uploadRequested
    }
    uploadTask = task
    await task.value
  }

  /// Called only by initial launch or the user's pull-to-refresh gesture.
  func sync() async {
    if let refreshTask {
      await refreshTask.value
      return
    }
    let task = Task { @MainActor in
      defer { refreshTask = nil }
      await refreshLibrary()
    }
    refreshTask = task
    await task.value
  }

  private func refreshLibrary() async {
    guard let saved = session else { return }
    isSyncing = true
    error = nil
    defer { isSyncing = false }
    do {
      await uploadPending()
      guard session?.token == saved.token else { return }
      let owner = saved.account.id
      let generation = catalogGeneration
      let existingCatalog = try catalog(owner)
      var cursor = existingCatalog?.syncCursor ?? 0
      let rebuilding = existingCatalog?.syncCursor == nil
      var pages: [NativeSyncPage] = []
      var count = 0
      repeat {
        try Task.checkCancellation()
        let page: NativeSyncPage = try await api.request(
          "/api/native/sync?after=\(cursor)", token: saved.token)
        guard page.cursor >= cursor, !page.hasMore || page.cursor > cursor else {
          throw APIError(status: 0, message: "同步位置无效，请重试")
        }
        pages.append(page)
        cursor = page.cursor
        count += page.articles.count
        status = "正在获取 \(count) 篇变化的文章"
        if !page.hasMore { break }
      } while true
      guard session?.token == saved.token else { return }
      guard generation == catalogGeneration else {
        status = "本地更改已保存，请下拉刷新"
        return
      }
      let unchanged = pages.allSatisfy {
        $0.articles.isEmpty && $0.feeds.isEmpty && $0.folders.isEmpty && $0.deleted.isEmpty
          && $0.preferences == nil
      }
      if unchanged, !rebuilding {
        status = "已是最新"
        try await prepareAfterSync(saved)
        return
      }
      let catalog = try existingCatalog ?? makeCatalog(owner)
      var newFeeds = rebuilding ? [] : feeds
      var newFolders = rebuilding ? [] : folders
      var retainedIDs: Set<String> = []
      for page in pages {
        for article in page.articles {
          try mergeArticle(article, owner: owner)
          retainedIDs.insert(article.id)
        }
        for feed in page.feeds {
          if let index = newFeeds.firstIndex(where: { $0.id == feed.id }) {
            newFeeds[index] = feed.preservingMetadataCoverage(from: newFeeds[index])
          } else {
            newFeeds.append(feed)
          }
        }
        for folder in page.folders {
          newFolders.removeAll { $0.id == folder.id }
          newFolders.append(folder)
        }
        for deletion in page.deleted {
          switch deletion.kind {
          case "article":
            retainedIDs.remove(deletion.id)
            if let record = records.removeValue(forKey: deletion.id) { context.delete(record) }
          case "feed": newFeeds.removeAll { $0.id == deletion.id }
          case "folder": newFolders.removeAll { $0.id == deletion.id }
          default: break
          }
        }
        if let preferences = page.preferences {
          catalog.preferences = try JSONEncoder().encode(preferences)
        }
      }
      if rebuilding {
        for record in records.values where !retainedIDs.contains(record.articleID) {
          context.delete(record)
        }
      }
      catalog.feeds = try JSONEncoder().encode(
        newFeeds.sorted {
          ($0.sortOrder ?? 0, $0.id) < ($1.sortOrder ?? 0, $1.id)
        })
      catalog.folders = try JSONEncoder().encode(
        newFolders.sorted {
          ($0.sortOrder ?? 0, $0.id) < ($1.sortOrder ?? 0, $1.id)
        })
      catalog.syncCursor = cursor
      // Cursor and data commit together, so a failed/interrupted pull can be safely replayed.
      try context.save()
      catalogGeneration += 1
      try reloadLocal()
      status = "同步完成 · \(count) 篇变化"
      try await prepareAfterSync(saved)
    } catch is CancellationError {
      guard session?.token == saved.token else { return }
      context.rollback()
      try? reloadLocal()
      status = "同步已暂停"
    } catch {
      guard session?.token == saved.token else { return }
      context.rollback()
      try? reloadLocal()
      self.error = error.localizedDescription
      status = "暂时无法刷新，请稍后重试"
    }
  }

  private func catalog(_ owner: String) throws -> CachedCatalog? {
    try context.fetch(FetchDescriptor<CachedCatalog>(predicate: #Predicate { $0.owner == owner }))
      .first
  }

  private func makeCatalog(_ owner: String) throws -> CachedCatalog {
    let value = try CachedCatalog(
      owner: owner, feeds: JSONEncoder().encode(feeds), folders: JSONEncoder().encode(folders))
    context.insert(value)
    return value
  }

  private func mergeArticle(_ incoming: ArticleDTO, owner: String) throws {
    var article = incoming
    article.content = nil
    article.images = nil
    if let record = records[article.id] {
      let previous = try record.decode()
      var merged = article
      // A mutation receipt can arrive while a delta page is in flight.
      for field in [ArticleField.isRead, .isStarred, .isReadLater, .readingProgress] {
        if previous.version(for: field) > article.version(for: field) {
          merged.set(field, value: previous.value(for: field))
          switch field {
          case .isRead: merged.readVersion = previous.readVersion
          case .isStarred: merged.starVersion = previous.starVersion
          case .isReadLater: merged.laterVersion = previous.laterVersion
          case .readingProgress: merged.progressVersion = previous.progressVersion
          }
        }
      }
      if (article.contentVersion ?? 0) < (previous.contentVersion ?? 0) {
        merged.contentVersion = previous.contentVersion
        merged.isExtracted = previous.isExtracted
      }
      if (article.contentVersion ?? 0) > (previous.contentVersion ?? 0) {
        record.bodyHTML = nil
        record.imageURLs = []
        record.translatedHTML = nil
        record.bilingualHTML = nil
      }
      if previous.isRead != true && merged.isRead == true { record.readAt = .now }
      record.payload = try JSONEncoder().encode(merged)
    } else {
      let record = try CachedArticle(owner: owner, article: article)
      context.insert(record)
      records[article.id] = record
    }
  }

  func markFolderRead(_ folderID: String) async throws {
    guard let saved = session else { return }
    // Flush earlier edits, including any queued during another folder's read.
    repeat { await uploadPending() } while folderReadTask != nil
    guard session?.token == saved.token else { return }
    guard try pending(saved.account.id).isEmpty else {
      throw APIError(status: 0, message: "请先同步尚未保存的修改，再重试")
    }
    let task = Task { @MainActor in
      defer { folderReadTask = nil }
      try await applyFolderRead(folderID, saved: saved)
    }
    folderReadTask = task
    try await task.value
  }

  private func applyFolderRead(_ folderID: String, saved: SavedSession) async throws {
    guard session?.token == saved.token else { return }
    let generation = catalogGeneration
    let originalCounts = Dictionary(uniqueKeysWithValues: activeFeeds.compactMap { feed -> (String, Int)? in
      guard unreadByFeed[feed.id] == nil, let count = feed.unreadCount else { return nil }
      return (feed.id, count)
    })
    let response: FolderReadReceipt = try await api.request(
      "/api/folders/\(folderID)/mark-all-read", method: "POST", token: saved.token)
    guard session?.token == saved.token else { return }
    guard response.folderId == folderID else { throw APIError(status: 0, message: "文件夹响应无效") }
    let stableCatalog = generation == catalogGeneration
    let pendingReads = try pending(saved.account.id).filter { $0.field == ArticleField.isRead.rawValue }
    let pendingByID = Dictionary(uniqueKeysWithValues: pendingReads.map { ($0.articleID, $0) })
    for article in response.articles {
      // A delayed receipt may update surviving rows, but cannot resurrect a deletion.
      guard stableCatalog || records[article.id] != nil else { continue }
      try mergeArticle(article, owner: saved.account.id)
      if let edit = pendingByID[article.id], response.changedArticleIds?.contains(article.id) == true,
        article.isRead == true, article.readVersion > 0, article.readVersion - 1 == edit.version {
        // This bulk read advanced the version under an edit queued since the preflight flush.
        edit.version = article.readVersion
      }
    }
    if response.next == nil, let catalog = try catalog(saved.account.id) {
      var updated = feeds
      let returnedFeeds = Set(response.articles.map(\.feedId))
      for index in updated.indices where updated[index].unsubscribedAt == nil {
        let feed = updated[index]
        let covered = response.coveredFeedIds?.contains(feed.id)
        // With a legacy receipt, local membership or returned rows can invalidate an old count only.
        guard covered ?? (feed.folderId == folderID || returnedFeeds.contains(feed.id)) else { continue }
        if stableCatalog, covered == true {
          // The transaction identified this active feed, even if it had no article rows.
          updated[index].unreadCount = 0
          updated[index].metadataIncomplete = catalog.syncCursor == nil ? false : nil
        } else if unreadByFeed[feed.id] == nil, let oldCount = originalCounts[feed.id], feed.unreadCount == oldCount {
          // Membership may have changed during the request. The pre-mutation count has also expired.
          updated[index].unreadCount = nil
        }
      }
      if updated != feeds { catalog.feeds = try JSONEncoder().encode(updated) }
    }
    try context.save()
    catalogGeneration += 1
    try reloadLocal()
  }

  func enableAutomaticExtraction(_ feedID: String) async throws {
    guard let saved = session else { return }
    let updated: FeedDTO = try await api.request(
      "/api/feeds/\(feedID)", method: "PUT", token: saved.token,
      body: JSONEncoder().encode(["autoExtract": true]))
    guard session?.token == saved.token else { return }
    try applyFeed(updated)
  }

  func markFeedRead(_ feedID: String) {
    guard let owner = session?.account.id else { return }
    do {
      let queued = try pending(owner).filter { $0.field == ArticleField.isRead.rawValue }
      let byArticle = Dictionary(uniqueKeysWithValues: queued.map { ($0.articleID, $0) })
      for article in articles where article.feedId == feedID && article.isRead != true {
        if let existing = byArticle[article.id] {
          existing.value = 1
        } else {
          context.insert(
            PendingChange(
              owner: owner, articleID: article.id, field: .isRead, value: 1,
              version: article.readVersion))
        }
        records[article.id]?.readAt = .now
      }
      try context.save()
      try reloadLocal()
      Task { await uploadPending() }
    } catch { self.error = error.localizedDescription }
  }

  func applyProfile(_ account: Account, token: String) throws {
    guard session?.token == token, session?.account.id == account.id else { return }
    let saved = SavedSession(token: token, account: account)
    try SessionVault.save(saved)
    session = saved
  }

  func translateArticle(_ id: String) async throws -> TranslationResponse {
    guard let saved = session, let record = records[id], record.owner == saved.account.id,
      let content = record.bodyHTML else { throw CocoaError(.fileNoSuchFile) }
    let target = language
    let result: TranslationResponse = try await api.request("/api/translate", method: "POST",
      token: saved.token, body: JSONEncoder().encode(["articleId": id, "content": content, "targetLang": target]))
    guard session?.token == saved.token, records[id] === record, record.bodyHTML == content,
      language == target else { throw CancellationError() }
    record.translatedHTML = result.translatedHtml
    record.bilingualHTML = result.bilingualHtml
    record.translationLanguage = target
    try context.save()
    return result
  }

  func extractArticle(_ id: String) async throws {
    guard let saved = session, let record = records[id] else { throw CocoaError(.fileNoSuchFile) }
    let (_, status) = try await api.raw("/api/articles/\(id)/extract", method: "POST", token: saved.token)
    guard (200..<300).contains(status) else { throw APIError(status: status, message: "全文提取失败") }
    guard session?.token == saved.token, records[id] === record else { throw CancellationError() }
    record.bodyHTML = nil
    record.translatedHTML = nil
    record.bilingualHTML = nil
    try await prepareArticle(id, extract: true)
  }

  func prepareArticle(_ id: String, extract: Bool = false) async throws {
    guard let saved = session, let record = records[id] else { return }
    let shouldExtract =
      extract && (try? record.decode().isExtracted) != true
      && feeds.first(where: { $0.id == (try? record.decode().feedId) })?.autoExtract == true
    guard record.bodyHTML == nil || shouldExtract else { return }
    let body: ArticleDTO = try await api.request(
      "/api/native/articles/\(id)" + (shouldExtract ? "?extract=true" : ""), token: saved.token)
    guard session?.token == saved.token else { return }
    guard records[id] === record else { return }
    let currentVersion = try record.decode().contentVersion ?? 0
    guard (body.contentVersion ?? 0) >= currentVersion else { return }
    if record.bodyHTML != body.content {
      record.translatedHTML = nil
      record.bilingualHTML = nil
    }
    try mergeArticle(body, owner: saved.account.id)
    record.bodyHTML = body.content ?? ""
    record.imageURLs = body.images ?? []
    record.cachedAt = .now
    try context.save()
    for image in record.imageURLs {
      BackgroundDownloads.shared.enqueue(owner: saved.account.id, source: image)
    }
  }

  @discardableResult
  func cacheArticles(_ saved: SavedSession) -> Task<Void, Never>? {
    guard session?.token == saved.token else { return nil }
    cacheRequested = true
    if let cacheTask { return cacheTask }
    let task = Task { @MainActor in
      defer { cacheTask = nil }
      repeat {
        cacheRequested = false
        guard let current = session else { return }
        await prepareLibraryArticles(current)
      } while cacheRequested
    }
    cacheTask = task
    return task
  }

  func networkAvailable() async {
    await uploadPending()
    guard let saved = session else { return }
    await cacheArticles(saved)?.value
  }

  private func prepareLibraryArticles(_ saved: SavedSession) async {
    let protected = articles.filter { $0.isStarred == true || $0.isReadLater == true }
    let unread = articles.filter { $0.isRead != true }.prefix(max(1, cacheLimit))
    let ids = Set(protected.map(\.id) + unread.map(\.id))
    for article in articles where ids.contains(article.id) {
      if Task.isCancelled || session?.token != saved.token { return }
      try? await prepareArticle(article.id)
      guard !Task.isCancelled, session?.token == saved.token else { return }
    }
    do {
      let cutoff = Date.now.addingTimeInterval(-Double(articleRetentionDays) * 86400)
      for article in articles {
        guard let record = records[article.id] else { continue }
        let protected = article.isStarred == true || article.isReadLater == true
        if !protected, !ids.contains(article.id),
          article.isRead != true || (record.readAt ?? record.cachedAt ?? .now) < cutoff
        {
          record.bodyHTML = nil
          record.imageURLs = []
          record.cachedAt = nil
          record.translatedHTML = nil
          record.bilingualHTML = nil
        }
        for image in record.imageURLs {
          BackgroundDownloads.shared.enqueue(owner: saved.account.id, source: image)
        }
      }
      try context.save()
      try removeUnusedImages()
    } catch { /* Retry maintenance on the next preparation pass. */ }
  }

  private func removeUnusedImages() throws {
    let all = try context.fetch(FetchDescriptor<CachedArticle>())
    let referenced = Set(
      all.flatMap { record in record.imageURLs.map { CacheFiles.key(owner: record.owner, url: $0) }
      })
    guard FileManager.default.fileExists(atPath: CacheFiles.root.path) else { return }
    for file in try FileManager.default.contentsOfDirectory(
      at: CacheFiles.root, includingPropertiesForKeys: nil)
    where !referenced.contains(file.lastPathComponent) {
      try FileManager.default.removeItem(at: file)
    }
  }

  func applyFeed(_ feed: FeedDTO) throws {
    guard let owner = session?.account.id else { return }
    catalogGeneration += 1
    let updated = feed.preservingMetadataCoverage(from: feeds.first { $0.id == feed.id })
    feeds.removeAll { $0.id == feed.id }
    feeds.append(updated)
    feeds.sort { ($0.sortOrder ?? 0, $0.id) < ($1.sortOrder ?? 0, $1.id) }
    let value = try catalog(owner) ?? makeCatalog(owner)
    value.feeds = try JSONEncoder().encode(feeds)
    try context.save()
    try reloadLocal()
  }

  func savePreferences(_ value: ReaderPreferences) throws {
    guard let owner = session?.account.id else { return }
    catalogGeneration += 1
    let catalog = try catalog(owner) ?? makeCatalog(owner)
    catalog.preferences = try JSONEncoder().encode(value)
    try context.save()
    try reloadLocal()
  }

  func moveSubscriptions(_ ids: [String], to folderID: String?) async throws {
    guard let saved = session else { return }
    let body = try JSONSerialization.data(withJSONObject: [
      "ids": ids, "folderId": folderID as Any? ?? NSNull(),
    ])
    let response: SubscriptionBatchResponse = try await api.request(
      "/api/feeds/batch/move", method: "POST", token: saved.token, body: body)
    guard session?.token == saved.token else { return }
    try applySubscriptions(response, unsubscribed: [])
  }

  func unsubscribe(_ ids: [String]) async throws {
    guard let saved = session else { return }
    await uploadPending()
    guard session?.token == saved.token else { return }
    guard try pending(saved.account.id).isEmpty else {
      throw APIError(status: 0, message: "尚有修改未同步，请同步后再取消订阅，以保留收藏和稍后阅读")
    }
    let response: SubscriptionBatchResponse = try await api.request(
      "/api/feeds/batch/unsubscribe", method: "POST", token: saved.token,
      body: JSONEncoder().encode(["ids": ids]))
    guard session?.token == saved.token else { return }
    try applySubscriptions(response, unsubscribed: Set(ids))
  }

  private func applySubscriptions(_ response: SubscriptionBatchResponse, unsubscribed: Set<String>)
    throws
  {
    guard let owner = session?.account.id else { return }
    catalogGeneration += 1
    for feed in response.feeds {
      let updated = feed.preservingMetadataCoverage(from: feeds.first { $0.id == feed.id })
      feeds.removeAll { $0.id == feed.id }
      feeds.append(updated)
    }
    feeds.sort { ($0.sortOrder ?? 0, $0.id) < ($1.sortOrder ?? 0, $1.id) }
    let retained = Set((response.articles ?? []).map(\.id))
    for record in records.values {
      if unsubscribed.contains(try record.decode().feedId), !retained.contains(record.articleID) {
        context.delete(record)
      }
    }
    for article in response.articles ?? [] { try mergeArticle(article, owner: owner) }
    let value = try catalog(owner) ?? makeCatalog(owner)
    value.feeds = try JSONEncoder().encode(feeds)
    try context.save()
    try reloadLocal()
  }

  func reorderFolders(_ ids: [String]) async throws {
    guard let saved = session else { return }
    let result: FolderOrderResponse = try await api.request(
      "/api/folders/reorder", method: "POST", token: saved.token,
      body: JSONEncoder().encode(["ids": ids]))
    guard session?.token == saved.token else { return }
    catalogGeneration += 1
    let changes = Dictionary(uniqueKeysWithValues: result.folders.map { ($0.id, $0) })
    folders = folders.map { changes[$0.id] ?? $0 }.sorted {
      ($0.sortOrder ?? 0, $0.id) < ($1.sortOrder ?? 0, $1.id)
    }
    let value = try catalog(saved.account.id) ?? makeCatalog(saved.account.id)
    value.folders = try JSONEncoder().encode(folders)
    try context.save()
    try reloadLocal()
  }

  private func prepareAfterSync(_ saved: SavedSession) async throws {
    cacheArticles(saved)
    let incomplete = activeFeeds.filter { $0.metadataIncomplete == true }
    guard !incomplete.isEmpty else { return }
    for feed in incomplete {
      do { try await loadFeedMetadata(feed.id, saved: saved) }
      catch is CancellationError { throw CancellationError() }
      catch {
        guard session?.token == saved.token else { throw CancellationError() }
        context.rollback()
        try reloadLocal()
        self.error = error.localizedDescription
        status = "同步完成，部分订阅的文章待刷新"
      }
    }
    // A repair can also commit usable pages before a later page fails.
    cacheArticles(saved)
  }

  private func loadFeedMetadata(_ id: String, saved: SavedSession) async throws {
    let generation = catalogGeneration
    var after: String?
    repeat {
      try Task.checkCancellation()
      var query = URLComponents()
      query.queryItems = [URLQueryItem(name: "feedId", value: id)]
      if let after { query.queryItems?.append(URLQueryItem(name: "after", value: after)) }
      let page: ArticlePage = try await api.request(
        "/api/native/articles?" + (query.percentEncodedQuery ?? ""), token: saved.token)
      guard session?.token == saved.token else { throw CancellationError() }
      guard let index = feeds.firstIndex(where: { $0.id == id && $0.metadataIncomplete == true }) else { return }
      guard generation == catalogGeneration else { throw CancellationError() }
      for article in page.articles { try mergeArticle(article, owner: saved.account.id) }
      after = page.next
      if after == nil {
        var complete = feeds
        guard let catalog = try catalog(saved.account.id) else { throw CancellationError() }
        complete[index].metadataIncomplete = catalog.syncCursor == nil ? false : nil
        catalog.feeds = try JSONEncoder().encode(complete)
      }
      // Partial pages stay available offline. Only the final page and its completion marker commit together.
      try context.save()
    } while after != nil
    catalogGeneration += 1
    try reloadLocal()
  }

  func command(_ path: String, method: String, fields: [String: String] = [:]) async throws {
    if method == "DELETE", path.hasPrefix("/api/feeds/") {
      try await unsubscribe([String(path.split(separator: "/").last!)])
      return
    }
    guard let saved = session else { return }
    let (data, status) = try await api.raw(
      path, method: method, token: saved.token, body: JSONEncoder().encode(fields))
    guard session?.token == saved.token else { return }
    guard (200..<300).contains(status) else {
      let result = try? JSONDecoder().decode(APIEnvelope<EmptyResponse>.self, from: data)
      throw APIError(status: status, message: result?.error ?? "操作失败")
    }
    catalogGeneration += 1
    let id = path.split(separator: "/").last.map(String.init) ?? ""
    if path.hasPrefix("/api/feeds") {
      let result = try JSONDecoder().decode(APIEnvelope<FeedDTO>.self, from: data)
      guard var feed = result.data else { throw APIError(status: 0, message: "订阅响应无效") }
      feed.metadataIncomplete = true
      try applyFeed(feed)
      do { try await loadFeedMetadata(feed.id, saved: saved) }
      catch {
        guard session?.token == saved.token else { throw CancellationError() }
        context.rollback()
        try reloadLocal()
        if feeds.contains(where: { $0.id == feed.id && $0.metadataIncomplete == true }) {
          self.error = "订阅已添加，请下拉刷新获取文章"
        }
      }
      cacheArticles(saved)
      return
    } else if path.hasPrefix("/api/folders") {
      if method == "DELETE" {
        folders.removeAll { $0.id == id }
        for index in feeds.indices where feeds[index].folderId == id { feeds[index].folderId = nil }
      } else {
        let result = try JSONDecoder().decode(APIEnvelope<FolderDTO>.self, from: data)
        if let folder = result.data {
          folders.removeAll { $0.id == folder.id }
          folders.append(folder)
        }
      }
    }
    feeds.sort { ($0.sortOrder ?? 0, $0.id) < ($1.sortOrder ?? 0, $1.id) }
    folders.sort { ($0.sortOrder ?? 0, $0.id) < ($1.sortOrder ?? 0, $1.id) }
    let value = try catalog(saved.account.id) ?? makeCatalog(saved.account.id)
    value.feeds = try JSONEncoder().encode(feeds)
    value.folders = try JSONEncoder().encode(folders)
    try context.save()
    try reloadLocal()
  }
}
