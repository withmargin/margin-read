import type { TextBlockOptions } from "./types";
import { isCjkDominantText, isCjkQuotedText, hasCjkSentenceTerminator } from "../../shared/text";
export const MAX_TEXT_LENGTH = 4000;
// A CJK character is roughly a whole morpheme, so the Latin-tuned minimum (typically 24)
// is ~3x too high for CJK and drops legitimate short lines (e.g. novel dialogue).
// These are the CJK-content equivalents.
export const CJK_MIN_TEXT_LENGTH = 6;
// With a sentence terminator the line is provably a complete utterance, so allow it even
// shorter (e.g. "やめて。"). Short UI labels almost never carry terminal punctuation.
export const CJK_MIN_TEXT_LENGTH_WITH_TERMINATOR = 2;

// CJK content never raises a minimum, only lowers it, so existing low per-tag thresholds win.
export function applyCjkMinimum(text: string, base: number): number {
  if (!isCjkDominantText(text)) {
    return base;
  }
  // A sentence terminator or full quotation enclosure both mark a complete utterance,
  // so even very short lines (e.g. 「ちぇー」) are allowed.
  const isCompleteUtterance = hasCjkSentenceTerminator(text) || isCjkQuotedText(text);
  const cjkMinimum = isCompleteUtterance
    ? CJK_MIN_TEXT_LENGTH_WITH_TERMINATOR
    : CJK_MIN_TEXT_LENGTH;
  return Math.min(base, cjkMinimum);
}

// Length minimum for a bare text run (no owning element), used by the <br>-split path.
export function getMinimumTextLengthForText(text: string, options: TextBlockOptions): number {
  return applyCjkMinimum(text, options.minTextLength);
}

// CJK-adjusted base minimum without the sentence-terminator relaxation, for container-level
// heuristics that multiply the minimum (e.g. "container is large enough to split").
export function getBaseMinimumTextLength(text: string, options: TextBlockOptions): number {
  return isCjkDominantText(text) ? CJK_MIN_TEXT_LENGTH : options.minTextLength;
}
