import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { installFixture, articles, title, second, other, body, city, design, cityFeed, designFeed } from './library.fixture.mjs';

// Start scripts/preview-nsh-web.sh as in docs/decisions/0002-nsh-client.md, then run
// pnpm --filter frontend test:library. PORT selects the preview; CHROME_BIN selects Chromium.
// Only assets come from the preview. Every browser context gets its own API fixture.
const origin = `http://127.0.0.1:${process.env.PORT || 8437}`;
// Set SCREENSHOT_DIR to capture this same fixture instead of running layout assertions.
const screenshotDir = process.env.SCREENSHOT_DIR;
const regression = screenshotDir ? test.skip : test;

let browser;
before(async () => {
  browser = await chromium.launch(process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
});
after(() => browser?.close());

async function library(t, width = 1557, expectedErrors = new Map()) {
  const mobile = width < 900;
  const context = await browser.newContext({ viewport: { width, height: mobile ? (width === 320 ? 700 : 844) : 841 }, locale: 'zh-CN',
    deviceScaleFactor: mobile ? 1 : 2, isMobile: mobile, hasTouch: mobile, serviceWorkers: screenshotDir ? 'allow' : 'block' });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => {
    const status = /Failed to load resource: the server responded with a status of (\d+)/.exec(msg.text());
    if (msg.type() === 'error' && !(status && expectedErrors.get(msg.location().url) === Number(status[1]))) errors.push(msg.text());
  });
  page.on('response', response => {
    if (response.status() >= 400 && expectedErrors.get(response.url()) !== response.status()) errors.push(`${response.status()} ${response.url()}`);
  });
  t.after(() => assert.deepEqual(errors, []));

  const calls = await installFixture(context, origin);
  await page.goto(origin);
  const button = name => page.getByRole('button', { name, exact: true });
  await button(second).waitFor();
  if (screenshotDir) {
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 6000 });
    assert.equal((await page.getByTestId('collect-pwa-status').allTextContents()).join(''), '');
  }
  return { page, button, calls };
}

regression('reopening OPML refreshes a catalogue whose import completed on the subscriptions tab', async t => {
  const { page, button } = await library(t);
  const tab = name => page.getByRole('tab', { name, exact: true });
  const imported = { id: 'new-feed', title: '导入的新订阅', feedUrl: 'https://example.test/feed', folderId: null };
  const checkbox = page.getByRole('checkbox', { name: `选择 ${imported.title}`, exact: true });
  let status = 'preview', reads = 0;
  const job = () => ({ id: 'j1', fileName: 'sources.opml', status, total: 1, ready: status === 'preview' ? 1 : 0,
    imported: status === 'completed' ? 1 : 0, skipped: 0, failed: 0, items: [] });
  const reply = (route, data) => route.fulfill({ json: { success: true, data } });
  await page.route(`${origin}/api/feeds`, route => { reads++; return reply(route, status === 'completed' ? [imported] : []); });
  await page.route(`${origin}/api/opml/jobs`, route => reply(route, [job()]));
  const releasePoll = Promise.withResolvers();
  await page.route(`${origin}/api/opml/jobs/j1`, async route => {
    if (status === 'running') await releasePoll.promise;
    return reply(route, job());
  });
  await page.route(`${origin}/api/opml/jobs/j1/confirm`, route => { status = 'running'; return reply(route, job()); });

  await page.goto(`${origin}/#manage=feeds`);
  await tab('OPML').click();
  await button('确认导入').click();
  await button('sources.opml · 导入中').waitFor();
  const poll = await page.waitForRequest(`${origin}/api/opml/jobs/j1`);
  const cancelled = page.waitForEvent('requestfailed', request => request === poll);
  const before = reads;
  await tab('订阅').click();
  status = 'completed'; // The worker finishes while the polling view is unmounted.
  releasePoll.resolve();
  await cancelled;
  await checkbox.waitFor({ state: 'hidden' });
  assert.equal(reads, before, 'unmount cancels the outstanding poll');
  await tab('OPML').click();
  await page.getByText(/此任务曾新增 1 个订阅/).waitFor();
  await tab('订阅').click();
  await checkbox.waitFor();
  assert.equal(reads, before + 1, 'refresh the still-mounted catalogue after observing completion');
  await tab('OPML').click();
  await page.getByText(/此任务曾新增 1 个订阅/).waitFor();
  assert.equal(reads, before + 1, 'revisiting an already reconciled job does not refresh again');
});

regression('OPML reconciles older completed jobs together without replacing a newer preview', async t => {
  const { page, button } = await library(t);
  const tab = name => page.getByRole('tab', { name, exact: true });
  const feed = { id: 'imported-A', title: '任务 A 新增的订阅', feedUrl: 'https://example.test/rss', folderId: null };
  const imported = page.getByRole('checkbox', { name: `选择 ${feed.title}`, exact: true });
  let offTab = false, failReload = true, statusA = 'preview', reads = 0;
  const details = [];
  const summary = (id, status) => ({ id, fileName: `${id}.opml`, status }); // /jobs has no item counts.
  const reply = (route, data) => route.fulfill({ json: { success: true, data } });
  await page.route(`${origin}/api/feeds`, route => {
    reads++;
    if (offTab && failReload) return route.fulfill({ json: { success: false } });
    return reply(route, offTab ? [feed] : []);
  });
  await page.route(`${origin}/api/opml/jobs`, route => reply(route, offTab
    ? [summary('B', 'preview'), summary('A', 'completed'), summary('C', 'completed')]
    : [summary('A', statusA), summary('C', 'running')]));
  await page.route(`${origin}/api/opml/jobs/*`, route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    details.push(id);
    return reply(route, { ...summary(id, id === 'A' ? statusA : 'preview'), ready: 1, total: 1, imported: 0, skipped: 0, failed: 0, items: [] });
  });
  await page.route(`${origin}/api/opml/jobs/A/confirm`, route => {
    statusA = 'running';
    return reply(route, { ...summary('A', statusA), total: 1, ready: 0, imported: 0, skipped: 0, failed: 0, items: [] });
  });

  await page.goto(`${origin}/#manage=feeds`);
  await tab('OPML').click();
  await button('确认导入').click();
  await button('A.opml · 导入中').waitFor();
  await tab('订阅').click();
  offTab = true; statusA = 'completed'; // A and C completed; another tab created B.
  const before = reads;
  details.length = 0;
  await tab('OPML').click();
  await button('确认导入').waitFor();
  await button('刷新管理列表').waitFor();
  await tab('订阅').click();
  assert.equal(await imported.count(), 0);
  failReload = false;
  await tab('OPML').click();
  await button('确认导入').waitFor();
  await tab('订阅').click();
  await imported.waitFor();
  await tab('OPML').click();
  await button('确认导入').waitFor();
  await tab('订阅').click();
  assert.equal(reads, before + 2, 'one failed batch, one successful retry, no repeat on remount');
  assert.deepEqual(details, ['B', 'B', 'B'], 'keep the newest preview selected without reading older job details');
});

for (const selectedStatus of ['running', 'preview']) {
  regression(`OPML observes older running imports while the selected job is ${selectedStatus}`, async t => {
    const { page, button } = await library(t);
    const tab = name => page.getByRole('tab', { name, exact: true });
    const feed = { id: 'older-feed', title: '较早任务的订阅', feedUrl: 'https://example.test/rss', folderId: null };
    let older = 'running', selected = selectedStatus, feedReads = 0, jobReads = 0;
    let failHistory = false;
    const summary = (id, status) => ({ id, fileName: `${id}.opml`, status });
    const reply = (route, data) => route.fulfill({ json: { success: true, data } });
    await page.route(`${origin}/api/feeds`, route => {
      feedReads++;
      return reply(route, older === 'completed' ? [feed] : []);
    });
    await page.route(`${origin}/api/opml/jobs`, route => {
      jobReads++;
      if (failHistory) return route.fulfill({ json: { success: false, error: '暂时无法读取历史' } });
      const rows = [summary('newer', selected), summary('older', older)];
      if (older === 'completed') rows.unshift(summary('another-preview', 'preview'));
      return reply(route, rows);
    });
    await page.route(`${origin}/api/opml/jobs/*`, route => {
      jobReads++;
      const id = new URL(route.request().url()).pathname.split('/').at(-1);
      const status = id === 'newer' ? selected : id === 'older' ? older : 'preview';
      return reply(route, { ...summary(id, status), total: id === 'newer' ? 3 : 1, ready: Number(status === 'preview'),
        imported: Number(status === 'completed'), skipped: 0, failed: 0, items: [] });
    });

    await page.goto(`${origin}/#manage=feeds`);
    await tab('OPML').click();
    const selectedDetail = page.getByText(/^共 3 项/);
    await selectedDetail.waitFor();
    await page.getByText('正在处理…').waitFor({ state: 'hidden' });
    const before = feedReads;
    const refreshed = page.waitForResponse(`${origin}/api/feeds`);
    older = 'completed';
    if (selectedStatus === 'preview') {
      failHistory = true;
      await button('重新读取任务').waitFor();
      failHistory = false;
      await button('重新读取任务').click();
    }
    await button('older.opml · 已完成').waitFor();
    await refreshed;
    assert.equal(feedReads, before + 1, 'refresh the catalogue before leaving OPML');
    assert.ok(await selectedDetail.isVisible(), 'a newer history entry does not replace the selection');
    if (selectedStatus === 'preview') await button('确认导入').waitFor();
    else {
      selected = 'completed';
      await page.getByText(/已新增 1 个订阅，订阅列表已刷新/).waitFor();
      assert.equal(feedReads, before + 2, 'the later completion refreshes once');
    }
    const readsAtRest = jobReads;
    await page.waitForTimeout(2100);
    assert.equal(jobReads, readsAtRest, 'polling stops when all running jobs have finished');
    await tab('订阅').click();
    await page.getByRole('checkbox', { name: `选择 ${feed.title}`, exact: true }).waitFor();
    await tab('OPML').click();
    await button('确认导入').waitFor();
    await page.getByText('正在处理…').waitFor({ state: 'hidden' });
    assert.equal(feedReads, before + (selectedStatus === 'running' ? 2 : 1), 're-entry reuses successful catalogue refreshes');
  });
}

