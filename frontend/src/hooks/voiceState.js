/**
 * Authoritative browser-voice states.
 *
 * This module deliberately has no React or browser dependencies so its state
 * contracts can be tested deterministically before recognition-side effects
 * are introduced in useVoice.
 */
export const VOICE_STATES = Object.freeze({
  VOICE_OFF: 'VOICE_OFF',
  STARTING: 'STARTING',
  LISTENING: 'LISTENING',
  WAKE_DETECTED: 'WAKE_DETECTED',
  CAPTURING_COMMAND: 'CAPTURING_COMMAND',
  WAITING_FOR_SILENCE: 'WAITING_FOR_SILENCE',
  SENDING_COMMAND: 'SENDING_COMMAND',
  SPEAKING: 'SPEAKING',
  CONVERSATION_LISTENING: 'CONVERSATION_LISTENING',
  CONVERSATION_RECONNECTING: 'CONVERSATION_RECONNECTING',
  RECONNECTING: 'RECONNECTING',
  ERROR: 'ERROR',
});

const LISTENING_STATES = new Set([
  VOICE_STATES.LISTENING,
  VOICE_STATES.WAKE_DETECTED,
  VOICE_STATES.CAPTURING_COMMAND,
  VOICE_STATES.WAITING_FOR_SILENCE,
  VOICE_STATES.SPEAKING,
  VOICE_STATES.CONVERSATION_LISTENING,
]);

const WAKE_CAPTURE_STATES = new Set([
  VOICE_STATES.WAKE_DETECTED,
  VOICE_STATES.CAPTURING_COMMAND,
  VOICE_STATES.WAITING_FOR_SILENCE,
]);

const CONVERSATION_STATES = new Set([
  VOICE_STATES.WAKE_DETECTED,
  VOICE_STATES.CAPTURING_COMMAND,
  VOICE_STATES.WAITING_FOR_SILENCE,
  VOICE_STATES.SENDING_COMMAND,
  VOICE_STATES.SPEAKING,
  VOICE_STATES.CONVERSATION_LISTENING,
  VOICE_STATES.CONVERSATION_RECONNECTING,
]);

/** Return consumer-compatible flags from one authoritative state value. */
export function deriveVoiceFlags(voiceState) {
  return {
    isListening: LISTENING_STATES.has(voiceState),
    wakeDetected: WAKE_CAPTURE_STATES.has(voiceState),
    conversationActive: CONVERSATION_STATES.has(voiceState),
  };
}

/** Guard against accidental string states entering the UI. */
export function isVoiceState(value) {
  return Object.values(VOICE_STATES).includes(value);
}
