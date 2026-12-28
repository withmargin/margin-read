import { chromeStorage, runtimeMessages } from "../../test/chrome";
import { createDeferred } from "../../test/deferred";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CACHE_KEY_PREFIX,
  DEFAULT_SETTINGS,
  PROVIDER_DEFAULTS,
  SETTINGS_KEY
} from "../shared/defaults";
import type { LocalTranslationProviderId } from "../shared/localProviders";
import type {
  ExtensionSettings,
  RuntimeMessage,
  TextSegment,
  TranslationResult
} from "../shared/types";
import type * as ServiceWorkerModuleType from "./serviceWorker";

type ServiceWorkerModule = typeof ServiceWorkerModuleType;

interface FetchCall {
  url: string;
  init: RequestInit;
}

interface TranslateBatchResult {
  ok: boolean;
  results?: TranslationResult[];
  error?: string;
}

interface ListModelsResult {
  ok: boolean;
  models?: Array<{ id: string }>;
  error?: string;
}

interface GetSettingsResult {
  ok: boolean;
  settings?: ExtensionSettings;
}

interface ClearCacheResult {
  ok: boolean;
}

interface UnsupportedResult {
  ok: boolean;
  error?: string;
}

const storageStore = new Map<string, unknown>();
const fetchCalls: FetchCall[] = [];
let fetchResponder: (url: string, init: RequestInit) => Response | Promise<Response> = () =>
  new Response("noop");
let onMessage: ReturnType<typeof runtimeMessages>;

async function loadModule(): Promise<ServiceWorkerModule> {
  vi.resetModules();
  return import("./serviceWorker");
}

beforeEach(() => {
  storageStore.clear();
  fetchCalls.length = 0;
  fetchResponder = () => new Response("noop");

  onMessage = runtimeMessages();
  vi.stubGlobal("chrome", {
    runtime: {
      onMessage,
      onInstalled: {
        addListener: vi.fn()
      },
      OnInstalledReason: {
        INSTALL: "install",
        UPDATE: "update",
        CHROME_UPDATE: "chrome_update",
        SHARED_MODULE_UPDATE: "shared_module_update"
      }
    },
    storage: chromeStorage(storageStore)
  });

  const fakeFetch = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push({ url, init });
    return Promise.resolve(fetchResponder(url, init));
  });
  vi.stubGlobal("fetch", fakeFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function saveSettings(overrides: Partial<ExtensionSettings>): void {
  storageStore.set(SETTINGS_KEY, { ...DEFAULT_SETTINGS, ...overrides });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("handleMessage GET_SETTINGS", () => {
  it("returns only content preferences", async () => {
    saveSettings({ targetLanguage: "繁體中文", apiKey: "stored-key" });
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({ type: "GET_SETTINGS" })) as GetSettingsResult;

    expect(result.ok).toBe(true);
    expect(result.settings?.targetLanguage).toBe("繁體中文");
    expect(result.settings).not.toHaveProperty("apiKey");
    expect(result.settings).not.toHaveProperty("providerEndpoint");
  });

  it("allowlists nested preferences and sanitized debug fields", async () => {
    const x = { ...DEFAULT_SETTINGS.siteAdapters.x, privateField: "nested-sentinel" };
    saveSettings({
      debugMode: true,
      apiKey: "key-sentinel",
      siteAdapters: { x },
      providerEndpoint:
        "https://user:password-sentinel@localhost:4000/v1?token=query-sentinel#hash-sentinel"
    });
    const { handleMessage } = await loadModule();
    const result = await handleMessage({ type: "GET_SETTINGS" });
    expect(result).toMatchObject({
      settings: {
        providerEndpoint: "https://localhost:4000/v1",
        siteAdapters: DEFAULT_SETTINGS.siteAdapters
      }
    });
    expect(JSON.stringify(result)).not.toContain("sentinel");
    saveSettings({ debugMode: true, providerEndpoint: "invalid-sentinel" });
    expect(await handleMessage({ type: "GET_SETTINGS" })).toMatchObject({
      settings: { providerEndpoint: "unknown" }
    });
  });

  it("updates only the floating preference using the latest settings", async () => {
    saveSettings({ model: "initial" });
    const { handleMessage } = await loadModule();
    saveSettings({ model: "updated", apiKey: "preserved" });
    expect(await handleMessage({ type: "DISABLE_FLOATING_BUTTON" })).toEqual({ ok: true });
    expect(storageStore.get(SETTINGS_KEY)).toMatchObject({
      model: "updated",
      apiKey: "preserved",
      showFloatingButton: false
    });
  });
});

describe("handleMessage CLEAR_CACHE", () => {
  it("clears persistent cache entries but keeps settings", async () => {
    saveSettings({});
    storageStore.set(`${CACHE_KEY_PREFIX}abc`, "cached");
    storageStore.set(`${CACHE_KEY_PREFIX}def`, "cached2");
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({ type: "CLEAR_CACHE" })) as ClearCacheResult;

    expect(result.ok).toBe(true);
    expect(storageStore.has(`${CACHE_KEY_PREFIX}abc`)).toBe(false);
    expect(storageStore.has(`${CACHE_KEY_PREFIX}def`)).toBe(false);
    expect(storageStore.has(SETTINGS_KEY)).toBe(true);
  });
});

