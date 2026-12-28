import { test, expect, configure, paragraph } from "./fixtures";

test("popup translates the active reading tab, retries and handles DOM changes", async ({
  extension
}) => {
  await configure(extension);
  const popup = await extension.context.newPage();
  const page = await extension.context.newPage();
  await page.goto(extension.article);
  await expect(page.locator("#margin-floating-controls")).toHaveCount(1);
  // Load the action document in a background tab to keep the article active.
  await page.bringToFront();
  await popup.goto(extension.baseUrl + "/popup.html");
  await expect(popup.locator("#status")).toHaveText("Ready to translate the current page.");
  extension.failNext = true;
  await popup.locator("#toggle").dispatchEvent("click");
  await expect(page.locator(".margin-retry")).toHaveCount(1);
  await page.locator(".margin-retry").click();
  await expect(page.locator(".margin-translation")).toHaveText("English / " + paragraph);
  await expect(page.locator("main p")).toHaveText(paragraph);
  const next = "Another paragraph loaded while reading the original article.";
  await page.locator("main").evaluate((main, text) => {
    const p = document.createElement("p");
    p.textContent = text;
    main.append(p);
  }, next);
  await expect(page.locator(".margin-translation")).toHaveText([
    "English / " + paragraph,
    "English / " + next
  ]);
  expect(extension.batches).toHaveLength(3);
  await expect(popup.locator("#toggle")).toHaveText("Disable on this page");
  await popup.locator("#toggle").dispatchEvent("click");
  await expect(page.locator(".margin-translation, [data-margin-block-id]")).toHaveCount(0);
  await expect(page.locator("main p")).toHaveText([paragraph, next]);
});

test("shares cache across independent tabs and clears persistent entries", async ({
  extension
}) => {
  const options = await configure(extension);
  const cacheKeys = () =>
    options.evaluate(async () =>
      Object.keys(await chrome.storage.local.get(null)).filter((key) =>
        key.startsWith("margin.cache.")
      )
    );
  const first = await extension.context.newPage();
  const second = await extension.context.newPage();
  const button = ".margin-floating__button--primary";
  const translated = ".margin-translation[data-state=done]";
  for (const page of [first, second]) await page.goto(extension.article);
  await first.locator(button).click();
  await expect(first.locator(translated)).toHaveCount(1);
  await expect(second.locator(translated)).toHaveCount(0);
  await second.locator(button).click();
  await expect(second.locator(translated)).toHaveCount(1);
  expect(extension.batches).toHaveLength(1);
  expect(await cacheKeys()).toHaveLength(1);
  await options.click("#clear-cache");
  await expect(options.locator("#status")).toHaveText("Translation cache cleared.");
  expect(await cacheKeys()).toHaveLength(0);
  await first.locator(button).click();
  await expect(first.locator(translated)).toHaveCount(0);
  await first.locator(button).click();
  await expect(first.locator(translated)).toHaveCount(1);
  expect(extension.batches).toHaveLength(2);
  expect(await cacheKeys()).toHaveLength(1);
  await options.selectOption('[name="cacheMode"]', "disabled");
  await options.click('button[type="submit"]');
  await expect(options.locator("#status")).toHaveText("Settings saved.");
  expect(await cacheKeys()).toHaveLength(0);
});

test("preserves visible context without sending drafts to the provider", async ({ extension }) => {
  await configure(extension);
  const page = await extension.context.newPage();
  await page.route(extension.article, (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><main>
        <div style="display:contents">inter<em>national</em> travel</div>
        <p id="source">${paragraph}</p>
        <div>中<span>文</span>。<div contenteditable role="textbox">private draft</div><span hidden>hidden text</span></div>
        <div role="form"><p>A very long private draft typed in an editable form.</p></div>
        <p>Another enclosing paragraph <span contenteditable="plaintext-only">private draft</span></p>
      </main>`
    })
  );
  await page.goto(extension.article);
  await page.locator(".margin-floating__button--primary").click();
  await expect(page.locator("#source")).toHaveAttribute("data-margin-translated", "done");
  const segments = extension.batches.flatMap((batch) => batch.segments);
  expect(segments.find((segment) => segment.text === paragraph)).toMatchObject({
    contextBefore: "international travel",
    contextAfter: "中文。"
  });
  expect(JSON.stringify(segments)).not.toMatch(/private draft|hidden text/);
});
