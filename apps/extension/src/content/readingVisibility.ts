import { normalizeText } from "../shared/text";

const PAGE_CHROME_SELECTOR =
  "body > header, nav, footer, aside, [role='navigation'], [role='banner'], [role='contentinfo']";

export const EDITABLE_SELECTOR =
  '[contenteditable]:not([contenteditable="false" i]), [role~="form" i], [role~="textbox" i], [role~="searchbox" i]';

const NON_READING_SELECTOR =
  "form, button, pre, code, script, style, noscript, svg, canvas, textarea, select, [aria-hidden='true'], [hidden]";

const ACCESSIBILITY_ONLY_SELECTOR = "[data-agent-docs-index='true']";

const ACCESSIBILITY_ONLY_CLASSES = [
  "sr-only",
  "visually-hidden",
  "visuallyhidden",
  "screen-reader-text",
  "screenreader",
  "a11y-only",
  "a11y-sr-only",
  "assistive-text",
  "u-sr-only"
];

// CSS selectors can reveal siblings as well as descendants. Keep a single
// weak index of rejected blocks per scan, independent of the changed element.
interface VisibilityScan {
  blocks: WeakRef<HTMLElement>[];
  // A hidden block has no rendered text yet. A short one may gain inline text.
  rendered: WeakMap<HTMLElement, string | undefined>;
}

const scans = new WeakMap<Document, VisibilityScan>();

export function beginVisibilityScan(document: Document): void {
  scans.set(document, { blocks: [], rendered: new WeakMap() });
}

function rememberBlock(element: HTMLElement, renderedText?: string): void {
  const scan = scans.get(element.ownerDocument);
  if (!scan || scan.rendered.has(element)) return;
  scan.rendered.set(element, renderedText);
  scan.blocks.push(new WeakRef(element));
}

export function trackShortBlock(element: HTMLElement, text: string): void {
  // Only keep the short rendered text. A hidden descendant can add enough
  // text to qualify the block without changing the block's own layout box.
  if (element.childElementCount > 0 && normalizeText(element.textContent ?? "") !== text) {
    rememberBlock(element, text);
  }
}

export function hasVisibilityCandidates(document: Document): boolean {
  return Boolean(scans.get(document)?.blocks.length);
}

export function hasRevealedBlock(document: Document): boolean {
  const scan = scans.get(document);
  if (!scan) return false;
  for (const ref of scan.blocks) {
    const block = ref.deref();
    if (!block?.isConnected || !hasVisibleReadingBox(block, false)) continue;
    const previous = scan.rendered.get(block);
    if (previous === undefined || normalizeText(block.innerText) !== previous) return true;
  }
  return false;
}

export function isPageChromeElement(element: HTMLElement): boolean {
  return Boolean(element.closest(PAGE_CHROME_SELECTOR));
}

export function isNonReadingElement(element: HTMLElement, translationClass: string): boolean {
  if (element.isContentEditable || element.ownerDocument.designMode === "on") return true;
  return Boolean(
    element.closest(
      `${PAGE_CHROME_SELECTOR}, ${NON_READING_SELECTOR}, ${EDITABLE_SELECTOR}, .${translationClass}, ${ACCESSIBILITY_ONLY_SELECTOR}`
    ) || hasAccessibilityOnlyAncestor(element)
  );
}

export function isVisibleForReading(element: HTMLElement, { allowContents = false } = {}): boolean {
  const visible = hasVisibleReadingBox(element, allowContents);
  if (!visible && !allowContents) rememberBlock(element);
  return visible;
}

function hasVisibleReadingBox(element: HTMLElement, allowContents: boolean): boolean {
  if (hasAccessibilityOnlyAncestor(element) || hasVisuallyHiddenStyleAncestor(element)) {
    return false;
  }

  const style = window.getComputedStyle(element);
  if (style.visibility === "hidden" || style.visibility === "collapse") return false;
  return (
    element.offsetParent !== null ||
    (allowContents && style.display === "contents") ||
    (style.position === "fixed" && element.getClientRects().length > 0)
  );
}

export function isAccessibilityOnlyElement(element: HTMLElement): boolean {
  return Boolean(
    element.closest(ACCESSIBILITY_ONLY_SELECTOR) || hasAccessibilityOnlyAncestor(element)
  );
}

function hasAccessibilityOnlyAncestor(element: HTMLElement): boolean {
  let current: HTMLElement | null = element;
  while (current) {
    if (hasAccessibilityOnlyClass(current)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function hasAccessibilityOnlyClass(element: HTMLElement): boolean {
  if (element.classList.contains("not-sr-only")) {
    return false;
  }
  return ACCESSIBILITY_ONLY_CLASSES.some((className) => element.classList.contains(className));
}

function hasVisuallyHiddenStyleAncestor(element: HTMLElement): boolean {
  let current: HTMLElement | null = element;
  while (current) {
    const style = window.getComputedStyle(current);
    // A display: contents wrapper has no box on which to apply containment.
    if (
      style.opacity === "0" ||
      style.display === "none" ||
      (style.contentVisibility === "hidden" && style.display !== "contents") ||
      hasVisuallyHiddenStyle(style)
    ) {
      return true;
    }
    // Only the first direct summary is rendered when details is closed.
    const parent: HTMLElement | null = current.parentElement;
    if (
      parent?.matches("details:not([open])") &&
      current !== parent.querySelector(":scope > summary")
    ) {
      return true;
    }
    current = parent;
  }
  return false;
}

function hasVisuallyHiddenStyle(style: CSSStyleDeclaration): boolean {
  if (style.position !== "absolute" && style.position !== "fixed") {
    return false;
  }

  if (isFarOffscreen(style.left) || isFarOffscreen(style.top)) {
    return true;
  }

  if (isClipped(style.clip, style.clipPath) && isTinyBox(style.width, style.height)) {
    return true;
  }

  return style.overflow === "hidden" && isTinyBox(style.width, style.height);
}

function isFarOffscreen(value: string | undefined): boolean {
  const pixels = parseCssPixels(value);
  return pixels !== undefined && pixels <= -1000;
}

function isClipped(clip: string | undefined, clipPath: string | undefined): boolean {
  return (
    (clip !== undefined && clip.length > 0 && clip !== "auto") ||
    (clipPath !== undefined && clipPath.length > 0 && clipPath !== "none")
  );
}

function isTinyBox(width: string | undefined, height: string | undefined): boolean {
  const parsedWidth = parseCssPixels(width);
  const parsedHeight = parseCssPixels(height);
  return (
    parsedWidth !== undefined && parsedHeight !== undefined && parsedWidth <= 2 && parsedHeight <= 2
  );
}

function parseCssPixels(value: string | undefined): number | undefined {
  if (value === undefined || !value.endsWith("px")) {
    return undefined;
  }

  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
