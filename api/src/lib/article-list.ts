import { articles, type Article } from "../db/schema";

export const compactArticleColumns = {
  id: articles.id,
  feedId: articles.feedId,
  title: articles.title,
  isRead: articles.isRead,
  isStarred: articles.isStarred,
  isReadLater: articles.isReadLater,
};

export const legacyArticleColumns = {
  id: articles.id,
  feedId: articles.feedId,
  title: articles.title,
  url: articles.url,
  summary: articles.summary,
  content: articles.content,
  author: articles.author,
  imageUrl: articles.imageUrl,
  publishedAt: articles.publishedAt,
  isRead: articles.isRead,
  isStarred: articles.isStarred,
  isReadLater: articles.isReadLater,
  createdAt: articles.createdAt,
};

export type CompactArticle = Pick<Article, keyof typeof compactArticleColumns>;

// Search and smart folders may select extra columns for matching and ranking.
export function compactArticle({ id, feedId, title, isRead, isStarred, isReadLater }: CompactArticle): CompactArticle {
  return { id, feedId, title, isRead, isStarred, isReadLater };
}