describe("handleMessage TRANSLATE_BATCH", () => {
  const segments: TextSegment[] = [{ id: "s1", text: "Hello" }];

  function stubOpenAIResponse(translations: TranslationResult[]): void {
    fetchResponder = () =>
      jsonResponse({
        choices: [{ message: { content: JSON.stringify({ translations }) } }]
      });
  }

  function stubAnthropicResponse(translations: TranslationResult[]): void {
    fetchResponder = () =>
      jsonResponse({
        content: [
          {
            type: "tool_use",
            name: "return_translations",
            input: { translations }
          }
        ]
      });
  }

  it("returns an error when api key is missing for a non-local provider", async () => {
    saveSettings({ provider: "openai", apiKey: "" });
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({
      type: "TRANSLATE_BATCH",
      segments
    })) as TranslateBatchResult;

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Configure an API key/);
    expect(fetchCalls).toHaveLength(0);
  });

  it.each<LocalTranslationProviderId>(["openai-compatible", "anthropic-compatible"])(
    "allows %s without an api key",
    async (provider) => {
      saveSettings({
        provider,
        apiKey: "",
        providerEndpoint: PROVIDER_DEFAULTS[provider].providerEndpoint,
        model: PROVIDER_DEFAULTS[provider].model
      });
      if (provider === "openai-compatible") {
        stubOpenAIResponse([{ id: "s1", text: "你好" }]);
      } else {
        stubAnthropicResponse([{ id: "s1", text: "你好" }]);
      }
      const { handleMessage } = await loadModule();

      const result = (await handleMessage({
        type: "TRANSLATE_BATCH",
        segments
      })) as TranslateBatchResult;

      expect(result.ok).toBe(true);
      expect(result.results).toEqual([{ id: "s1", text: "你好" }]);
    }
  );

  it("uses the requested caption language for both the provider and its cache key", async () => {
    saveSettings({
      provider: "openai",
      apiKey: "test",
      targetLanguage: "French",
      cacheMode: "persistent"
    });
    const { handleMessage } = await loadModule();
    stubOpenAIResponse([{ id: "s1", text: "こんにちは" }]);
    const caption = { type: "TRANSLATE_BATCH" as const, segments, targetLanguage: "Japanese" };
    await handleMessage(caption);
    const request = fetchCalls[0].init.body;
    if (typeof request !== "string") throw new Error("Expected a JSON request body");
    const body = JSON.parse(request) as { messages: { content: string }[] };
    expect(JSON.parse(body.messages[1].content)).toMatchObject({ targetLanguage: "Japanese" });
    stubOpenAIResponse([{ id: "s1", text: "Bonjour" }]);
    expect(await handleMessage({ type: "TRANSLATE_BATCH", segments })).toMatchObject({
      results: [{ text: "Bonjour" }]
    });
    expect(await handleMessage(caption)).toMatchObject({ results: [{ text: "こんにちは" }] });
    expect(fetchCalls).toHaveLength(2);
    expect([...storageStore.keys()].filter((k) => k.startsWith(CACHE_KEY_PREFIX))).toHaveLength(2);
  });

  it("dispatches through the registry and caches results in session and persistent stores", async () => {
    saveSettings({
      provider: "openai",
      apiKey: "sk-test",
      cacheMode: "persistent",
      targetLanguage: "繁體中文"
    });
    stubOpenAIResponse([{ id: "s1", text: "你好" }]);
    const { handleMessage } = await loadModule();

    const first = (await handleMessage({
      type: "TRANSLATE_BATCH",
      segments
    })) as TranslateBatchResult;
    expect(first.results).toEqual([{ id: "s1", text: "你好" }]);
    expect(fetchCalls).toHaveLength(1);

    fetchResponder = () => {
      throw new Error("should not refetch on cache hit");
    };

    const second = (await handleMessage({
      type: "TRANSLATE_BATCH",
      segments
    })) as TranslateBatchResult;
    expect(second.results).toEqual([{ id: "s1", text: "你好" }]);
    expect(fetchCalls).toHaveLength(1);

    const persistentKeys = Array.from(storageStore.keys()).filter((key) =>
      key.startsWith(CACHE_KEY_PREFIX)
    );
    expect(persistentKeys).toHaveLength(1);
  });

  it.each(["persistent", "session", "disabled"] as const)(
    "does not refill either cache after clearing and switching to %s",
    async (cacheMode) => {
      saveSettings({ apiKey: "test", cacheMode: "persistent" });
      const { handleMessage } = await loadModule();
      const delayed = createDeferred<Response>();
      fetchResponder = () => delayed.promise;
      const translate = () => handleMessage({ type: "TRANSLATE_BATCH", segments });
      const pending = translate();
      await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));
      saveSettings({ apiKey: "test", cacheMode });
      expect(await handleMessage({ type: "CLEAR_CACHE" })).toEqual({ ok: true });
      delayed.resolve(
        jsonResponse({
          choices: [
            { message: { content: JSON.stringify({ translations: [{ id: "s1", text: "old" }] }) } }
          ]
        })
      );
      await expect(pending).resolves.toMatchObject({ results: [{ text: "old" }] });
      expect([...storageStore.keys()]).toEqual([SETTINGS_KEY]);
      stubOpenAIResponse([{ id: "s1", text: "new" }]);
      await expect(translate()).resolves.toMatchObject({ results: [{ text: "new" }] });
      await translate();
      expect(fetchCalls).toHaveLength(cacheMode === "disabled" ? 3 : 2);
      expect([...storageStore.keys()].some((key) => key.startsWith(CACHE_KEY_PREFIX))).toBe(
        cacheMode === "persistent"
      );
    }
  );

  it("waits for an already started storage write before clearing", async () => {
    saveSettings({ apiKey: "test", cacheMode: "persistent" });
    const { handleMessage } = await loadModule();
    const writing = createDeferred<void>();
    const started = createDeferred<void>();
    const storage = await import("../shared/storage");
    const write = storage.setCachedTranslation;
    vi.spyOn(storage, "setCachedTranslation").mockImplementationOnce(async (key, value) => {
      started.resolve();
      await writing.promise;
      await write(key, value);
    });
    stubOpenAIResponse([{ id: "s1", text: "old" }]);
    const pending = handleMessage({ type: "TRANSLATE_BATCH", segments });
    await started.promise;
    const clearing = handleMessage({ type: "CLEAR_CACHE" });
    await Promise.resolve();
    writing.resolve();
    await Promise.all([pending, clearing]);
    expect([...storageStore.keys()]).toEqual([SETTINGS_KEY]);
  });

  it("skips persistent writes when cacheMode is session", async () => {
    saveSettings({ provider: "openai", apiKey: "sk-test", cacheMode: "session" });
    stubOpenAIResponse([{ id: "s1", text: "Translated" }]);
    const { handleMessage } = await loadModule();

    await handleMessage({ type: "TRANSLATE_BATCH", segments });

    const persistentKeys = Array.from(storageStore.keys()).filter((key) =>
      key.startsWith(CACHE_KEY_PREFIX)
    );
    expect(persistentKeys).toHaveLength(0);
  });

  it("does not write any cache when cacheMode is disabled", async () => {
    saveSettings({ provider: "openai", apiKey: "sk-test", cacheMode: "disabled" });
    stubOpenAIResponse([{ id: "s1", text: "Translated" }]);
    const { handleMessage } = await loadModule();

    await handleMessage({ type: "TRANSLATE_BATCH", segments });
    await handleMessage({ type: "TRANSLATE_BATCH", segments });

    expect(fetchCalls).toHaveLength(2);
    const persistentKeys = Array.from(storageStore.keys()).filter((key) =>
      key.startsWith(CACHE_KEY_PREFIX)
    );
    expect(persistentKeys).toHaveLength(0);
  });

  it("strips Bearer prefix from stored api keys before calling provider", async () => {
    saveSettings({ provider: "openai", apiKey: "Bearer sk-leak" });
    stubOpenAIResponse([{ id: "s1", text: "Done" }]);
    const { handleMessage } = await loadModule();

    await handleMessage({ type: "TRANSLATE_BATCH", segments });

    const headers = fetchCalls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-leak");
  });
});

