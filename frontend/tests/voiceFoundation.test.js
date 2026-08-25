import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechRecognitionLifecycle } from '../src/hooks/speechRecognitionLifecycle.js';
import { VOICE_STATES, deriveVoiceFlags, isVoiceState } from '../src/hooks/voiceState.js';
import {
  CONTEXTUAL_PHRASES,
  MAX_RECOGNITION_ALTERNATIVES,
  configureRecognition,
  resolveVoiceLanguage,
} from '../src/hooks/voiceRecognitionConfig.js';
import { WAKE_ALIASES, findWakeCandidate, matchesWakeWord } from '../src/hooks/wakeWord.js';
import { RecognitionTranscriptBuffer, mergeCommandText } from '../src/hooks/voiceTranscriptBuffer.js';
import {
  RESTART_RECOVERY_GRACE_MS,
  SILENCE_BASE_MS,
  SILENCE_SHORT_COMMAND_MS,
  canDispatchAfterRecovery,
  confirmedSilenceDelay,
} from '../src/hooks/voiceEndpointing.js';
import {
  RESTART_BASE_MS,
  RESTART_MAX_ATTEMPTS,
  RESTART_MAX_MS,
  classifyRecognitionError,
  getRestartDelay,
  restartExhausted,
} from '../src/hooks/voiceErrorPolicy.js';

class FakeRecognition {
  constructor() {
    this.startCalls = 0;
    this.abortCalls = 0;
    this.onstart = null;
    this.onend = null;
  }

  start() {
    this.startCalls += 1;
  }

  abort() {
    this.abortCalls += 1;
  }

  emitStart() {
    this.onstart?.();
  }

  emitEnd() {
    this.onend?.();
  }
}

function makeLifecycle() {
  const instances = [];
  const activeCallbacks = [];
  const lifecycle = new SpeechRecognitionLifecycle({
    createRecognizer: () => {
      const instance = new FakeRecognition();
      instances.push(instance);
      return instance;
    },
    configureRecognizer: (recognizer, isCurrent) => {
      activeCallbacks.push({ recognizer, isCurrent });
      recognizer.onstart = () => lifecycle.markStarted(recognizer);
      recognizer.onend = () => lifecycle.markEnded(recognizer);
    },
  });
  return { lifecycle, instances, activeCallbacks };
}

test('voice flags are derived from one authoritative state value', () => {
  assert.equal(isVoiceState(VOICE_STATES.CAPTURING_COMMAND), true);
  assert.equal(isVoiceState('invented-state'), false);

  assert.deepEqual(deriveVoiceFlags(VOICE_STATES.LISTENING), {
    isListening: true,
    wakeDetected: false,
    conversationActive: false,
  });
  assert.deepEqual(deriveVoiceFlags(VOICE_STATES.WAITING_FOR_SILENCE), {
    isListening: true,
    wakeDetected: true,
    conversationActive: true,
  });
  assert.deepEqual(deriveVoiceFlags(VOICE_STATES.SPEAKING), {
    isListening: true,
    wakeDetected: false,
    conversationActive: true,
  });
  assert.deepEqual(deriveVoiceFlags(VOICE_STATES.CONVERSATION_RECONNECTING), {
    isListening: false,
    wakeDetected: false,
    conversationActive: true,
  });
  assert.deepEqual(deriveVoiceFlags(VOICE_STATES.ERROR), {
    isListening: false,
    wakeDetected: false,
    conversationActive: false,
  });
});

test('browser recognition configuration resolves language and remains Web-Speech-only', () => {
  assert.equal(resolveVoiceLanguage('en-US', 'en-IN'), 'en-US');
  assert.equal(resolveVoiceLanguage('', 'en-GB'), 'en-GB');
  assert.equal(resolveVoiceLanguage('', ''), 'en-IN');

  const recognition = {};
  configureRecognition(recognition, { language: 'en-IN' });
  assert.equal(recognition.continuous, true);
  assert.equal(recognition.interimResults, true);
  assert.equal(recognition.maxAlternatives, MAX_RECOGNITION_ALTERNATIVES);
  assert.equal(recognition.lang, 'en-IN');

  const phraseRecognition = { phrases: null };
  class FakePhrase {
    constructor(phrase, boost) {
      this.phrase = phrase;
      this.boost = boost;
    }
  }
  configureRecognition(phraseRecognition, { language: 'en-IN', PhraseConstructor: FakePhrase });
  assert.equal(phraseRecognition.phrases.length, CONTEXTUAL_PHRASES.length);
  assert.equal(phraseRecognition.phrases[0].phrase, 'Ultron');
  assert.equal(phraseRecognition.phrases[0].boost, 5.0);
});

