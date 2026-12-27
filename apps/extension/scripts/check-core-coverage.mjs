import { readFile, writeFile } from "node:fs/promises";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Derive both reports from a single Vitest run. Aggregate counts, not file percentages.
const root = fileURLToPath(new URL("../src/", import.meta.url));
const coverage = new URL("../coverage/", import.meta.url);
const summary = JSON.parse(await readFile(new URL("coverage-summary.json", coverage), "utf8"));
const files = {};
for (const [file, metrics] of Object.entries(summary)) {
  if (file === "total") continue;
  const path = relative(root, file).split(sep).join("/");
  if (/^(background|shared|content)\//.test(path) && path !== "content/contentScript.ts") {
    files[path] = metrics;
  }
}

const minimums = { lines: 95, statements: 95, functions: 95, branches: 90 };
const total = {};
for (const [metric, minimum] of Object.entries(minimums)) {
  let count = 0;
  let covered = 0;
  for (const file of Object.values(files)) {
    count += file[metric].total;
    covered += file[metric].covered;
  }
  if (!count) throw new Error(`Missing core coverage for ${metric}`);
  const pct = Math.floor((10000 * covered) / count) / 100;
  total[metric] = { total: count, covered, pct };
  console.log(`Core ${metric}: ${pct}% (${covered}/${count})`);
  if (pct < minimum) {
    console.error(`Core ${metric} coverage is below ${minimum}%`);
    process.exitCode = 1;
  }
}
await writeFile(
  new URL("core-summary.json", coverage),
  JSON.stringify({ total, ...files }, null, 2)
);
