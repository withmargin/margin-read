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

// An ancestor can reveal descendants through selectors like ".loading .content".
// Index them once per scan without keeping detached subtrees alive.
interface VisibilityScan {
  tracked: WeakSet<HTMLElement>;
  byAncestor: WeakMap<Element, WeakRef<HTMLElement>[]>;
}

const scans = new WeakMap<Document, VisibilityScan>();

export function beginVisibilityScan(document: Document): void {
  scans.set(document, { tracked: new WeakSet(), byAncestor: new WeakMap() });
}

function rememberHiddenPath(element: HTMLElement): void {
  const scan = scans.get(element.ownerDocument);
  if (!scan || scan.tracked.has(element)) return;
  scan.tracked.add(element);
  const ref = new WeakRef(element);
  let current: HTMLElement | null = element;
  while (current) {
    const blocks = scan.byAncestor.get(current);
    if (blocks) blocks.push(ref);
    else scan.byAncestor.set(current, [ref]);
    current = current.parentElement;
  }
}

export function tracksHiddenBlocks(target: Node): target is Element {
  return (
    target instanceof Element && scans.get(target.ownerDocument)?.byAncestor.has(target) === true
  );
}

export function hasRevealedBlock(targets: Set<Element>): boolean {
  const checked = new Set<HTMLElement>();
  for (const target of targets) {
    const blocks = scans.get(target.ownerDocument)?.byAncestor.get(target);
    if (!blocks) continue;
    for (const ref of blocks) {
      const block = ref.deref();
      if (!block?.isConnected || checked.has(block)) continue;
      checked.add(block);
      if (hasVisibleReadingBox(block, false)) return true;
    }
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
  if (!visible && !allowContents) rememberHiddenPath(element);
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
    if (
      style.opacity === "0" ||
      style.display === "none" ||
      style.contentVisibility === "hidden" ||
      hasVisuallyHiddenStyle(style)
    )
      return true;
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
