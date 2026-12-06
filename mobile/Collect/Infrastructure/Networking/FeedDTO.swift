import Foundation

struct FeedDTO: Codable, Identifiable, Sendable, Equatable {
  let id: String
  var unsubscribedAt: String?
  var sortOrder: Int?
  var autoExtract: Bool?
  var title: String
  var folderId: String?
  var feedUrl: String
  var unreadCount: Int?
  // Local state in CachedCatalog.feeds. Older catalog JSON and server responses omit it.
  var metadataIncomplete: Bool?

  func preservingIncompleteLoad(from previous: FeedDTO?) -> Self {
    guard unsubscribedAt == nil, previous?.metadataIncomplete == true else { return self }
    var updated = self
    updated.metadataIncomplete = true
    updated.unreadCount = unreadCount ?? previous?.unreadCount
    return updated
  }
}
