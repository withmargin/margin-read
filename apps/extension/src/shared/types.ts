export type ModernDisplayStyle = "balanced" | "quiet" | "focus" | "card";
export type LegacyDisplayStyle = "integrated" | "highlighted";
export type DisplayStyle = ModernDisplayStyle | LegacyDisplayStyle;

export type CacheMode = "session" | "persistent" | "disabled";

export type TranslationProviderId =
  | "openai"
  | "anthropic"
  | "google"
  | "openai-compatible"
  | "anthropic-compatible";

export const SETTINGS_VERSION = 1;

export interface XSiteAdapterSettings {
  enabled: boolean;
  translateArticles: boolean;
  quotedPosts: boolean;
  skipNativeTranslated: boolean;
}

export interface SiteAdapterSettings {
  x: XSiteAdapterSettings;
}

export interface ExtensionSettings {
  version: typeof SETTINGS_VERSION;
  provider: TranslationProviderId;
  providerEndpoint: string;
  apiKey: string;
  model: string;
  sourceLanguage: string;
  targetLanguage: string;
  displayStyle: DisplayStyle;
  showTranslationLabel: boolean;
  cacheMode: CacheMode;
  debugMode: boolean;
  siteAdapters: SiteAdapterSettings;
  openAICompatibleJsonMode: boolean;
  showFloatingButton: boolean;
}

export type ContentSettings = Pick<
  ExtensionSettings,
  | "provider"
  | "displayStyle"
  | "targetLanguage"
  | "debugMode"
  | "showTranslationLabel"
  | "showFloatingButton"
  | "siteAdapters"
> &
  Partial<Pick<ExtensionSettings, "model" | "providerEndpoint" | "openAICompatibleJsonMode">>;

export interface TextSegment {
  id: string;
  text: string;
  contextBefore?: string;
  contextAfter?: string;
}

export interface TranslationResult {
  id: string;
  text: string;
}

export interface ProviderModel {
  id: string;
  displayName?: string;
}

export interface TranslateBatchRequest {
  type: "TRANSLATE_BATCH";
  // Captions pin the language used by their local cache, even during settings changes.
  targetLanguage?: string;
  segments: TextSegment[];
}

export interface PageDebugState {
  debugMode: boolean;
  enabled: boolean;
  providerConfig?: {
    provider: TranslationProviderId;
    providerName: string;
    model: string;
    endpoint: string;
    structuredOutput: string;
    extensionVersion?: string;
  };
  lastScanAt?: number;
  detectedBlocks: number;
  enqueuedBlocks: number;
  queueSize: number;
  runningRequests: number;
  lastProviderRequestStartedAt?: number;
  lastProviderRequestFinishedAt?: number;
  lastProviderDurationMs?: number;
  pendingBlocks: number;
  translatedBlocks: number;
  errorBlocks: number;
  lastError?: string;
  sampleText?: string;
}

export type WorkerMessage =
  | TranslateBatchRequest
  | { type: "GET_SETTINGS" }
  | { type: "LIST_MODELS"; settings: ExtensionSettings }
  | { type: "DISABLE_FLOATING_BUTTON" }
  | { type: "CLEAR_CACHE" };

export type PageMessage =
  | { type: "TOGGLE_TRANSLATION"; enabled?: boolean }
  | { type: "GET_PAGE_STATE" };
export type RuntimeMessage = WorkerMessage | PageMessage;

type PageState = { enabled: boolean; debug?: PageDebugState };
interface MessageData {
  GET_SETTINGS: { settings?: Partial<ContentSettings> };
  DISABLE_FLOATING_BUTTON: Record<never, never>;
  CLEAR_CACHE: Record<never, never>;
  TRANSLATE_BATCH: { results: TranslationResult[] };
  LIST_MODELS: { models: ProviderModel[] };
  GET_PAGE_STATE: PageState;
  TOGGLE_TRANSLATION: PageState;
}
export type Reply<K extends RuntimeMessage["type"]> =
  | ({ ok: true } & MessageData[K])
  | { ok: false; error: string };
export type TranslateBatchResponse = Reply<"TRANSLATE_BATCH">;
