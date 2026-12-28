import { toContentSettings } from "./contentSettings";
import {
  clearPersistentCache,
  getCachedTranslation,
  getSettings,
  updateSettings,
  setCachedTranslation
} from "../shared/storage";
import type {
  ExtensionSettings,
  RuntimeMessage,
  WorkerMessage,
  Reply,
  TextSegment,
  TranslateBatchResponse,
  TranslationResult
} from "../shared/types";
import { hashText } from "../shared/hash";
import { isLocalTranslationProvider } from "../shared/localProviders";
import { getProvider } from "./providers";
import { installUpgradeLifecycle } from "./upgradeLifecycle";

const sessionCache = new Map<string, string>();

let cacheGeneration = 0;
let pendingMutation = Promise.resolve();

// Serialize storage mutations so a clear also removes writes already in progress.
// A failed operation rejects its caller without blocking subsequent operations.
function mutateCache(operation: () => Promise<void>): Promise<void> {
  const result = pendingMutation.then(operation);
  pendingMutation = result.catch(() => undefined);
  return result;
}

installUpgradeLifecycle();

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch((error: unknown) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : "Unexpected extension error."
      });
    });
  return true;
});

export async function handleMessage(
  message: RuntimeMessage
): Promise<Reply<WorkerMessage["type"]>> {
  if (message.type === "GET_SETTINGS") {
    return { ok: true, settings: toContentSettings(await getSettings()) };
  }

  if (message.type === "DISABLE_FLOATING_BUTTON") {
    await updateSettings(async () => ({ ...(await getSettings()), showFloatingButton: false }));
    return { ok: true };
  }

  if (message.type === "CLEAR_CACHE") {
    cacheGeneration += 1;
    sessionCache.clear();
    await mutateCache(clearPersistentCache);
    return { ok: true };
  }

  if (message.type === "TRANSLATE_BATCH") {
    return translateBatch(message.segments, message.targetLanguage);
  }

  if (message.type === "LIST_MODELS") {
    return listProviderModels({
      ...message.settings,
      apiKey: normalizeApiKey(message.settings.apiKey)
    });
  }

  return { ok: false, error: `Unsupported runtime message: ${getRuntimeMessageType(message)}.` };
}

async function translateBatch(
  segments: TextSegment[],
  targetLanguage?: string
): Promise<TranslateBatchResponse> {
  const generation = cacheGeneration;
  const stored = await getSettings();
  const settings = targetLanguage ? { ...stored, targetLanguage } : stored;
  const apiKey = normalizeApiKey(settings.apiKey);

  if (!apiKey && !isLocalTranslationProvider(settings.provider)) {
    return { ok: false, error: "Configure an API key in Margin options before translating." };
  }

  if (settings.cacheMode === "persistent") await pendingMutation;
  const results: TranslationResult[] = [];
  const misses: TextSegment[] = [];
  const missKeys = new Map<string, string>();

  for (const segment of segments) {
    const cacheKey = await hashText(
      JSON.stringify({
        endpoint: settings.providerEndpoint,
        model: settings.model,
        provider: settings.provider,
        sourceLanguage: settings.sourceLanguage,
        targetLanguage: settings.targetLanguage,
        text: segment.text
      })
    );

    const cached =
      settings.cacheMode === "disabled"
        ? undefined
        : (sessionCache.get(cacheKey) ??
          (settings.cacheMode === "persistent" ? await getCachedTranslation(cacheKey) : undefined));

    if (cached) {
      results.push({ id: segment.id, text: cached });
    } else {
      misses.push(segment);
      missKeys.set(segment.id, cacheKey);
    }
  }

  if (misses.length > 0) {
    const translated = await requestProviderTranslation(misses, { ...settings, apiKey });
    for (const result of translated) {
      results.push(result);
      const cacheKey = missKeys.get(result.id);
      if (cacheKey && settings.cacheMode !== "disabled" && generation === cacheGeneration) {
        sessionCache.set(cacheKey, result.text);
        if (settings.cacheMode === "persistent") {
          await mutateCache(() => setCachedTranslation(cacheKey, result.text));
        }
      }
    }
  }

  return { ok: true, results };
}

function normalizeApiKey(apiKey: string): string {
  return apiKey
    .trim()
    .replace(/^Bearer\s+/i, "")
    .trim();
}

function getRuntimeMessageType(message: unknown): string {
  if (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    typeof message.type === "string"
  ) {
    return message.type;
  }

  return "unknown";
}

async function listProviderModels(settings: ExtensionSettings): Promise<Reply<"LIST_MODELS">> {
  if (!settings.apiKey && !isLocalTranslationProvider(settings.provider)) {
    return { ok: false, error: "Configure an API key before fetching models." };
  }

  try {
    const provider = getProvider(settings.provider);
    return { ok: true, models: await provider.listModels(settings) };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Unsupported translation provider."
    };
  }
}

async function requestProviderTranslation(
  segments: TextSegment[],
  settings: ExtensionSettings
): Promise<TranslationResult[]> {
  return getProvider(settings.provider).translate(segments, settings);
}
