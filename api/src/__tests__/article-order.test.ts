import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import articles from "../routes/articles";
import articlesV2 from "../routes/v2/articles";
import settings from "../routes/settings";
import folders from "../routes/folders";
import feeds from "../routes/feeds";
import native from "../routes/native";
import { nativeSyncPage } from "../lib/native-sync";
import { getDb } from "../db";
import { createTestD1 } from "./helpers/d1";
import type { CloudflareEnv } from "../types";

vi.mock("../middleware/auth", () => ({ authMiddleware: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => { c.set("userId", "owner"); await next(); } }));
const app = new Hono<{ Bindings: CloudflareEnv }>().route("/articles", articles)
  .route("/v2", articlesV2).route("/settings", settings).route("/folders", folders).route("/feeds", feeds).route("/native", native);
let db: ReturnType<typeof createTestD1>;
let env: CloudflareEnv;
beforeEach(() => {
  db = createTestD1();
  env = { DB: db.binding } as CloudflareEnv;
  db.sqlite.exec(`INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('owner','O','o@test',0,0),('other','X','x@test',0,0);
    INSERT INTO folders(id,user_id,name) VALUES ('folder','owner','F'),('foreign','other','X');
    INSERT INTO feeds(id,user_id,title,url,feed_url,folder_id) VALUES ('f','owner','F','https://f','https://f/rss','folder'),('outside','owner','O','https://o','https://o/rss',NULL),('x','other','X','https://x','https://x/rss','foreign');`);
  const insert = db.sqlite.prepare('INSERT INTO articles(id,user_id,feed_id,title,url,published_at) VALUES (?,?,?,?,?,?)');
  for (const [id, date] of [['a','2026-01-01T00:00:00Z'],['b','2026-01-01T00:00:00Z'],['c','2026-01-02T01:00:00+01:00'],['d',null],['e','invalid']]) {
    insert.run(id,'owner','f',id,`https://f/${id}`,date);
  }
  insert.run('other','other','x','Other','https://x/a',null);
  insert.run('outside','owner','outside','Outside','https://o/a',null);
});
afterEach(() => db.close());
const request = (path: string, body: unknown, method = 'PUT') => app.request(`https://test${path}`, {method,headers:{'content-type':'application/json'},body:JSON.stringify(body)},env);
it('persists isolated preferences and publishes subsequent changes to native sync', async () => {
  expect((await request('/settings/article-sort',{articleSortOrder:'asc'})).status).toBe(200);
  const first = await nativeSyncPage(getDb(env.DB),'owner',0);
  expect(first.preferences?.articleSortOrder).toBe('asc');
  await request('/settings/article-sort',{articleSortOrder:'desc'});
  const next = await nativeSyncPage(getDb(env.DB),'owner',first.cursor);
  expect(next.preferences?.articleSortOrder).toBe('desc');
  expect(db.sqlite.prepare("SELECT count(*) AS n FROM user_preferences WHERE user_id='other'").get().n).toBe(0);
  expect((await request('/settings/article-sort',{articleSortOrder:'bad'})).status).toBe(400);
});
it.each(['asc','desc'])('keeps offset and cursor pages stable in %s order including invalid dates', async order => {
  await request('/settings/article-sort',{articleSortOrder:order});
  const expected = order === 'asc' ? ['a','b','c','d','e'] : ['c','b','a','e','d'];
  const offsetIDs: string[] = [];
  for (let page = 1; page <= 3; page++) {
    const result = await (await app.request(`https://test/articles?feedId=f&pageSize=2&page=${page}`,{},env)).json() as {data:{articles:{id:string}[]}};
    offsetIDs.push(...result.data.articles.map(a => a.id));
  }
  expect(offsetIDs).toEqual(expected);
  const cursorIDs: string[] = [];
  let cursor: string | null = null;
  do {
    const result = await (await app.request(`https://test/v2?feedId=f&limit=2${cursor ? '&cursor='+encodeURIComponent(cursor):''}`,{},env)).json() as {data:{items:{id:string}[];pagination:{nextCursor:string|null}}};
    cursorIDs.push(...result.data.items.map(a => a.id));
    cursor = result.data.pagination.nextCursor;
  } while (cursor);
  expect(cursorIDs).toEqual(expected);
});
it('marks the complete folder atomically and preserves other folders and accounts', async () => {
  for (let i = 0; i < 150; i++) db.sqlite.prepare("INSERT INTO articles(id,user_id,feed_id,title,url) VALUES (?,'owner','f','A',?)").run(`bulk-${i}`,`https://f/bulk-${i}`);
  const response = await request('/folders/folder/mark-all-read',{},'POST');
  expect(response.status).toBe(200);
  const receipt = await response.json() as {data:{articles:{id:string;isRead:boolean;readVersion:number}[]}};
  expect(receipt.data.articles).toHaveLength(155);
  expect(receipt.data.articles.every(article => article.isRead && article.readVersion > 0)).toBe(true);
  expect(db.sqlite.prepare("SELECT count(*) AS n FROM articles WHERE feed_id='f' AND is_read=0").get().n).toBe(0);
  expect(db.sqlite.prepare("SELECT count(*) AS n FROM articles WHERE feed_id!='f' AND is_read=0").get().n).toBe(2);
  expect((await request('/folders/foreign/mark-all-read',{},'POST')).status).toBe(404);
  expect((await request('/folders/folder/mark-all-read',{},'POST')).status).toBe(200);
});
it('attests active folder membership and only reads performed by this transaction', async () => {
  db.sqlite.exec(`INSERT INTO feeds(id,user_id,title,url,feed_url,folder_id) VALUES
    ('empty','owner','Empty','https://empty','https://empty/rss','folder'),
    ('inactive','owner','Inactive','https://inactive','https://inactive/rss','folder');
    UPDATE feeds SET unsubscribed_at='2026-12-01' WHERE id='inactive';`);
  const move = (id: string, folderId: string | null) => request('/feeds/batch/move', { ids: [id], folderId }, 'POST');
  expect((await move('outside', 'folder')).status).toBe(200);
  expect((await move('outside', null)).status).toBe(200);
  const edit = (id: string, value: boolean, version: number) => request(`/native/articles/${id}`, { field: 'isRead', value, version }, 'PATCH');
  expect((await edit('a', true, 0)).status).toBe(200);
  const mark = async () => {
    const response = await request('/folders/folder/mark-all-read', {}, 'POST');
    expect(response.status).toBe(200);
    return (await response.json() as { data: { folderId: string; coveredFeedIds: string[]; changedArticleIds: string[];
      articles: { id: string; isRead: boolean; readVersion: number }[] } }).data;
  };
  const receipt = await mark();
  expect(receipt.folderId).toBe('folder');
  expect(receipt.articles.map(row => row.id).sort()).toEqual(['a','b','c','d','e']);
  expect(receipt.articles.every(row => row.isRead && row.readVersion === 1)).toBe(true);
  expect(receipt.coveredFeedIds?.sort()).toEqual(['empty','f']);
  expect(receipt.changedArticleIds?.sort()).toEqual(['b','c','d','e']);
  expect((await mark()).changedArticleIds).toEqual([]);
  expect((await edit('a', false, 0)).status).toBe(409);
  expect((await edit('b', false, 1)).status).toBe(200);
});

