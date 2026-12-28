import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "../../artifacts/browser-tests",
  workers: 1,
  reporter: "list",
  timeout: 30000
});
