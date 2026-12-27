import { sendWorker } from "../shared/messaging";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../shared/defaults";
import { applyI18n, msg } from "../shared/i18n";
import { getSettings, getStoredSettings, saveSettings } from "../shared/storage";
import { initializeDisplayPreview } from "./displayPreview";
import { initializeLanguageSelect } from "./languageSelect";
import { getPreferredLanguageOption } from "./languages";
import { initializeProviderSettings } from "./providerSettings";
import { saveSettingsWithCachePrivacy } from "./cachePrivacy";
import { fillForm, readForm } from "./settingsForm";

const form = document.querySelector<HTMLFormElement>("#settings-form");
const statusEl = document.querySelector<HTMLParagraphElement>("#status");
const clearCacheButton = document.querySelector<HTMLButtonElement>("#clear-cache");

void initialize();

async function initialize(): Promise<void> {
  applyI18n();
  document.title = msg("title");

  const [settings, storedSettings] = await Promise.all([getSettings(), getStoredSettings()]);
  const browserTargetLanguage = getPreferredLanguageOption(navigator.languages).promptName;
  const initialSettings = {
    ...settings,
    targetLanguage:
      storedSettings?.targetLanguage || settings.targetLanguage !== DEFAULT_SETTINGS.targetLanguage
        ? settings.targetLanguage
        : browserTargetLanguage
  };

  fillForm(initialSettings);
  initializeTargetLanguage(initialSettings.targetLanguage);
  initializeSourceLanguage(initialSettings.sourceLanguage);
  initializeProviderSettings({ readForm, setStatus });
  initializeDisplayPreview();

  let currentCacheMode = initialSettings.cacheMode;
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const nextSettings = readForm();
    void saveSettingsWithCachePrivacy(currentCacheMode, nextSettings, {
      saveSettings,
      clearPersistentCache: clearCache
    })
      .then(({ cacheMode, clearFailed }) => {
        currentCacheMode = cacheMode;
        const saved = msg("statusSettingsSaved");
        setStatus(clearFailed ? [saved, msg("statusCacheClearFailed")].join(" ") : saved);
      })
      .catch(() => setStatus(msg("statusSettingsSaveFailed")));
  });

  clearCacheButton?.addEventListener("click", () => {
    void clearCache().then((cleared) => {
      setStatus(msg(cleared ? "statusCacheCleared" : "statusCacheClearFailed"));
    });
  });

  // Keep the floating-button checkbox in sync when the setting changes elsewhere — e.g. the
  // page's close (×) button turning the feature off.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") {
      return;
    }
    const next = changes[SETTINGS_KEY]?.newValue as { showFloatingButton?: unknown } | undefined;
    if (next && typeof next.showFloatingButton === "boolean") {
      const checkbox = form?.querySelector<HTMLInputElement>('[name="showFloatingButton"]');
      if (checkbox) {
        checkbox.checked = next.showFloatingButton;
      }
    }
  });
}

function initializeTargetLanguage(initialValue: string): void {
  const input = document.querySelector<HTMLInputElement>("#target-language-combobox");
  const hiddenInput = document.querySelector<HTMLInputElement>('[name="targetLanguage"]');
  const listbox = document.querySelector<HTMLElement>("#target-language-listbox");
  if (!input || !hiddenInput || !listbox) {
    return;
  }

  initializeLanguageSelect(
    { input, hiddenInput, listbox, optionIdPrefix: "target-language" },
    initialValue
  );
}

function initializeSourceLanguage(initialValue: string): void {
  const modeInput = document.querySelector<HTMLSelectElement>("#source-language-mode");
  const specificControl = document.querySelector<HTMLElement>("#source-language-specific");
  const input = document.querySelector<HTMLInputElement>("#source-language-combobox");
  const hiddenInput = document.querySelector<HTMLInputElement>('[name="sourceLanguage"]');
  const listbox = document.querySelector<HTMLElement>("#source-language-listbox");
  if (!modeInput || !specificControl || !input || !hiddenInput || !listbox) {
    return;
  }

  const isAuto = initialValue.trim().toLowerCase() === "auto";
  const controller = initializeLanguageSelect(
    { input, hiddenInput, listbox, optionIdPrefix: "source-language" },
    isAuto ? "English" : initialValue
  );

  const syncSourceMode = (): void => {
    const isSpecific = modeInput.value === "specific";
    specificControl.hidden = !isSpecific;
    if (!isSpecific) {
      hiddenInput.value = "auto";
    } else if (hiddenInput.value.trim().toLowerCase() === "auto") {
      controller.setValue("English");
    }
  };

  modeInput.value = isAuto ? "auto" : "specific";
  syncSourceMode();
  modeInput.addEventListener("change", syncSourceMode);
}

function setStatus(message: string): void {
  if (statusEl) {
    statusEl.textContent = message;
  }
}

async function clearCache(): Promise<boolean> {
  try {
    const response = await sendWorker({
      type: "CLEAR_CACHE"
    });
    return response?.ok === true;
  } catch {
    return false;
  }
}
