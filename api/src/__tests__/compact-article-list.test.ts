import type { CloudflareEnv } from "../types";
import type { CompactArticle } from "../lib/article-list";
import type { SmartFolderCondition, SmartFolderRules } from "../db/schema";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import articles from "../routes/articles";
import smartFolders from "../routes/smart-folders";
import { createTestD1 } from "./helpers/d1";

// Run the browser HTTP client with Node's TypeScript loader. API CI runs before NSH generates its compiler configuration.
const { api } = createRequire(import.meta.url)("../../../apps/client/api.ts");
vi.mock("../lib/auth", () => ({ createAuth: () => ({ api: {
  getSession: async ({ headers }: { headers: Headers }) => headers.get("cookie") === "session=owner" ? { user: { id: "owner" } } : null,
} }) }));
const app = new Hono<{ Bindings: CloudflareEnv }>().route("/api/articles", articles).route("/api/smart-folders", smartFolders);
const columns = ["id", "feed_id", "title", "is_read", "is_starred", "is_read_later"];
const keys = ["id", "feedId", "title", "isRead", "isStarred", "isReadLater"] as const;
const legacyKeys = [...keys, "url", "summary", "author", "imageUrl", "publishedAt", "createdAt"];
let db: ReturnType<typeof createTestD1>;
const spyPrepare = () => vi.spyOn(db.binding, "prepare");
let prepare: ReturnType<typeof spyPrepare>;
const body = "needle ΑΘΗΝΑ ".repeat(1000);
beforeEach(() => {
  db = createTestD1();
  db.sqlite.exec(`INSERT INTO user(id,name,email,created_at,updated_at) VALUES ('owner','O','o@test',0,0),('other','X','x@test',0,0);
    INSERT INTO feeds(id,user_id,title,url,feed_url) VALUES ('f','owner','F','https://f','https://f/rss'),('x','other','X','https://x','https://x/rss');
    INSERT INTO smart_folders(id,user_id,name,rules) VALUES ('g','owner','Group','{"operator":"OR","conditions":[]}'),('foreign','other','Group','{}');`);
  const insert = db.sqlite.prepare(`INSERT INTO articles(id,user_id,feed_id,title,url,published_at,content,summary,author,is_starred)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insert.run('a','owner','f','Needle ÄPFEL','https://f/a','2026-01-02',body,null,'İpek',1);
  insert.run('b','owner','f','Äpfel','https://f/b','2026-01-02',null,'needle %_',null,null);
  insert.run('c','owner','f','Needle','https://f/c',null,null,'','',0);
  insert.run('foreign','other','x','Needle ÄPFEL','https://x/a','2026-01-03',body,'needle %_','İpek',1);
  prepare = spyPrepare();
});
afterEach(() => { vi.unstubAllGlobals(); db.close(); });

function request(path: string, signedIn = true) {
  return app.request('/api/' + path, { headers: signedIn ? { cookie: 'session=owner' } : {} }, { DB: db.binding } as CloudflareEnv);
}
async function page(path: string) {
  const response = await request(path);
  expect(response.status).toBe(200);
  return (await response.json() as {data: {articles: CompactArticle[]; total: number; folder?: {id:string; name:string}}}).data;
}
function expectProjection(extra: string[] = []) {
  const selects = prepare.mock.calls.map(([sql]) => /^select (.*?) from "articles" where /i.exec(sql)?.[1])
    .filter((fields): fields is string => !!fields && fields !== 'count(*)');
  expect(selects).toHaveLength(1);
  expect(selects[0].split(', ').sort()).toEqual([...columns, ...extra].map(name => `"${name}"`).sort());
}
async function comparePage(path: string, expectedIds: string[], legacyFields: string[], extraColumns: string[] = []) {
  const legacy = await page(path);
  prepare.mockClear();
  const compact = await page(path + '&view=compact');
  expectProjection(extraColumns);
  expect(compact.articles.map(row => row.id)).toEqual(expectedIds);
  for (const row of legacy.articles) expect(Object.keys(row).sort()).toEqual([...legacyFields].sort());
  expect(compact).toEqual({ ...legacy, articles: legacy.articles.map(row => Object.fromEntries(keys.map(key => [key, row[key]]))) });
  return compact;
}

it('projects normal pages, preserves null flags, filters and saved or explicit order', async () => {
  db.sqlite.exec("INSERT INTO user_preferences(id,user_id,article_sort_order) VALUES ('p','owner','asc')");
  const fields = [...legacyKeys, 'expiresAt'];
  const first = await comparePage('articles?pageSize=2', ['a','b'], fields);
  expect(first.articles[1].isStarred).toBeNull();
  expect(first.total).toBe(3);
  await comparePage('articles?page=2&pageSize=2', ['c'], fields);
  await comparePage('articles?sort=desc&pageSize=2', ['b','a'], fields);
  await comparePage('articles?filter=starred', ['a'], fields);
  expect(await page('articles?view=unknown')).toEqual(await page('articles'));
  expect((await page('articles?view=compact&feedId=x')).total).toBe(0);
});

it('keeps search ranking within each date-ordered page and preserves literal substring matching', async () => {
  const fields = [...legacyKeys, 'content', 'highlightedTitle', 'highlightedSummary', 'matchScore'];
  const compare = (query: string, ids: string[]) => comparePage('articles/search?' + query, ids, fields, ['summary','content']);
  await compare('q=needle&pageSize=2', ['a','b']);
  await compare('q=needle&pageSize=2&page=2', ['c']);
  await compare('q=%25_', ['b']);
  await compare('q=ΑΘΗΝΑ', ['a']);
  expect((await page('articles/search?q=αθηνα&view=compact')).total).toBe(0);
  const legacy = await page('articles/search?q=needle');
  expect(legacy.articles[0]).toMatchObject({ id:'a', content:body, highlightedTitle:'<mark>Needle</mark> ÄPFEL', matchScore:23 });
});

it('keeps search scoped to the selected feed, folder, or explicit uncategorized range', async () => {
  db.sqlite.exec(`INSERT INTO folders(id,user_id,name) VALUES ('folder','owner','Folder'),('folder-two','owner','Folder Two');
    INSERT INTO feeds(id,user_id,folder_id,title,url,feed_url) VALUES
      ('same-a','owner','folder','Same title','https://a','https://a/rss'),
      ('same-b','owner','folder-two','Same title','https://b','https://b/rss'),
      ('uncategorized','owner',NULL,'Uncategorized','https://u','https://u/rss');`);
  const insert = db.sqlite.prepare(`INSERT INTO articles(id,user_id,feed_id,title,url,published_at,content,summary)
    VALUES (?,?,?,?,?,?,?,?)`);
  insert.run('folder-hit','owner','same-a','Needle folder','https://a/1','2026-01-04','',null);
  insert.run('other-folder-hit','owner','same-b','Other folder','https://b/1','2026-01-05','body needle',null);
  insert.run('uncategorized-hit','owner','uncategorized','Other','https://u/1','2026-01-06','body needle',null);

  const search = async (scope: string) => {
    const result = await page(`articles/search?q=needle&view=compact${scope}`);
    return result.articles.map(row => row.id).sort();
  };
  expect(await search('')).toEqual(['a','b','c','folder-hit','other-folder-hit','uncategorized-hit']);
  expect(await search('&feedId=same-a')).toEqual(['folder-hit']);
  expect(await search('&feedId=same-b')).toEqual(['other-folder-hit']);
  expect(await search('&folderId=folder')).toEqual(['folder-hit']);
  expect(await search('&folderId=')).toEqual(['a','b','c','uncategorized-hit']);
  const native = await request('articles/search?q=needle&page=1&pageSize=100&view=compact&includeVersions=true');
  const nativeBody = await native.json() as {data: {articles: {id:string;readVersion:number;starVersion:number}[]}};
  expect(nativeBody.data.articles.find(row => row.id === 'a')).toMatchObject({readVersion:0,starVersion:0});
  expect((await request('articles/search?q=%20%20&view=compact')).status).toBe(400);
});

const rule = (field: SmartFolderCondition["field"], operator: SmartFolderCondition["operator"], value: string) => ({ field, operator, value });
it.each<[SmartFolderRules['operator'], SmartFolderCondition[], string[], string[]]>([
  ['OR', [], ['b','a','c'], []],
  ['AND', [rule('title','endsWith','äpfel'), rule('feedId','equals','F')], ['b','a'], []],
  ['OR', [rule('author','startsWith','i̇'), rule('summary','endsWith','%_')], ['b','a'], ['author','summary']],
  ['AND', [rule('content','contains','αθηνα')], ['a'], ['content']],
  ['AND', [rule('summary','equals','')], ['c'], ['summary']],
])('preserves smart folder %s matching for %j', async (operator, conditions, ids, extra) => {
  db.sqlite.prepare("UPDATE smart_folders SET rules=? WHERE id='g'").run(JSON.stringify({ operator, conditions }));
  for (const pageNumber of [1, 2]) {
    const result = await comparePage(`smart-folders/g/articles?pageSize=1&page=${pageNumber}`, ids.slice(pageNumber-1,pageNumber), [...legacyKeys,'content'], extra);
    expect(result.total).toBe(ids.length);
    expect(result.folder).toMatchObject({ id:'g', name:'Group' });
  }
});

it('returns article versions to native smart-folder readers without widening default compact rows', async () => {
  db.sqlite.exec("UPDATE articles SET read_version=4, star_version=7 WHERE id='a'");
  const regular = await page('smart-folders/g/articles?view=compact&pageSize=10');
  expect(regular.articles.find(row => row.id === 'a')).not.toHaveProperty('starVersion');
  prepare.mockClear();
  const native = await page('smart-folders/g/articles?view=compact&includeVersions=true&pageSize=10');
  expectProjection(['read_version', 'star_version']);
  expect(native.articles.find(row => row.id === 'a')).toMatchObject({readVersion:4, starVersion:7});
});

it('keeps all compact endpoints authenticated and foreign folders and details inaccessible', async () => {
  for (const path of ['articles?', 'articles/search?q=needle&', 'smart-folders/g/articles?']) {
    expect((await request(path+'view=compact', false)).status).toBe(401);
  }
  expect((await request('smart-folders/foreign/articles?view=compact')).status).toBe(404);
  expect((await request('articles/foreign')).status).toBe(404);
});

it.each([
  { scope: { feed: 'f' }, path: '/api/articles', params: { feedId: 'f' }, firstId: 'b' },
  { scope: { query: 'needle' }, path: '/api/articles/search', params: { q: 'needle' }, firstId: 'a' },
  { scope: { group: 'g' }, path: '/api/smart-folders/g/articles', params: {}, firstId: 'b' },
])('opens the first Web detail and updates flags for $path', async ({ scope, path, params, firstId }) => {
  const send = vi.fn((url: string, init: RequestInit & {credentials: string}) => {
    expect(init.credentials).toBe('same-origin');
    const headers = new Headers(init.headers);
    headers.set('cookie', 'session=owner');
    return app.request(url, { ...init, headers }, { DB: db.binding } as CloudflareEnv);
  });
  vi.stubGlobal('fetch', send);
  const list = await api.list({ feed:'', article:'', subscriptions:false, ...scope }, 1);
  const requested = new URL(send.mock.calls[0][0], 'https://test');
  expect(requested.pathname).toBe(path);
  expect(Object.fromEntries(requested.searchParams)).toEqual({ page:'1', view:'compact', ...params });
  const first = list.articles[0];
  expect(first.id).toBe(firstId);
  expect(Object.keys(first).sort()).toEqual([...keys].sort());
  expect(first.isRead).toBe(false);
  const detail = await api.detail(first.id);
  expect(detail).toMatchObject({ id:first.id, url:`https://f/${first.id}`, isRead:true, content:first.id === 'a' ? body : null });
  expect(detail).toHaveProperty('summary');
  expect(await api.flag(first, 'isStarred')).toMatchObject({ id:first.id, isStarred:!first.isStarred });
});
