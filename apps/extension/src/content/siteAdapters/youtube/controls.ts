import { sendWorker } from "../../../shared/messaging";
import { SETTINGS_KEY } from "../../../shared/defaults";
import type { ContentSettings } from "../../../shared/types";
import {
  choosePreferredCaptionTrack,
  discoverYouTubeCaptionTracks,
  fetchYouTubeCaptionCues,
  fetchYouTubeCaptionCuesFromUrl,
  type YouTubeCaptionCue
} from "./captionTracks";

import {
  createControlHost,
  createOverlayHost,
  updatePlayerControl,
  renderOverlay,
  findRightControls,
  findVideoPlayer,
  isMarginYouTubeMutation,
  type CaptionMode
} from "./playerView";
const YOUTUBE_NATIVE_CAPTION_STYLE_ID = "margin-youtube-native-caption-style";
const YOUTUBE_WATCH_PATH = "/watch";
const YOUTUBE_NAVIGATION_EVENT = "yt-navigate-finish";
const CAPTION_SEGMENT_SELECTOR = ".ytp-caption-window-container .ytp-caption-segment";
const CAPTION_REFRESH_DELAY_MS = 20;
const CAPTION_CACHE_LIMIT = 120;
const CAPTION_TRACK_BATCH_SIZE = 32;
const CAPTION_PLAYBACK_POLL_MS = 100;
const NO_YOUTUBE_CAPTIONS_MESSAGE =
  "This video does not expose YouTube captions. AI subtitles will require speech-to-text support, which is not configured yet.";

function isYouTubePage(): boolean {
  return location.hostname === "youtube.com" || location.hostname.endsWith(".youtube.com");
}

function isYouTubeWatchPage(): boolean {
  return isYouTubePage() && location.pathname === YOUTUBE_WATCH_PATH;
}

let active: ReturnType<typeof createSession> | undefined;
export function initializeYouTubeControls(): void {
  if (!isYouTubePage() || active) return;
  if (!document.body) {
    window.addEventListener("DOMContentLoaded", initializeYouTubeControls, { once: true });
    return;
  }
  active = createSession();
  active.start();
}

export function disposeYouTubeControls(): void {
  window.removeEventListener("DOMContentLoaded", initializeYouTubeControls);
  active?.dispose();
  active = undefined;
}