regression('OPML follows a running job beyond the 20-row history window', async t => {
  const { page, button } = await library(t);
  const tab = name => page.getByRole('tab', { name, exact: true });
  const summary = (id, status) => ({ id, fileName: `${id}.opml`, status });
  const rows = [summary('selected', 'preview'), ...Array.from({ length: 17 }, (_, i) => summary(`preview-${i}`, 'preview')),
    summary('visible', 'running'), summary('oldest', 'running')];
  const feed = { id: 'overflow-feed', title: '窗口外任务的订阅', feedUrl: 'https://example.test/overflow', folderId: null };
  const reply = (route, data) => route.fulfill({ json: { success: true, data } });
  let completed = false, failDetail = true, failRefresh = true, feedReads = 0, listReads = 0;
  const detailReads = [];
  await page.route(`${origin}/api/opml/jobs`, route => {
    listReads++;
    return reply(route, rows.slice(0, 20));
  });
  await page.route(`${origin}/api/opml/jobs/*`, route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    detailReads.push(id);
    if (id === 'oldest' && failDetail) return route.fulfill({ json: { success: false, error: '暂时无法读取任务' } });
    const row = rows.find(row => row.id === id);
    return reply(route, { ...row, total: id === 'selected' ? 3 : 1, ready: Number(row.status === 'preview'),
      imported: Number(row.status === 'completed'), skipped: 0, failed: 0, items: [] });
  });
  await page.route(`${origin}/api/feeds`, route => {
    feedReads++;
    if (completed && failRefresh) return route.fulfill({ json: { success: false } });
    return reply(route, completed ? [feed] : []);
  });

  await page.goto(`${origin}/#manage=feeds`);
  await tab('OPML').click();
  await page.getByText(/^共 3 项/).waitFor();
  await button('oldest.opml · 导入中').waitFor();
  const before = feedReads;
  rows.unshift(summary('another-tab', 'preview')); // The oldest job is still running, now at position 21.
  await button('重新读取任务').waitFor();
  failDetail = false;
  const retried = page.waitForResponse(`${origin}/api/opml/jobs/oldest`);
  await button('重新读取任务').click();
  await retried;
  await page.getByText('正在处理…').waitFor({ state: 'hidden' });
  assert.equal(feedReads, before);
  for (const row of rows.filter(row => row.status === 'running')) row.status = 'completed';
  completed = true;
  await button('刷新管理列表').waitFor();
  assert.ok(await page.getByText(/^共 3 项/).isVisible(), 'the original preview is still selected');
  assert.deepEqual(detailReads, ['selected', 'oldest', 'oldest', 'oldest']);
  const atRest = listReads;
  await page.waitForTimeout(2100);
  assert.equal(listReads, atRest, 'a failed catalogue refresh does not restart job polling');
  assert.equal(feedReads, before + 1, 'the visible and displaced completions share one refresh');
  await tab('订阅').click();
  failRefresh = false;
  rows.unshift(summary('next-tab', 'preview')); // Neither completion is in history on retry.
  await tab('OPML').click();
  await button('确认导入').waitFor();
  await tab('订阅').click();
  await page.getByRole('checkbox', { name: `选择 ${feed.title}`, exact: true }).waitFor();
  await tab('OPML').click();
  await button('确认导入').waitFor();
  assert.equal(feedReads, before + 2, 'retry the failed batch on remount, then leave it settled');
  assert.deepEqual(detailReads.slice(4), ['next-tab', 'next-tab'], 'do not re-read terminal details');
});

regression('OPML reconciles row 20 before restoring the selected running job outside history', async t => {
  const { page, button } = await library(t);
  const tab = name => page.getByRole('tab', { name, exact: true });
  const summary = (id, status) => ({ id, fileName: `${id}.opml`, status });
  const edge = summary('edge', 'running'), selected = summary('selected', 'running');
  const rows = [...Array.from({ length: 18 }, (_, i) => summary(`preview-${i}`, 'preview')), edge, selected];
  const reply = (route, data) => route.fulfill({ json: { success: true, data } });
  let feedReads = 0;
  await page.route(`${origin}/api/opml/jobs`, route => reply(route, rows.slice(0, 20)));
  await page.route(`${origin}/api/opml/jobs/*`, route => {
    const row = rows.find(row => route.request().url().endsWith('/' + row.id));
    return reply(route, { ...row, total: row === selected ? 3 : 1, ready: Number(row.status === 'preview'), imported: 0, skipped: 0, failed: 0, items: [] });
  });
  await page.route(`${origin}/api/feeds`, route => { feedReads++; return reply(route, []); });
  await page.goto(`${origin}/#manage=feeds`);
  await tab('OPML').click();
  await button('确认导入').waitFor();
  await button('selected.opml · 导入中').click();
  await page.getByText(/^共 3 项/).waitFor();
  const before = feedReads;
  const refreshed = page.waitForResponse(`${origin}/api/feeds`);
  rows.unshift(summary('another-tab', 'preview'));
  edge.status = 'completed';
  await refreshed;
  assert.equal(feedReads, before + 1, 'the completed last summary triggers a catalogue refresh');
  assert.ok(await page.getByText(/^共 3 项/).isVisible(), 'the displaced running detail is still selected');
  const labels = rows.slice(0, 20).map(row => `${row.fileName} · ${row.status === 'completed' ? '已完成' : '待确认'}`);
  const history = page.getByRole('button', { name: /\.opml ·/ });
  assert.deepEqual(await history.allTextContents(), labels, 'polling preserves all 20 server rows in order');
  await button(labels[19]).click();
  await page.getByText(/此任务没有新增订阅/).waitFor();
  assert.deepEqual(await history.allTextContents(), labels, 'selecting row 20 does not move it');
});

const opmlRow = (id, status = 'preview') => ({ id, fileName: `${id}.opml`, status });
const previews = n => Array.from({ length: n }, (_, i) => opmlRow(`preview-${i}`));
async function concurrentImports(t, rows, { failures = [], status = 503, confirm, importCounts = {} } = {}) {
  const jobs = `${origin}/api/opml/jobs`, unavailable = new Set();
  const { page, button } = await library(t, 1557, new Map(failures.map(id => [id === 'history' ? jobs : `${jobs}/${id}`, status])));
  const tab = name => page.getByRole('tab', { name, exact: true });
  const reads = [], feeds = [];
  const reply = (route, data) => route.fulfill({ json: { success: true, data } });
  await page.route(jobs, route => unavailable.has('history') ? route.fulfill({ status, json: { error: '历史暂不可用' } }) : reply(route, rows.slice(0, 20)));
  await page.route(`${jobs}/*`, route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    reads.push(id);
    if (unavailable.has(id)) return route.fulfill({ status, json: { error: '稍后再试' } });
    const row = rows.find(row => row.id === id);
    return reply(route, { ...row, total: row.total ?? 1, ready: Number(row.status === 'preview'), imported: row.status === 'completed' ? (importCounts[id] ?? 1) : 0, skipped: 0, failed: 0, items: [] });
  });
  if (confirm) await page.route(`${jobs}/*/confirm`, confirm);
  await page.route(`${origin}/api/feeds`, route => {
    const ids = rows.filter(row => row.status === 'completed' && importCounts[row.id] !== 0).map(row => row.id);
    feeds.push(ids);
    return reply(route, ids.map(id => ({ id, title: id, feedUrl: `https://example.test/${id}`, folderId: null })));
  });
  await page.goto(`${origin}/#manage=feeds`);
  await tab('OPML').click();
  await page.getByText(/^共 1 项/).waitFor();
  return { page, button, tab, reads, feeds, unavailable };
}

