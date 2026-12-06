// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { expect, it } from "vitest";

it("preserves the encoded PWA entry and only marks content-addressed module URLs immutable", () => {
  const dir = mkdtempSync(join(tmpdir(), "collect-nsh-package-"));
  try {
    const home = join(dir, "index.html");
    const browser = "browser.0123456789";
    mkdirSync(join(dir, browser));
    writeFileSync(join(dir, browser, "runtime.js"), "export {};");
    const wasm = Buffer.from("fixture");
    const hash = createHash("sha256").update(wasm).digest("hex").slice(0, 10);
    const module = `nsh.${hash}.wasm`;
    writeFileSync(home, `<html lang="en"><head><script type="application/json" id="nsh-fetch">["${module}"]</script></head><body></body></html>`);
    for (const name of [module, module + ".gz", "app.0000000000.js", "app.js"]) {
      writeFileSync(join(dir, name), wasm);
    }
    const prepare = fileURLToPath(new URL("../../../scripts/prepare-nsh-pwa.mjs", import.meta.url));
    execFileSync(process.execPath, [prepare, dir]);
    const baseHeaders = readFileSync(new URL("../../public/_headers", import.meta.url), "utf8").trimEnd();
    expect(readFileSync(join(dir, "_headers"), "utf8")).toBe(
      `${baseHeaders}\n/${module}\n  Cache-Control: public, max-age=31536000, immutable\n`,
    );
    const bytes = readFileSync(home);
    expect(bytes.toString()).toContain(`rel="preload" as="fetch" crossorigin href="./${module}"`);
    expect(bytes.toString()).toContain(`rel="modulepreload" href="./${browser}/runtime.js"`);
    expect(bytes.toString().split('</head>')[0]).toContain('<script src="/collect-pwa-bootstrap.js"></script>');
    expect(bytes.toString()).not.toContain('id="collect-install"');
    expect(bytes.toString()).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"');
    expect(bytes.toString()).toContain('name="apple-mobile-web-app-title" content="Collect"');
    expect(brotliDecompressSync(readFileSync(home + ".br")).equals(bytes)).toBe(true);
    expect(gunzipSync(readFileSync(home + ".gz")).equals(bytes)).toBe(true);

    const legacyHost = '<aside aria-label="应用安装与更新" style="position:fixed;right:8px;bottom:8px;z-index:1000"><button id="collect-install" hidden>安装 Collect</button></aside>';
    writeFileSync(home, bytes.toString().replace('</body>', `${legacyHost}<script type="module" src="/collect-pwa.js"></script></body>`));
    execFileSync(process.execPath, [prepare, dir]);
    expect(readFileSync(home)).toEqual(bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("preserves prepared package headers and supplies the public fallback for older packages", () => {
  const root = mkdtempSync(join(tmpdir(), "collect-nsh-headers-"));
  try {
    mkdirSync(join(root, "apps/client"), { recursive: true });
    mkdirSync(join(root, "scripts"));
    mkdirSync(join(root, "frontend"));
    symlinkSync(fileURLToPath(new URL("../../public/", import.meta.url)), join(root, "frontend/public"));
    const pack = join(root, "scripts/package-nsh-web.sh");
    copyFileSync(new URL("../../../scripts/package-nsh-web.sh", import.meta.url), pack);
    // Isolate assembly from how a particular NSH/PWA version prepares the package.
    writeFileSync(join(root, "scripts/prepare-nsh-pwa.mjs"), "");
    const base = readFileSync(join(root, "frontend/public/_headers"), "utf8");
    for (const [name, generated] of [["old", ""], ["new", base + "/a.hash.js\n  Cache-Control: immutable\n"]]) {
      const out = join(root, name);
      const headers = join(out, "Collect/_headers");
      mkdirSync(join(out, "Collect"), { recursive: true });
      if (generated) writeFileSync(headers, generated);
      execFileSync("bash", [pack, out], { env: { ...process.env, NSH_BIN: "true" } });
      expect(readFileSync(headers, "utf8")).toBe(generated || base);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
