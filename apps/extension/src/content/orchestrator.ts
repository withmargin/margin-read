import { sendWorker } from "../shared/messaging";
import { isLocalTranslationProvider } from "../shared/localProviders";
import { normalizeText } from "../shared/text";
import type {
  ContentSettings,
  PageDebugState,
  TranslationProviderId,
  TranslateBatchResponse
} from "../shared/types";
import { hasBlockingInteractiveContent, type BlockCandidate } from "./blockCandidates";
import { type TranslationDisplayStyle } from "./displayStyle";
import { createIncludedBlockCandidates } from "./extraction/shared";
import {
  beginVisibilityScan,
  hasRevealedBlock,
  isNonReadingElement,
  isVisibleForReading,
  tracksHiddenBlocks
} from "./readingVisibility";
import { collectSiteAdapterBlocks } from "./siteAdapters";
import { collectBlockCandidates } from "./textBlocks";
import { getTranslationLabel } from "../shared/translationLabel";
import {
  BLOCK_ID_ATTR,
  RENDER_STRATEGY_ATTR,
  TRANSLATED_ATTR,
  TRANSLATION_CLASS,
  createTranslationRenderer,
  type TranslationRenderer
} from "./translationRenderer";
import {
  compareQueueItems,
  TranslationQueue,
  type QueuePriority,
  type TranslationQueueItem
} from "./translationQueue";

const MIN_TEXT_LENGTH = 24;
const BATCH_SIZE = 6;
const CONCURRENCY = 2;
const LOCAL_BATCH_SIZE = 3;
const LOCAL_CONCURRENCY = 1;
const INITIAL_QUEUE_LIMIT = 80;
const NEAR_VIEWPORT_MULTIPLIER = 1.5;
const FLOATING_HOST_ATTR = "data-margin-floating-controls";
const PROVIDER_DISPLAY_NAMES: Record<TranslationProviderId, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic Claude",
  google: "Google Gemini",
  "openai-compatible": "OpenAI Compatible",
  "anthropic-compatible": "Anthropic Compatible"
};

export interface ContentOrchestrator {
  setEnabled(nextEnabled: boolean): Promise<void>;
  isEnabled(): boolean;
  getDebugState(): PageDebugState;
}

export interface ContentOrchestratorOptions {
  onEnabledChange: (enabled: boolean) => void;
}

export function createOrchestrator(options: ContentOrchestratorOptions): ContentOrchestrator {
  let current = createTranslationRun();
  return {
    async setEnabled(enabled) {
      if (enabled === current.isEnabled()) {
        options.onEnabledChange(enabled);
        return;
      }
      if (enabled) {
        const run = createTranslationRun();
        current = run;
        await run.start();
        if (current !== run) return;
      } else current.stop();
      options.onEnabledChange(current.isEnabled());
    },
    isEnabled: () => current.isEnabled(),
    getDebugState: () => current.getDebugState()
  };
}

