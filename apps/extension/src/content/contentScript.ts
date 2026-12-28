import { sendWorker } from "../shared/messaging";
import "./content.css";
import { SETTINGS_KEY } from "../shared/defaults";
import type { ContentSettings, PageMessage, Reply } from "../shared/types";
import { installFloatingButton, type FloatingButtonHandle } from "./floatingButton";
import { createOrchestrator } from "./orchestrator";
import { initializeYouTubeControls } from "./siteAdapters/youtube";

const FLOATING_POSITION_KEY = "margin.floatingButton.positionRatio";

let floatingButton: FloatingButtonHandle | undefined;

const orchestrator = createOrchestrator({
  onEnabledChange: (enabled) => {
    floatingButton?.setEnabledState(enabled);
  }
});

chrome.runtime.onMessage.addListener(
  (message: PageMessage, _sender, sendResponse: (reply: Reply<PageMessage["type"]>) => void) => {
    if (message.type === "TOGGLE_TRANSLATION") {
      const next =
        typeof message.enabled === "boolean" ? message.enabled : !orchestrator.isEnabled();
      void orchestrator.setEnabled(next).then(
        () => {
          sendResponse({
            ok: true,
            enabled: orchestrator.isEnabled(),
            debug: orchestrator.getDebugState()
          });
        },
        () => sendResponse({ ok: false, error: "Could not toggle translation." })
      );
      return true;
    }

    if (message.type === "GET_PAGE_STATE") {
      sendResponse({
        ok: true,
        enabled: orchestrator.isEnabled(),
        debug: orchestrator.getDebugState()
      });
      return;
    }
  }
);

void initializeFloatingButton();
initializeYouTubeControls();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }

  const nextSettings = changes[SETTINGS_KEY]?.newValue as Partial<ContentSettings> | undefined;
  if (nextSettings) {
    floatingButton?.syncFromSettings({
      showFloatingButton: nextSettings.showFloatingButton,
      targetLanguage: nextSettings.targetLanguage
    });
  }
});

async function initializeFloatingButton(): Promise<void> {
  if (!document.body) {
    window.addEventListener("DOMContentLoaded", () => void initializeFloatingButton(), {
      once: true
    });
    return;
  }

  floatingButton = installFloatingButton({
    document,
    initialEnabled: orchestrator.isEnabled(),
    initialPositionRatio: await readFloatingPositionRatio(),
    onToggle: () => orchestrator.setEnabled(!orchestrator.isEnabled()),
    onPositionChange: (ratio) => {
      void chrome.storage.local.set({ [FLOATING_POSITION_KEY]: ratio });
    },
    onClose: () => void disableFloatingButton()
  });

  try {
    const response = await sendWorker({ type: "GET_SETTINGS" });
    if (!response.ok) throw new Error(response.error);
    if (response.settings) {
      floatingButton.syncFromSettings(response.settings);
    }
  } catch {
    floatingButton.dispose();
    floatingButton = undefined;
  }
}

// Close (×) turns the feature off globally and persists it, so the options page reflects it.
async function disableFloatingButton(): Promise<void> {
  try {
    await sendWorker({ type: "DISABLE_FLOATING_BUTTON" });
  } catch {
    // Storage unavailable (e.g. during teardown); the host is already removed.
  }
}

async function readFloatingPositionRatio(): Promise<number | null> {
  try {
    const stored = await chrome.storage.local.get(FLOATING_POSITION_KEY);
    const value: unknown = stored[FLOATING_POSITION_KEY];
    return typeof value === "number" ? value : null;
  } catch {
    return null;
  }
}