function createSession() {
  let observer: MutationObserver | undefined;
  let captionObserver: MutationObserver | undefined;
  let rescanTimer: number | undefined;
  let controlHost: HTMLElement | undefined;
  let captionHost: HTMLElement | undefined;
  let targetLanguage = "English";
  let languageStatus: "pending" | "ready" | "failed" = "pending";
  let languageRevision = 0;
  let disposed = false;
  let videoId = currentVideoId();
  let captionMode: CaptionMode = "idle";
  let lastCaptionText = "";
  let activeCaptionRequest = 0;
  let captionRefreshTimer: number | undefined;
  let captionPlaybackTimer: number | undefined;
  let activeTrackRequest = 0;
  let cancelPriming: (() => void) | undefined;
  let captionTrackCues: YouTubeCaptionCue[] = [];
  const translatedTrackCues = new Map<string, string>();
  const captionTranslationCache = new Map<string, string>();

  function updateControlState() {
    updatePlayerControl(controlHost, captionMode, targetLanguage);
  }
  function renderCaptionOverlay(text: string) {
    renderOverlay(captionHost, captionMode, text);
  }
  function ensureCaptionOverlay() {
    captionHost ??= createOverlayHost();
  }
  function currentVideoId() {
    return isYouTubeWatchPage() ? new URL(location.href).searchParams.get("v") : null;
  }
  function start() {
    void loadTargetLanguage();
    installObservers();
    scheduleYouTubeControlScan();
  }
  function setTargetLanguage(language: string): void {
    const wasReady = languageStatus === "ready";
    if (wasReady && language === targetLanguage) return;
    languageStatus = "ready";
    targetLanguage = language;
    updateControlState();
    if (captionMode === "idle") return;

    if (!wasReady) {
      startCaptionSources();
      return;
    }
    activeCaptionRequest += 1;
    lastCaptionText = "";
    renderCaptionOverlay("");
    // Track discovery is language independent. Reuse loaded cues and the playback timer.
    if (captionTrackCues.length > 0) {
      activeTrackRequest += 1;
      translatedTrackCues.clear();
      void translateCaptionTrack(captionTrackCues, activeTrackRequest);
    } else {
      refreshCaptionTranslation();
    }
  }

  async function loadTargetLanguage(): Promise<void> {
    languageStatus = "pending";
    const revision = languageRevision;
    try {
      const response = await sendWorker({ type: "GET_SETTINGS" });
      if (revision !== languageRevision) return;
      if (response.ok && response.settings?.targetLanguage) {
        setTargetLanguage(response.settings.targetLanguage);
        return;
      }
    } catch {
      // Retry on the next activation rather than guessing the worker's language.
    }
    if (revision !== languageRevision) return;
    languageStatus = "failed";
    stopCaptionTranslation();
    updateControlState();
  }

  function installObservers(): void {
    observer?.disconnect();
    observer = new MutationObserver((mutations) => {
      if (mutations.every(isMarginYouTubeMutation)) {
        return;
      }
      scheduleYouTubeControlScan();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    window.addEventListener(YOUTUBE_NAVIGATION_EVENT, scheduleYouTubeControlScan);
    window.addEventListener("popstate", scheduleYouTubeControlScan);
    chrome.storage.onChanged.addListener(onSettingsChange);
  }

  function onSettingsChange(
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ) {
    if (areaName !== "local") {
      return;
    }
    const nextSettings = changes[SETTINGS_KEY]?.newValue as Partial<ContentSettings> | undefined;
    if (nextSettings?.targetLanguage) {
      languageRevision += 1;
      setTargetLanguage(nextSettings.targetLanguage);
    }
  }

  function dispose() {
    disposed = true;
    languageRevision++;
    observer?.disconnect();
    if (rescanTimer !== undefined) window.clearTimeout(rescanTimer);
    window.removeEventListener(YOUTUBE_NAVIGATION_EVENT, scheduleYouTubeControlScan);
    window.removeEventListener("popstate", scheduleYouTubeControlScan);
    chrome.storage.onChanged.removeListener(onSettingsChange);
    stopCaptionTranslation();
    removeYouTubeControl();
    captionTranslationCache.clear();
  }

  function scheduleYouTubeControlScan(): void {
    if (disposed) return;
    const next = currentVideoId();
    if (next !== videoId) {
      videoId = next;
      stopCaptionTranslation();
      captionTranslationCache.clear();
      updateControlState();
    }
    if (rescanTimer !== undefined) {
      window.clearTimeout(rescanTimer);
    }
    rescanTimer = window.setTimeout(() => {
      rescanTimer = undefined;
      ensureYouTubeControl();
    }, 250);
  }

  function ensureYouTubeControl(): void {
    if (!isYouTubeWatchPage()) {
      removeYouTubeControl();
      stopCaptionTranslation();
      return;
    }

    const rightControls = findRightControls();
    if (!rightControls) {
      return;
    }

    if (!controlHost) {
      controlHost = createControlHost(startCaptionTranslation);
    }

    if (!rightControls.contains(controlHost)) {
      const insertionPoint = rightControls.querySelector(".ytp-right-controls-left");
      rightControls.insertBefore(controlHost, insertionPoint ?? rightControls.firstChild);
    }

    updateControlState();
  }

  function removeYouTubeControl(): void {
    controlHost?.remove();
    controlHost = undefined;
  }

  function startCaptionTranslation(nextMode: "bilingual" | "translated"): void {
    if (disposed) return;
    captionMode = captionMode === nextMode ? "idle" : nextMode;
    if (captionMode === "idle") {
      stopCaptionTranslation();
      updateControlState();
      return;
    }

    updateControlState();
    if (languageStatus === "failed") void loadTargetLanguage();
    if (languageStatus === "ready") startCaptionSources();
  }

  function startCaptionSources(): void {
    ensureCaptionOverlay();
    void startCaptionTrackPipeline();
    observeCaptions();
    refreshCaptionTranslation();
  }

  function stopCaptionTranslation(): void {
    captionMode = "idle";
    cancelPriming?.();
    activeCaptionRequest += 1;
    lastCaptionText = "";
    if (captionRefreshTimer !== undefined) {
      window.clearTimeout(captionRefreshTimer);
      captionRefreshTimer = undefined;
    }
    if (captionPlaybackTimer !== undefined) {
      window.clearInterval(captionPlaybackTimer);
      captionPlaybackTimer = undefined;
    }
    activeTrackRequest += 1;
    captionTrackCues = [];
    translatedTrackCues.clear();
    captionObserver?.disconnect();
    captionObserver = undefined;
    removeNativeCaptionHiding();
    captionHost?.remove();
    captionHost = undefined;
  }

  async function fetchCaptionCuesWithYouTubeFallback(
    track: Parameters<typeof fetchYouTubeCaptionCues>[0]
  ): Promise<YouTubeCaptionCue[]> {
    const requestId = activeTrackRequest;
    const directCues = await fetchYouTubeCaptionCues(track);
    if (directCues.length > 0) {
      return directCues;
    }

    if (requestId !== activeTrackRequest) return [];
    const primedTimedTextUrl = await primeYouTubeTimedTextUrl();
    if (requestId !== activeTrackRequest || !primedTimedTextUrl) {
      return [];
    }
    return fetchYouTubeCaptionCuesFromUrl(primedTimedTextUrl);
  }

  async function primeYouTubeTimedTextUrl(): Promise<string | undefined> {
    const existingUrl = getLatestLoadedTimedTextUrl();
    if (existingUrl) {
      return existingUrl;
    }

    const subtitlesButton = document.querySelector<HTMLButtonElement>(".ytp-subtitles-button");
    if (
      !subtitlesButton ||
      subtitlesButton.hasAttribute("disabled") ||
      subtitlesButton.getAttribute("aria-disabled") === "true"
    ) {
      return undefined;
    }

    const wasPressed = subtitlesButton.getAttribute("aria-pressed") === "true";
    hideNativeCaptions();
    if (!wasPressed) {
      subtitlesButton.click();
    }

    try {
      return await waitForTimedTextUrl();
    } finally {
      if (!wasPressed && subtitlesButton.isConnected) subtitlesButton.click();
    }
  }

  function getLatestLoadedTimedTextUrl(): string | undefined {
    return performance
      .getEntriesByType("resource")
      .filter(
        (entry) =>
          entry.name.includes("/api/timedtext") &&
          new URL(entry.name, location.href).searchParams.get("v") === videoId &&
          "decodedBodySize" in entry &&
          Number(entry.decodedBodySize) > 0
      )
      .at(-1)?.name;
  }

  async function waitForTimedTextUrl(): Promise<string | undefined> {
    const requestId = activeTrackRequest;
    for (let attempt = 0; requestId === activeTrackRequest && attempt < 20; attempt += 1) {
      const url = getLatestLoadedTimedTextUrl();
      if (url) {
        return url;
      }
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 100);
        cancelPriming = () => {
          window.clearTimeout(timer);
          resolve();
        };
      });
      cancelPriming = undefined;
    }
    return undefined;
  }

  function hideNativeCaptions(): void {
    if (document.getElementById(YOUTUBE_NATIVE_CAPTION_STYLE_ID)) {
      return;
    }
    const style = document.createElement("style");
    style.id = YOUTUBE_NATIVE_CAPTION_STYLE_ID;
    style.textContent = `
    .ytp-caption-window-container {
      opacity: 0 !important;
      pointer-events: none !important;
    }
  `;
    document.documentElement.append(style);
  }

  function removeNativeCaptionHiding(): void {
    document.getElementById(YOUTUBE_NATIVE_CAPTION_STYLE_ID)?.remove();
  }

  async function startCaptionTrackPipeline(): Promise<void> {
    cancelPriming?.();
    const requestId = activeTrackRequest + 1;
    activeTrackRequest = requestId;

    try {
      const track = choosePreferredCaptionTrack(await discoverYouTubeCaptionTracks(document));
      if (requestId !== activeTrackRequest) return;
      if (!track) {
        renderNoCaptionSourceNotice();
        return;
      }
      const cues = await fetchCaptionCuesWithYouTubeFallback(track);
      if (captionMode === "idle" || requestId !== activeTrackRequest) {
        return;
      }
      if (cues.length === 0) {
        renderNoCaptionSourceNotice();
        return;
      }
      activeCaptionRequest += 1;
      captionTrackCues = cues;
      startCaptionPlayback();
      void translateCaptionTrack(cues, requestId);
    } catch {
      if (requestId === activeTrackRequest) {
        captionTrackCues = [];
        translatedTrackCues.clear();
        renderNoCaptionSourceNotice();
      }
    }
  }

  function renderNoCaptionSourceNotice(): void {
    if (captionMode === "idle" || readVisibleCaptionText()) {
      return;
    }
    renderCaptionOverlay(NO_YOUTUBE_CAPTIONS_MESSAGE);
  }

  async function translateCaptionTrack(
    cues: YouTubeCaptionCue[],
    requestId: number
  ): Promise<void> {
    const orderedCues = orderCuesFromCurrentTime(cues);
    for (let index = 0; index < orderedCues.length; index += CAPTION_TRACK_BATCH_SIZE) {
      if (isCaptionTranslationIdle() || requestId !== activeTrackRequest) {
        return;
      }

      const batch = orderedCues
        .slice(index, index + CAPTION_TRACK_BATCH_SIZE)
        .filter((cue) => !translatedTrackCues.has(cue.id));
      if (batch.length === 0) {
        continue;
      }

      try {
        const response = await sendWorker({
          type: "TRANSLATE_BATCH",
          targetLanguage,
          segments: batch.map((cue) => ({ id: cue.id, text: cue.text }))
        });
        if (isCaptionTranslationIdle() || requestId !== activeTrackRequest || !response.ok) {
          return;
        }
        for (const result of response.results) {
          translatedTrackCues.set(result.id, result.text);
        }
        renderTrackCaptionAtCurrentTime();
      } catch {
        return;
      }
    }
  }

  function orderCuesFromCurrentTime(cues: YouTubeCaptionCue[]): YouTubeCaptionCue[] {
    const currentTimeMs = getCurrentVideoTimeMs();
    const firstUpcomingIndex = cues.findIndex(
      (cue) => cue.startMs + cue.durationMs >= currentTimeMs
    );
    if (firstUpcomingIndex <= 0) {
      return cues;
    }
    return [...cues.slice(firstUpcomingIndex), ...cues.slice(0, firstUpcomingIndex)];
  }

  function startCaptionPlayback(): void {
    if (captionPlaybackTimer !== undefined) {
      window.clearInterval(captionPlaybackTimer);
    }
    renderTrackCaptionAtCurrentTime();
    captionPlaybackTimer = window.setInterval(
      renderTrackCaptionAtCurrentTime,
      CAPTION_PLAYBACK_POLL_MS
    );
  }

  function observeCaptions(): void {
    captionObserver?.disconnect();
    const observerTarget = findVideoPlayer();
    if (!observerTarget) {
      return;
    }

    captionObserver = new MutationObserver(() => {
      scheduleCaptionRefresh();
    });
    captionObserver.observe(observerTarget, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  function scheduleCaptionRefresh(): void {
    if (disposed) return;
    if (captionRefreshTimer !== undefined) {
      window.clearTimeout(captionRefreshTimer);
    }
    captionRefreshTimer = window.setTimeout(() => {
      captionRefreshTimer = undefined;
      refreshCaptionTranslation();
    }, CAPTION_REFRESH_DELAY_MS);
  }

  function refreshCaptionTranslation(): void {
    if (captionMode === "idle") {
      return;
    }
    if (captionTrackCues.length > 0) {
      return;
    }

    ensureCaptionOverlay();
    const captionText = readVisibleCaptionText();
    if (!captionText) {
      activeCaptionRequest += 1;
      renderCaptionOverlay("");
      lastCaptionText = "";
      return;
    }
    if (captionText === lastCaptionText) {
      return;
    }

    lastCaptionText = captionText;
    const cachedTranslation = captionTranslationCache.get(getCaptionCacheKey(captionText));
    if (cachedTranslation) {
      renderCaptionOverlay(cachedTranslation);
      return;
    }
    void translateCaption(captionText);
  }

  function renderTrackCaptionAtCurrentTime(): void {
    if (captionMode === "idle" || captionTrackCues.length === 0) {
      return;
    }

    const cue = findActiveCue(captionTrackCues, getCurrentVideoTimeMs());
    if (!cue) {
      renderCaptionOverlay("");
      return;
    }

    const translatedText = translatedTrackCues.get(cue.id);
    renderCaptionOverlay(translatedText ?? "");
  }

  function findActiveCue(
    cues: YouTubeCaptionCue[],
    currentTimeMs: number
  ): YouTubeCaptionCue | undefined {
    return cues.find(
      (cue) => currentTimeMs >= cue.startMs && currentTimeMs < cue.startMs + cue.durationMs
    );
  }

  function getCurrentVideoTimeMs(): number {
    const video = document.querySelector("video");
    return video instanceof HTMLVideoElement ? Math.round(video.currentTime * 1000) : 0;
  }

  function isCaptionTranslationIdle(): boolean {
    return captionMode === "idle";
  }

  async function translateCaption(text: string): Promise<void> {
    const requestId = activeCaptionRequest + 1;
    activeCaptionRequest = requestId;
    renderCaptionOverlay("");

    try {
      const response = await sendWorker({
        type: "TRANSLATE_BATCH",
        targetLanguage,
        segments: [{ id: "youtube-caption", text }]
      });

      if (captionMode === "idle" || requestId !== activeCaptionRequest) {
        return;
      }

      if (!response.ok) {
        renderCaptionOverlay(response.error);
        return;
      }
      const translatedText = response.results.find(
        (result) => result.id === "youtube-caption"
      )?.text;
      if (translatedText) {
        setCachedCaptionTranslation(text, translatedText);
        renderCaptionOverlay(translatedText);
        return;
      }
      renderCaptionOverlay("Caption translation failed.");
    } catch (error) {
      if (captionMode !== "idle" && requestId === activeCaptionRequest) {
        renderCaptionOverlay(
          error instanceof Error ? error.message : "Caption translation failed."
        );
      }
    }
  }

  function setCachedCaptionTranslation(text: string, translatedText: string): void {
    const key = getCaptionCacheKey(text);
    captionTranslationCache.delete(key);
    captionTranslationCache.set(key, translatedText);
    if (captionTranslationCache.size > CAPTION_CACHE_LIMIT) {
      const oldestKey = captionTranslationCache.keys().next().value;
      if (oldestKey) {
        captionTranslationCache.delete(oldestKey);
      }
    }
  }

  function getCaptionCacheKey(text: string): string {
    return `${targetLanguage}\n${text}`;
  }

  function readVisibleCaptionText(): string {
    return Array.from(
      document.querySelectorAll(CAPTION_SEGMENT_SELECTOR),
      (segment) => segment.textContent?.trim() ?? ""
    )
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  return { start, dispose };
}
