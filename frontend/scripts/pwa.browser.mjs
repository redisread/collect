// Run against an NSH web package with PWA_PACKAGE_DIR=/path/to/Collect node --test scripts/pwa.browser.mjs.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { installFixture, second } from './library.fixture.mjs';

const root = resolve(process.env.PWA_PACKAGE_DIR || new URL('../dist/client/', import.meta.url).pathname);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
let server, browser, origin, workerVersion = 1;
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = resolve(root, '.' + ({ '/': '/index.html', '/offline': '/offline.html' }[url.pathname] || url.pathname));
    try {
      assert.ok(path.startsWith(root + sep));
      let bytes = await readFile(path);
      if (url.pathname === '/sw.js') bytes = Buffer.concat([bytes, Buffer.from(`\n// test revision ${workerVersion}`)]);
      res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
});
after(async () => { await browser?.close(); server?.closeAllConnections(); await new Promise(done => server.close(done)); });

async function open(t, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 320, height: 700 }, ...opts });
  t.after(() => context.close());
  await installFixture(context, origin);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(8000);
  return page;
}

test('an install event before NSH starts reaches its button and consumes active user input once', async t => {
  const page = await open(t, { serviceWorkers: 'block' });
  await page.route('**/nsh-start.*.js', async route => {
    const start = await route.fetch();
    await route.fulfill({ response: start, body: `
      const earlyInstallEvent = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: () => { window.promptActivation = navigator.userActivation.isActive; }, userChoice: Promise.resolve({ outcome: 'dismissed' }),
      });
      dispatchEvent(earlyInstallEvent);
      window.promptCaptured = earlyInstallEvent.defaultPrevented;
      ${await start.text()}` });
  });
  await page.goto(origin);
  await page.getByRole('button', { name: second, exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.promptCaptured), true);
  const install = page.getByRole('button', { name: '安装 Collect', exact: true });
  const bounds = await install.boundingBox();
  assert.ok(bounds && bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= 320);
  await install.click();
  await install.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.promptActivation), true);
});

test('a packaged iOS browser shows accessible share guidance and hides it after installation', async t => {
  const page = await open(t, { userAgent: 'iPhone Version/17.0 Mobile Safari/604.1', hasTouch: true });
  await page.goto(origin);
  const install = page.getByRole('button', { name: '安装 Collect' });
  await install.waitFor();
  const status = page.getByTestId('collect-pwa-status');
  assert.equal(await status.getAttribute('aria-live'), 'polite');
  await install.click();
  await status.filter({ hasText: '添加到主屏幕' }).waitFor();
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await page.getByRole('button', { name: '安装 Collect' }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('[aria-live="polite"]').filter({ hasText: '添加到主屏幕' }).count(), 0);
});

test('standalone contributes no idle layout and offline navigation opens the fallback document', async t => {
  const page = await open(t, { userAgent: 'iPhone Version/17.0 Mobile Safari/604.1' });
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  await page.goto(origin);
  await page.getByRole('button', { name: second, exact: true }).waitFor();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.equal(await page.getByTestId('collect-pwa').count(), 0);
  await page.context().setOffline(true);
  await page.goto(origin + '/unavailable');
  await page.getByRole('heading', { name: '暂时无法连接' }).waitFor();
  await page.keyboard.press('Tab');
  const retry = page.getByRole('link', { name: '重试' });
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    const contrast = await retry.evaluate(link => {
      if (!link.matches(':focus-visible')) return 0;
      const luminance = color => {
        const [r, g, b] = color.match(/[\d.]+/g).map(x => Number(x) / 255)
          .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ring = luminance(getComputedStyle(link).outlineColor);
      const paper = luminance(getComputedStyle(document.body).backgroundColor);
      return (Math.max(ring, paper) + 0.05) / (Math.min(ring, paper) + 0.05);
    });
    assert.ok(contrast >= 3, `${colorScheme} retry focus outline contrast: ${contrast}`);
  }
});

test('a real waiting worker can be deferred and a subsequent update activates and reloads', async t => {
  const page = await open(t);
  await page.goto(origin);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const update = page.getByRole('button', { name: '更新并刷新' });
  const defer = page.getByRole('button', { name: '稍后更新' });
  assert.equal(await update.count(), 0);
  for (const action of [defer, update]) {
    workerVersion++;
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await update.waitFor();
    if (action === defer) {
      await defer.click();
      await update.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).waiting), true);
    } else {
      await Promise.all([page.waitForEvent('framenavigated', f => f === page.mainFrame()), update.click()]);
      await page.getByRole('button', { name: second, exact: true }).waitFor();
      assert.equal(await update.count(), 0);
    }
  }
});
