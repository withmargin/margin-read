import { SETTINGS_VERSION, type ExtensionSettings, type TranslationProviderId } from "./types";

interface ProviderMetadata extends Pick<ExtensionSettings, "providerEndpoint" | "model"> {
  displayName: string;
  local: boolean;
  output: "json_schema" | "tool input_schema" | "responseJsonSchema" | "configurable";
}
export const PROVIDER_DEFAULTS = {
  openai: {
    displayName: "OpenAI",
    local: false,
    output: "json_schema",
    providerEndpoint: "https://api.openai.com/v1/chat/completions",
    model: "gpt-4.1-mini"
  },
  anthropic: {
    displayName: "Anthropic Claude",
    local: false,
    output: "tool input_schema",
    providerEndpoint: "https://api.anthropic.com/v1/messages",
    model: "claude-3-5-haiku-latest"
  },
  google: {
    displayName: "Google Gemini",
    local: false,
    output: "responseJsonSchema",
    providerEndpoint: "https://generativelanguage.googleapis.com/v1beta/models",
    model: "gemini-1.5-flash"
  },
  "openai-compatible": {
    displayName: "OpenAI Compatible",
    local: true,
    output: "configurable",
    providerEndpoint: "http://localhost:1234/v1/chat/completions",
    model: "local-model"
  },
  "anthropic-compatible": {
    displayName: "Anthropic Compatible",
    local: true,
    output: "tool input_schema",
    providerEndpoint: "http://localhost:8000/v1/messages",
    model: "local-model"
  }
} as const satisfies Record<TranslationProviderId, ProviderMetadata>;

export function structuredOutput(provider: TranslationProviderId, jsonMode = false): string {
  const { output } = PROVIDER_DEFAULTS[provider];
  return output === "configurable" ? (jsonMode ? "json_object" : "prompt only") : output;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  version: SETTINGS_VERSION,
  provider: "openai",
  providerEndpoint: PROVIDER_DEFAULTS.openai.providerEndpoint,
  apiKey: "",
  model: PROVIDER_DEFAULTS.openai.model,
  sourceLanguage: "auto",
  targetLanguage: "English",
  displayStyle: "balanced",
  showTranslationLabel: false,
  cacheMode: "session",
  debugMode: false,
  siteAdapters: {
    x: {
      enabled: true,
      translateArticles: true,
      quotedPosts: false,
      skipNativeTranslated: true
    }
  },
  openAICompatibleJsonMode: true,
  showFloatingButton: true
};

export const SETTINGS_KEY = "margin.settings";
export const CACHE_KEY_PREFIX = "margin.cache.";