// One run owns all DOM and async state from startup through teardown. A stopped
// run is never re-enabled, even when the same page is immediately restarted.
function createTranslationRun() {
  let enabled = false;
  let observer: MutationObserver | undefined;
  let viewportObserver: IntersectionObserver | undefined;
  let rescanTimer: number | undefined;
  let nextId = 1;
  let displayStyle: TranslationDisplayStyle = "balanced";
  let showTranslationLabel = false;
  let targetLanguage = "English";
  let translationLabel = getTranslationLabel(targetLanguage);
  let debugMode = false;
  let xOptimizedTranslation = true;
  let xTranslateArticles = true;
  let xTranslateQuotedPosts = false;
  let xSkipNativeTranslatedPosts = true;
  let providerConfig: PageDebugState["providerConfig"];
  let debugState: PageDebugState = createDebugState();

  const blockMap = new Map<string, HTMLElement>();
  // Remember ownership after releasing detached DOM nodes. A clone can retain its ID.
  const ownedBlockIds = new Set<string>();
  let candidateByElement = new WeakMap<HTMLElement, BlockCandidate>();
  let queueIds = new WeakMap<HTMLElement, string>();
  const queue = new TranslationQueue<HTMLElement>({
    batchSize: BATCH_SIZE,
    concurrency: CONCURRENCY,
    worker: translateBlocks
  });
  const renderer: TranslationRenderer = createTranslationRenderer({
    displayStyle,
    showTranslationLabel,
    translationLabel,
    targetLanguage,
    blockMap,
    onRetry: (block) => {
      const candidate = candidateByElement.get(block);
      if (enabled && candidate && block.isConnected) queue.enqueue([createQueueItem(candidate)]);
    }
  });

  async function startTranslation(): Promise<void> {
    enabled = true;
    try {
      const response = await sendWorker({ type: "GET_SETTINGS" });
      if (!enabled) return;
      if (!response.ok) throw new Error(response.error);
      displayStyle = response.settings?.displayStyle ?? "balanced";
      showTranslationLabel = response.settings?.showTranslationLabel ?? false;
      targetLanguage = response.settings?.targetLanguage ?? targetLanguage;
      translationLabel = getTranslationLabel(targetLanguage);
      renderer.setDisplayStyle(displayStyle);
      renderer.setTranslationLabel(showTranslationLabel, translationLabel);
      renderer.setTargetLanguage(targetLanguage);
      debugMode = response.settings?.debugMode ?? false;
      const selectedProvider = response.settings?.provider ?? "openai";
      providerConfig = debugMode
        ? createProviderDebugConfig(response.settings, selectedProvider)
        : undefined;
      const xConfig = response.settings?.siteAdapters?.x;
      xOptimizedTranslation = xConfig?.enabled ?? true;
      xTranslateArticles = xConfig?.translateArticles ?? true;
      xTranslateQuotedPosts = xConfig?.quotedPosts ?? false;
      xSkipNativeTranslatedPosts = xConfig?.skipNativeTranslated ?? true;
      debugState = {
        ...createDebugState(),
        debugMode,
        enabled
      };
      configureTranslationQueue(selectedProvider);
      startViewportObserver();
      scanAndQueue();
    } catch (error: unknown) {
      if (!enabled) return;
      stopTranslation();
      recordError(error instanceof Error ? error.message : "Could not load extension settings.");
      return;
    }
    // Coalesce style changes without forcing layout on each mutation. A DOM
    // insertion or details toggle during the same window still needs a scan.
    const changedTargets = new Set<Element>();
    let needsScan = false;
    observer = new MutationObserver((mutations) => {
      if (!enabled) return;
      if (mutations.some((m) => m.removedNodes.length > 0)) releaseDetachedBlocks();
      if (needsScan) return;
      for (const mutation of mutations) {
        if (mutation.type === "attributes" && mutation.attributeName !== "open") {
          if (tracksHiddenBlocks(mutation.target)) changedTargets.add(mutation.target);
        } else if (mutation.attributeName === "open" || !isMarginMutation(mutation)) {
          needsScan = true;
          break;
        }
      }
      if (rescanTimer !== undefined || (!needsScan && !changedTargets.size)) return;
      rescanTimer = window.setTimeout(() => {
        rescanTimer = undefined;
        if (!enabled) return;
        const rescan = needsScan || hasRevealedBlock(changedTargets);
        needsScan = false;
        changedTargets.clear();
        if (rescan) scanAndQueue();
      }, 600);
    });
    observer.observe(document.documentElement, { attributeFilter: ["class", "style"] });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["class", "style", "open"]
    });
  }

  function clearMarkers(node: HTMLElement): void {
    node.removeAttribute(TRANSLATED_ATTR);
    node.removeAttribute(BLOCK_ID_ATTR);
    node.removeAttribute(RENDER_STRATEGY_ATTR);
  }

  function stopTranslation(): void {
    enabled = false;
    if (rescanTimer !== undefined) window.clearTimeout(rescanTimer);
    queue.clear();
    observer?.disconnect();
    observer = undefined;
    viewportObserver?.disconnect();
    viewportObserver = undefined;
    document.querySelectorAll(`.${TRANSLATION_CLASS}`).forEach((node) => node.remove());
    // A framework can clone a marked element and detach its original during a run.
    document.querySelectorAll<HTMLElement>(`[${BLOCK_ID_ATTR}]`).forEach((node) => {
      if (ownedBlockIds.has(node.getAttribute(BLOCK_ID_ATTR)!)) clearMarkers(node);
    });
    blockMap.forEach(clearMarkers);
    blockMap.clear();
    ownedBlockIds.clear();
    candidateByElement = new WeakMap();
    queueIds = new WeakMap();
    debugState = createDebugState();
    debugState.debugMode = debugMode;
    debugState.enabled = false;
  }

  function releaseDetachedBlocks() {
    for (const [id, block] of blockMap) {
      if (!block.isConnected) {
        viewportObserver?.unobserve(block);
        clearMarkers(block);
        blockMap.delete(id);
      }
    }
  }

  function scanAndQueue(): void {
    if (!enabled) {
      return;
    }

    beginVisibilityScan(document);
    const textBlockOptions = {
      minTextLength: MIN_TEXT_LENGTH,
      translatedAttr: TRANSLATED_ATTR,
      translationClass: TRANSLATION_CLASS,
      xOptimizedTranslation,
      xTranslateArticles,
      xTranslateQuotedPosts,
      xSkipNativeTranslatedPosts
    };
    const adapterResult = collectSiteAdapterBlocks(document, textBlockOptions);
    const candidates = adapterResult.matched
      ? createIncludedBlockCandidates(adapterResult.blocks, "adapter", textBlockOptions)
      : collectBlockCandidates(document, textBlockOptions);
    rememberCandidates(candidates);
    const initialQueueItems = candidates
      .map(createQueueItem)
      .sort(compareQueueItems)
      .slice(0, INITIAL_QUEUE_LIMIT);
    debugState.lastScanAt = Date.now();
    debugState.detectedBlocks = candidates.length;
    debugState.enqueuedBlocks += initialQueueItems.length;
    debugState.sampleText = getSampleText(candidates);
    if (candidates.length === 0) {
      debugState.lastError = "No readable text blocks were detected on this page.";
    }
    queue.enqueue(initialQueueItems);
    for (const candidate of candidates) {
      viewportObserver?.observe(candidate.element);
    }
    updateDebugCounts();
  }

  async function translateBlocks(queued: HTMLElement[]): Promise<void> {
    if (!enabled) return;
    // The page may turn a queued paragraph into an editor before this slot opens.
    const blocks = queued.filter(
      (element) =>
        element.isConnected &&
        !isNonReadingElement(element, TRANSLATION_CLASS) &&
        isVisibleForReading(element) &&
        !hasBlockingInteractiveContent(element)
    );
    if (!blocks.length) return;
    const segments = blocks.map((element) => {
      const id = getQueueId(element);
      element.setAttribute(BLOCK_ID_ATTR, id);
      const candidate = candidateByElement.get(element);
      if (candidate) element.setAttribute(RENDER_STRATEGY_ATTR, candidate.renderStrategy);
      element.setAttribute(TRANSLATED_ATTR, "pending");
      blockMap.set(id, element);
      ownedBlockIds.add(id);
      return {
        id,
        text: normalizeText(element.innerText),
        contextBefore: getSiblingText(element, "previousElementSibling"),
        contextAfter: getSiblingText(element, "nextElementSibling")
      };
    });

    renderer.insertPendingState(blocks);
    updateDebugCounts();

    let response: TranslateBatchResponse;
    const requestStartedAt = Date.now();
    recordProviderRequestStarted(requestStartedAt);
    try {
      response = await sendWorker({
        type: "TRANSLATE_BATCH",
        segments
      });
    } catch (error) {
      response = {
        ok: false,
        error: error instanceof Error ? error.message : "Provider request failed."
      };
    }

    if (!enabled) {
      return;
    }
    recordProviderRequestFinished(requestStartedAt);

    if (!response.ok) {
      const message = response.error ?? "Translation failed.";
      recordError(message);
      renderer.insertErrorState(blocks, message);
      updateDebugCounts();
      return;
    }

    renderer.applyTranslations(response.results);
    const translatedIds = new Set(response.results.map((result) => result.id));
    const missingBlocks = segments
      .filter((segment) => !translatedIds.has(segment.id))
      .map((segment) => blockMap.get(segment.id))
      .filter((element): element is HTMLElement => Boolean(element));

    if (missingBlocks.length > 0) {
      const message = "The provider did not return a translation for this block.";
      recordError(message);
      renderer.insertErrorState(missingBlocks, message);
    }
    updateDebugCounts();
  }

  function startViewportObserver(): void {
    viewportObserver?.disconnect();
    viewportObserver = new IntersectionObserver(
      (entries) => {
        if (!enabled) return;
        const candidates = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => entry.target)
          .filter(
            (target): target is HTMLElement =>
              target instanceof HTMLElement && !target.hasAttribute(TRANSLATED_ATTR)
          )
          .map((element) => candidateByElement.get(element))
          .filter((candidate): candidate is BlockCandidate => Boolean(candidate));

        if (candidates.length > 0) {
          debugState.enqueuedBlocks += candidates.length;
          queue.enqueue(candidates.map(createQueueItem));
          updateDebugCounts();
        }
      },
      {
        root: null,
        rootMargin: "100% 0px"
      }
    );
  }

  // Keep identity off the page until a block actually starts translating.
  function getQueueId(element: HTMLElement): string {
    const existing = queueIds.get(element);
    if (existing) return existing;
    const id = `block-${nextId++}`;
    queueIds.set(element, id);
    return id;
  }

  function createQueueItem(candidate: BlockCandidate): TranslationQueueItem<HTMLElement> {
    const { element } = candidate;
    return {
      id: getQueueId(element),
      priority: getQueuePriority(element),
      contentPriority: candidate.priority,
      distance: getViewportDistance(element),
      value: element
    };
  }

  function configureTranslationQueue(provider: TranslationProviderId): void {
    queue.configure(
      isLocalTranslationProvider(provider)
        ? { batchSize: LOCAL_BATCH_SIZE, concurrency: LOCAL_CONCURRENCY }
        : { batchSize: BATCH_SIZE, concurrency: CONCURRENCY }
    );
  }

  function createDebugState(): PageDebugState {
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

  function createProviderDebugConfig(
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

  function getDebugStateSnapshot(): PageDebugState {
    updateDebugCounts();
    return {
      ...debugState,
      debugMode,
      enabled
    };
  }

  function updateDebugCounts(): void {
    debugState.queueSize = queue.size;
    debugState.runningRequests = enabled ? queue.running : 0;
    if (!debugMode) return;
    debugState.pendingBlocks = document.querySelectorAll(`[${TRANSLATED_ATTR}="pending"]`).length;
    debugState.translatedBlocks = document.querySelectorAll(`[${TRANSLATED_ATTR}="done"]`).length;
    debugState.errorBlocks = document.querySelectorAll(`[${TRANSLATED_ATTR}="error"]`).length;
  }

  function recordError(message: string): void {
    debugState.lastError = message;
    updateDebugCounts();
  }

  function recordProviderRequestStarted(startedAt: number): void {
    debugState.lastProviderRequestStartedAt = startedAt;
    updateDebugCounts();
  }

  function recordProviderRequestFinished(startedAt: number): void {
    const finishedAt = Date.now();
    debugState.lastProviderRequestFinishedAt = finishedAt;
    debugState.lastProviderDurationMs = Math.max(0, finishedAt - startedAt);
    updateDebugCounts();
  }

  function rememberCandidates(candidates: BlockCandidate[]): void {
    for (const candidate of candidates) {
      candidateByElement.set(candidate.element, candidate);
    }
  }

  return {
    start: startTranslation,
    stop: stopTranslation,
    isEnabled: () => enabled,
    getDebugState: getDebugStateSnapshot
  };
}

function getExtensionVersion(): string | undefined {
  try {
    return chrome.runtime.getManifest?.().version;
  } catch {
    return undefined;
  }
}

function getQueuePriority(element: HTMLElement): QueuePriority {
  const rect = element.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  if (rect.bottom >= 0 && rect.top <= viewportHeight) {
    return 0;
  }
  if (
    rect.top <= viewportHeight * (1 + NEAR_VIEWPORT_MULTIPLIER) &&
    rect.bottom >= -viewportHeight * NEAR_VIEWPORT_MULTIPLIER
  ) {
    return 1;
  }
  return 2;
}

function getViewportDistance(element: HTMLElement): number {
  const rect = element.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  if (rect.bottom >= 0 && rect.top <= viewportHeight) {
    return 0;
  }
  return Math.min(Math.abs(rect.top - viewportHeight), Math.abs(rect.bottom));
}

function isMarginMutation(mutation: MutationRecord): boolean {
  if (mutation.target instanceof HTMLElement && isMarginManagedNode(mutation.target)) {
    return true;
  }

  const nodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
  return nodes.length > 0 && nodes.every(isMarginManagedNode);
}

function isMarginManagedNode(node: Node): boolean {
  if (!(node instanceof HTMLElement)) {
    return false;
  }

  return (
    node.classList.contains(TRANSLATION_CLASS) ||
    node.hasAttribute(FLOATING_HOST_ATTR) ||
    node.hasAttribute(TRANSLATED_ATTR) ||
    node.hasAttribute(BLOCK_ID_ATTR) ||
    node.hasAttribute(RENDER_STRATEGY_ATTR) ||
    node.dataset.marginLegacyBlock === "true" ||
    node.dataset.marginBrSeparatedBlock === "true" ||
    node.dataset.marginInlineRunBlock === "true" ||
    node.dataset.marginLayout === "table-cell"
  );
}

function getSiblingText(
  element: HTMLElement,
  key: "previousElementSibling" | "nextElementSibling"
): string | undefined {
  let sibling = element[key];
  // A previous batch or the current block's retry UI can sit between originals.
  while (sibling?.classList.contains(TRANSLATION_CLASS)) sibling = sibling[key];
  if (!canReadContext(sibling)) return undefined;

  let text = "";
  function separate(): void {
    if (text && !text.endsWith(" ")) text += " ";
  }
  function appendChildren(parent: HTMLElement): void {
    const summary = parent.matches("details:not([open])")
      ? parent.querySelector(":scope > summary")
      : undefined;
    for (const node of parent.childNodes) {
      if (summary !== undefined && node !== summary) continue;
      if (text.length >= 280) break;
      if (node.nodeType === Node.TEXT_NODE) {
        // Collapse whitespace without trimming the boundary between inline nodes.
        text = (text + node.nodeValue).replace(/\s+/g, " ").trimStart();
      } else if (canReadContext(node)) {
        const display = window.getComputedStyle(node).display;
        const boundary =
          node.tagName === "BR" || (!display.startsWith("inline") && display !== "contents");
        if (boundary) separate();
        appendChildren(node);
        if (boundary) separate();
      }
    }
  }
  appendChildren(sibling);
  return text.slice(0, 280).trimEnd() || undefined;
}

function canReadContext(node: Node | null): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    !node.closest(
      "[data-margin-root], [data-margin-floating-controls], [data-margin-youtube-control], [data-margin-youtube-caption-overlay]"
    ) &&
    !isNonReadingElement(node, TRANSLATION_CLASS) &&
    isVisibleForReading(node, { allowContents: true })
  );
}

function getSampleText(candidates: BlockCandidate[]): string | undefined {
  const sample = candidates.map((candidate) => candidate.text).find((text) => text.length > 0);
  return sample?.slice(0, 160);
}