test('wake aliases require word boundaries and alternatives only rescue wake matching', () => {
  assert.deepEqual(WAKE_ALIASES, ['hey ultron', 'ultron', 'ultran', 'alt run']);
  assert.equal(matchesWakeWord('Please ultron show tasks').matched, 'ultron');
  assert.equal(matchesWakeWord('ultronic status').matched, null);

  const primaryWake = findWakeCandidate({
    results: [{ 0: { transcript: 'Ultron show my tasks' }, length: 1 }],
  });
  assert.equal(primaryWake.usedAlternative, false);
  assert.equal(primaryWake.wake.matched, 'ultron');
  assert.equal(primaryWake.transcript, 'Ultron show my tasks');

  const alternativeWake = findWakeCandidate({
    results: [{
      0: { transcript: 'all turn show calendar' },
      1: { transcript: 'Ultron show calendar' },
      length: 2,
    }],
  });
  assert.equal(alternativeWake.usedAlternative, true);
  assert.equal(alternativeWake.wake.matched, 'ultron');
  assert.equal(alternativeWake.transcript, 'Ultron show calendar');

  const noWake = findWakeCandidate({
    results: [{ 0: { transcript: 'show my tasks' }, length: 1 }],
  });
  assert.equal(noWake.wake.matched, null);
});

test('transcript buffer replaces interim hypotheses and preserves final text without duplicates', () => {
  const buffer = new RecognitionTranscriptBuffer();
  let snapshot = buffer.update({
    resultIndex: 0,
    results: [{ 0: { transcript: 'Ultron create a' }, isFinal: false, length: 1 }],
  });
  assert.deepEqual(snapshot, {
    finalText: '',
    interimText: 'Ultron create a',
    text: 'Ultron create a',
  });

  snapshot = buffer.update({
    resultIndex: 0,
    results: [{ 0: { transcript: 'Ultron create a task' }, isFinal: false, length: 1 }],
  });
  assert.equal(snapshot.text, 'Ultron create a task');
  assert.equal(snapshot.text.includes('Ultron create a Ultron'), false);

  snapshot = buffer.update({
    resultIndex: 0,
    results: [
      { 0: { transcript: 'Ultron create a task' }, isFinal: true, length: 1 },
      { 0: { transcript: 'for tomorrow' }, isFinal: false, length: 1 },
    ],
  });
  assert.deepEqual(snapshot, {
    finalText: 'Ultron create a task',
    interimText: 'for tomorrow',
    text: 'Ultron create a task for tomorrow',
  });

  // Chrome can finalize a prefix, then repeat the final word at the beginning
  // of the next interim result. This is the reported "open open open" path.
  const repeatedPrefix = new RecognitionTranscriptBuffer();
  snapshot = repeatedPrefix.update({
    resultIndex: 0,
    results: [
      { 0: { transcript: 'Ultron open' }, isFinal: true, length: 1 },
      { 0: { transcript: 'open the calendar' }, isFinal: false, length: 1 },
    ],
  });
  assert.deepEqual(snapshot, {
    finalText: 'Ultron open',
    interimText: 'open the calendar',
    text: 'Ultron open the calendar',
  });

  snapshot = repeatedPrefix.update({
    resultIndex: 1,
    results: [
      { 0: { transcript: 'Ultron open' }, isFinal: true, length: 1 },
      { 0: { transcript: 'open the calendar' }, isFinal: true, length: 1 },
    ],
  });
  assert.equal(snapshot.finalText, 'Ultron open the calendar');
  assert.equal(snapshot.text, 'Ultron open the calendar');

  assert.equal(
    mergeCommandText('create a task for tomorrow', 'for tomorrow at 9 AM'),
    'create a task for tomorrow at 9 AM',
  );
  assert.equal(
    mergeCommandText('create a task', 'with a reminder'),
    'create a task with a reminder',
  );
});

test('confirmed silence has conservative timing and recovery never dispatches from end alone', () => {
  assert.equal(confirmedSilenceDelay('open calendar'), SILENCE_SHORT_COMMAND_MS);
  assert.equal(confirmedSilenceDelay('Ultron create a task for tomorrow morning'), SILENCE_BASE_MS);
  assert.equal(SILENCE_BASE_MS, 1400);
  assert.equal(SILENCE_SHORT_COMMAND_MS, 1800);
  assert.equal(RESTART_RECOVERY_GRACE_MS, 2200);

  assert.equal(canDispatchAfterRecovery({
    recognizerRunning: false,
    capturing: true,
    command: 'create a task',
  }), false);
  assert.equal(canDispatchAfterRecovery({
    recognizerRunning: true,
    capturing: false,
    command: 'create a task',
  }), false);
  assert.equal(canDispatchAfterRecovery({
    recognizerRunning: true,
    capturing: true,
    command: '',
  }), false);
  assert.equal(canDispatchAfterRecovery({
    recognizerRunning: true,
    capturing: true,
    command: 'create a task',
  }), true);
});

