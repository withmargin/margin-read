import { chromeStorage } from "../../test/chrome";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { chromeI18nMock } from "../../test/chromeI18n";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../shared/defaults";

const i18n = chromeI18nMock();
const html = readFileSync("options.html", "utf8");

async function mountOptions(
  settings: Partial<typeof DEFAULT_SETTINGS> | null = { cacheMode: "persistent" }
) {
  vi.resetModules();
  const page = new DOMParser().parseFromString(html.replace(/<link[^>]*>/g, ""), "text/html");
  page.querySelectorAll("script").forEach((node) => node.remove());
  vi.stubGlobal("document", page);
  const sendMessage = vi.fn().mockResolvedValue({ ok: true });
  const store = new Map<string, unknown>();
  if (settings) store.set(SETTINGS_KEY, { ...DEFAULT_SETTINGS, ...settings });
  const storage = chromeStorage(store);
  const { set } = storage.local;
  const { addListener } = storage.onChanged;
  vi.stubGlobal("chrome", { i18n, runtime: { sendMessage }, storage });
  await import("./options");
  await vi.waitFor(() => expect(addListener).toHaveBeenCalled());
  return {
    sendMessage,
    set,
    onChanged: storage.onChanged,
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

it.each([
  { settings: null, expected: "Japanese" },
  { settings: { targetLanguage: "English" }, expected: "English" }
])(
  "selects $expected from browser defaults or a saved preference",
  async ({ settings, expected }) => {
    vi.stubGlobal("navigator", { languages: ["ja"] });
    await mountOptions(settings);
    expect(document.querySelector<HTMLInputElement>('[name="targetLanguage"]')!.value).toBe(
      expected
    );
  }
);

it("saves the language mode and display preview values", async () => {
  const { save, set, status } = await mountOptions({ sourceLanguage: "auto" });
  const mode = document.querySelector<HTMLSelectElement>("#source-language-mode")!;
  const specific = document.querySelector<HTMLElement>("#source-language-specific")!;
  const source = document.querySelector<HTMLInputElement>('[name="sourceLanguage"]')!;
  expect(specific.hidden).toBe(true);
  mode.value = "specific";
  mode.dispatchEvent(new Event("change"));
  expect(specific.hidden).toBe(false);
  expect(source.value).toBe("English");
  const style = document.querySelector<HTMLSelectElement>('[name="displayStyle"]')!;
  style.value = "card";
  style.dispatchEvent(new Event("change"));
  expect(document.querySelector<HTMLElement>("#display-style-preview")!.dataset.previewStyle).toBe(
    "card"
  );
  save();
  await vi.waitFor(() => expect(status.textContent).toBe(i18n.getMessage("statusSettingsSaved")));
  expect(set.mock.calls[0][0][SETTINGS_KEY]).toMatchObject({
    sourceLanguage: "English",
    displayStyle: "card"
  });
  mode.value = "auto";
  mode.dispatchEvent(new Event("change"));
  expect(specific.hidden).toBe(true);
  expect(source.value).toBe("auto");
});

it("synchronizes the floating button only for local settings changes", async () => {
  const { onChanged } = await mountOptions({ showFloatingButton: true });
  const input = document.querySelector<HTMLInputElement>('[name="showFloatingButton"]')!;
  const change = { [SETTINGS_KEY]: { newValue: { showFloatingButton: false } } };
  onChanged.emit(change, "sync");
  onChanged.emit({ other: { newValue: false } }, "local");
  expect(input.checked).toBe(true);
  onChanged.emit(change, "local");
  expect(input.checked).toBe(false);
});
it("reports a failed save without attempting cache cleanup", async () => {
  const { save, set, status, sendMessage } = await mountOptions();
  document.querySelector<HTMLSelectElement>('[name="cacheMode"]')!.value = "disabled";
  set.mockRejectedValueOnce(new Error("write failed"));
  save();
  await vi.waitFor(() =>
    expect(status.textContent).toBe(i18n.getMessage("statusSettingsSaveFailed"))
  );
  expect(sendMessage).not.toHaveBeenCalled();
});
