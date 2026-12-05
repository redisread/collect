// @vitest-environment node
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { expect, it } from "vitest";

it("serves the final PWA controls from both encoded homepage variants", () => {
  const dir = mkdtempSync(join(tmpdir(), "collect-nsh-package-"));
  try {
    const home = join(dir, "index.html");
    writeFileSync(home, '<html lang="en"><head></head><body></body></html>');
    const prepare = fileURLToPath(new URL("../../../scripts/prepare-nsh-pwa.mjs", import.meta.url));
    execFileSync(process.execPath, [prepare, dir]);
    const bytes = readFileSync(home);
    expect(bytes.toString()).toContain('src="/collect-pwa.js"');
    expect(bytes.toString()).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"');
    expect(bytes.toString()).toContain('name="apple-mobile-web-app-title" content="Collect"');
    expect(brotliDecompressSync(readFileSync(home + ".br")).equals(bytes)).toBe(true);
    expect(gunzipSync(readFileSync(home + ".gz")).equals(bytes)).toBe(true);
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