it('lists articles for accounts and folders with more than 100 subscriptions', async () => {
  for (let index = 0; index < 119; index++) {
    db.sqlite.prepare("INSERT INTO feeds(id,user_id,title,url,feed_url,folder_id) VALUES (?,'owner','Many',?,?,'folder')").run(`feed-${index}`,`https://feed-${index}.test`,`https://feed-${index}.test/rss`);
  }
  for (const query of ['', '?folderId=folder', '?filter=starred']) {
    const result = await app.request(`https://test/articles${query}`,{},env);
    expect(result.status).toBe(200);
  }
});

it('saves a compact scroll checkpoint without returning the article body', async () => {
  db.sqlite.prepare('UPDATE articles SET content=? WHERE id=?').run('long body '.repeat(4000), 'a');
  const statements = vi.spyOn(db.binding, 'prepare');
  const compact = await request('/articles/a/progress?view=progress', { progress: 97, position: 'p4' });
  expect(statements.mock.calls).toHaveLength(1);
  expect(statements.mock.calls[0][0]).not.toMatch(/\bcontent(?:_text)?\b/i);
  expect(compact.status).toBe(200);
  expect(await compact.json()).toEqual({ success: true, data: { id: 'a', readingProgress: 97 } });
  const readback = await app.request('/articles/a/progress', {}, env);
  expect(await readback.json()).toMatchObject({ data: { articleId: 'a', readingProgress: 97, lastReadPosition: 'p4' } });
  const legacy = await request('/articles/a/progress', { progress: 21 });
  expect(await legacy.json()).toMatchObject({ data: { readingProgress: 21, isRead: true, content: 'long body '.repeat(4000), markedAsRead: false } });
  expect((await request('/articles/other/progress?view=progress', { progress: 99 })).status).toBe(404);
  expect((await app.request('/articles/other/progress', {}, env)).status).toBe(404);
  expect((await request('/articles/missing/progress?view=progress', { progress: 99 })).status).toBe(404);
});

