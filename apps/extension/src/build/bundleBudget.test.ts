// @vitest-environment node
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("requires real entry chunks and enforces their size budgets", () => {
  const root = mkdtempSync(join(tmpdir(), "margin-budgets-"));
  const script = join(root, "scripts/check-extension.mjs");
  const assets = join(root, "dist/assets");
  const run = () => spawnSync(process.execPath, [script], { encoding: "utf8" });
  try {
    mkdirSync(join(root, "scripts"));
    copyFileSync("scripts/check-extension.mjs", script);
    copyFileSync("manifest.json", join(root, "manifest.json"));
    expect(run().stderr).toContain("dist/assets");
    mkdirSync(assets, { recursive: true });
    for (const entry of [
      "contentScript.ts-loader",
      "popup.html",
      "options.html",
      "serviceWorker.ts"
    ]) {
      writeFileSync(join(assets, entry + "-abc.js"), "");
    }
    expect(run().stderr).toContain("Missing content script entry chunk");
    writeFileSync(join(assets, "contentScript.ts-abc.js"), "");
    const loader = join(assets, "contentScript.ts-loader-abc.js");
    rmSync(loader);
    const missingLoader = run();
    expect(missingLoader.status).toBe(1);
    expect(missingLoader.stderr).toContain("Missing content script loader");
    writeFileSync(loader, "x".repeat(102401));
    expect(run().status).toBe(0);
    writeFileSync(join(assets, "contentScript.ts-big.js"), "x".repeat(102401));
    expect(run().stderr).toContain("exceeds budget");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
