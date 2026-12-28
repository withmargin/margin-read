import type { TextBlockOptions } from "./types";
import { normalizeText, countCodePoints } from "../../shared/text";
import { hasBlockingInteractiveContent } from "../blockCandidates";
import { matchesSelector } from "../dom";
import { isNonReadingElement, isVisibleForReading, trackShortBlock } from "../readingVisibility";
import { MAX_TEXT_LENGTH, applyCjkMinimum } from "./textLength";
export function isTranslatableElement(element: HTMLElement, options: TextBlockOptions): boolean {
  if (element.hasAttribute(options.translatedAttr)) {
    return false;
  }

  if (isXKeyboardShortcutsPrompt(element)) {
    return false;
  }

  if (element.closest(`.${options.translationClass}`)) {
    return false;
  }

  if (element.querySelector(`.${options.translationClass}`)) {
    return false;
  }

  if (shouldSkipElement(element, options)) {
    return false;
  }

  if (!isVisibleElement(element)) {
    return false;
  }

  const text = getNormalizedText(element);
  const lengthText = getLengthMeasuringText(element, text);
  if (countCodePoints(lengthText) < getMinimumTextLength(element, lengthText, options)) {
    trackShortBlock(element, text);
    return false;
  }

  if (text.length > MAX_TEXT_LENGTH) {
    return false;
  }

  if (hasBlockingInteractiveContent(element)) {
    return false;
  }

  return true;
}

export function shouldSkipElement(element: HTMLElement, options: TextBlockOptions): boolean {
  return isNonReadingElement(element, options.translationClass);
}

export function isVisibleElement(element: HTMLElement): boolean {
  return isVisibleForReading(element);
}

export function getNormalizedText(element: HTMLElement): string {
  return normalizeText(element.innerText ?? element.textContent ?? "");
}

export { normalizeText };

export function toKebabCase(value: string): string {
  return value.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`);
}

function isXKeyboardShortcutsPrompt(element: HTMLElement): boolean {
  return Boolean(element.querySelector('a[href="/i/keyboard_shortcuts"]'));
}

function getMinimumTextLength(
  element: HTMLElement,
  text: string,
  options: TextBlockOptions
): number {
  return applyCjkMinimum(text, getStructuralMinimumTextLength(element, text, options));
}

function getStructuralMinimumTextLength(
  element: HTMLElement,
  text: string,
  options: TextBlockOptions
): number {
  if (isHeadingElement(element) || element.matches("th")) {
    return 2;
  }
  if (element.matches("td")) {
    return 4;
  }
  if (matchesSelector(element, "dt")) {
    return 2;
  }
  if (element.matches("li, dd")) {
    return 12;
  }
  if (isShortLeadInParagraph(element, text)) {
    return 2;
  }
  return options.minTextLength;
}

// Measures content length excluding furigana readings: getNormalizedText() uses innerText,
// which includes <rt>/<rp> reading text and inflates the count for ruby-annotated CJK.
function getLengthMeasuringText(element: HTMLElement, normalizedText: string): string {
  if (!element.querySelector("rt, rp")) {
    return normalizedText;
  }
  const clone = element.cloneNode(true) as HTMLElement;
  for (const reading of Array.from(clone.querySelectorAll("rt, rp"))) {
    reading.remove();
  }
  return normalizeText(clone.innerText ?? clone.textContent ?? "");
}

function isHeadingElement(element: HTMLElement): boolean {
  return element.matches("h1, h2, h3, [data-as='h1'], [data-as='h2'], [data-as='h3']");
}

function isShortLeadInParagraph(element: HTMLElement, text: string): boolean {
  return (
    element.matches("p") && text.length <= 80 && /[:：]$/.test(text) && !element.querySelector("a")
  );
}
