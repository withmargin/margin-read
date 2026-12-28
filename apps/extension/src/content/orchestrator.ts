import { normalizeText } from "../shared/text";
import {
  scanBlocks,
  canTranslateQueuedBlock,
  getQueuePriority,
  getViewportDistance,
  getSiblingText,
  getSampleText,
  isMarginMutation
} from "./blockScanner";
import {
  createDebugState,
  createProviderDebugConfig,
  snapshot,
  recordProviderRequestStarted,
  recordProviderRequestFinished
} from "./debugState";
import { sendWorker } from "../shared/messaging";
import { isLocalTranslationProvider } from "../shared/localProviders";
import type {
  ContentSettings,
  Reply,
  TextSegment,
  PageDebugState,
  TranslationProviderId,
  TranslateBatchResponse
} from "../shared/types";
import type { BlockCandidate } from "./blockCandidates";
import { type TranslationDisplayStyle } from "./displayStyle";
import { hasRevealedBlock, tracksHiddenBlocks } from "./readingVisibility";
import { getTranslationLabel } from "../shared/translationLabel";
import {
  BLOCK_ID_ATTR,
  RENDER_STRATEGY_ATTR,
  TRANSLATED_ATTR,
  TRANSLATION_CLASS,
  createTranslationRenderer,
  type TranslationRenderer
} from "./translationRenderer";
import { compareQueueItems, TranslationQueue, type TranslationQueueItem } from "./translationQueue";

const BATCH_SIZE = 6;
const CONCURRENCY = 2;
const LOCAL_BATCH_SIZE = 3;
const LOCAL_CONCURRENCY = 1;
const INITIAL_QUEUE_LIMIT = 80;
export interface ContentOrchestrator {
  setEnabled(nextEnabled: boolean): Promise<void>;
  isEnabled(): boolean;
  getDebugState(): PageDebugState;
}

export interface TranslationClient {
  settings(): Promise<Reply<"GET_SETTINGS">>;
  translate(segments: TextSegment[]): Promise<TranslateBatchResponse>;
}
const runtimeClient: TranslationClient = {
  settings: () => sendWorker({ type: "GET_SETTINGS" }),
  translate: (segments) => sendWorker({ type: "TRANSLATE_BATCH", segments })
};

export interface ContentOrchestratorOptions {
  onEnabledChange: (enabled: boolean) => void;
  client?: TranslationClient;
}

export function createOrchestrator(options: ContentOrchestratorOptions): ContentOrchestrator {
  let current = createTranslationRun(options.client ?? runtimeClient);
  return {
    async setEnabled(enabled) {
      if (enabled === current.isEnabled()) {
        options.onEnabledChange(enabled);
        return;
      }
      if (enabled) {
        const run = createTranslationRun(options.client ?? runtimeClient);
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
function createTranslationRun(client: TranslationClient) {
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
  let xConfig: ContentSettings["siteAdapters"]["x"] | undefined;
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
      const response = await client.settings();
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
      xConfig = response.settings?.siteAdapters?.x;
      debugState = createDebugState(enabled, debugMode, providerConfig);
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

    const candidates = scanBlocks(document, xConfig);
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
  }

  async function translateBlocks(queued: HTMLElement[]): Promise<void> {
    if (!enabled) return;
    // The page may turn a queued paragraph into an editor before this slot opens.
    const blocks = queued.filter(canTranslateQueuedBlock);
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

    let response: TranslateBatchResponse;
    const requestStartedAt = Date.now();
    recordProviderRequestStarted(debugState, requestStartedAt);
    try {
      response = await client.translate(segments);
    } catch (error) {
      response = {
        ok: false,
        error: error instanceof Error ? error.message : "Provider request failed."
      };
    }

    if (!enabled) {
      return;
    }
    recordProviderRequestFinished(debugState, requestStartedAt);

    if (!response.ok) {
      const message = response.error ?? "Translation failed.";
      recordError(message);
      renderer.insertErrorState(blocks, message);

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

  function recordError(message: string): void {
    debugState.lastError = message;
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
    getDebugState: () => snapshot(debugState, queue, enabled)
  };
}