regression('OPML keeps healthy displaced jobs moving when other details repeatedly fail', async t => {
  const selected = opmlRow('selected', 'running'), bad = opmlRow('bad', 'running'), good = opmlRow('good', 'running');
  const rows = [selected, ...previews(17), bad, good];
  const { page, button, tab, reads, feeds, unavailable } = await concurrentImports(t, rows, { failures: ['bad', 'selected'] });
  const before = feeds.length;
  rows.unshift(opmlRow('new-1'), opmlRow('new-2'));
  unavailable.add('bad'); unavailable.add('selected');
  await button('重新读取任务').waitFor();
  assert.ok(reads.includes('good'), 'a 503 on the first displaced job must not skip the second');
  const refreshed = page.waitForResponse(`${origin}/api/feeds`);
  good.status = 'completed';
  await refreshed;
  assert.deepEqual(feeds.slice(before), [['good']], 'healthy jobs refresh even while selected detail is unavailable');
  await button('重新读取任务').click();
  await button('重新读取任务').waitFor();
  const afterRetry = [...reads];
  await page.waitForTimeout(2100);
  assert.deepEqual(reads, afterRetry, 'persistent failures wait for manual retry once healthy jobs finish');
  unavailable.clear();
  bad.status = selected.status = 'completed';
  await button('重新读取任务').click();
  await page.getByText(/已新增 1 个订阅，订阅列表已刷新/).waitFor();
  assert.equal(feeds.length, before + 2);
  await tab('订阅').click();
  await page.getByRole('checkbox', { name: '选择 good', exact: true }).waitFor();
});

regression('OPML stops a displaced batch on 401 without carrying its watches to the next account', async t => {
  const rows = [...previews(18), opmlRow('first', 'running'), opmlRow('second', 'running')];
  const { page, button, reads, feeds, unavailable } = await concurrentImports(t, rows, { failures: ['first'], status: 401 });
  const before = feeds.length;
  rows.unshift(opmlRow('newest', 'completed'), opmlRow('another'));
  unavailable.add('first');
  await page.getByRole('textbox', { name: '邮箱', exact: true }).fill('reader-b@example.test');
  assert.deepEqual(reads, ['preview-0', 'first']);
  assert.equal(feeds.length, before, 'no catalogue refresh after expiry');
  rows.splice(0, rows.length, opmlRow('account-b'));
  const signedIn = route => route.fulfill({ json: { user: { id: 'reader-b' } } });
  await page.route(`${origin}/api/auth/sign-in/email`, signedIn);
  await page.route(`${origin}/api/auth/get-session`, signedIn);
  await page.locator('input[type="password"]').fill('local-preview');
  await button('登录').click();
  await button('确认导入').waitFor();
  assert.deepEqual(reads, ['preview-0', 'first', 'account-b']);
});

regression('OPML retries a displaced selected job after its cached preview was confirmed elsewhere', async t => {
  const a = opmlRow('A'), rows = [opmlRow('other', 'running'), ...previews(18), a];
  const { page, button, feeds, unavailable } = await concurrentImports(t, rows, { failures: ['A'] });
  await button('A.opml · 待确认').click();
  await button('确认导入').waitFor();
  const before = feeds.length;
  a.status = 'running';
  unavailable.add('A');
  await button('重新读取任务').waitFor();
  rows.unshift(opmlRow('newest'));
  a.status = 'completed';
  unavailable.clear();
  await button('重新读取任务').click();
  await page.getByText(/已新增 1 个订阅，订阅列表已刷新/).waitFor();
  assert.deepEqual(feeds.slice(before), [['A']]);
  assert.equal(await button('确认导入').count(), 0, 'do not restore the stale preview');
});

regression('OPML owns a displaced confirmation across unmount even if the POST outcome is unknown', async t => {
  const a = opmlRow('A'), rows = [...previews(19), a];
  const release = Promise.withResolvers();
  let posts = 0;
  const { page, button, tab, feeds } = await concurrentImports(t, rows, { confirm: async route => {
    posts++;
    await release.promise;
    return route.fulfill({ json: { success: false, error: '确认响应不可用' } });
  } });
  await button('A.opml · 待确认').click();
  const sent = page.waitForRequest(`${origin}/api/opml/jobs/A/confirm`);
  await button('确认导入').click();
  await sent;
  const before = feeds.length;
  await tab('订阅').click();
  rows.unshift(opmlRow('newest'));
  a.status = 'completed';
  const settled = page.waitForResponse(`${origin}/api/opml/jobs/A/confirm`);
  release.resolve();
  await settled;
  const refreshed = page.waitForResponse(`${origin}/api/feeds`);
  await tab('OPML').click();
  await refreshed;
  await button('确认导入').waitFor();
  await tab('订阅').click();
  await page.getByRole('checkbox', { name: '选择 A', exact: true }).waitFor();
  assert.equal(posts, 1);
  assert.equal(feeds.length, before + 1);
});

regression('OPML direct polling updates the unselected history row while history is unavailable', async t => {
  const older = opmlRow('older', 'running');
  const { page, button, reads, feeds, unavailable } = await concurrentImports(t, [opmlRow('preview'), older], { failures: ['history'] });
  await button('older.opml · 导入中').waitFor();
  unavailable.add('history');
  await page.getByText('历史暂不可用').waitFor();
  const before = feeds.length, refreshed = page.waitForResponse(`${origin}/api/feeds`);
  older.status = 'completed';
  await refreshed;
  assert.deepEqual(feeds.slice(before), [['older']]);
  await button('older.opml · 已完成').waitFor();
  assert.deepEqual(await page.getByRole('button', { name: /\.opml ·/ }).allTextContents(), ['preview.opml · 待确认', 'older.opml · 已完成']);
  assert.ok(await button('确认导入').isVisible(), 'the preview remains selected');
  assert.ok(reads.includes('older'));
});

regression('OPML keeps successful guidance for A when the next catalogue refresh for B fails', async t => {
  const a = opmlRow('A', 'completed'), b = { ...opmlRow('B', 'running'), total: 2 };
  const { page, button } = await concurrentImports(t, [a, b]);
  const success = page.getByText(/新增 1 个订阅。可前往「订阅」查看当前列表/);
  const failure = page.getByText(/新增 1 个订阅，但订阅列表尚未刷新/);
  await success.waitFor();
  let attempts = 0;
  await page.route(`${origin}/api/feeds`, route => route.fulfill({ json: ++attempts === 1 ? { success: false } : { success: true, data: [] } }));
  b.status = 'completed';
  const retry = button('刷新管理列表');
  await retry.waitFor();
  await page.getByText('正在处理…', { exact: true }).filter({ visible: true }).first().waitFor({ state: 'hidden' });
  assert.ok(await success.isVisible(), 'the failed batch must not downgrade the selected A');
  await button('B.opml · 已完成').click();
  await page.getByText(/^共 2 项/).waitFor();
  await failure.waitFor();
  await button('A.opml · 已完成').click();
  await page.getByText(/^共 1 项/).waitFor();
  await success.waitFor();
  assert.equal(attempts, 1, 'switching details does not retry the failed snapshot');
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  await button('B.opml · 已完成').click();
  await page.getByText(/^共 2 项/).waitFor();
  await success.waitFor();
  assert.equal(attempts, 2, 'B is acknowledged only after retry succeeds');
});

regression('OPML remembers a zero-addition detail when subsequent history only returns summaries', async t => {
  const b = opmlRow('B', 'running');
  const { page, button, feeds } = await concurrentImports(t, [opmlRow('empty', 'completed'), opmlRow('preview'), b], { importCounts: { empty: 0 } });
  await page.getByText(/此任务没有新增订阅/).waitFor();
  const before = feeds.length;
  await button('preview.opml · 待确认').click();
  await button('确认导入').waitFor();
  await page.waitForResponse(`${origin}/api/opml/jobs`);
  await page.getByText('正在处理…', { exact: true }).filter({ visible: true }).first().waitFor({ state: 'hidden' });
  assert.equal(feeds.length, before, 'a completed summary alone cannot undo the known zero count');
  const refreshed = page.waitForResponse(`${origin}/api/feeds`);
  b.status = 'completed';
  await refreshed;
  await page.getByText('正在处理…', { exact: true }).filter({ visible: true }).first().waitFor({ state: 'hidden' });
  await button('empty.opml · 已完成').click();
  await page.getByText(/此任务没有新增订阅/).waitFor();
  assert.deepEqual(feeds.slice(before), [['B']]);
});

