import { PROVIDER_DEFAULTS } from "./defaults";
import type { TranslationProviderId } from "./types";

export type LocalTranslationProviderId = {
  [Id in TranslationProviderId]: (typeof PROVIDER_DEFAULTS)[Id]["local"] extends true ? Id : never;
}[TranslationProviderId];

export function isLocalTranslationProvider(
  provider: TranslationProviderId
): provider is LocalTranslationProviderId {
  return PROVIDER_DEFAULTS[provider]?.local === true;
}
