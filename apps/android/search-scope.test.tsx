import { expect, open, test } from "nsh/test";

const story = (id: string) => ({id, feedId: "daily", title: id, isRead: false, isStarred: false});
const collection = (data: unknown[]) => JSON.stringify({success: true, data});

async function reader() {
  return open("./App.tsx", {platform: "android", host: {handlers: {
    session: JSON.stringify({signedIn: true}),
    articles: JSON.stringify({articles: [story("Library story")], next: null, pending: false}),
    smartGroups: collection([{id: "weekend", name: "Weekend"}]),
    smartGroupArticles: JSON.stringify({articles: [story("Weekend story")], total: 1}),
    subscription: ({operation}: {operation: string}) => operation === "folders"
      ? collection([{id: "notes", name: "Notebooks"}]) : collection([{id: "daily", folderId: "notes", title: "Daily"}]),
    search: ({query, page, folderId, feedId}: {query: string; page: number; folderId?: string; feedId?: string}) =>
      JSON.stringify({articles: [story(`${query} ${folderId ?? feedId ?? "all"} ${page}`)], total: 2, page, pageSize: 1, query}),
  }}});
}

test("changing search scope retains a draft and restarts a submitted query from page one", async () => {
  const app = await reader();
  await app.waitFor("Library story"); await app.press("搜索文章"); await app.type("搜索关键词", "field");
  await app.press("更改范围"); await app.press("Daily");
  await app.waitFor("搜索范围：Daily"); expect(app.shows("text:field")).toBe(true);
  expect(app.host.calls().filter(call => call.name === "search")).toEqual([]);
  await app.press("搜索"); await app.waitFor("field daily 1");
  await app.press("加载更多搜索结果"); await app.waitFor("field daily 2");
  await app.press("更改范围"); await app.press("查看Notebooks"); await app.waitFor("field notes 1");
  expect(app.shows("field daily 2")).toBe(false);
  await app.press("更改范围"); await app.press("全部文章"); await app.waitFor("field all 1");
  expect(app.host.calls().filter(call => call.name === "search").map(call => call.data)).toEqual([
    {query: "field", page: 1, feedId: "daily"}, {query: "field", page: 2, feedId: "daily"},
    {query: "field", page: 1, folderId: "notes"}, {query: "field", page: 1},
  ]);
});

test("opening a saved group exits search rather than treating it as a keyword scope", async () => {
  const app = await reader();
  await app.waitFor("Library story"); await app.press("搜索文章"); await app.type("搜索关键词", "field");
  await app.press("搜索"); await app.waitFor("field all 1");
  await app.press("更改范围"); await app.press("Weekend"); await app.waitFor("Weekend story");
  expect(app.shows("退出搜索")).toBe(false);
  await app.press("搜索文章"); await app.waitFor("智能分组不支持关键词搜索，此处搜索全部订阅。");
  expect(app.shows("text:field")).toBe(false);
});
