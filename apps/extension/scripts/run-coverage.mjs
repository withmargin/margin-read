import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

const root = new URL("../", import.meta.url);
const summary = new URL("coverage/coverage-summary.json", root);
// A failed startup must not reuse or publish reports from a previous run.
rmSync(summary, { force: true });
rmSync(new URL("coverage/core-summary.json", root), { force: true });

const require = createRequire(import.meta.url);
const manifest = require.resolve("vitest/package.json");
const cli = resolve(dirname(manifest), require(manifest).bin.vitest);
const result = spawnSync(process.execPath, [cli, "run", "--coverage", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit"
});
if (result.error) throw result.error;

// Vitest writes the summary before it checks the full-extension thresholds.
if (existsSync(summary)) {
  await import("./check-core-coverage.mjs");
} else if (result.status === 0) {
  throw new Error("Vitest did not produce coverage/coverage-summary.json");
}
if (result.status !== 0) process.exitCode = result.status ?? 1;
