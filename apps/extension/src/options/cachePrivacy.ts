import type { CacheMode, ExtensionSettings } from "../shared/types";

interface CachePrivacySaveDependencies {
  saveSettings(settings: ExtensionSettings): Promise<void>;
  clearPersistentCache(): Promise<boolean>;
}

export function shouldClearPersistentCache(
  previousCacheMode: CacheMode,
  nextCacheMode: CacheMode
): boolean {
  return previousCacheMode === "persistent" && nextCacheMode !== "persistent";
}

export async function saveSettingsWithCachePrivacy(
  previousCacheMode: CacheMode,
  settings: ExtensionSettings,
  dependencies: CachePrivacySaveDependencies
): Promise<{ cacheMode: CacheMode; clearFailed: boolean }> {
  await dependencies.saveSettings(settings);
  const clearFailed =
    shouldClearPersistentCache(previousCacheMode, settings.cacheMode) &&
    !(await dependencies.clearPersistentCache());
  return { cacheMode: settings.cacheMode, clearFailed };
}
