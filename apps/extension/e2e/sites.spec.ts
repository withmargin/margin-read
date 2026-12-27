import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect, configure, paragraph } from "./fixtures";
import { createDeferred } from "../test/deferred";

async function visitFixture(page: Page, url: string, body: string) {
  await page.route(/^https?:/, (route) =>
    route.request().url() === url
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html>" + body })
      : route.abort()
  );
  await page.goto(url);
}

test("X article rescans preserve adapter ownership and translate only new blocks", async ({
  extension
}) => {
  await configure(extension);
  const page = await extension.context.newPage();
  const html = readFileSync("test/fixtures/extraction/site/x/article.html", "utf8");
  await visitFixture(page, "https://x.com/author/article/1", html);
  await page.locator(".margin-floating__button--primary").click();
  const translated = page.locator('.margin-translation[data-state="done"]');
  await expect(translated).toHaveCount(4);
  await page.evaluate((sample) => {
    const side = document.createElement("main");
    side.innerHTML = "<p>" + sample + "</p>";
    document.body.append(side);
  }, paragraph);
  // Wait beyond the 600ms debounce to catch a fallback scan with no new X blocks.
  await page.waitForTimeout(850);
  await expect(translated).toHaveCount(4);
  await page.evaluate((markup) => {
    history.pushState({}, "", "/author/article/2");
    document.querySelector("article")!.outerHTML = markup.replace("Friday.", "Tuesday.");
  }, html);
  await expect(translated).toHaveCount(4);
  await expect(translated.filter({ hasText: "Tuesday." })).toHaveCount(1);
  await expect(page.locator("main .margin-translation")).toHaveCount(0);
  expect(extension.batches.flatMap((batch) => batch.segments)).toHaveLength(5);
});

test("YouTube ignores delayed captions after language changes and video navigation", async ({
  extension
}) => {
  const options = await configure(extension);
  const page = await extension.context.newPage();
  await visitFixture(
    page,
    "https://www.youtube.com/watch?v=first",
    `
    <div class="html5-video-player" style="position:relative;height:480px">
      <div class="ytp-right-controls" style="position:absolute;bottom:0;right:0">
        <button class="ytp-subtitles-button">CC</button>
      </div>
      <div class="ytp-caption-window-container"><span class="ytp-caption-segment">Hello</span></div>
    </div>`
  );
  const control = page.locator(".margin-youtube__button");
  const overlay = page.locator(".margin-youtube-caption");
  async function toggle(mode: string) {
    await control.click();
    await page.locator('[data-action="' + mode + '"]').click();
  }
  const wait = createDeferred<void>();
  extension.pauseNext = wait.promise;
  await toggle("bilingual");
  await expect.poll(() => extension.batches.length).toBe(1);
  const language = options.locator("#target-language-combobox");
  await language.fill("French");
  await language.press("Enter");
  await options.click('button[type="submit"]');
  await expect(overlay).toHaveText("French / Hello");
  wait.resolve();
  await expect(control).toHaveAttribute("aria-label", /French/);
  await expect(overlay).toHaveText("French / Hello");
  await toggle("bilingual");
  await expect(overlay).toHaveCount(0);
  await page.evaluate(() => {
    history.pushState({}, "", "/watch?v=second");
    document.querySelector(".ytp-caption-segment")!.textContent = "Goodbye";
    window.dispatchEvent(new Event("yt-navigate-finish"));
  });
  await toggle("translated");
  await expect(overlay).toHaveText("French / Goodbye");
  await expect(overlay).toHaveAttribute("data-mode", "translated");
  await page.evaluate(() => {
    history.pushState({}, "", "/feed/subscriptions");
    window.dispatchEvent(new Event("yt-navigate-finish"));
  });
  await expect(control).toHaveCount(0);
  await expect(overlay).toHaveCount(0);
});
