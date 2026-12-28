// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("writes both coverage reports even when either gate fails", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "margin-coverage-")));
  const scripts = join(root, "scripts");
  const vitest = join(root, "node_modules/vitest");
  const full = join(root, "coverage/coverage-summary.json");
  const core = join(root, "coverage/core-summary.json");
  try {
    mkdirSync(scripts);
    mkdirSync(vitest, { recursive: true });
    mkdirSync(join(root, "coverage"));
    for (const script of ["run-coverage.mjs", "check-core-coverage.mjs"]) {
      copyFileSync(join("scripts", script), join(scripts, script));
    }
    // Stand in for Vitest so the test can control both the report and exit code.
    writeFileSync(join(vitest, "package.json"), JSON.stringify({ bin: { vitest: "cli.mjs" } }));
    writeFileSync(
      join(vitest, "cli.mjs"),
      `
      import { writeFileSync } from "node:fs";
      if (process.env.REPORT) writeFileSync("coverage/coverage-summary.json", process.env.REPORT);
      process.exitCode = Number(process.env.STATUS);
    `
    );
    function run(status: number, covered?: number) {
      const counts = { total: 100, covered };
      const report = {
        [join(root, "src/content/example.ts")]: {
          lines: counts,
          statements: counts,
          functions: counts,
          branches: counts
        }
      };
      return spawnSync(process.execPath, [join(scripts, "run-coverage.mjs")], {
        encoding: "utf8",
        env: {
          ...process.env,
          STATUS: String(status),
          REPORT: covered === undefined ? "" : JSON.stringify(report)
        }
      });
    }

    for (const [status, covered, expected] of [
      [0, 100, 0],
      [1, 100, 1],
      [0, 80, 1],
      [1, 80, 1]
    ]) {
      const result = run(status, covered);
      expect(result.status, result.stderr).toBe(expected);
      expect(existsSync(full)).toBe(true);
      expect(JSON.parse(readFileSync(core, "utf8"))).toMatchObject({
        total: { lines: { pct: covered } }
      });
    }

    expect(run(2).status).toBe(2);
    expect(existsSync(full)).toBe(false);
    expect(existsSync(core)).toBe(false);
    expect(run(0).status).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
