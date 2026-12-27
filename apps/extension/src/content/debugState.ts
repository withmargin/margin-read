import type { ContentSettings, PageDebugState, TranslationProviderId } from "../shared/types";
import { TRANSLATED_ATTR } from "./translationRenderer";
import type { TranslationQueue } from "./translationQueue";
const PROVIDER_DISPLAY_NAMES: Record<TranslationProviderId, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic Claude",
  google: "Google Gemini",
  "openai-compatible": "OpenAI Compatible",
  "anthropic-compatible": "Anthropic Compatible"
};

export function createDebugState(
  enabled = false,
  debugMode = false,
  providerConfig?: PageDebugState["providerConfig"]
): PageDebugState {
  const state: PageDebugState = {
    debugMode,
    enabled,
    detectedBlocks: 0,
    enqueuedBlocks: 0,
    queueSize: 0,
    runningRequests: 0,
    pendingBlocks: 0,
    translatedBlocks: 0,
    errorBlocks: 0
  };
  if (providerConfig) {
    state.providerConfig = providerConfig;
  }
  return state;
}

export function createProviderDebugConfig(
  settings: Partial<ContentSettings> | undefined,
  provider: TranslationProviderId
): PageDebugState["providerConfig"] {
  return {
    provider,
    providerName: PROVIDER_DISPLAY_NAMES[provider],
    model: settings?.model?.trim() || "unknown",
    endpoint: settings?.providerEndpoint ?? "unknown",
    structuredOutput: getStructuredOutputMode(settings, provider),
    extensionVersion: getExtensionVersion()
  };
}

function getStructuredOutputMode(
  settings: Partial<ContentSettings> | undefined,
  provider: TranslationProviderId
): string {
  if (provider === "google") return "responseJsonSchema";
  if (provider === "openai") return "json_schema";
  if (provider === "anthropic" || provider === "anthropic-compatible") return "tool input_schema";
  return settings?.openAICompatibleJsonMode ? "json_object" : "prompt only";
}

export function snapshot(
  state: PageDebugState,
  queue: TranslationQueue<HTMLElement>,
  enabled: boolean
): PageDebugState {
  const result = {
    ...state,
    enabled,
    queueSize: queue.size,
    runningRequests: enabled ? queue.running : 0
  };
  if (enabled && state.debugMode) {
    result.pendingBlocks = document.querySelectorAll(`[${TRANSLATED_ATTR}="pending"]`).length;
    result.translatedBlocks = document.querySelectorAll(`[${TRANSLATED_ATTR}="done"]`).length;
    result.errorBlocks = document.querySelectorAll(`[${TRANSLATED_ATTR}="error"]`).length;
  }
  return result;
}
export function recordProviderRequestStarted(debugState: PageDebugState, startedAt: number): void {
  debugState.lastProviderRequestStartedAt = startedAt;
}

export function recordProviderRequestFinished(debugState: PageDebugState, startedAt: number): void {
  const finishedAt = Date.now();
  debugState.lastProviderRequestFinishedAt = finishedAt;
  debugState.lastProviderDurationMs = Math.max(0, finishedAt - startedAt);
}

function getExtensionVersion(): string | undefined {
  try {
    return chrome.runtime.getManifest?.().version;
  } catch {
    return undefined;
  }
}
