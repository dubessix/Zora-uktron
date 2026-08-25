function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function primaryText(result) {
  return cleanText(result?.[0]?.transcript);
}

/**
 * Keeps result indexes for one browser recognition session.
 *
 * Web Speech interim hypotheses are replacements, not appended tokens. Storing
 * each result index lets callers rebuild a stable final prefix plus the latest
 * mutable interim suffix without duplicate words.
 */
export class RecognitionTranscriptBuffer {
  constructor() {
    this.segments = new Map();
  }

  reset() {
    this.segments.clear();
  }

  update(event) {
    const results = event?.results;
    if (!results) return this.snapshot();
    const firstChanged = Math.max(0, Number(event.resultIndex) || 0);

    for (let index = firstChanged; index < results.length; index += 1) {
      const result = results[index];
      this.segments.set(index, {
        text: primaryText(result),
        isFinal: Boolean(result?.isFinal),
      });
    }

    // A fresh recognition session/revision may expose fewer results. Remove
    // obsolete indexes so stale interim words cannot survive into a command.
    for (const index of this.segments.keys()) {
      if (index >= results.length) this.segments.delete(index);
    }
    return this.snapshot();
  }

  snapshot() {
    const ordered = [...this.segments.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, segment]) => segment)
      .filter((segment) => segment.text);

    // Chromium may return a finalized prefix and an interim hypothesis that
    // repeats that prefix: "open" + "open the calendar". Treat each segment
    // as a revision/continuation, not blindly as new words.
    const joinSegments = (segments) => segments.reduce(
      (text, segment) => mergeCommandText(text, segment.text),
      '',
    );
    const finalText = joinSegments(ordered.filter((segment) => segment.isFinal));
    const interimText = joinSegments(ordered.filter((segment) => !segment.isFinal));
    return {
      finalText,
      interimText,
      text: mergeCommandText(finalText, interimText),
    };
  }
}

/**
 * Join a preserved pre-restart command with text from a new recognition
 * session. Removes exact word-level overlap, avoiding a repeated phrase when a
 * browser repeats a little context after reconnecting.
 */
export function mergeCommandText(committedText, nextText) {
  const committed = cleanText(committedText);
  const next = cleanText(nextText);
  if (!committed) return next;
  if (!next) return committed;
  if (next === committed || committed.endsWith(next)) return committed;
  if (next.startsWith(committed)) return next;

  const left = committed.split(' ');
  const right = next.split(' ');
  const maximumOverlap = Math.min(left.length, right.length);
  for (let size = maximumOverlap; size > 0; size -= 1) {
    if (left.slice(-size).join(' ').toLowerCase() === right.slice(0, size).join(' ').toLowerCase()) {
      return [...left, ...right.slice(size)].join(' ');
    }
  }
  return `${committed} ${next}`;
}
