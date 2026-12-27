import type { TextBlockOptions } from "./types";
import { normalizeText, countCodePoints } from "../../shared/text";
import {
  isTranslatableElement,
  shouldSkipElement,
  getNormalizedText,
  toKebabCase
} from "./elements";
import {
  MAX_TEXT_LENGTH,
  getMinimumTextLengthForText,
  getBaseMinimumTextLength
} from "./textLength";
export const BR_SEPARATED_SELECTOR = "p, td, font";

type SplitDatasetKey = "marginLegacyBlock" | "marginBrSeparatedBlock" | "marginInlineRunBlock";

// Block-level child elements act as run separators when carving loose inline text out of a
// container (e.g. a Hacker News comment whose first paragraph is a bare text node followed by
// <p> siblings). Anything not in this set is treated as inline and stays inside the run.
const INLINE_RUN_SEPARATOR_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIALOG",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HGROUP",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "UL"
]);

export function splitTextByParagraphBreaks(
  text: string,
  document: Document,
  createNode: (part: string) => ChildNode = (part) => document.createTextNode(part)
): Array<ChildNode | "paragraph-break"> {
  return text
    .split(/(\n{2,})/)
    .map((part) => (/\n{2,}/.test(part) ? "paragraph-break" : trimParagraphBoundaryBreaks(part)))
    .filter((part) => part === "paragraph-break" || part.length > 0)
    .map((part) => (part === "paragraph-break" ? part : createNode(part)));
}

export function splitTextByBrGroups(
  container: HTMLElement,
  document: Document,
  options: TextBlockOptions,
  datasetKey: SplitDatasetKey
): HTMLElement[] {
  const existingBlocks = getExistingSplitBlocks(container, datasetKey);
  if (existingBlocks.length > 0) {
    return existingBlocks.filter((element) => isTranslatableElement(element, options));
  }

  const blocks: HTMLElement[] = [];
  let currentNodes: ChildNode[] = [];
  let pendingBreaks: ChildNode[] = [];

  const flush = (): void => {
    const block = createSplitBlock(container, currentNodes, document, options, datasetKey);
    currentNodes = [];
    if (block) {
      blocks.push(block);
    }
  };

  for (const node of Array.from(container.childNodes)) {
    if (isBreakElement(node)) {
      pendingBreaks.push(node);
      if (pendingBreaks.length >= 2) {
        flush();
        pendingBreaks = [];
      }
      continue;
    }

    if (pendingBreaks.length === 1) {
      currentNodes.push(pendingBreaks[0]);
    }
    pendingBreaks = [];

    if (getSplitNodeText(node, options).trim().length > 0) {
      currentNodes.push(node);
    }
  }

  flush();
  return blocks;
}

// Carves each run of loose inline content (text nodes + inline elements) out of a container,
// using block-level child elements as separators, and wraps it in a synthetic span block.
// This recovers prose that is not wrapped in its own semantic element — e.g. a Hacker News
// comment's first paragraph (a bare text node preceding <p> siblings) or a single-paragraph
// comment with no <p> at all.
export function splitContainerInlineRuns(
  container: HTMLElement,
  document: Document,
  options: TextBlockOptions
): HTMLElement[] {
  const existingBlocks = getExistingSplitBlocks(container, "marginInlineRunBlock");
  if (existingBlocks.length > 0) {
    return existingBlocks.filter((element) => isTranslatableElement(element, options));
  }

  const blocks: HTMLElement[] = [];
  let currentNodes: ChildNode[] = [];
  let separators: ChildNode[] = [];

  const flush = (): void => {
    const block = createSplitBlock(
      container,
      currentNodes,
      document,
      options,
      "marginInlineRunBlock"
    );
    currentNodes = [];
    separators = [];
    if (block) {
      blocks.push(block);
    }
  };

  for (const node of Array.from(container.childNodes)) {
    if (isInlineRunSeparator(node)) {
      flush();
      continue;
    }

    // Preserve whitespace and <br> between inline nodes when wrapping the run.
    if (getSplitNodeText(node, options).trim().length > 0) {
      currentNodes.push(...separators, node);
      separators = [];
    } else if (currentNodes.length && (node.nodeType === Node.TEXT_NODE || isBreakElement(node))) {
      separators.push(node);
    }
  }

  flush();
  return blocks;
}

function createSplitBlock(
  container: HTMLElement,
  nodes: ChildNode[],
  document: Document,
  options: TextBlockOptions,
  datasetKey: SplitDatasetKey
): HTMLElement | undefined {
  if (nodes.length === 0) {
    return undefined;
  }

  const text = normalizeText(nodes.map((node) => getSplitNodeText(node, options)).join(" "));
  if (
    countCodePoints(text) < getMinimumTextLengthForText(text, options) ||
    text.length > MAX_TEXT_LENGTH
  ) {
    return undefined;
  }

  const firstNode = nodes.find((node) => node.parentNode === container);
  /* v8 ignore next -- Defensive guard for DOM mutations during block splitting. */
  if (!firstNode) {
    return undefined;
  }

  const block = document.createElement("span");
  block.dataset[datasetKey] = "true";
  container.insertBefore(block, firstNode);
  for (const node of nodes) {
    if (node.parentNode === container) {
      block.append(node);
    }
  }
  return block;
}

function isInlineRunSeparator(node: ChildNode): boolean {
  return (
    node.nodeType === Node.ELEMENT_NODE && INLINE_RUN_SEPARATOR_TAGS.has((node as Element).tagName)
  );
}

export function isBrSeparatedContainer(element: HTMLElement, options: TextBlockOptions): boolean {
  if (!element.matches(BR_SEPARATED_SELECTOR) || shouldSkipElement(element, options)) {
    return false;
  }

  /* v8 ignore next -- Semantic selectors should not normally return nested semantic containers. */
  if (element.querySelectorAll("p, li, blockquote, h1, h2, h3").length > 0) {
    return false;
  }

  const breakCount = element.querySelectorAll("br").length;
  const text = getNormalizedText(element);
  return breakCount >= 3 && countCodePoints(text) > getBaseMinimumTextLength(text, options) * 3;
}

function trimParagraphBoundaryBreaks(text: string): string {
  return text.replace(/^\n+|\n+$/g, "");
}

function getSplitNodeText(node: ChildNode, options: TextBlockOptions): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? "";
  }

  if (
    node instanceof HTMLElement &&
    !shouldSkipElement(node, options) &&
    !node.matches("script, style, noscript")
  ) {
    return node.innerText;
  }

  return "";
}

function getExistingSplitBlocks(
  container: HTMLElement,
  datasetKey: SplitDatasetKey
): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(`[data-${toKebabCase(datasetKey)}="true"]`)
  );
}

function isBreakElement(node: ChildNode): boolean {
  return node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === "BR";
}
