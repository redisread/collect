// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { expect, it } from "vitest";

it("serves the final PWA controls from both encoded homepage variants", () => {
  const dir = mkdtempSync(join(tmpdir(), "collect-nsh-package-"));
  try {
    const home = join(dir, "index.html");
    writeFileSync(home, '<html lang="en"><body></body></html>');
    const prepare = fileURLToPath(new URL("../../../scripts/prepare-nsh-pwa.mjs", import.meta.url));
    execFileSync(process.execPath, [prepare, dir]);
    const bytes = readFileSync(home);
    expect(bytes.toString()).toContain('src="/collect-pwa.js"');
    expect(brotliDecompressSync(readFileSync(home + ".br")).equals(bytes)).toBe(true);
    expect(gunzipSync(readFileSync(home + ".gz")).equals(bytes)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
