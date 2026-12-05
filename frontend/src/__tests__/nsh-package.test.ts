// @vitest-environment node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    expect(bytes.toString()).toContain('src="/collect-pwa.js"');
    expect(bytes.toString()).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"');
    expect(bytes.toString()).toContain('name="apple-mobile-web-app-title" content="Collect"');
    expect(brotliDecompressSync(readFileSync(home + ".br")).equals(bytes)).toBe(true);
    expect(gunzipSync(readFileSync(home + ".gz")).equals(bytes)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
