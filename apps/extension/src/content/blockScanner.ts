import type { ContentSettings } from "../shared/types";
import { hasBlockingInteractiveContent, type BlockCandidate } from "./blockCandidates";
import {
  BLOCK_ID_ATTR,
  RENDER_STRATEGY_ATTR,
  TRANSLATED_ATTR,
  TRANSLATION_CLASS
} from "./translationRenderer";
import type { QueuePriority } from "./translationQueue";
import { createIncludedBlockCandidates } from "./extraction/shared";
import {
  beginVisibilityScan,
  isNonReadingElement,
  isVisibleForReading,
  mayRevealReadingContent
} from "./readingVisibility";
import { collectSiteAdapterBlocks } from "./siteAdapters";
import { collectBlockCandidates } from "./textBlocks";
const MIN_TEXT_LENGTH = 24;
const NEAR_VIEWPORT_MULTIPLIER = 1.5;
const FLOATING_HOST_ATTR = "data-margin-floating-controls";
export function scanBlocks(document: Document, x?: ContentSettings["siteAdapters"]["x"]) {
  beginVisibilityScan(document);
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

export function canTranslateQueuedBlock(element: HTMLElement): boolean {
  return (
    element.isConnected &&
    !isNonReadingElement(element, TRANSLATION_CLASS) &&
    isVisibleForReading(element) &&
    !hasBlockingInteractiveContent(element)
  );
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
  if (mutation.type === "attributes") return !mayRevealReadingContent(mutation);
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

export function getSampleText(candidates: BlockCandidate[]): string | undefined {
  const sample = candidates.map((candidate) => candidate.text).find((text) => text.length > 0);
  return sample?.slice(0, 160);
}