it('counts one completion across concurrent timed checkpoints and keeps compact receipts stable', async () => {
  const responses = await Promise.all([2, 3].map(timeSpent => request('/articles/a/progress', { progress: 95, timeSpent })));
  const receipts = await Promise.all(responses.map(response => response.json() as Promise<{data: {markedAsRead: boolean}}>));
  expect(receipts.map(r => r.data.markedAsRead).sort()).toEqual([false, true]);
  const batch = vi.spyOn(db.binding, 'batch');
  const timed = await request('/articles/a/progress?view=progress', { progress: 99, timeSpent: 1 });
  expect(batch.mock.calls).toHaveLength(1);
  expect(batch.mock.calls[0][0]).toHaveLength(2);
  expect(await timed.json()).toEqual({ success: true, data: { id: 'a', readingProgress: 99 } });
  await request('/articles/b/progress?view=progress', { progress: 100 });
  expect((await request('/articles/other/progress?view=progress', { progress: 100, timeSpent: 50 })).status).toBe(404);
  expect(db.sqlite.prepare('SELECT user_id, articles_read, reading_time_minutes FROM reading_stats').all())
    .toEqual([{ user_id: 'owner', articles_read: 1, reading_time_minutes: 6 }]);
});

it('keeps legacy progress and completion receipts when daily statistics cannot be saved', async () => {
  db.sqlite.exec(`CREATE TRIGGER stats_unavailable BEFORE INSERT ON reading_stats
    BEGIN SELECT RAISE(ABORT, 'statistics unavailable'); END;`);
  const response = await request('/articles/a/progress', { progress: 96, timeSpent: 2 });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { id: 'a', readingProgress: 96, isRead: true, markedAsRead: true } });
  const readback = await app.request('/articles/a/progress', {}, env);
  expect(await readback.json()).toMatchObject({ data: { readingProgress: 96 } });
  expect(db.sqlite.prepare('SELECT count(*) AS n FROM reading_stats').get().n).toBe(0);
});

it('routes search to the collection and restricts matches to the current account and folder', async () => {
  db.sqlite.exec("UPDATE articles SET summary='needle' WHERE id IN ('a','outside','other')");
  const search = async (scope: string) => {
    const response = await app.request("/articles/search?q=needle" + scope, {}, env);
    expect(response.status).toBe(200);
    const result = await response.json() as { data: { articles: { id: string }[] } };
    return result.data.articles.map(row => row.id).sort();
  };
  expect(await search("")).toEqual(["a", "outside"]);
  expect(await search("&folderId=folder")).toEqual(["a"]);
  expect(await search("&feedId=x")).toEqual([]);
  const percent = await app.request("/articles/search?q=%25", {}, env);
  expect((await percent.json() as { data: { total: number } }).data.total).toBe(0);
});
