/** Tunable, browser-only command endpointing policy. */
export const SILENCE_BASE_MS = 1400;
export const SILENCE_SHORT_COMMAND_MS = 1800;
export const RESTART_RECOVERY_GRACE_MS = 2200;

export function confirmedSilenceDelay(command) {
  const wordCount = String(command || '').trim().split(/\s+/).filter(Boolean).length;
  return wordCount < 3 ? SILENCE_SHORT_COMMAND_MS : SILENCE_BASE_MS;
}

/**
 * Recovery grace is valid only after a replacement recognizer is genuinely
 * running. An end event alone is never a command-completion signal.
 */
export function canDispatchAfterRecovery({ recognizerRunning, capturing, command }) {
  return Boolean(recognizerRunning && capturing && String(command || '').trim());
}
