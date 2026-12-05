import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../frontend/', import.meta.url));
const state = fileURLToPath(new URL('../.wrangler/nsh-preview/state', import.meta.url));
const origin = new URL('http://127.0.0.1');
const port = Number(process.env.PORT || 8437);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local PORT');
origin.port = String(port);
const id = randomUUID();
const email = `reader-${id}@example.test`;
const password = 'local-collect-preview';
const response = await fetch(new URL('/api/auth/sign-up/email', origin), {
  method: 'POST', redirect: 'error',
  headers: { 'Content-Type': 'application/json', Origin: origin.origin },
  body: JSON.stringify({ name: 'Preview reader', email, password }),
});
if (!response.ok) throw new Error(`Local preview signup returned ${response.status}`);
// The email and fixture IDs below contain only our generated UUID and fixed literals.
const sql = `
INSERT INTO feeds(id,user_id,title,url,feed_url)
VALUES ('${id}',(SELECT id FROM user WHERE email='${email}'),'验收订阅','https://example.test','https://example.test/rss'),
       ('other-${id}',(SELECT id FROM user WHERE email='${email}'),'对照订阅','https://example.test','https://example.test/other-rss');
INSERT INTO articles(id,user_id,feed_id,title,url,summary,content,content_text,is_extracted,published_at)
VALUES ('${id}',(SELECT id FROM user WHERE email='${email}'),'${id}','验收文章','https://example.test/article','摘要示例','<p>这是提取后的全文。</p>','这是提取后的全文。',1,datetime('now')),
       ('other-${id}',(SELECT id FROM user WHERE email='${email}'),'other-${id}','对照文章','https://example.test/other','对照摘要','<p>对照正文</p>','对照正文',1,datetime('now'));`;
execFileSync('corepack', ['pnpm', 'exec', 'wrangler', 'd1', 'execute', 'DB', '--local', '--config', 'dist/server/wrangler.json', '--persist-to', state, '--command', sql], { cwd: frontend, stdio: 'inherit' });
console.log(`Open ${origin.origin} and sign in with ${email} using the password in the preview guide.`);
