import type { ContentSettings, ExtensionSettings } from "../shared/types";

export function toContentSettings(settings: ExtensionSettings): ContentSettings {
  const { enabled, translateArticles, quotedPosts, skipNativeTranslated } = settings.siteAdapters.x;
  return {
    provider: settings.provider,
    displayStyle: settings.displayStyle,
    targetLanguage: settings.targetLanguage,
    debugMode: settings.debugMode,
    showTranslationLabel: settings.showTranslationLabel,
    showFloatingButton: settings.showFloatingButton,
    siteAdapters: { x: { enabled, translateArticles, quotedPosts, skipNativeTranslated } },
    ...(settings.debugMode
      ? {
          model: settings.model,
          providerEndpoint: sanitizeEndpoint(settings.providerEndpoint),
          openAICompatibleJsonMode: settings.openAICompatibleJsonMode
        }
      : {})
  };
}

function sanitizeEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "unknown";
    return url.origin + url.pathname.replace(/\/$/, "");
  } catch {
    return "unknown";
  }
}