for (const remaining of ['none', 'initial load', 'another import']) {
  regression(`OPML zero additions resolve only the speculative refresh failure; remaining: ${remaining}`, async t => {
    const endpoint = `${origin}/api/feeds`;
    const { page, button } = await library(t, 1557, new Map([[endpoint, 503]]));
    const rows = [opmlRow('preview'), opmlRow('empty', 'completed')];
    if (remaining === 'another import') rows.push(opmlRow('other', 'completed'));
    let reads = 0;
    await page.route(endpoint, route => {
      reads++;
      if (reads === 1 && remaining === 'initial load') return route.fulfill({ status: 503, json: { error: '初始目录读取失败' } });
      if (reads === 2) return route.fulfill({ status: 503, json: { error: '导入后目录读取失败' } });
      return route.fulfill({ json: { success: true, data: [] } });
    });
    await page.route(`${origin}/api/opml/jobs`, route => route.fulfill({ json: { success: true, data: rows } })); // No counts in history.
    await page.route(`${origin}/api/opml/jobs/*`, route => {
      const row = rows.find(row => route.request().url().endsWith('/' + row.id));
      return route.fulfill({ json: { success: true, data: { ...row, total: 1, ready: Number(row.status === 'preview'),
        imported: Number(row.id === 'other'), skipped: Number(row.id === 'empty'), failed: 0, items: [] } } });
    });
    await page.goto(`${origin}/#manage=feeds`);
    const speculative = page.waitForResponse(response => response.url() === endpoint && response.status() === 503 && reads === 2);
    await page.getByRole('tab', { name: 'OPML', exact: true }).click();
    await speculative;
    const retry = button('刷新管理列表');
    await retry.waitFor();
    await page.getByText('正在处理…', { exact: true }).filter({ visible: true }).first().waitFor({ state: 'hidden' });
    await button('empty.opml · 已完成').click();
    await page.getByText(/此任务没有新增订阅/).waitFor();
    assert.equal(reads, 2, 'the zero-addition detail resolves its claim without another catalogue GET');
    if (remaining === 'initial load') await page.getByText(/初始目录读取失败/).waitFor();
    if (remaining === 'another import') {
      await button('other.opml · 已完成').click();
      await page.getByText(/新增 1 个订阅，但订阅列表尚未刷新/).waitFor();
    }
    if (remaining !== 'none') await retry.click();
    await retry.waitFor({ state: 'hidden' });
    await page.getByText(/导入后目录读取失败|初始目录读取失败|订阅列表尚未刷新/).waitFor({ state: 'hidden' });
    assert.equal(reads, remaining === 'none' ? 2 : 3);
  });
}

regression('OPML manual catalogue refresh clears failure guidance on the selected completed job', async t => {
  const a = opmlRow('selected', 'running');
  const { page, button, tab, reads } = await concurrentImports(t, [a]);
  let attempts = 0;
  await page.route(`${origin}/api/feeds`, route => route.fulfill({ json: ++attempts === 1 ? { success: false } :
    { success: true, data: [{ id: a.id, title: a.id, feedUrl: 'https://example.test/selected', folderId: null }] } }));
  a.status = 'completed';
  const failedGuidance = page.getByText(/已新增 1 个订阅，但订阅列表尚未刷新/);
  await failedGuidance.waitFor();
  const atRest = reads.length;
  await button('刷新管理列表').click();
  await button('刷新管理列表').waitFor({ state: 'hidden' });
  assert.equal(attempts, 2);
  await failedGuidance.waitFor({ state: 'hidden' });
  await page.getByText(/新增 1 个订阅/).waitFor();
  assert.equal(reads.length, atRest, 'updating the guidance does not require refetching the job');
  await tab('订阅').click();
  await page.getByRole('checkbox', { name: '选择 selected', exact: true }).waitFor();
});

for (const recovers of ['history', 'detail']) {
  regression(`OPML manual retry recovers ${recovers} independently after history and selected detail both fail`, async t => {
    const a = { ...opmlRow('outside', 'running'), total: 3 }, peer = opmlRow('peer', 'running');
    const rows = [...previews(18), peer, a];
    const { page, button, feeds, unavailable } = await concurrentImports(t, rows, { failures: ['history', 'outside'] });
    await button('outside.opml · 导入中').click();
    const detail = page.getByText(/^共 3 项/);
    await detail.waitFor();
    rows.unshift(opmlRow('newest'));
    unavailable.add('history'); unavailable.add('outside');
    peer.status = 'completed'; // No healthy running job remains to mask what the retry button does.
    await page.getByText(/历史暂不可用/).waitFor();
    await page.getByText(/稍后再试/).waitFor();
    const before = feeds.length;
    unavailable.delete(recovers === 'history' ? 'history' : 'outside');
    if (recovers === 'detail') a.status = 'completed';
    await button('重新读取任务').click();
    if (recovers === 'history') {
      await button('newest.opml · 待确认').waitFor();
      assert.deepEqual(await page.getByRole('button', { name: /\.opml ·/ }).allTextContents(),
        rows.slice(0, 20).map(row => `${row.fileName} · ${row.status === 'completed' ? '已完成' : '待确认'}`));
      await page.getByText(/稍后再试/).waitFor();
      await page.getByText(/历史暂不可用/).waitFor({ state: 'hidden' });
      assert.equal(feeds.length, before, 'recovering history does not repeat the peer refresh');
    } else {
      await page.getByText(/已新增 1 个订阅，订阅列表已刷新/).waitFor();
      await page.getByText(/历史暂不可用/).waitFor();
      await page.getByText(/稍后再试/).waitFor({ state: 'hidden' });
      assert.deepEqual(feeds.slice(before), [['peer', 'outside']]);
    }
    assert.ok(await detail.isVisible(), 'the displaced job stays selected');
  });
}

regression('OPML background catalogue refresh preserves subscription form validation', async t => {
  const a = opmlRow('background', 'running');
  const { page, button, tab, feeds } = await concurrentImports(t, [a]);
  await tab('订阅').click();
  await button('添加订阅').click();
  const validation = page.getByText('请输入订阅地址', { exact: true });
  await validation.waitFor();
  const before = feeds.length;
  a.status = 'completed';
  await page.getByRole('checkbox', { name: '选择 background', exact: true }).waitFor();
  assert.deepEqual(feeds.slice(before), [['background']]);
  assert.ok(await validation.isVisible(), 'the import must not clear the unrelated form error');
});

regression('OPML import refresh clears initial and manual read warnings but leaves validation visible', async t => {
  const { page, button } = await library(t);
  const job = { ...opmlRow('background', 'running'), total: 1, ready: 0, imported: 0, skipped: 0, failed: 0, items: [] };
  let attempts = 0;
  await page.route(`${origin}/api/opml/jobs`, route => route.fulfill({ json: { success: true, data: [job] } }));
  await page.route(`${origin}/api/opml/jobs/background`, route => route.fulfill({ json: { success: true, data: job } }));
  await page.route(`${origin}/api/feeds`, route => {
    attempts++;
    return route.fulfill({ json: job.status === 'running' ? { success: false } :
      { success: true, data: [{ id: job.id, title: job.id, feedUrl: 'https://example.test/background', folderId: null }] } });
  });
  await page.goto(`${origin}/#manage=opml`);
  const readError = page.getByText('请求失败', { exact: true });
  await readError.waitFor();
  await page.getByText(/^共 1 项/).waitFor();
  await page.getByRole('tab', { name: '订阅', exact: true }).click();
  await button('添加订阅').click();
  const validation = page.getByText('请输入订阅地址', { exact: true });
  await validation.waitFor();
  assert.ok(await readError.isVisible(), 'validation is separate from the unresolved initial load');
  const retried = page.waitForResponse(`${origin}/api/feeds`);
  await button('刷新管理列表').click();
  await retried;
  await readError.waitFor();
  job.status = 'completed'; job.imported = 1;
  await page.getByRole('checkbox', { name: '选择 background', exact: true }).waitFor();
  await readError.waitFor({ state: 'hidden' });
  assert.ok(await validation.isVisible());
  assert.equal(attempts, 3, 'initial read, manual retry, successful import refresh');
});

for (const saved of [true, false]) {
  regression(`OPML import refresh ${saved ? 'clears a stale post-save reload warning' : 'preserves a rejected edit error'}`, async t => {
    const editing = opmlRow('original', 'completed'), background = opmlRow('background', 'running');
    const { page, button, tab } = await concurrentImports(t, [editing, background]);
    await page.getByText(/此任务曾新增 1 个订阅/).waitFor();
    await tab('订阅').click();
    let title = 'original', writes = 0, reloads = 0;
    await page.route(`${origin}/api/feeds/original`, route => {
      assert.equal(route.request().method(), 'PUT');
      writes++;
      if (saved) title = route.request().postDataJSON().title;
      return route.fulfill({ json: { success: saved } });
    });
    await page.route(`${origin}/api/feeds`, route => {
      reloads++;
      if (background.status === 'running') return route.fulfill({ json: { success: false } });
      return route.fulfill({ json: { success: true, data: [title, 'background'].map((name, i) => ({
        id: i ? 'background' : 'original', title: name, feedUrl: `https://example.test/${i}`, folderId: null })) } });
    });
    await button('重命名 original').click();
    await page.getByRole('textbox', { name: '订阅名称', exact: true }).fill('renamed');
    await button('保存订阅名称').click();
    const warning = page.getByText(saved ? '操作已保存，重新加载订阅失败，请刷新' : '请求失败', { exact: true });
    await warning.waitFor();
    background.status = 'completed';
    await page.getByRole('checkbox', { name: '选择 background', exact: true }).waitFor();
    await page.getByRole('checkbox', { name: `选择 ${saved ? 'renamed' : 'original'}`, exact: true }).waitFor();
    assert.equal(await warning.isVisible(), !saved, 'a fresh snapshot resolves read failures, not write failures');
    assert.equal(writes, 1);
    assert.equal(reloads, saved ? 2 : 1);
  });
}

