import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

// Start scripts/preview-nsh-web.sh as in docs/decisions/0002-nsh-client.md, then run
// pnpm --filter frontend test:library. PORT selects the preview; CHROME_BIN selects Chromium.
// Only assets come from the preview. Every browser context gets its own API fixture.
const origin = `http://127.0.0.1:${process.env.PORT || 8437}`;
const title = '沿着旧河道穿过街区：为散步、停留和雨天的公共生活留出空间';
const second = '雨后的步行地图';
const other = '小型编辑部的中文排印手记';
const body = '清晨的第一班渡船靠岸时，记录员沿着堤边走了一圈。';
const city = '城市观察';
const design = '设计与技术';
const cityFeed = '街角周刊';
const designFeed = '中文排印与无障碍交互设计观察通讯';

let browser;
before(async () => {
  browser = await chromium.launch(process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
});
after(() => browser?.close());

async function library(t, width = 1557) {
  const mobile = width < 900;
  const context = await browser.newContext({ viewport: { width, height: 844 }, locale: 'zh-CN',
    deviceScaleFactor: mobile ? 1 : 2, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  t.after(() => assert.deepEqual(errors, []));

  const folders = [{ id: 'city', name: city }, { id: 'design', name: design }];
  const feeds = [{ id: 'weekly', folderId: 'city', title: cityFeed },
    { id: 'maps', folderId: 'city', title: '步行通讯' }, { id: 'type', folderId: 'design', title: designFeed }];
  const rows = [title, second, other].map((title, i) => ({ id: `a${i + 1}`, title, feedId: feeds[i].id,
    isRead: false, isStarred: false, isReadLater: false }));
  const calls = [];
  await context.route(`${origin}/api/**`, async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    calls.push(`${method} ${pathname}`);
    if (pathname === '/api/auth/get-session') return route.fulfill({ json: { user: { id: 'reader' } } });
    let data;
    if (method === 'GET' && pathname === '/api/feeds') data = feeds;
    else if (method === 'GET' && pathname === '/api/folders') data = folders;
    else if (method === 'GET' && pathname === '/api/smart-folders') data = [];
    else if (method === 'GET' && ['/api/articles', '/api/articles/search'].includes(pathname)) {
      const articles = rows.filter(row => (!searchParams.has('folderId') ||
        feeds.some(feed => feed.id === row.feedId && feed.folderId === searchParams.get('folderId'))) &&
        (!searchParams.has('feedId') || row.feedId === searchParams.get('feedId')) &&
        (!searchParams.has('filter') || (searchParams.get('filter') === 'starred' && row.isStarred)) &&
        row.title.includes(searchParams.get('q') || ''));
      data = { articles, total: articles.length };
    } else if (method === 'GET' && pathname.startsWith('/api/annotations/article/')) data = [];
    else {
      const row = rows.find(row => pathname === `/api/articles/${row.id}`);
      if (row && method === 'GET') row.isRead = true;
      else if (row && method === 'PUT' && typeof request.postDataJSON()?.isStarred === 'boolean') {
        row.isStarred = request.postDataJSON().isStarred;
      } else return route.fulfill({ status: 404, json: { error: `Unexpected ${method} ${pathname}` } });
      data = { ...row, content: `<p>${body}</p>`, url: `${origin}/sample/${row.id}`, readingProgress: 0 };
    }
    return route.fulfill({ json: { success: true, data } });
  });
  await page.goto(origin);
  const button = name => page.getByRole('button', { name, exact: true });
  await button(second).waitFor();
  return { page, button, calls };
}

function neverOpened(calls) {
  assert.deepEqual(calls.filter(call => !call.startsWith('GET ') || /^GET \/api\/articles\/(?!search$)/.test(call)), [],
    'Browsing the index must not fetch a detail (which marks it read) or write article state');
}

function between(value, low, high, label) {
  assert.ok(value >= low && value <= high, `${label}: ${value}px (expected ${low}–${high}px)`);
}

test('desktop index expands into the available space and opens a three-column reader on demand', async t => {
  const { page, button, calls } = await library(t);
  const rail = await button('全部文章').boundingBox();
  const index = await button(title).boundingBox();
  neverOpened(calls);
  assert.equal(await button('返回列表').count(), 0);
  between(rail.width, 200, 248, 'sidebar button');
  between(index.width, 950, 1010, 'index row');
  assert.ok(rail.x + rail.width <= index.x);
  await button(title).click();
  const paragraph = page.getByLabel(body, { exact: true });
  await paragraph.waitFor();
  const list = await button(`${title}，当前文章`).boundingBox();
  const reader = await paragraph.boundingBox();
  between(list.width, 320, 368, 'open article list');
  between(reader.width, 700, 790, 'reader text column');
  assert.ok(rail.x + rail.width <= list.x && list.x + list.width <= reader.x && reader.x + reader.width <= 1558);
  assert.ok(calls.includes('GET /api/articles/a1'));
  await button('返回列表').click();
  assert.equal((await button(title).boundingBox()).width, index.width);
});

test('folder disclosure is independent of filtering and survives reader and history navigation', async t => {
  const { page, button, calls } = await library(t);
  const a = button(`${city}文件夹`), b = button(`${design}文件夹`);
  await button(designFeed).waitFor();
  const start = [...calls], url = page.url(), y = (await b.boundingBox()).y;
  await a.click();
  await button(cityFeed).waitFor({ state: 'hidden' });
  assert.ok((await b.boundingBox()).y < y - 40, 'collapsed feeds release vertical space');
  assert.equal(await a.getAttribute('aria-expanded'), 'false');
  assert.equal(await b.getAttribute('aria-expanded'), 'true');
  await b.press('Enter');
  await button(designFeed).waitFor({ state: 'hidden' });
  await a.press('Space');
  await button(cityFeed).waitFor();
  assert.equal(await a.getAttribute('aria-expanded'), 'true');
  assert.equal(await b.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(calls, start);
  assert.equal(page.url(), url);
  await button(`查看文件夹：${city}`).click();
  await page.waitForURL('**/#folder=city');
  await button(other).waitFor({ state: 'hidden' });
  await button(second).waitFor();
  neverOpened(calls);
  await button(title).click();
  await page.getByText(body, { exact: true }).waitFor();
  await page.keyboard.press('j');
  await button(`${second}，当前文章`).waitFor();
  await page.goBack();
  await button(`${title}，当前文章`).waitFor();
  await button('返回列表').click();
  assert.equal(await b.getAttribute('aria-expanded'), 'false');
  await button(cityFeed).click();
  await page.waitForURL('**/#feed=weekly');
  await button(title).waitFor();
  await button(second).waitFor({ state: 'hidden' });
  assert.equal(await b.getAttribute('aria-expanded'), 'false');
});

test('bookmark survives reload, search narrows the list, browser Back restores it', async t => {
  const { page, button } = await library(t);
  await button(title).click();
  await button('收藏').click();
  await button('取消收藏').waitFor();
  await page.reload();
  await button('取消收藏').waitFor();
  await button('返回列表').click();
  await button('我的收藏').click();
  await button(`★ ${title}`).waitFor();
  await button(second).waitFor({ state: 'hidden' });
  await button('全部文章').click();
  await button(second).waitFor();
  await page.keyboard.press('/');
  await page.getByRole('textbox').fill('步行地图');
  await button('查找').click();
  await page.waitForURL(url => new URLSearchParams(url.hash.slice(1)).get('q') === '步行地图');
  await button(second).waitFor();
  await button(`★ ${title}`).waitFor({ state: 'hidden' });
  await page.goBack();
  await button(`★ ${title}`).waitFor();
  await button(other).waitFor();
});

// The NSH root clips overflow. Document scrollWidth alone misses truncated controls.
function clippedContent(page, width) {
  return page.getByRole('button').or(page.getByLabel(body, { exact: true })).evaluateAll((elements, width) => elements.flatMap(el => {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) return [];
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [box, ...range.getClientRects()];
    const left = Math.min(...rects.map(r => r.left)), right = Math.max(...rects.map(r => r.right));
    return left < -1 || right > width + 1 ? [`${el.getAttribute('aria-label') || el.textContent} [${left}, ${right}]`] : [];
  }), width);
}

for (const width of [320, 390]) {
  test(`${width}px touch library keeps list, subscriptions and reader content inside the viewport`, async t => {
    const { page, button, calls } = await library(t, width);
    const clipped = {};
    async function check(screen) {
      assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]), [width, width]);
      const items = await clippedContent(page, width);
      if (items.length) clipped[screen] = items;
    }
    await check('list');
    await button('选择订阅').tap();
    const folder = button(`${design}文件夹`);
    await button(designFeed).waitFor();
    await check('subscriptions');
    await folder.tap();
    await button(designFeed).waitFor({ state: 'hidden' });
    await button(`查看文件夹：${city}`).tap();
    await button(title).waitFor();
    await button(other).waitFor({ state: 'hidden' });
    neverOpened(calls);
    await button(title).tap();
    await page.getByText(body, { exact: true }).waitFor();
    await check('reader');
    await button('返回列表').tap();
    await button('选择订阅').tap();
    assert.equal(await folder.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(clipped, {}, `Clipped at ${width}px: ${JSON.stringify(clipped)}`);
  });
}