describe("handleMessage LIST_MODELS", () => {
  function makeSettings(overrides: Partial<ExtensionSettings> = {}): ExtensionSettings {
    return { ...DEFAULT_SETTINGS, ...overrides };
  }

  it("rejects when api key is missing for a non-local provider", async () => {
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({
      type: "LIST_MODELS",
      settings: makeSettings({ provider: "openai", apiKey: "" })
    })) as ListModelsResult;

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Configure an API key/);
  });

  it.each<LocalTranslationProviderId>(["openai-compatible", "anthropic-compatible"])(
    "allows %s to list models without an api key",
    async (provider) => {
      fetchResponder = (url) => {
        if (provider === "anthropic-compatible") {
          expect(url).toBe("http://localhost:8000/v1/models");
          return jsonResponse({ data: [{ id: "local-model" }] });
        }
        return jsonResponse({ data: [{ id: "gpt-4o-mini" }] });
      };
      const { handleMessage } = await loadModule();

      const result = (await handleMessage({
        type: "LIST_MODELS",
        settings: makeSettings({
          provider,
          apiKey: "",
          providerEndpoint: PROVIDER_DEFAULTS[provider].providerEndpoint,
          model: PROVIDER_DEFAULTS[provider].model
        })
      })) as ListModelsResult;

      expect(result.ok).toBe(true);
      expect(result.models).toEqual([
        { id: provider === "anthropic-compatible" ? "local-model" : "gpt-4o-mini" }
      ]);
    }
  );

  it("dispatches to the registered provider", async () => {
    fetchResponder = () => jsonResponse({ data: [{ id: "gpt-4o" }, { id: "gpt-4o-mini" }] });
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({
      type: "LIST_MODELS",
      settings: makeSettings({ provider: "openai", apiKey: "sk-test" })
    })) as ListModelsResult;

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([{ id: "gpt-4o" }, { id: "gpt-4o-mini" }]);
  });

  it("reports provider errors through the response shape", async () => {
    fetchResponder = () => new Response("unauthorized", { status: 401 });
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({
      type: "LIST_MODELS",
      settings: makeSettings({ provider: "openai", apiKey: "sk-bad" })
    })) as ListModelsResult;

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/401/);
  });
});