regression('OPML failed import refresh is also covered by a later successful post-save snapshot', async t => {
  const b = opmlRow('background', 'running');
  const { page, button, tab } = await concurrentImports(t, [opmlRow('original', 'completed'), b]);
  await page.getByText(/此任务曾新增 1 个订阅/).waitFor();
  await tab('订阅').click();
  let attempts = 0, title = 'original';
  await page.route(`${origin}/api/feeds`, route => route.fulfill({ json: ++attempts === 1 ? { success: false } :
    { success: true, data: [title, b.id].map((name, i) => ({ id: i ? b.id : 'original', title: name, feedUrl: `https://example.test/${i}`, folderId: null })) } }));
  await page.route(`${origin}/api/feeds/original`, route => {
    title = route.request().postDataJSON().title;
    return route.fulfill({ json: { success: true } });
  });
  b.status = 'completed';
  const retry = button('刷新管理列表');
  await retry.waitFor();
  await button('重命名 original').click();
  await page.getByRole('textbox', { name: '订阅名称', exact: true }).fill('renamed');
  await button('保存订阅名称').click();
  await page.getByRole('checkbox', { name: '选择 background', exact: true }).waitFor();
  await page.getByRole('checkbox', { name: '选择 renamed', exact: true }).waitFor();
  await retry.waitFor({ state: 'hidden' });
  await tab('OPML').click();
  await button('background.opml · 已完成').click();
  await page.getByText(/新增 1 个订阅。可前往「订阅」查看当前列表/).waitFor();
  assert.equal(attempts, 2, 'do not repeat a refresh once the successful edit reload covered it');
});

regression('OPML retries the displaced selected detail while history is unavailable', async t => {
  const a = opmlRow('outside', 'running'), rows = [opmlRow('other', 'running'), ...previews(18), a];
  const { page, button, feeds, reads, unavailable } = await concurrentImports(t, rows, { failures: ['outside', 'history'] });
  await button('outside.opml · 导入中').click();
  await page.getByText(/^共 1 项/).waitFor();
  const before = feeds.length;
  rows.unshift(opmlRow('newest'));
  unavailable.add('outside');
  await button('重新读取任务').waitFor();
  unavailable.delete('outside'); unavailable.add('history');
  const attempts = reads.filter(id => id === 'outside').length;
  a.status = 'completed';
  await button('重新读取任务').click();
  await page.getByText(/已新增 1 个订阅，订阅列表已刷新/).waitFor();
  assert.equal(reads.filter(id => id === 'outside').length, attempts + 1);
  assert.deepEqual(feeds.slice(before), [['outside']]);
});

for (const confirmed of ['running', 'completed']) {
  regression(`OPML confirmation returning ${confirmed} refreshes the open subscriptions tab`, async t => {
    const a = opmlRow('background'), release = Promise.withResolvers();
    let posts = 0;
    const { page, button, tab, reads, feeds } = await concurrentImports(t, [a], { confirm: async route => {
      posts++; await release.promise;
      a.status = confirmed;
      return route.fulfill({ json: { success: true, data: { ...a, total: 1, ready: 0, imported: Number(confirmed === 'completed'), skipped: 0, failed: 0, items: [] } } });
    } });
    const sent = page.waitForRequest(`${origin}/api/opml/jobs/background/confirm`);
    await button('确认导入').click(); await sent;
    await tab('订阅').click();
    const before = feeds.length;
    const firstPoll = confirmed === 'running' && page.waitForResponse(`${origin}/api/opml/jobs/background`);
    release.resolve();
    if (firstPoll) { await firstPoll; a.status = 'completed'; }
    await page.getByRole('checkbox', { name: '选择 background', exact: true }).waitFor();
    assert.deepEqual(feeds.slice(before), [['background']]);
    const atRest = reads.length;
    await page.waitForTimeout(2100);
    assert.equal(reads.length, atRest, 'no off-tab polling after completion');
    await tab('OPML').click();
    await page.getByText(/此任务曾新增 1 个订阅/).waitFor();
    assert.equal(feeds.length, before + 1);
    assert.equal(posts, 1);
  });
}

regression('OPML background read failures can be retried on Subscriptions without reopening OPML', async t => {
  const a = opmlRow('background', 'running');
  const { page, button, tab, reads, feeds, unavailable } = await concurrentImports(t, [a], { failures: ['background'] });
  const before = feeds.length;
  unavailable.add('background');
  await tab('订阅').click();
  const retry = button('重新读取导入任务');
  await retry.waitFor();
  const paused = reads.length;
  await page.waitForTimeout(2100);
  assert.equal(reads.length, paused);
  unavailable.clear(); a.status = 'completed';
  await retry.click();
  await page.getByRole('checkbox', { name: '选择 background', exact: true }).waitFor();
  await retry.waitFor({ state: 'hidden' });
  assert.deepEqual(feeds.slice(before), [['background']]);
});

regression('OPML background catalogue failure retries a snapshot without polling terminal jobs', async t => {
  const a = opmlRow('background', 'running');
  const { page, button, tab, reads } = await concurrentImports(t, [a]);
  let attempts = 0;
  await page.route(`${origin}/api/feeds`, route => route.fulfill({ json: ++attempts === 1 ? { success: false } :
    { success: true, data: [{ id: a.id, title: a.id, feedUrl: 'https://example.test/background', folderId: null }] } }));
  await tab('订阅').click();
  a.status = 'completed';
  const retry = button('刷新管理列表');
  await retry.waitFor();
  const atRest = reads.length;
  await page.waitForTimeout(2100);
  assert.equal(attempts, 1);
  await retry.click();
  await page.getByRole('checkbox', { name: '选择 background', exact: true }).waitFor();
  assert.equal(reads.length, atRest);
  await tab('OPML').click();
  await page.getByText(/此任务曾新增 1 个订阅/).waitFor();
  assert.equal(attempts, 2, 'manual refresh is acknowledged on re-entry');
});

regression('OPML background reads are cancelled when the catalogue closes', async t => {
  const { page, button, tab } = await concurrentImports(t, [opmlRow('background', 'running')]);
  const endpoint = `${origin}/api/opml/jobs/background`, release = Promise.withResolvers();
  let polls = 0;
  await page.route(endpoint, async route => {
    polls++; await release.promise;
    return route.fulfill({ json: { success: true, data: { ...opmlRow('background', 'completed'), imported: 1 } } });
  });
  const waiting = page.waitForRequest(endpoint);
  await tab('订阅').click();
  const poll = await waiting;
  const cancelled = page.waitForEvent('requestfailed', request => request === poll);
  await button('返回阅读器').click();
  release.resolve(); await cancelled;
  await button(second).waitFor();
  await page.waitForTimeout(2100);
  assert.equal(polls, 1, 'teardown cancels the read and schedules no further work');
});

async function pickOpml(page, button, name, xml) {
  const picked = page.waitForEvent('filechooser');
  await button('选择 OPML 文件').click();
  await (await picked).setFiles({ name, mimeType: 'application/xml', buffer: Buffer.from(xml) });
}

regression('OPML invalid upload preserves the selection and does not stop its import', async t => {
  const a = { ...opmlRow('selected', 'running'), total: 3 };
  const { page, button, feeds } = await concurrentImports(t, [opmlRow('newest'), a]);
  await button('selected.opml · 导入中').click();
  const detail = page.getByText(/^共 3 项/);
  await detail.waitFor();
  const before = feeds.length;
  await pickOpml(page, button, 'empty.opml', '');
  const invalid = page.getByText(/文件内容为空/);
  await invalid.waitFor();
  assert.ok(await detail.isVisible(), 'invalid file does not replace the selected detail');
  a.status = 'completed';
  await page.getByText(/已新增 1 个订阅，订阅列表已刷新/).waitFor();
  assert.ok(await invalid.isVisible(), 'polling does not erase the upload error');
  assert.deepEqual(feeds.slice(before), [['selected']]);
});

