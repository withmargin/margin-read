import type { TextBlockOptions } from "./types";
import { normalizeText, countCodePoints } from "../../shared/text";
import {
  createBlockCandidate,
  type BlockCandidate,
  type BlockCandidateSource
} from "../blockCandidates";
import { getMinimumTextLengthForText } from "./textLength";
export function filterCandidateElements(
  elements: HTMLElement[],
  source: BlockCandidateSource
): HTMLElement[] {
  return elements.filter((element) => shouldIncludeCandidate(element, source));
}

export function createBlockCandidates(
  elements: HTMLElement[],
  source: BlockCandidateSource
): BlockCandidate[] {
  return elements.map((element) => createBlockCandidate(element, source));
}

export function createIncludedBlockCandidates(
  elements: HTMLElement[],
  source: BlockCandidateSource,
  options: TextBlockOptions
): BlockCandidate[] {
  const includedCandidates = createBlockCandidates(elements, source).filter(
    (candidate) => !candidate.skipReason
  );
  return removeCoveredAncestorCandidates(includedCandidates, options);
}

export function removeCoveredAncestorCandidates(
  candidates: BlockCandidate[],
  options: TextBlockOptions
): BlockCandidate[] {
  return candidates.filter(
    (candidate) => !isTextFullyCoveredByDescendantCandidates(candidate, candidates, options)
  );
}

export function shouldIncludeCandidate(
  element: HTMLElement,
  source: BlockCandidateSource
): boolean {
  const candidate = createBlockCandidate(element, source);
  return !candidate.skipReason;
}

function isTextFullyCoveredByDescendantCandidates(
  candidate: BlockCandidate,
  candidates: BlockCandidate[],
  options: TextBlockOptions
): boolean {
  const descendantCandidates = candidates.filter(
    (otherCandidate) =>
      otherCandidate !== candidate && candidate.element.contains(otherCandidate.element)
  );
  if (descendantCandidates.length === 0) {
    return false;
  }

  // Fast path: the descendants reproduce the parent's text exactly — it owns nothing extra.
  const descendantText = normalizeText(
    descendantCandidates.map((descendant) => descendant.text).join(" ")
  );
  if (descendantText === candidate.text) {
    return true;
  }

  // Otherwise the parent is a pure wrapper only when the text it owns beyond its descendant
  // candidates is itself too short to be worth translating (e.g. a "Brian," salutation that
  // is below the minimum, so it never became its own candidate). A parent carrying real prose
  // of its own keeps a residual at or above the minimum and is preserved.
  const residual = getOwnResidualText(candidate.text, descendantCandidates);
  return countCodePoints(residual) < getMinimumTextLengthForText(residual, options);
}

// Parent text with each descendant candidate's text removed, longest first so nested
// (overlapping) descendants subtract cleanly. A descendant whose text cannot be located
// (whitespace/normalization drift) is skipped, biasing toward keeping the parent.
function getOwnResidualText(parentText: string, descendants: BlockCandidate[]): string {
  const ordered = [...descendants].sort((left, right) => right.text.length - left.text.length);
  let residual = parentText;
  for (const descendant of ordered) {
    const index = residual.indexOf(descendant.text);
    if (index === -1) {
      continue;
    }
    residual = `${residual.slice(0, index)} ${residual.slice(index + descendant.text.length)}`;
  }
  return normalizeText(residual);
}
