import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

// Exercise the same generated Wrangler config used by the deployment dry-run.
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
assert.match((await get('/sw.js')).headers.get('cache-control') ?? '', /\bno-cache\b/);
assert.equal((await (await get('/api/health')).json()).status, 'ok');
console.log(`NSH Worker served ${references.size} entry assets, four legacy pages, the update worker and the health API.`);