for (const fails of [false, true]) {
  regression(`OPML local preview reconciles external previews with history ${fails ? 'retried' : 'available'}`, async t => {
    const rows = previews(20);
    const { page, button, unavailable } = await concurrentImports(t, rows, { failures: ['history'] });
    rows.unshift(opmlRow('external'));
    if (fails) unavailable.add('history');
    let posts = 0;
    await page.route(`${origin}/api/opml/preview?*`, route => {
      posts++;
      const local = { ...opmlRow('local'), total: 7, ready: 1, imported: 0, skipped: 0, failed: 0, items: [] };
      rows.unshift(local);
      return route.fulfill({ json: { success: true, data: local } });
    });
    await pickOpml(page, button, 'local.opml', '<opml><body/></opml>');
    const detail = page.getByText(/^共 7 项/);
    await detail.waitFor();
    if (fails) {
      await page.getByText('历史暂不可用').waitFor();
      unavailable.clear();
      await button('重新读取任务').click();
    }
    await button('external.opml · 待确认').waitFor();
    assert.ok(await detail.isVisible());
    assert.deepEqual(await page.getByRole('button', { name: /\.opml ·/ }).allTextContents(), rows.slice(0, 20).map(row => `${row.fileName} · 待确认`));
    assert.equal(posts, 1);
  });
}

function neverOpened(calls) {
  assert.deepEqual(calls.filter(call => !call.startsWith('GET ') || /^GET \/api\/articles\/(?!search$)/.test(call)), [],
    'Browsing the index must not fetch a detail (which marks it read) or write article state');
}

function between(value, low, high, label) {
  assert.ok(value >= low && value <= high, `${label}: ${value}px (expected ${low}–${high}px)`);
}

