import type { ContentSettings } from "../shared/types";
import type { BlockCandidate } from "./blockCandidates";
import {
  BLOCK_ID_ATTR,
  RENDER_STRATEGY_ATTR,
  TRANSLATED_ATTR,
  TRANSLATION_CLASS
} from "./translationRenderer";
import type { QueuePriority } from "./translationQueue";
import { normalizeText } from "../shared/text";
import { createIncludedBlockCandidates } from "./extraction/shared";
import { isNonReadingElement, isVisibleForReading } from "./readingVisibility";
import { collectSiteAdapterBlocks } from "./siteAdapters";
import { collectBlockCandidates } from "./textBlocks";
const MIN_TEXT_LENGTH = 24;
const NEAR_VIEWPORT_MULTIPLIER = 1.5;
const FLOATING_HOST_ATTR = "data-margin-floating-controls";
export function scanBlocks(document: Document, x?: ContentSettings["siteAdapters"]["x"]) {
  const textBlockOptions = {
    minTextLength: MIN_TEXT_LENGTH,
    translatedAttr: TRANSLATED_ATTR,
    translationClass: TRANSLATION_CLASS,
    xOptimizedTranslation: x?.enabled ?? true,
    xTranslateArticles: x?.translateArticles ?? true,
    xTranslateQuotedPosts: x?.quotedPosts ?? false,
    xSkipNativeTranslatedPosts: x?.skipNativeTranslated ?? true
  };
  const adapterResult = collectSiteAdapterBlocks(document, textBlockOptions);
  return adapterResult.matched
    ? createIncludedBlockCandidates(adapterResult.blocks, "adapter", textBlockOptions)
    : collectBlockCandidates(document, textBlockOptions);
}
export function getQueuePriority(element: HTMLElement): QueuePriority {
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

export function getViewportDistance(element: HTMLElement): number {
  const rect = element.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  if (rect.bottom >= 0 && rect.top <= viewportHeight) {
    return 0;
  }
  return Math.min(Math.abs(rect.top - viewportHeight), Math.abs(rect.bottom));
}

export function isMarginMutation(mutation: MutationRecord): boolean {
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

export function getSiblingText(
  element: HTMLElement,
  key: "previousElementSibling" | "nextElementSibling"
): string | undefined {
  const sibling = element[key];
  if (!canReadContext(sibling)) return undefined;

  // Reject entire excluded subtrees before reading any of their text.
  const walker = document.createTreeWalker(
    sibling,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        return canReadContext(node) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
      }
    }
  );
  let text = "";
  while (text.length < 280 && walker.nextNode()) {
    text = normalizeText(text + " " + walker.currentNode.nodeValue);
  }
  return text.slice(0, 280) || undefined;
}

function canReadContext(node: Node | null): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    !node.closest(
      "[data-margin-root], [data-margin-floating-controls], [data-margin-youtube-control], [data-margin-youtube-caption-overlay]"
    ) &&
    !isNonReadingElement(node, TRANSLATION_CLASS) &&
    isVisibleForReading(node)
  );
}

export function getSampleText(candidates: BlockCandidate[]): string | undefined {
  const sample = candidates.map((candidate) => candidate.text).find((text) => text.length > 0);
  return sample?.slice(0, 160);
}
