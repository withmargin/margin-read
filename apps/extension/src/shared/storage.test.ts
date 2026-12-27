import { chromeStorage } from "../../test/chrome";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CACHE_KEY_PREFIX, DEFAULT_SETTINGS, SETTINGS_KEY } from "./defaults";
import {
  clearPersistentCache,
  getCachedTranslation,
  getSettings,
  getStoredSettings,
  saveSettings,
  setCachedTranslation
} from "./storage";

const store = new Map<string, unknown>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal("chrome", {
    storage: chromeStorage(store)
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("settings storage", () => {
  it("returns default settings when no settings are saved", async () => {
    await expect(getSettings()).resolves.toEqual(DEFAULT_SETTINGS);
  });

  it("merges saved settings with defaults", async () => {
    store.set(SETTINGS_KEY, { targetLanguage: "Traditional Chinese" });

    await expect(getSettings()).resolves.toEqual({
      ...DEFAULT_SETTINGS,
      targetLanguage: "Traditional Chinese"
    });
  });

  it("returns raw saved settings when needed", async () => {
    store.set(SETTINGS_KEY, { targetLanguage: "Traditional Chinese" });

    await expect(getStoredSettings()).resolves.toEqual({ targetLanguage: "Traditional Chinese" });
  });

  it("saves settings under the settings key", async () => {
    const settings = { ...DEFAULT_SETTINGS, model: "custom-model" };
    await saveSettings(settings);

    expect(store.get(SETTINGS_KEY)).toEqual(settings);
  });
});

describe("translation cache storage", () => {
  it("reads and writes cached translations", async () => {
    await setCachedTranslation("abc", "translated text");

    await expect(getCachedTranslation("abc")).resolves.toBe("translated text");
  });

  it("clears only persistent cache entries", async () => {
    store.set(`${CACHE_KEY_PREFIX}abc`, "cached");
    store.set(SETTINGS_KEY, DEFAULT_SETTINGS);

    await clearPersistentCache();

    expect(store.has(`${CACHE_KEY_PREFIX}abc`)).toBe(false);
    expect(store.get(SETTINGS_KEY)).toEqual(DEFAULT_SETTINGS);
  });

  it("does nothing when there are no cache entries", async () => {
    await clearPersistentCache();

    expect(store.size).toBe(0);
  });
});
