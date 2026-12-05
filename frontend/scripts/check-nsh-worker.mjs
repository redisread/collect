import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

// Compare the local Worker responses with the package that Workers Builds deploys.
const origin = new URL(process.argv[2]);
assert.equal(origin.hostname, '127.0.0.1');
const assets = new URL('../dist/client/', import.meta.url);
async function get(path) {
  const url = new URL(path, origin);
  assert.equal(url.origin, origin.origin);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200, path);
  return response;
}
const html = await (await get('/')).text();
assert.equal(html, await readFile(new URL('index.html', assets), 'utf8'));
const doc = new JSDOM(html).window.document;
assert.equal(doc.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'), '/icons/apple-touch-icon.png');
assert.equal(doc.querySelector('meta[name="apple-mobile-web-app-title"]')?.content, 'Collect');
assert.equal(doc.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content, 'yes');
const app = JSON.parse(doc.querySelector('#nsh-app').textContent);
const references = new Set([app.wasm, app.code, app.runtime, ...Object.values(app.chunks),
  ...Array.from(doc.querySelectorAll('script[src],link[href]'), el => el.getAttribute('src') ?? el.getAttribute('href'))]);
for (const ref of references) {
  const local = new URL(ref.replace(/^\//, ''), assets);
  assert.deepEqual(Buffer.from(await (await get(ref)).arrayBuffer()), await readFile(local), ref);
}
for (const [route, fragment] of Object.entries({ login: '', register: '#auth=register', settings: '#manage=settings', translations: '#manage=history' })) {
  const page = new JSDOM(await (await get('/' + route)).text());
  assert.equal(page.window.document.querySelector('meta[http-equiv="refresh"]')?.content, '0;url=/' + fragment, route);
}
const sw = await get('/sw.js');
assert.match(sw.headers.get('cache-control') ?? '', /\bno-cache\b/);
assert.match(await sw.text(), /collect-public-[a-f0-9]{16}/);
const manifest = await get('/manifest.webmanifest');
assert.match(manifest.headers.get('cache-control') ?? '', /\bno-cache\b/);
for (const { src } of (await manifest.json()).icons) await get(src);
assert.equal(await (await get('/offline')).text(), await readFile(new URL('offline.html', assets), 'utf8'));
assert.equal((await (await get('/api/health')).json()).status, 'ok');
const missing = await fetch(new URL('/api/missing', origin));
assert.equal(missing.status, 404);
assert.deepEqual(await missing.json(), { success: false, error: 'Not found' });
console.log(`NSH Worker served ${references.size} entry assets, four legacy pages, offline and install assets, and the same-origin API.`);
