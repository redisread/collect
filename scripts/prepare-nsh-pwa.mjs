import { cp, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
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
await cp(join(root, "apps/client/web/pwa.js"), join(output, "collect-pwa.js"));
const path = join(output, "index.html");
const controls = `<aside aria-label="应用安装与更新" style="position:fixed;right:8px;bottom:8px;z-index:1000">
<button id="collect-install" hidden>安装 Collect</button>
<button id="collect-update" hidden>更新并刷新</button><button id="collect-later" hidden>稍后更新</button>
<span id="collect-pwa-status" role="status"></span></aside>
<script type="module" src="/collect-pwa.js"></script>`;
const html = await readFile(path, "utf8");
if (!html.includes('id="collect-install"'))
  await writeFile(
    path,
    html.replace('lang="en"', 'lang="zh-CN"').replace("</body>", controls + "</body>"),
  );
const build = spawnSync(process.execPath, [join(root, "frontend/scripts/build-pwa.mjs"), output], {
  stdio: "inherit",
});
if (build.status !== 0) throw new Error("PWA packaging failed");
