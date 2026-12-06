import { createHash } from "node:crypto";
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(process.argv[2]);
for (const name of [
  "manifest.webmanifest",
  "icons",
  "offline.html",
  "collect.svg",
  "collect-logo.png",
]) {
  await cp(join(root, "frontend/public", name), join(output, name), { recursive: true });
}
await cp(join(root, "apps/client/web/bootstrap.js"), join(output, "collect-pwa-bootstrap.js"));
const path = join(output, "index.html");
const bootstrap = '<script src="/collect-pwa-bootstrap.js"></script>';
const appleMetadata = `<link rel="icon" type="image/svg+xml" href="/collect.svg">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Collect">`;
const entries = (await readdir(output)).sort();
let html = await readFile(path, "utf8");
// NSH's prefetch script starts the Wasm request, and the glue imports the
// browser host after compilation. Let the HTML scanner start both requests.
const wasm = entries.find(name => /^nsh\.[0-9a-f]{10}\.wasm$/.test(name) && html.includes(`"${name}"`));
const browser = entries.find(name => /^browser\.[0-9a-f]{10}$/.test(name));
const preloads = [
  wasm && `<link rel="preload" as="fetch" crossorigin href="./${wasm}">`,
  browser && `<link rel="modulepreload" href="./${browser}/runtime.js">`,
].filter(link => link && !html.includes(link));
if (preloads.length) html = html.replace("<head>", "<head>\n" + preloads.join("\n"));
if (!html.includes('name="apple-mobile-web-app-title"')) {
  html = html.replace("</head>", appleMetadata + "\n</head>");
}
html = html.replace(/<link rel="stylesheet" href="\/collect-pwa\.css">\n?/, "")
  .replace(/<aside\b[^>]* aria-label="应用安装与更新"[^>]*>[\s\S]*?<\/aside>\s*<script type="module" src="\/collect-pwa\.js"><\/script>/, "")
  .replace('lang="en"', 'lang="zh-CN"');
if (!html.includes(bootstrap)) html = html.replace("</head>", bootstrap + "\n</head>");
const bytes = Buffer.from(html);
await Promise.all([
  writeFile(path, bytes),
  writeFile(path + ".br", brotliCompressSync(bytes)),
  writeFile(path + ".gz", gzipSync(bytes)),
]);

// These pages exist only in the NSH asset package. Relative runtime assets
// continue to load from the canonical root after following an old bookmark.
for (const [page, fragment] of Object.entries({
  login: "",
  register: "#auth=register",
  settings: "#manage=settings",
  translations: "#manage=history",
})) {
  const target = "/" + fragment;
  await writeFile(join(output, page + ".html"),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${target}"><title>Collect</title><a href="${target}">打开 Collect</a></html>\n`);
}
// NSH 0.8.1 names public modules with the first ten hex digits of their SHA-256.
// Match the canonical URL only. The server negotiates encoded representations.
let headers = (await readFile(join(root, "frontend/public/_headers"), "utf8")).trimEnd() + "\n";
for (const name of entries) {
  const match = /^[\w~-]+\.([0-9a-f]{10})\.(?:js|css|wasm|bin)$/.exec(name);
  if (!match) continue;
  const digest = createHash("sha256").update(await readFile(join(output, name))).digest("hex");
  if (digest.startsWith(match[1])) headers += `/${name}\n  Cache-Control: public, max-age=31536000, immutable\n`;
}
await writeFile(join(output, "_headers"), headers);
const build = spawnSync(process.execPath, [join(root, "frontend/scripts/build-pwa.mjs"), output], {
  stdio: "inherit",
});
if (build.status !== 0) throw new Error("PWA packaging failed");
