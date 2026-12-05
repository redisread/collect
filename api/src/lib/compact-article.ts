import type { CompactArticle } from "./article-list";

// Search and smart folders may select extra columns for matching and ranking.
export function compactArticle({ id, feedId, title, isRead, isStarred, isReadLater }: CompactArticle): CompactArticle {
  return { id, feedId, title, isRead, isStarred, isReadLater };
}
