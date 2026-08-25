/** Browser-Web-Speech-only recognition configuration. */
export const DEFAULT_VOICE_LANGUAGE = 'en-IN';
export const MAX_RECOGNITION_ALTERNATIVES = 3;
export const CONTEXTUAL_PHRASES = Object.freeze([
  'Ultron',
  'Zora',
  'GitHub',
  'calendar',
  'reminder',
  'task',
  'weather',
  'terminal',
  'coding',
]);

export function resolveVoiceLanguage(requestedLanguage, environmentLanguage) {
  const requested = String(requestedLanguage || '').trim();
  if (requested) return requested;
  const configured = String(environmentLanguage || '').trim();
  return configured || DEFAULT_VOICE_LANGUAGE;
}

/**
 * Contextual phrase APIs are experimental and differ between browser versions.
 * Feature detection plus a guarded assignment lets supported browsers bias a
 * small product vocabulary while unsupported browsers keep normal recognition.
 */
export function applyContextualPhrases(recognition, PhraseConstructor) {
  if (!recognition || !('phrases' in recognition)) return false;
  try {
    recognition.phrases = typeof PhraseConstructor === 'function'
      ? CONTEXTUAL_PHRASES.map((phrase) => new PhraseConstructor(phrase, 5.0))
      : [...CONTEXTUAL_PHRASES];
    return true;
  } catch (_error) {
    return false;
  }
}

export function configureRecognition(recognition, { language, PhraseConstructor } = {}) {
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = MAX_RECOGNITION_ALTERNATIVES;
  recognition.lang = resolveVoiceLanguage(language);
  applyContextualPhrases(recognition, PhraseConstructor);
  return recognition;
}