describe("runtime listener wiring", () => {
  it("registers a listener on import and dispatches successful responses", async () => {
    saveSettings({});
    await loadModule();
    expect(onMessage.addListener).toHaveBeenCalledOnce();

    const sendResponse = vi.fn();
    const [returnValue] = onMessage.emit({ type: "GET_SETTINGS" }, {}, sendResponse);

    expect(returnValue).toBe(true);
    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    expect((sendResponse.mock.calls[0][0] as GetSettingsResult).ok).toBe(true);
  });

  it("forwards thrown errors as a failure response", async () => {
    saveSettings({ provider: "openai", apiKey: "sk-test" });
    fetchResponder = () => {
      throw new Error("network down");
    };
    await loadModule();

    const sendResponse = vi.fn();
    onMessage.emit(
      { type: "TRANSLATE_BATCH", segments: [{ id: "s1", text: "Hello world hello world" }] },
      {},
      sendResponse
    );

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalled();
    });
    const response = sendResponse.mock.calls[0][0] as UnsupportedResult;
    expect(response.ok).toBe(false);
    expect(response.error).toMatch(/network down/);
  });
});

describe("handleMessage unknown messages", () => {
  it("returns an error including the message type", async () => {
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({
      type: "BOGUS"
    } as unknown as RuntimeMessage)) as UnsupportedResult;

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/BOGUS/);
  });

  it("falls back to 'unknown' when message has no type field", async () => {
    const { handleMessage } = await loadModule();

    const result = (await handleMessage({} as unknown as RuntimeMessage)) as UnsupportedResult;

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/unknown/);
  });
});

it("serializes a button close with an in-progress settings save", async () => {
  let tail = Promise.resolve();
  const request = vi.fn((_name: string, run: () => Promise<void>) => {
    tail = tail.then(run);
    return tail;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  const { handleMessage } = await loadModule();
  const { updateSettings } = await import("../shared/storage");
  const save = createDeferred<ExtensionSettings>();
  const saving = updateSettings(() => save.promise);
  const closing = handleMessage({ type: "DISABLE_FLOATING_BUTTON" });
  save.resolve({ ...DEFAULT_SETTINGS, model: "changed", targetLanguage: "French" });
  await Promise.all([saving, closing]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(storageStore.get(SETTINGS_KEY)).toMatchObject({
    model: "changed",
    targetLanguage: "French",
    showFloatingButton: false
  });
});
