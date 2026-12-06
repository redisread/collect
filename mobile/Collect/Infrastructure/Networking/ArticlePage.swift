import Foundation

struct ArticlePage: Decodable, Sendable {
  var articles: [ArticleDTO]
  var next: String?
}

struct FolderReadReceipt: Decodable, Sendable {
  let folderId: String
  let articles: [ArticleDTO]
  let next: String?
  // Older servers return only the folder and its post-mutation article snapshot.
  let coveredFeedIds: Set<String>?
  let changedArticleIds: Set<String>?
}
