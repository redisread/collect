import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../../apps/client/api";
import articles from "../routes/articles";
import smartFolders from "../routes/smart-folders";
import { createTestD1 } from "./helpers/d1";

vi.mock("../lib/auth", () => ({ createAuth: () => ({ api: {
  getSession: async ({ headers }) => headers.get("cookie") === "session=owner" ? { user: { id: "owner" } } : null,
} }) }));
const app = new Hono().route("/api/articles", articles).route("/api/smart-folders", smartFolders);
const columns = ["id", "feed_id", "title", "is_read", "is_starred", "is_read_later"];
const keys = ["id", "feedId", "title", "isRead", "isStarred", "isReadLater"];
const legacyKeys = [...keys, "url", "summary", "author", "imageUrl", "publishedAt", "createdAt"];
let db, prepare;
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
  prepare = vi.spyOn(db.binding, 'prepare');
});
afterEach(() => { vi.unstubAllGlobals(); db.close(); });

function request(path, signedIn = true) {
  return app.request('/api/' + path, { headers: signedIn ? { cookie: 'session=owner' } : {} }, { DB: db.binding });
}
async function page(path) {
  const response = await request(path);
  expect(response.status).toBe(200);
  return (await response.json()).data;
}
function expectProjection(extra = []) {
  const selects = prepare.mock.calls.map(([sql]) => /^select (.*?) from "articles" where /i.exec(sql)?.[1])
    .filter(fields => fields && fields !== 'count(*)');
  expect(selects).toHaveLength(1);
  expect(selects[0].split(', ').sort()).toEqual([...columns, ...extra].map(name => `"${name}"`).sort());
}
async function comparePage(path, expectedIds, legacyFields, extraColumns = []) {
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
  const compare = (query, ids) => comparePage('articles/search?' + query, ids, fields, ['summary','content']);
  await compare('q=needle&pageSize=2', ['a','b']);
  await compare('q=needle&pageSize=2&page=2', ['c']);
  await compare('q=%25_', ['b']);
  await compare('q=ΑΘΗΝΑ', ['a']);
  expect((await page('articles/search?q=αθηνα&view=compact')).total).toBe(0);
  const legacy = await page('articles/search?q=needle');
  expect(legacy.articles[0]).toMatchObject({ id:'a', content:body, highlightedTitle:'<mark>Needle</mark> ÄPFEL', matchScore:23 });
});

const rule = (field, operator, value) => ({ field, operator, value });
it.each([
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

it('keeps all compact endpoints authenticated and foreign folders and details inaccessible', async () => {
  for (const path of ['articles?', 'articles/search?q=needle&', 'smart-folders/g/articles?']) {
    expect((await request(path+'view=compact', false)).status).toBe(401);
  }
  expect((await request('smart-folders/foreign/articles?view=compact')).status).toBe(404);
  expect((await request('articles/foreign')).status).toBe(404);
});

it.each([{ feed:'f' }, { query:'needle' }, { group:'g' }])('opens the first Web list detail and updates its flags for %j', async scope => {
  vi.stubGlobal('fetch', (url, init) => {
    expect(init.credentials).toBe('same-origin');
    return app.request(url, { ...init, headers: { ...init.headers, cookie: 'session=owner' } }, { DB: db.binding });
  });
  const list = await api.list({ feed:'', article:'', subscriptions:false, ...scope }, 1);
  const first = list.articles[0];
  expect(Object.keys(first).sort()).toEqual([...keys].sort());
  expect(first.isRead).toBe(false);
  const detail = await api.detail(first.id);
  expect(detail).toMatchObject({ id:first.id, url:`https://f/${first.id}`, isRead:true, content:first.id === 'a' ? body : null });
  expect(detail).toHaveProperty('summary');
  expect(await api.flag(first, 'isStarred')).toMatchObject({ id:first.id, isStarred:!first.isStarred });
});