regression('desktop index expands into the available space and opens a three-column reader on demand', async t => {
  const { page, button, calls } = await library(t);
  const rail = await button('全部文章').boundingBox();
  const index = await button(title).boundingBox();
  neverOpened(calls);
  assert.equal(await button('返回列表').count(), 0);
  between(rail.width, 200, 248, 'sidebar button');
  between(index.width, 950, 1010, 'index row');
  assert.ok(rail.x + rail.width <= index.x);
  await button(title).click();
  const paragraph = page.getByLabel(body, { exact: true }).first();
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

regression('folder disclosure is independent of filtering and survives reader and history navigation', async t => {
  const { page, button, calls } = await library(t);
  const cityFolder = button(`${city}文件夹`), designFolder = button(`${design}文件夹`);
  await button(designFeed).waitFor();
  const start = [...calls], url = page.url(), y = (await designFolder.boundingBox()).y;
  await cityFolder.click();
  await button(cityFeed).waitFor({ state: 'hidden' });
  assert.ok((await designFolder.boundingBox()).y < y - 40, 'collapsed feeds release vertical space');
  assert.equal(await cityFolder.getAttribute('aria-expanded'), 'false');
  assert.equal(await designFolder.getAttribute('aria-expanded'), 'true');
  await designFolder.press('Enter');
  await button(designFeed).waitFor({ state: 'hidden' });
  await cityFolder.press('Space');
  await button(cityFeed).waitFor();
  assert.equal(await cityFolder.getAttribute('aria-expanded'), 'true');
  assert.equal(await designFolder.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(calls, start);
  assert.equal(page.url(), url);
  await button(`查看文件夹：${city}`).click();
  await page.waitForURL('**/#folder=g0');
  await button(other).waitFor({ state: 'hidden' });
  await button(second).waitFor();
  neverOpened(calls);
  await button(title).click();
  await page.getByLabel(body, { exact: true }).first().waitFor();
  await page.keyboard.press('j');
  await button(`${second}，当前文章`).waitFor();
  await page.goBack();
  await button(`${title}，当前文章`).waitFor();
  await button('返回列表').click();
  assert.equal(await designFolder.getAttribute('aria-expanded'), 'false');
  await button(cityFeed).click();
  await page.waitForURL('**/#feed=f0-0');
  await button(title).waitFor();
  await button(second).waitFor({ state: 'hidden' });
  assert.equal(await designFolder.getAttribute('aria-expanded'), 'false');
});

regression('bookmark survives reload, search narrows the list, browser Back restores it', async t => {
  const { page, button } = await library(t);
  await button(title).click();
  await page.getByRole('button', { name: '收藏', exact: true, pressed: false }).click();
  const bookmarked = page.getByRole('button', { name: '收藏', exact: true, pressed: true });
  await bookmarked.waitFor();
  await page.reload();
  await bookmarked.waitFor();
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

regression('a second account sees its own expanded folders in the same tab', async t => {
  const { page, button } = await library(t);
  const folder = button(`${city}文件夹`);
  await folder.click();
  await button(cityFeed).waitFor({ state: 'hidden' });
  await button('更多选项').click();
  await button('退出登录').click();
  await page.getByRole('textbox', { name: '邮箱', exact: true }).fill('reader-b@example.test');
  await page.locator('input[type="password"]').fill('local-preview');
  await button('登录').click();
  await button(cityFeed).waitFor();
  assert.equal(await folder.getAttribute('aria-expanded'), 'true');
});

regression('sidebar arrows move focus only and the active scope is announced', async t => {
  const { page, button, calls } = await library(t);
  const all = button('全部文章'), later = button('稍后读'), view = button(`查看文件夹：${city}`);
  const current = async locator => (await locator.getAttribute('aria-current')) === 'page';
  await view.waitFor();
  assert.ok(await current(all));
  assert.ok(!await current(view));
  const before = [...calls], start = page.url();
  await all.press('ArrowDown');
  assert.ok(await later.evaluate(el => el === document.activeElement), '↓ focuses 稍后读');
  await page.keyboard.press('ArrowUp');
  assert.ok(await all.evaluate(el => el === document.activeElement), '↑ focuses 全部文章');
  await button(title).press('ArrowDown');
  assert.ok(await button(second).evaluate(el => el === document.activeElement), '↓ focuses the next title without opening it');
  assert.deepEqual(calls, before);
  assert.equal(page.url(), start);
  await view.click();
  await page.waitForURL('**/#folder=g0');
  assert.ok(await current(view));
  assert.ok(!await current(all));
});

regression('J and 下一篇 keep the current article row visible down a long list', async t => {
  const { page, button } = await library(t);
  await button(title).click();
  for (const [i, article] of articles.slice(0, 18).entries()) {
    if (i % 2) await page.keyboard.press('j');
    else if (i) await button('下一篇').click();
    const row = button(`${article.isStarred ? '★ ' : ''}${article.title}，当前文章`);
    await row.waitFor();
    await page.getByRole('button', { name: '收藏', exact: true, pressed: article.isStarred }).waitFor();
    // Playwright visibility alone includes rows outside a nested scrollport.
    const ratio = await row.evaluate(el => new Promise(resolve => {
      const observer = new IntersectionObserver(([entry]) => { observer.disconnect(); resolve(entry.intersectionRatio); });
      observer.observe(el);
    }));
    assert.ok(ratio >= 0.99, `Article ${article.id} is only ${Math.round(ratio * 100)}% visible`);
  }
});

regression('desktop row menu works without opening or marking the article read', async t => {
  const { page, button, calls } = await library(t);
  const row = button(title), item = name => page.getByRole('menuitem', { name, exact: true });
  const writes = [], lookups = [];
  let acknowledge;
  const saved = new Promise(resolve => { acknowledge = resolve; });
  await page.route(`${origin}/api/articles/a1`, async route => {
    const patch = route.request().postDataJSON();
    writes.push(patch);
    await saved;
    return route.fulfill({ json: { success: true, data: { ...articles[0], ...patch } } });
  });
  await page.route(`${origin}/api/native/articles/**`, route => {
    lookups.push(route.request().url());
    return route.fulfill({ json: { success: true, data: { url: `${origin}/sample/a1` } } });
  });
  const location = page.url();
  await row.click({ button: 'right' });
  await item('标为已读').waitFor();
  await item('收藏').waitFor();
  await item('加入稍后读').click();
  await item('加入稍后读').waitFor({ state: 'hidden' });
  await row.press('Shift+F10');
  await item('加入稍后读').waitFor();
  acknowledge(); // The open menu follows the write, without losing its article or focus.
  await item('移出稍后读').waitFor();
  await page.keyboard.press('Escape');
  await item('打开原文').waitFor({ state: 'hidden' });
  assert.ok(await row.evaluate(el => el === document.activeElement));
  assert.deepEqual(lookups, []);
  await row.press('Shift+F10');
  await page.evaluate(() => { window.savedOpen = window.open; window.open = () => null; });
  await item('打开原文').click();
  const link = page.getByRole('link', { name: '前往原文' });
  await link.waitFor();
  assert.deepEqual(lookups, [`${origin}/api/native/articles/a1`]);
  await page.evaluate(() => { window.open = window.savedOpen; });
  await page.context().route(`${origin}/sample/a1`, route => route.fulfill({ contentType: 'text/html', body: 'Original' }));
  const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await popup.waitForURL(`${origin}/sample/a1`);
  await popup.close();
  assert.equal(page.url(), location);
  assert.deepEqual(writes, [{ isReadLater: true }]);
  neverOpened(calls);
});

regression('touch row menu leaves reader closed and empty unread recovery keeps the folder', async t => {
  const { page, button, calls } = await library(t, 320);
  await button(`文章操作：${title}`).tap();
  await page.getByRole('menuitem', { name: '打开原文' }).waitFor();
  await page.getByRole('menuitem', { name: '收藏', exact: true }).tap();
  await button(`★ ${title}`).waitFor();
  assert.ok(!calls.includes('GET /api/articles/a1'));
  await page.route(`${origin}/api/articles?*`, route => {
    const q = new URL(route.request().url()).searchParams;
    assert.equal(q.get('folderId'), 'g0');
    const rows = q.get('filter') === 'unread' ? [] : [articles[1]];
    return route.fulfill({ json: { success: true, data: { articles: rows, total: rows.length } } });
  });
  await page.goto(`${origin}/#folder=g0&status=unread`);
  await button('显示全部').tap();
  await button(second).waitFor();
  assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).toString(), 'folder=g0');
  assert.equal(await button('显示全部').count(), 0);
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
  regression(`${width}px touch library keeps list, subscriptions and reader content inside the viewport`, async t => {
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
    await page.getByLabel(body, { exact: true }).first().waitFor();
    await check('reader');
    await button('返回列表').tap();
    await button('选择订阅').tap();
    assert.equal(await folder.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(clipped, {}, `Clipped at ${width}px: ${JSON.stringify(clipped)}`);
  });
}

for (const surface of ['list', 'subscriptions', 'reader', 'overflow']) {
  regression(`phone settings restores ${surface} opener focus on browser and in-app Back`, async t => {
    const { page, button } = await library(t, 320);
    await page.route(`${origin}/api/profile`, route => route.fulfill({ json: { success: true, data: { id: 'reader', name: 'Reader', email: 'reader@example.test' } } }));
    await page.route(`${origin}/api/settings`, route => route.fulfill({ json: { success: true, data: { articleSortOrder: 'desc', articleRetentionDays: 30 } } }));
    const opener = button('设置');
    const hasFocus = () => opener.evaluate(el => el === document.activeElement);
    if (surface === 'reader') {
      await page.goto(`${origin}/#manage=settings&article=a1`);
      await page.reload(); // Deep-linked Settings: no opener in this session.
      await page.getByRole('tab', { name: '阅读设置' }).waitFor();
      await button('返回阅读器').press('Enter');
    } else if (surface === 'subscriptions') await button('选择订阅').tap();
    const content = surface === 'reader' ? page.getByLabel(body, { exact: true }).first() : button(surface === 'subscriptions' ? cityFeed : title);
    await content.waitFor();
    assert.ok(!await hasFocus(), 'Initial navigation must not focus Settings');
    const from = new URLSearchParams(new URL(page.url()).hash.slice(1)).toString();
    for (const back of ['browser', 'in-app']) {
      if (surface === 'overflow') {
        await button('更多选项').press('Enter');
        await button('个人设置').tap();
      } else await opener.press('Enter');
      await page.getByRole('tab', { name: '阅读设置' }).waitFor();
      if (back === 'browser') await page.goBack();
      else await button('返回阅读器').press('Enter');
      await content.waitFor();
      assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).toString(), from);
      assert.ok(await hasFocus(), `${back} Back should focus the visible ${surface} Settings button`);
    }
  });
}

regression('Settings preserves translated reading and reuses completed languages only for the same account and article', async t => {
  const { page, button } = await library(t, 390);
  let account = 'reader-a', language = 'en', providers = 0;
  const writes = [];
  const reply = (route, data) => route.fulfill({ json: { success: true, data } });
  await page.route(`${origin}/api/profile`, r => reply(r, { id: account, name: 'Reader', email: 'reader@example.test' }));
  await page.route(`${origin}/api/settings`, r => reply(r, { articleSortOrder: 'desc', articleRetentionDays: 30, translationTargetLanguage: language }));
  await page.route(`${origin}/api/translations/history?*`, r => reply(r, { items: [], page: 1, total: 0 }));
  await page.route(`${origin}/api/settings/translation`, r => { language = r.request().postDataJSON().targetLanguage; return reply(r, {}); });
  await page.route(`${origin}/api/ai-profiles`, r => { providers++; return reply(r, { profiles: [], activeProfileId: null }); });
  await page.route(`${origin}/api/translate`, r => {
    const { articleId, targetLang } = r.request().postDataJSON();
    const tag = `${account}/${articleId}/${targetLang}`;
    writes.push(tag);
    return reply(r, { targetLang, bilingualHtml: `<p>Both ${tag}</p>`,
      translatedHtml: Array.from({ length: 45 }, (_, i) => `<p>Translation ${tag} ${i}</p>`).join('') });
  });
  const text = value => page.getByLabel(value, { exact: true }).first();
  async function translate(id) {
    await page.keyboard.press('t');
    await text(`Both ${account}/${id}/${language}`).waitFor();
    await button('工具').tap();
    await button('只看译文').tap();
    await button('收起工具').tap();
    await text(`Translation ${account}/${id}/${language} 0`).waitFor();
  }
  async function enterSettings() {
    await button('设置').tap();
    await page.getByRole('tab', { name: '阅读设置' }).waitFor();
  }
  async function changeLanguage(code) {
    await page.getByRole('tab', { name: '翻译设置与历史' }).tap();
    await page.getByRole('combobox', { name: '翻译目标语言' }).click();
    const saved = page.waitForResponse(`${origin}/api/settings/translation`);
    await page.getByRole('option', { name: code === 'en' ? 'English' : '法语', exact: true }).click();
    await saved;
    assert.equal(language, code);
  }
  await button(title).tap();
  await text(body).waitFor();
  await translate('a1');
  await page.keyboard.press('Shift+g');
  await text('100%').waitFor();
  await enterSettings();
  await changeLanguage('fr');
  await button('返回阅读器').tap();
  await text('Translation reader-a/a1/en 0').waitFor();
  await text('100%').waitFor();
  assert.deepEqual(writes, ['reader-a/a1/en']);
  await page.keyboard.press('t'); // Show original, then explicitly request the new target.
  await text(body).waitFor();
  await translate('a1');
  await enterSettings();
  await changeLanguage('en');
  const beforeReuse = providers;
  await page.goBack();
  await text('Translation reader-a/a1/fr 0').waitFor();
  await page.keyboard.press('t');
  await text(body).waitFor();
  await translate('a1');
  assert.deepEqual(writes, ['reader-a/a1/en', 'reader-a/a1/fr']);
  assert.equal(providers, beforeReuse, 'Settings return and cached English make no provider request');

  await enterSettings();
  // Another tab signs out, then a different account signs in with overlapping article ids.
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', { method: 'POST' });
    await fetch('/api/auth/sign-in/email', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'reader-b@example.test', password: 'local-preview' }) });
  });
  account = 'reader-b';
  await page.goBack();
  await text(body).waitFor();
  assert.ok(!await button('设置').evaluate(el => el === document.activeElement));
  await translate('a1');
  await enterSettings();
  language = 'fr';
  await page.goBack();
  await text('Translation reader-b/a1/en 0').waitFor();
  await page.keyboard.press('t');
  await text(body).waitFor();
  await translate('a1');
  await enterSettings();
  await page.goto(`${origin}/#article=a2`);
  await text(body).waitFor();
  await translate('a2');
  assert.deepEqual(writes, ['reader-a/a1/en', 'reader-a/a1/fr', 'reader-b/a1/en', 'reader-b/a1/fr', 'reader-b/a2/fr']);
});

