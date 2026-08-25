/**
 * Product wake aliases. Extend only from owner-approved recognition logs so
 * broadly spoken words cannot become accidental assistant activations.
 */
export const WAKE_ALIASES = Object.freeze([
  'hey ultron',
  'ultron',
  'ultran',
  'alt run',
]);

export function isWordCharacter(character) {
  return Boolean(character) && /[\p{L}\p{N}_]/u.test(character);
}

/**
 * Finds an alias only when both sides are non-word boundaries. Original-text
 * offsets are retained so a same-utterance command can start after the wake
 * phrase without guessing from a normalised transcript.
 */
export function matchesWakeWord(transcript, aliases = WAKE_ALIASES) {
  const original = String(transcript || '');
  const lower = original.toLowerCase();
  const orderedAliases = [...aliases].sort((left, right) => right.length - left.length);

  for (const alias of orderedAliases) {
    const phrase = String(alias).toLowerCase();
    let start = lower.indexOf(phrase);
    while (start >= 0) {
      const end = start + phrase.length;
      if (!isWordCharacter(lower[start - 1]) && !isWordCharacter(lower[end])) {
        return { matched: alias, start, end };
      }
      start = lower.indexOf(phrase, start + 1);
    }
  }
  return { matched: null, start: -1, end: -1 };
}

function alternativeText(result, index) {
  return String(result?.[index]?.transcript || '').trim();
}

/** Returns the normal primary transcript without mutating any command text. */
export function primaryTranscriptFromEvent(event) {
  const parts = [];
  for (let index = 0; index < event.results.length; index += 1) {
    const text = alternativeText(event.results[index], 0);
    if (text) parts.push(text);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Alternatives are considered only if the primary complete transcript has no
 * wake phrase. They are never used as alternative command text.
 */
export function findWakeCandidate(event, aliases = WAKE_ALIASES, maxAlternatives = 3) {
  const primary = primaryTranscriptFromEvent(event);
  const primaryWake = matchesWakeWord(primary, aliases);
  if (primaryWake.matched) {
    return { transcript: primary, wake: primaryWake, usedAlternative: false };
  }

  for (let resultIndex = 0; resultIndex < event.results.length; resultIndex += 1) {
    const result = event.results[resultIndex];
    const alternativeCount = Math.min(Number(result?.length) || 0, maxAlternatives);
    for (let alternativeIndex = 1; alternativeIndex < alternativeCount; alternativeIndex += 1) {
      const replacement = alternativeText(result, alternativeIndex);
      if (!matchesWakeWord(replacement, aliases).matched) continue;

      const parts = [];
      for (let index = 0; index < event.results.length; index += 1) {
        const text = index === resultIndex
          ? replacement
          : alternativeText(event.results[index], 0);
        if (text) parts.push(text);
      }
      const transcript = parts.join(' ').replace(/\s+/g, ' ').trim();
      const wake = matchesWakeWord(transcript, aliases);
      if (wake.matched) return { transcript, wake, usedAlternative: true };
    }
  }

  return { transcript: primary, wake: { matched: null, start: -1, end: -1 }, usedAlternative: false };
}
