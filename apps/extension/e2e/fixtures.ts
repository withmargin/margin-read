import { expect, test as base, type BrowserContext } from "@playwright/test";
import { createServer } from "node:http";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { TextSegment } from "../src/shared/types";

export const paragraph =
  "A reading fixture with enough original text to be selected for bilingual translation.";
type Batch = { segments: TextSegment[]; targetLanguage: string };
interface Extension {
  context: BrowserContext;
  baseUrl: string;
  article: string;
  endpoint: string;
  batches: Batch[];
  failNext: boolean;
  pauseNext: Promise<void> | undefined;
}
export const test = base.extend<{ extension: Extension }>({
  extension: async ({ playwright }, use, info) => {
    const batches: Batch[] = [];
    const server = createServer((req, res) => {
      if (req.url === "/article") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><main><p>${paragraph}</p></main>`);
        return;
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      req.setEncoding("utf8").on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        const request = JSON.parse(body) as { messages: Array<{ content: string }> };
        const batch = JSON.parse(request.messages[1].content) as Batch;
        batches.push(batch);
        if (extension.failNext) {
          extension.failNext = false;
          res.writeHead(503).end("Synthetic failure");
          return;
        }
        const delay = extension.pauseNext;
        extension.pauseNext = undefined;
        const translations = batch.segments.map(({ id, text }) => ({
          id,
          text: batch.targetLanguage + " / " + text
        }));
        void Promise.resolve(delay).then(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({ translations }) } }]
            })
          );
        });
      });
    });
    const dist = resolve("dist");
    const context = await playwright.chromium.launchPersistentContext("", {
      channel: "chromium",
      headless: true,
      locale: "en-US",
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`]
    });
    server.listen(0, "127.0.0.1");
    let extension: Extension;
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const origin = "http://127.0.0.1:" + address.port;
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      const id = new URL(worker.url()).hostname;
      expect(id).toMatch(/^[a-p]{32}$/);
      extension = {
        context,
        baseUrl: "chrome-extension://" + id,
        article: origin + "/article",
        endpoint: origin + "/v1/chat/completions",
        batches,
        failNext: false,
        pauseNext: undefined
      };
      await use(extension);
      if (info.status !== info.expectedStatus) {
        await writeFile(info.outputPath("mock-batches.json"), JSON.stringify(batches));
        for (const [index, page] of context.pages().entries()) {
          await page
            .screenshot({ path: info.outputPath(`page-${index}.png`), timeout: 2000 })
            .catch(() => undefined);
        }
      }
    } finally {
      server.close();
      server.closeAllConnections();
      await context.close();
    }
  }
});
export { expect };

export async function configure(extension: Extension) {
  const options = await extension.context.newPage();
  await options.goto(extension.baseUrl + "/options.html");
  await expect(options.locator("#model-select")).not.toHaveValue("");
  await options.selectOption('[name="provider"]', "openai-compatible");
  await options.fill('[name="providerEndpoint"]', extension.endpoint);
  await options.selectOption('[name="cacheMode"]', "persistent");
  await options.click('button[type="submit"]');
  await expect(options.locator("#status")).toHaveText("Settings saved.");
  await options.reload();
  await expect(options.locator('[name="providerEndpoint"]')).toHaveValue(extension.endpoint);
  return options;
}
