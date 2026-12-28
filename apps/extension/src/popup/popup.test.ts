import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { chromeI18nMock } from "../../test/chromeI18n";

const i18n = chromeI18nMock();
const html = readFileSync("popup.html", "utf8");
async function mount(reply: unknown, tabs: unknown = [{ id: 17 }]) {
  vi.resetModules();
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  const query = vi.fn().mockResolvedValue(tabs);
  const sendMessage = vi.fn().mockResolvedValue(reply);
  const openOptionsPage = vi.fn();
  vi.stubGlobal("chrome", { i18n, tabs: { query, sendMessage }, runtime: { openOptionsPage } });
  await import("./popup");
  return {
    query,
    sendMessage,
    openOptionsPage,
    status: document.querySelector("#status")!,
    toggle: document.querySelector<HTMLButtonElement>("#toggle")!,
    debug: document.querySelector<HTMLElement>("#debug")!
  };
}
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("reads the current page, toggles both ways and opens Options", async () => {
  const { query, sendMessage, toggle, status, openOptionsPage, debug } = await mount({
    ok: true,
    enabled: false
  });
  expect(query).toHaveBeenCalledWith({ active: true, currentWindow: true });
  expect(sendMessage).toHaveBeenCalledWith(17, { type: "GET_PAGE_STATE" });
  expect(status.textContent).toBe(i18n.getMessage("popupReady"));
  for (const enabled of [true, false]) {
    sendMessage.mockResolvedValueOnce({
      ok: true,
      enabled,
      debug: {
        debugMode: enabled,
        enabled,
        providerConfig: { providerName: "Google" },
        lastProviderDurationMs: 1250,
        lastError: "example"
      }
    });
    toggle.click();
    await vi.waitFor(() =>
      expect(status.textContent).toBe(
        i18n.getMessage(enabled ? "popupBilingualEnabled" : "popupReady")
      )
    );
    expect(sendMessage).toHaveBeenLastCalledWith(17, { type: "TOGGLE_TRANSLATION", enabled });
    expect(toggle.textContent).toBe(i18n.getMessage(enabled ? "popupDisable" : "popupTranslate"));
    expect(debug.hidden).toBe(!enabled);
    if (enabled) expect(debug.textContent).toContain("1.3s");
    else expect(debug.textContent).toBe("");
  }
  document.querySelector<HTMLAnchorElement>("#options")!.click();
  expect(openOptionsPage).toHaveBeenCalledOnce();
});

it.each([{ tabs: [] }, { tabs: [{}] }])(
  "handles missing active tab IDs ($tabs)",
  async ({ tabs }) => {
    const { status, sendMessage } = await mount(undefined, tabs);
    await vi.waitFor(() => expect(status.textContent).toBe(i18n.getMessage("popupOpenWebpage")));
    expect(sendMessage).not.toHaveBeenCalled();
  }
);

it("reports an explicit failure and handles unreachable tabs without changing state", async () => {
  const { status, toggle, debug, sendMessage, query } = await mount({
    ok: false,
    error: "Unavailable"
  });
  expect(status.textContent).toBe("Unavailable");
  sendMessage.mockRejectedValueOnce(new Error("Not connected"));
  toggle.click();
  await vi.waitFor(() => expect(status.textContent).toBe(i18n.getMessage("popupCannotTranslate")));
  expect(debug.hidden).toBe(true);
  expect(toggle.textContent).toBe(i18n.getMessage("popupTranslate"));
  query.mockResolvedValueOnce([]);
  toggle.click();
  await vi.waitFor(() => expect(status.textContent).toBe(i18n.getMessage("popupUnreachable")));
});
