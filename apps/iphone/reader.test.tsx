import { expect, open, test } from "nsh/test";

const articles = Array.from({ length: 64 }, (_, i) => ({
  id: `row-${i}`, title: `Story ${i}`, feedId: "daily", isRead: false,
  isStarred: false, isReadLater: false, content: "<p>Story text</p>",
}));
const catalog = { articles, feeds: [{ id: "daily", title: "Daily" }], folders: [], status: "" };
const preferences = { hasAvatar: false, name: "Reader", email: "reader@example.test", sort: "desc", language: "zh-CN", appearance: "system", days: 30 };
const guidance = "导入完成，请返回阅读器点按“同步”刷新订阅列表。";

function reader(handlers: Record<string, unknown> = {}, height = 844) {
  return open("./App.tsx", { platform: "ios", width: 402, height, host: { handlers: {
    sessionState: true, library: catalog, settings: preferences,
    openArticle: ({ id }: { id: string }) => articles.find((row) => row.id === id),
    ...handlers,
  } } });
}

for (const route of ["设置", "Story 39"]) {
  test(`restores the shifted last row of the first page after ${route}`, async () => {
    const app = await reader({}, 252);
    const list = "id:iphone-article-list";
    const row = "label:Story 39";
    await app.waitFor(list);
    await app.scroll(list, 4000);
    const top = app.layout(list)!.y;
    await app.scroll(list, app.layout(row)!.y - top + 4);
    const y = app.layout(row)!.y;
    expect(y <= top && y + app.layout(row)!.height > top).toBe(true);
    await app.press(route);
    const back = route === "设置" ? "返回阅读器" : "返回列表";
    await app.waitFor(back);
    await app.host.send("catalog", { ...catalog, articles: [{ ...articles[0], id: "new", title: "New" }, ...articles] });
    await app.press(back);
    await app.waitFor(row);
    expect(Math.abs(app.layout(row)!.y - y) <= 1).toBe(true);
    await app.keyboard.press("Enter");
    await app.waitFor(back);
    if (route === "Story 39") {
      const opened = app.host.calls().filter(({ name }) => name === "openArticle");
      expect(opened.map(({ data }) => data)).toEqual(Array(2).fill({ id: "row-39", refreshOnly: false }));
    }
  });
}

test("row commands operate on an unread article without opening it", async () => {
  const app = await reader({ changeArticle: true, openOriginal: true });
  const trigger = "label:文章操作：Story 0";
  for (const command of ["收藏", "加入稍后读", "打开原文", "标为已读"]) {
    await app.press(trigger);
    await app.press(`role:menuitem[${command}]`);
  }
  expect(app.host.calls().filter(({ name }) => ["changeArticle", "openOriginal", "openArticle"].includes(name))).toEqual([
    { name: "changeArticle", data: { id: "row-0", field: "isStarred", value: 1 } },
    { name: "changeArticle", data: { id: "row-0", field: "isReadLater", value: 1 } },
    { name: "openOriginal", data: { id: "row-0" } },
    { name: "changeArticle", data: { id: "row-0", field: "isRead", value: 1 } },
  ]);
});

test("folder disclosures sum available feed counts and refresh after mark-read", async () => {
  const feeds = [
    { id: "a", title: "First", folderId: "work", unreadCount: 2 },
    { id: "b", title: "Second", folderId: "work", unreadCount: 1 },
    { id: "c", title: "Loose", folderId: null, unreadCount: 0 },
    { id: "d", title: "Unknown", folderId: "partial", unreadCount: null },
  ];
  const folders = [{ id: "work", name: "Work" }, { id: "partial", name: "Partial" }];
  const snapshot = () => ({ ...catalog, folders, feeds: feeds.map(feed => ({ ...feed, feedUrl: "https://example.test/" + feed.id })) });
  const app = await reader({ library: snapshot(), subscription: ({ operation, id }: { operation: string; id?: string }) => {
    if (operation === "readFolder") {
      for (const feed of feeds) if (feed.folderId === id) feed.unreadCount = 0;
      return true;
    }
    throw new Error(operation);
  } });
  await app.press("管理订阅"); await app.press("文件夹");
  const hint = (label: string) => app.accessibility(`label:${label}`)?.description;
  expect(hint("阅读 Work")).toBe("3 篇未读");
  expect(hint("阅读未分类")).toBe("0 篇未读");
  expect(!!hint("阅读 Partial")).toBe(false);
  await app.press("展开Work的订阅"); await app.press("展开未分类的订阅");
  expect(hint("阅读 First")).toBe("2 篇未读");
  expect(hint("阅读 Loose")).toBe("0 篇未读");
  await app.press("全部标为已读 Work");
  await app.host.send("catalog", snapshot());
  expect(hint("阅读 Work")).toBe("0 篇未读");
  expect(hint("阅读 First")).toBe("0 篇未读");
});

