import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { chromeI18nMock } from "../../test/chromeI18n";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../shared/defaults";

const i18n = chromeI18nMock();
const html = readFileSync("options.html", "utf8");

async function mountOptions(
  settings: Partial<typeof DEFAULT_SETTINGS> = { cacheMode: "persistent" }
) {
  vi.resetModules();
  const page = new DOMParser().parseFromString(html.replace(/<link[^>]*>/g, ""), "text/html");
  page.querySelectorAll("script").forEach((node) => node.remove());
  document.body.innerHTML = page.body.innerHTML;
  const addListener = vi.fn();
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  const set = vi.fn().mockResolvedValue(undefined);
  const get = vi.fn().mockResolvedValue({ [SETTINGS_KEY]: { ...DEFAULT_SETTINGS, ...settings } });
  vi.stubGlobal("chrome", {
    i18n,
    runtime: { sendMessage },
    storage: { local: { get, set }, onChanged: { addListener } }
  });
  await import("./options");
  await vi.waitFor(() => expect(addListener).toHaveBeenCalled());
  return {
    sendMessage,
    set,
    addListener,
    clear: document.querySelector<HTMLButtonElement>("#clear-cache")!,
    status: document.querySelector("#status")!,
    save: () =>
      document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }))
  };
}
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each(["reply", "reject"])(
  "reports clear failure (%s) and lets the user retry",
  async (failure) => {
    const { sendMessage, clear, status } = await mountOptions();
    if (failure === "reply") sendMessage.mockResolvedValueOnce({ ok: false });
    else sendMessage.mockRejectedValueOnce(new Error("unavailable"));
    clear.click();
    await vi.waitFor(() =>
      expect(status.textContent).toBe(i18n.getMessage("statusCacheClearFailed"))
    );
    clear.click();
    await vi.waitFor(() => expect(status.textContent).toBe(i18n.getMessage("statusCacheCleared")));
    expect(sendMessage).toHaveBeenCalledTimes(2);
  }
);

it.each(["reply", "reject", "success"])(
  "reports settings save separately from cleanup (%s)",
  async (outcome) => {
    const { sendMessage, set, status, save } = await mountOptions();
    if (outcome === "reply") sendMessage.mockResolvedValueOnce({ ok: false });
    if (outcome === "reject") sendMessage.mockRejectedValueOnce(new Error("unavailable"));
    document.querySelector<HTMLSelectElement>('[name="cacheMode"]')!.value = "session";
    save();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: "CLEAR_CACHE" }));
    expect(set).toHaveBeenCalledBefore(sendMessage);
    expect(status.textContent).toContain(i18n.getMessage("statusSettingsSaved"));
    if (outcome !== "success")
      expect(status.textContent).toContain(i18n.getMessage("statusCacheClearFailed"));
    else expect(status.textContent).toBe(i18n.getMessage("statusSettingsSaved"));
  }
);