regression('without an article body, cached targets skip extraction and fresh targets translate the full extracted text', async t => {
  const { page, button } = await library(t, 390);
  let language = 'en', extracts = 0;
  const translations = [];
  const reply = (route, data) => route.fulfill({ json: { success: true, data } });
  const summary = 'Summary only', full = '<p>Full source from the publisher</p>';
  await page.route(`${origin}/api/articles/a1`, r => reply(r, { ...articles[0], userId: 'reader-a', isRead: true, summary }));
  await page.route(`${origin}/api/profile`, r => reply(r, { id: 'reader-a', name: 'Reader' }));
  await page.route(`${origin}/api/settings`, r => reply(r, { articleSortOrder: 'desc', articleRetentionDays: 30, translationTargetLanguage: language }));
  await page.route(`${origin}/api/ai-profiles`, r => reply(r, { profiles: [] }));
  await page.route(`${origin}/api/articles/a1/extract`, r => { extracts++; return reply(r, { content: full }); });
  await page.route(`${origin}/api/translate`, r => {
    const { targetLang, content } = r.request().postDataJSON();
    translations.push([targetLang, content]);
    return reply(r, { targetLang, bilingualHtml: `<p>Both ${targetLang}</p>`, translatedHtml: `<p>${targetLang}</p>` });
  });
  const waitText = label => page.getByLabel(label, { exact: true }).first().waitFor();
  await button(title).tap();
  await waitText(summary);
  await page.keyboard.press('t');
  await waitText('Both en');
  for (const target of ['en', 'fr']) {
    await button('设置').tap();
    await page.getByRole('tab', { name: '阅读设置' }).waitFor();
    language = target;
    await page.goBack();
    await waitText('Both en');
    await page.keyboard.press('t');
    await waitText(summary); // The new detail still contains no full text.
    await page.keyboard.press('t');
    await waitText(`Both ${target}`);
    const expected = target === 'en' ? ['en'] : ['en', 'fr'];
    assert.equal(extracts, expected.length);
    assert.deepEqual(translations, expected.map(lang => [lang, full]));
  }
});

for (const refreshed of [false, true]) {
  regression(`summary translation with ${refreshed ? 'full' : 'bodyless'} refreshed detail keeps its source on Settings return`, async t => {
    const { page, button } = await library(t, 390);
    const summary = 'Short abstract', full = '<p>Complete publisher text</p>';
    const writes = [];
    let language = 'en', detailBody = '', extracts = 0, providers = 0;
    const reply = (route, data) => route.fulfill({ json: { success: true, data } });
    await page.route(`${origin}/api/profile`, r => reply(r, { id: 'reader-a' }));
    await page.route(`${origin}/api/settings`, r => reply(r, { translationTargetLanguage: language, articleRetentionDays: 30, articleSortOrder: 'desc' }));
    await page.route(`${origin}/api/articles/a1`, r => reply(r, { ...articles[0], userId: 'reader-a', isRead: true, summary, content: detailBody }));
    await page.route(`${origin}/api/articles/a1/extract`, r => reply(r, { content: ++extracts === 1 ? '' : full }));
    await page.route(`${origin}/api/ai-profiles`, r => { providers++; return reply(r, { profiles: [] }); });
    await page.route(`${origin}/api/translate`, r => {
      const { targetLang, content } = r.request().postDataJSON();
      writes.push([targetLang, content]);
      const tag = `${targetLang} ${content === full ? 'full' : 'summary'}`;
      return reply(r, { targetLang, bilingualHtml: `<p>Both ${tag}</p>`, translatedHtml: `<p>Only ${tag}</p>` });
    });
    const waitText = label => page.getByLabel(label, { exact: true }).first().waitFor();
    async function roundTrip(target, nextBody) {
      await button('设置').tap();
      await page.getByRole('tab', { name: '阅读设置' }).waitFor();
      language = target;
      detailBody = nextBody;
      await page.goBack();
    }
    await button(title).tap();
    await waitText(summary);
    await button('工具').tap();
    await button('双语阅读').tap();
    await button('仅翻译摘要').tap();
    await button('只看译文').tap();
    await button('收起工具').tap();
    await waitText('Only en summary');
    await roundTrip(refreshed ? 'en' : 'fr', refreshed ? full : '');
    await waitText(refreshed ? 'Complete publisher text' : 'Only en summary');
    assert.deepEqual(writes, [['en', `<p>${summary}</p>`]]);
    assert.equal(providers, 1);
    assert.equal(extracts, 1);
    if (!refreshed) {
      await page.keyboard.press('t');
      await waitText(summary);
      await page.keyboard.press('t');
      await waitText('Both fr full');
      await roundTrip('en', '');
      await waitText('Both fr full');
      await page.keyboard.press('t');
      await waitText(summary);
    }
    await page.keyboard.press('t');
    await waitText('Both en full');
    const expected = [['en', `<p>${summary}</p>`]];
    if (!refreshed) expected.push(['fr', full]);
    expected.push(['en', full]);
    assert.deepEqual(writes, expected);
    assert.equal(providers, expected.length);
    assert.equal(extracts, refreshed ? 1 : 3);
  });
}

for (const source of ['full', 'summary']) {
  regression(`changed ${source} text on Settings return invalidates translations of the previous text`, async t => {
    const { page, button } = await library(t, 390);
    const previous = 'First feed text', replacement = 'Updated publisher text';
    let current = previous, language = 'en', providers = 0;
    const writes = [];
    const reply = (route, data) => route.fulfill({ json: { success: true, data } });
    await page.route(`${origin}/api/articles/a1`, r => reply(r, { ...articles[0], userId: 'reader-a', isRead: true,
      ...(source === 'full' ? { content: `<p>${current}</p>` } : { summary: current }) }));
    await page.route(`${origin}/api/articles/a1/extract`, r => reply(r, { content: '' }));
    await page.route(`${origin}/api/profile`, r => reply(r, { id: 'reader-a' }));
    await page.route(`${origin}/api/settings`, r => reply(r, { translationTargetLanguage: language, articleRetentionDays: 30, articleSortOrder: 'desc' }));
    await page.route(`${origin}/api/ai-profiles`, r => { providers++; return reply(r, { profiles: [] }); });
    await page.route(`${origin}/api/translate`, r => {
      const { targetLang, content } = r.request().postDataJSON();
      writes.push([targetLang, content]);
      const output = `<p>${targetLang} ${content === `<p>${previous}</p>` ? previous : replacement}</p>`;
      return reply(r, { targetLang, translatedHtml: output, bilingualHtml: output });
    });
    const waitText = value => page.getByLabel(value, { exact: true }).first().waitFor();
    async function translate() {
      await button('工具').tap();
      await button('双语阅读').tap();
      if (source === 'summary') await button('仅翻译摘要').tap();
      await waitText(`${language} ${current}`);
      await button('收起工具').tap();
    }
    async function settings(target, text) {
      await button('设置').tap();
      await page.getByRole('tab', { name: '阅读设置' }).waitFor();
      language = target;
      current = text;
      await page.goBack();
    }
    await button(title).tap();
    await waitText(previous);
    await translate();
    await settings('fr', previous);
    await waitText(`en ${previous}`);
    await page.keyboard.press('t');
    await waitText(previous);
    await translate();
    await settings('en', replacement);
    await waitText(replacement);
    assert.equal(providers, 2);
    assert.deepEqual(writes, [['en', `<p>${previous}</p>`], ['fr', `<p>${previous}</p>`]]);
    await translate();
    assert.equal(providers, 3);
    assert.deepEqual(writes[2], ['en', `<p>${replacement}</p>`]);
    assert.equal(writes.length, 3);
  });
}

regression('ten pages on a phone do not keep every loaded article mounted', async t => {
  const { page, button } = await library(t, 390);
  const rows = Array.from({ length: 300 }, (_, i) => ({ ...articles[0], id: `issue-${i}`, title: `虚拟列表示例 ${i + 1}` }));
  const pages = [];
  await page.route(`${origin}/api/articles?*`, route => {
    const n = Number(new URL(route.request().url()).searchParams.get('page') || 1);
    pages.push(n);
    return route.fulfill({ json: { success: true, data: { articles: rows.slice((n - 1) * 30, n * 30), total: rows.length } } });
  });
  await page.reload();
  await button(rows[0].title).waitFor();
  for (let n = 2; n <= 10; n++) {
    const received = page.waitForResponse(r => new URL(r.url()).pathname === '/api/articles' && new URL(r.url()).searchParams.get('page') === String(n));
    await button('加载更多').click();
    await received;
  }
  await button('加载更多').waitFor({ state: 'hidden' });
  const mounted = await page.getByRole('button', { name: /^虚拟列表示例 / }).count();
  assert.ok(mounted > 0 && mounted < 100, `Expected nearby rows only, found ${mounted}`);
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

if (screenshotDir) {
  for (const width of [1557, 320, 390]) {
    test(`capture ${width}px library`, async t => {
      const { page, button } = await library(t, width);
      await mkdir(screenshotDir, { recursive: true });
      const save = screen => page.screenshot({ path: join(screenshotDir, `${width}-${screen}.png`), animations: 'disabled' });
      if (width === 1557) await button(designFeed).waitFor();
      await save('list');
      if (width < 900) await button('选择订阅').tap();
      await button(cityFeed).waitFor();
      if (width < 900) await save('subscriptions');
      const folder = button(`${city}文件夹`);
      if (await folder.count()) {
        await folder.click();
        await button(cityFeed).waitFor({ state: 'hidden' });
        await save('collapsed');
        await folder.click();
        await button(cityFeed).waitFor();
      } else t.diagnostic('This build has no folder disclosure control');
      if (width < 900) await page.goBack();
      await button(title).click();
      await page.getByLabel(body, { exact: true }).first().waitFor();
      await save('reader');
    });
  }
}