test("an open directory moves a feed and its count together while preserving valid management state", async () => {
  const folders = [{ id: "work", name: "Work" }, { id: "home", name: "Home" }];
  const feed = { id: "daily", title: "Daily", feedUrl: "https://example.test/daily", folderId: "work", unreadCount: 3 };
  const initial = { ...catalog, folders, feeds: [feed] };
  const app = await reader({ library: initial });
  await app.press("管理订阅"); await app.press("选择 Daily"); await app.press("文件夹");
  await app.press("展开Work的订阅"); await app.press("展开Home的订阅");
  await app.press("重命名 Work");
  const hint = (label: string) => app.accessibility(`label:${label}`)?.description;
  expect(hint("阅读 Work")).toBe("3 篇未读");
  expect(hint("阅读 Home")).toBe("0 篇未读");
  const moved = { ...initial, feeds: [{ ...feed, folderId: "home", unreadCount: 5 }] };
  await app.host.send("catalog", moved);
  expect(hint("阅读 Work")).toBe("0 篇未读");
  expect(hint("阅读 Home")).toBe("5 篇未读");
  expect(hint("阅读 Daily")).toBe("5 篇未读");
  expect(app.shows("收起Work的订阅")).toBe(true);
  expect(app.shows("收起Home的订阅")).toBe(true);
  expect(app.shows("保存文件夹名称")).toBe(true);
  await app.press("收起Home的订阅");
  expect(app.shows("阅读 Daily")).toBe(false);
  await app.host.send("catalog", { ...moved, folders: [folders[1]] });
  expect(app.shows("新文件夹名称")).toBe(true);
  await app.press("订阅");
  expect(app.shows("取消选择 Daily")).toBe(true);
  await app.press("重命名 Daily");
  await app.host.send("catalog", { ...moved, feeds: [] });
  expect(app.shows("保存订阅名称")).toBe(false);
  expect(app.shows("退订所选")).toBe(false);
  await app.host.send("catalog", moved);
  expect(app.shows("选择 Daily")).toBe(true);
  expect(app.shows("保存订阅名称")).toBe(false);
});

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=";

test("profile refresh clears an already displayed cached avatar", async () => {
  const app = await reader({ settings: ({ operation }: { operation: string }) => {
    if (operation === "profile") return preferences;
    if (operation === "avatarRead") return image;
    return { ...preferences, hasAvatar: true };
  } });
  await app.press("设置");
  await app.press("个人资料");
  await app.waitFor("选择头像");
  expect(app.host.calls().filter(({ name }) => name === "settings").map(({ data }) => data)).toEqual([
    { operation: "get" }, { operation: "avatarRead" }, { operation: "profile" },
  ]);
  expect(app.shows("移除头像")).toBe(false);
  expect(app.shows("当前头像")).toBe(false);
});

test("a pending avatar read cannot repopulate the refreshed profile", async () => {
  const app = await open("./tests/AvatarProfileRefresh.tsx", { platform: "ios", host: { handlers: { settings: image } } });
  await app.waitFor("选择头像");
  expect(app.host.calls().map(({ data }) => data)).toEqual([{ operation: "avatarRead" }]);
  expect(app.shows("移除头像")).toBe(false);
  expect(app.shows("当前头像")).toBe(false);
});

const previewError = "无法加载头像预览";

function failedAvatarRead(waitForRefresh: boolean) {
  return open("./tests/AvatarProfileRefresh.tsx", { platform: "ios", host: {
    params: { waitForRefresh },
    handlers: { settings: ({ operation }: { operation: string }) => {
      throw new Error(operation === "avatarRemove" ? "移除失败，请重试" : "头像不存在");
    } },
  } });
}

test("avatar read rejection before profile removal clears its visible error", async () => {
  const app = await failedAvatarRead(true);
  await app.waitFor(previewError);
  await app.host.send("profileRemoved");
  expect(app.shows(previewError)).toBe(false);
  expect(app.shows("移除头像")).toBe(false);
});

test("avatar read rejection after profile removal stays silent", async () => {
  const app = await failedAvatarRead(false);
  await app.waitFor("选择头像");
  expect(app.host.calls().map(({ data }) => data)).toEqual([{ operation: "avatarRead" }]);
  expect(app.shows("移除头像")).toBe(false);
  expect(app.shows(previewError)).toBe(false);
});

test("avatar removal by profile refresh preserves action feedback", async () => {
  const app = await failedAvatarRead(true);
  await app.waitFor(previewError);
  await app.press("移除头像");
  const feedback = "text:/移除失败，请重试/";
  await app.waitFor(feedback);
  await app.host.send("profileRemoved");
  expect(app.shows(feedback)).toBe(true);
  expect(app.shows(previewError)).toBe(false);
});

for (const completion of ["confirmOPML", "refreshOPML"]) {
  test(`shows subscription refresh guidance when ${completion} completes the import`, async () => {
    const app = await reader({ settings: ({ operation }: { operation: string }) => {
      if (operation === "get") return preferences;
      return { id: "job", total: 1, skipped: 0, failed: 0, imported: operation === completion ? 1 : 0,
        status: operation === completion ? "completed" : operation === "importOPML" ? "preview" : "processing" };
    } });
    await app.press("设置"); await app.press("导入 OPML"); await app.press("确认导入");
    if (completion === "refreshOPML") {
      expect(app.shows(guidance)).toBe(false);
      await app.press("刷新导入进度");
    }
    await app.waitFor(guidance);
  });
}
