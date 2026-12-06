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
  // Local override of account-wide coverage. A full folder receipt can establish coverage before initial sync.
  var metadataIncomplete: Bool?

  func preservingMetadataCoverage(from previous: FeedDTO?) -> Self {
    guard unsubscribedAt == nil, previous?.unsubscribedAt == nil,
      let coverage = previous?.metadataIncomplete else { return self }
    var updated = self
    updated.metadataIncomplete = metadataIncomplete ?? coverage
    updated.unreadCount = unreadCount ?? previous?.unreadCount
    return updated
  }
}
