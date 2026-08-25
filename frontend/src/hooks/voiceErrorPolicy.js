/** Browser Web Speech error and bounded-restart policy. */
export const RESTART_BASE_MS = 500;
export const RESTART_MAX_MS = 4000;
export const RESTART_MAX_ATTEMPTS = 5;

const FATAL_MESSAGES = Object.freeze({
  'not-allowed': 'Microphone permission was denied.',
  'audio-capture': 'No microphone input is available.',
  'language-not-supported': 'Selected voice language is unavailable.',
  'bad-grammar': 'Browser speech grammar configuration is unavailable.',
});

export function getRestartDelay(attempt) {
  const safeAttempt = Math.max(0, Number(attempt) || 0);
  return Math.min(RESTART_BASE_MS * (2 ** safeAttempt), RESTART_MAX_MS);
}

export function classifyRecognitionError(errorCode) {
  if (errorCode === 'no-speech' || errorCode === 'aborted') {
    return { kind: 'silent', message: '' };
  }
  if (errorCode === 'network' || errorCode === 'service-not-allowed') {
    return { kind: 'recoverable', message: 'Speech recognition disconnected. Reconnecting…' };
  }
  return {
    kind: 'fatal',
    message: FATAL_MESSAGES[errorCode] || 'Voice recognition encountered an unrecoverable browser error.',
  };
}

export function restartExhausted(attempt) {
  return Number(attempt) >= RESTART_MAX_ATTEMPTS;
}
