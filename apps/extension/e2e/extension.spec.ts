import { test, expect } from "./fixtures";

test("loads the built extension and injects controls into a local reading page", async ({
  extension
}) => {
  const page = await extension.context.newPage();
  await page.goto(extension.article);
  await expect(page.locator("#margin-floating-controls")).toHaveCount(1);
  await expect(page.locator(".margin-translation")).toHaveCount(0);
  expect(extension.batches).toHaveLength(0);
});