test('restart preservation merges a continued command exactly once', () => {
  const firstSession = new RecognitionTranscriptBuffer();
  const first = firstSession.update({
    resultIndex: 0,
    results: [{ 0: { transcript: 'Ultron create a task' }, isFinal: true, length: 1 }, {
      0: { transcript: 'for tomorrow' }, isFinal: false, length: 1 }],
  });
  const preservedCommand = first.text.replace(/^Ultron\s+/i, '');
  firstSession.reset(); // mirrors an unexpected recognizer onend

  const replacementSession = new RecognitionTranscriptBuffer();
  const continuation = replacementSession.update({
    resultIndex: 0,
    results: [{ 0: { transcript: 'for tomorrow at 9 AM' }, isFinal: false, length: 1 }],
  });
  assert.equal(
    mergeCommandText(preservedCommand, continuation.text),
    'create a task for tomorrow at 9 AM',
  );
});

test('error policy distinguishes silent, recoverable, and terminal browser failures', () => {
  assert.deepEqual(classifyRecognitionError('no-speech'), { kind: 'silent', message: '' });
  assert.deepEqual(classifyRecognitionError('aborted'), { kind: 'silent', message: '' });
  assert.deepEqual(classifyRecognitionError('network'), {
    kind: 'recoverable',
    message: 'Speech recognition disconnected. Reconnecting…',
  });
  assert.equal(classifyRecognitionError('service-not-allowed').kind, 'recoverable');
  assert.deepEqual(classifyRecognitionError('not-allowed'), {
    kind: 'fatal',
    message: 'Microphone permission was denied.',
  });
  assert.equal(classifyRecognitionError('audio-capture').message, 'No microphone input is available.');
  assert.equal(classifyRecognitionError('language-not-supported').message, 'Selected voice language is unavailable.');
  assert.equal(classifyRecognitionError('bad-grammar').message, 'Browser speech grammar configuration is unavailable.');

  assert.equal(RESTART_BASE_MS, 500);
  assert.equal(RESTART_MAX_MS, 4000);
  assert.equal(RESTART_MAX_ATTEMPTS, 5);
  assert.deepEqual([0, 1, 2, 3, 4].map(getRestartDelay), [500, 1000, 2000, 4000, 4000]);
  assert.equal(restartExhausted(4), false);
  assert.equal(restartExhausted(5), true);
});

test('duplicate start requests reuse one recognizer and one browser start call', () => {
  const { lifecycle, instances } = makeLifecycle();
  const first = lifecycle.start();
  const second = lifecycle.start();

  assert.equal(first.started, true);
  assert.equal(second.started, false);
  assert.equal(second.reason, 'already-active');
  assert.equal(instances.length, 1);
  assert.equal(instances[0].startCalls, 1);

  instances[0].emitStart();
  assert.equal(lifecycle.running, true);
});

test('the same recognizer restarts after its end event without creating a duplicate', () => {
  const { lifecycle, instances } = makeLifecycle();
  lifecycle.start();
  const recognizer = instances[0];
  recognizer.emitStart();
  recognizer.emitEnd();

  const restart = lifecycle.start();
  assert.equal(restart.started, true);
  assert.equal(instances.length, 1);
  assert.equal(recognizer.startCalls, 2);
});

test('StrictMode-style dispose then start invalidates late callbacks from the old recognizer', () => {
  const { lifecycle, instances, activeCallbacks } = makeLifecycle();
  lifecycle.start();
  const oldRecognizer = instances[0];
  const oldCallback = activeCallbacks[0];
  lifecycle.dispose();

  lifecycle.start();
  const newRecognizer = instances[1];
  assert.equal(instances.length, 2);
  assert.equal(oldRecognizer.abortCalls, 1);
  assert.equal(oldCallback.isCurrent(), false);

  // A delayed old callback cannot mark the new session as running.
  oldRecognizer.emitStart();
  assert.equal(lifecycle.recognizer, newRecognizer);
  assert.equal(lifecycle.running, false);

  newRecognizer.emitStart();
  assert.equal(lifecycle.running, true);
});

test('abortForFreshSession retains the same instance for a later restart', () => {
  const { lifecycle, instances } = makeLifecycle();
  lifecycle.start();
  const recognizer = instances[0];
  recognizer.emitStart();

  assert.equal(lifecycle.abortForFreshSession(), true);
  assert.equal(recognizer.abortCalls, 1);
  assert.equal(lifecycle.running, false);

  lifecycle.start();
  assert.equal(instances.length, 1);
  assert.equal(recognizer.startCalls, 2);
});
