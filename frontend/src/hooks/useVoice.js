import { useRef, useState, useCallback, useEffect } from 'react';
import { SpeechRecognitionLifecycle } from './speechRecognitionLifecycle';
import { deriveVoiceFlags, VOICE_STATES } from './voiceState';
import {
  MAX_RECOGNITION_ALTERNATIVES,
  configureRecognition,
  resolveVoiceLanguage,
} from './voiceRecognitionConfig';
import { findWakeCandidate } from './wakeWord';
import { RecognitionTranscriptBuffer, mergeCommandText } from './voiceTranscriptBuffer';
import {
  RESTART_RECOVERY_GRACE_MS,
  canDispatchAfterRecovery,
  confirmedSilenceDelay,
} from './voiceEndpointing';
import {
  classifyRecognitionError,
  getRestartDelay,
  restartExhausted,
} from './voiceErrorPolicy';

/**
 * Browser-native, wake-word voice control.
 *
 * This hook deliberately uses only the Web Speech API for recognition. Browser
 * speech models set the raw transcription ceiling; this layer improves the
 * experience around that ceiling by handling endpointing, wake-word recovery,
 * alternatives, bounded restarts, and truthful voice-state feedback.
 */

const WAKE_FOLLOW_UP_TIMEOUT_MS = 6000;
const HEALTHY_SESSION_RESET_MS = 20000;
const ENVIRONMENT_VOICE_LANGUAGE = import.meta.env.VITE_VOICE_LANG || '';

function cleanCommand(rawCommand) {
  return String(rawCommand || '')
    .replace(/^[\s,.:;!?-]+/, '')
    .replace(/^\s*(?:hey|hi|ok|okay|please)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export default function useVoice({ onCommand, onWake, enabled, language, isSpeaking = false }) {
  const [voiceState, setVoiceState] = useState(VOICE_STATES.VOICE_OFF);
  const [heardText, setHeardText] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const supported = typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  // Phase 1: one lifecycle owner prevents duplicate browser recognizers during
  // repeated starts and React 18 StrictMode effect replay.
  const lifecycleRef = useRef(null);
  const voiceStateRef = useRef(VOICE_STATES.VOICE_OFF);
  const languageRef = useRef(resolveVoiceLanguage(language, ENVIRONMENT_VOICE_LANGUAGE));
  const enabledRef = useRef(enabled);
  const onCommandRef = useRef(onCommand);
  const onWakeRef = useRef(onWake);
  const isSpeakingRef = useRef(isSpeaking);
  const bargeInHandledRef = useRef(false);
  const capturingRef = useRef(false);
  const captureTextRef = useRef('');
  const committedCommandTextRef = useRef('');
  const transcriptBufferRef = useRef(new RecognitionTranscriptBuffer());
  const captureSessionRef = useRef(0);
  const wakeEndRef = useRef(0);
  const recognitionSessionRef = useRef(0);
  const stagnantEventsRef = useRef(0);
  const fatalRef = useRef(false);
  const restartAttemptRef = useRef(0);
  const restartTimerRef = useRef(null);
  const healthyTimerRef = useRef(null);
  const silenceTimerRef = useRef(null);
  const recoveryGraceTimerRef = useRef(null);
  const wakeTimerRef = useRef(null);
  const dispatchingRef = useRef(false);
  const dispatchRef = useRef(() => {});
  const restartRef = useRef(() => {});

  const effectiveLanguage = resolveVoiceLanguage(language, ENVIRONMENT_VOICE_LANGUAGE);
  const { isListening, wakeDetected, conversationActive } = deriveVoiceFlags(voiceState);

  const transitionVoiceState = useCallback((nextState) => {
    voiceStateRef.current = nextState;
    setVoiceState(nextState);
  }, []);

  enabledRef.current = enabled;
  onCommandRef.current = onCommand;
  onWakeRef.current = onWake;
  isSpeakingRef.current = isSpeaking;
  languageRef.current = effectiveLanguage;

  const clearTimer = useCallback((ref) => {
    if (ref.current) {
      clearTimeout(ref.current);
      ref.current = null;
    }
  }, []);

  const clearCaptureTimers = useCallback(() => {
    clearTimer(silenceTimerRef);
    clearTimer(recoveryGraceTimerRef);
    clearTimer(wakeTimerRef);
  }, [clearTimer]);

  const resetCapture = useCallback((clearHeardText = false, preserveDispatchLock = false) => {
    capturingRef.current = false;
    captureTextRef.current = '';
    committedCommandTextRef.current = '';
    transcriptBufferRef.current.reset();
    wakeEndRef.current = 0;
    stagnantEventsRef.current = 0;
    if (!preserveDispatchLock) dispatchingRef.current = false;
    clearCaptureTimers();
    if (voiceStateRef.current !== VOICE_STATES.VOICE_OFF && voiceStateRef.current !== VOICE_STATES.ERROR) {
      const flags = deriveVoiceFlags(voiceStateRef.current);
      transitionVoiceState(flags.conversationActive
        ? VOICE_STATES.CONVERSATION_LISTENING
        : VOICE_STATES.LISTENING);
    }
    if (clearHeardText) setHeardText('');
  }, [clearCaptureTimers, transitionVoiceState]);

  const scheduleRestart = useCallback((reason = 'recognition ended') => {
    if (!enabledRef.current || fatalRef.current || restartTimerRef.current) return;
    if (restartExhausted(restartAttemptRef.current)) {
      fatalRef.current = true;
      transitionVoiceState(VOICE_STATES.ERROR);
      setVoiceError('Voice recognition could not restart.');
      return;
    }

    transitionVoiceState(deriveVoiceFlags(voiceStateRef.current).conversationActive
      ? VOICE_STATES.CONVERSATION_RECONNECTING
      : VOICE_STATES.RECONNECTING);
    const delay = getRestartDelay(restartAttemptRef.current);
    restartAttemptRef.current += 1;
    restartTimerRef.current = setTimeout(() => {
      restartTimerRef.current = null;
      if (!enabledRef.current || fatalRef.current || !lifecycleRef.current) return;
      try {
        lifecycleRef.current.start();
      } catch (error) {
        // The lifecycle treats InvalidStateError as an existing active session.
        // All other failures remain bounded by this one restart policy.
        if (error?.name !== 'InvalidStateError') restartRef.current(reason);
      }
    }, delay);
  }, [transitionVoiceState]);
  restartRef.current = scheduleRestart;

  const dispatch = useCallback((rawCommand) => {
    if (dispatchingRef.current) return false;
    const command = cleanCommand(rawCommand);
    if (!command) {
      resetCapture(false);
      return false;
    }

    // A timer, explicit stop, and delayed browser event can race. Claim the
    // turn before invoking the parent so this exact command is sent once.
    dispatchingRef.current = true;
    resetCapture(false, true);
    transitionVoiceState(VOICE_STATES.SENDING_COMMAND);
    setHeardText(command);
    onCommandRef.current?.(command);

    // Clear browser result history after every completed command. The lifecycle
    // retains the one recognizer instance, so its later restart cannot create a
    // duplicate recognizer during a close/start race.
    if (enabledRef.current) lifecycleRef.current?.abortForFreshSession();
    return true;
  }, [resetCapture, transitionVoiceState]);
  dispatchRef.current = dispatch;

  const armWakeExpiry = useCallback(() => {
    clearTimer(wakeTimerRef);
    wakeTimerRef.current = setTimeout(() => {
      if (capturingRef.current && !captureTextRef.current.trim()) resetCapture(false);
    }, WAKE_FOLLOW_UP_TIMEOUT_MS);
  }, [clearTimer, resetCapture]);

  const armSilenceFlush = useCallback((command) => {
    clearTimer(silenceTimerRef);
    silenceTimerRef.current = setTimeout(() => {
      if (capturingRef.current && captureTextRef.current.trim()) {
        dispatchRef.current(captureTextRef.current);
      }
    }, confirmedSilenceDelay(command));
  }, [clearTimer]);

  const armRestartRecoveryGrace = useCallback(() => {
    clearTimer(recoveryGraceTimerRef);
    recoveryGraceTimerRef.current = setTimeout(() => {
      // Do not turn a failed recovery into a partial command. A successful new
      // recognizer plus a continued quiet window is the required confirmation.
      if (canDispatchAfterRecovery({
        recognizerRunning: lifecycleRef.current?.running,
        capturing: capturingRef.current,
        command: captureTextRef.current,
      })) {
        dispatchRef.current(captureTextRef.current);
      }
    }, RESTART_RECOVERY_GRACE_MS);
  }, [clearTimer]);

  const beginCommandCapture = useCallback((transcript, wakeEnd = 0) => {
    capturingRef.current = true;
    captureSessionRef.current = recognitionSessionRef.current;
    wakeEndRef.current = wakeEnd;
    captureTextRef.current = '';
    committedCommandTextRef.current = '';
    dispatchingRef.current = false;
    stagnantEventsRef.current = 0;
    transitionVoiceState(wakeEnd > 0 ? VOICE_STATES.WAKE_DETECTED : VOICE_STATES.CAPTURING_COMMAND);

    const sameUtteranceCommand = String(transcript || '')
      .slice(wakeEnd)
      .replace(/^[\s,.:;!?-]+/, '')
      .trim();
    if (!sameUtteranceCommand) {
      armWakeExpiry();
      return;
    }

    captureTextRef.current = sameUtteranceCommand;
    setHeardText(sameUtteranceCommand);
    transitionVoiceState(VOICE_STATES.WAITING_FOR_SILENCE);
    armSilenceFlush(sameUtteranceCommand);
  }, [armSilenceFlush, armWakeExpiry, transitionVoiceState]);

  const processResult = useCallback((event) => {
    const sessionSnapshot = transcriptBufferRef.current.update(event);
    const primaryTranscript = sessionSnapshot.text;
    if (!primaryTranscript) return;

    // A successful browser result proves the current recognition session is
    // usable. Confidence stays informational: it never approves/rejects a
    // command and alternatives are considered only by findWakeCandidate().
    restartAttemptRef.current = 0;

    if (capturingRef.current) {
      const commandCandidate = captureSessionRef.current === recognitionSessionRef.current
        ? primaryTranscript.slice(wakeEndRef.current)
        : primaryTranscript;
      const cleanCandidate = commandCandidate.replace(/^[\s,.:;!?-]+/, '').trim();
      const completeCandidate = mergeCommandText(committedCommandTextRef.current, cleanCandidate);

      if (completeCandidate) {
        if (completeCandidate === captureTextRef.current) {
          stagnantEventsRef.current += 1;
        } else {
          captureTextRef.current = completeCandidate;
          stagnantEventsRef.current = 0;
          setHeardText(completeCandidate);
        }
        clearTimer(wakeTimerRef);
        clearTimer(recoveryGraceTimerRef);
        // New browser words always reset the confirmed-silence deadline. A
        // final result is content only; it can never dispatch by itself.
        transitionVoiceState(VOICE_STATES.WAITING_FOR_SILENCE);
        armSilenceFlush(captureTextRef.current);
      } else {
        armWakeExpiry();
      }
      return;
    }

    const candidate = findWakeCandidate(event, undefined, MAX_RECOGNITION_ALTERNATIVES);

    // The recognizer remains live while TTS plays, but only a confirmed wake
    // phrase may interrupt it. Conversation mode is deliberately suspended
    // here so ordinary room sound cannot become an implicit command.
    if (isSpeakingRef.current) {
      if (!candidate.wake.matched) return;
      if (!bargeInHandledRef.current) {
        bargeInHandledRef.current = true;
        onWakeRef.current?.();
      }
      setHeardText(`Wake word detected: ${candidate.wake.matched}`);
      beginCommandCapture(candidate.transcript, candidate.wake.end);
      return;
    }

    // After a confirmed wake, conversation mode permits later turns without
    // repeating Ultron. Before that point, no plain speech becomes a command.
    if (deriveVoiceFlags(voiceStateRef.current).conversationActive) {
      beginCommandCapture(primaryTranscript);
      return;
    }

    if (!candidate.wake.matched) return;
    setHeardText(`Wake word detected: ${candidate.wake.matched}`);
    beginCommandCapture(candidate.transcript, candidate.wake.end);
  }, [armSilenceFlush, armWakeExpiry, beginCommandCapture, clearTimer, transitionVoiceState]);

  const start = useCallback(() => {
    if (typeof window === 'undefined') return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      fatalRef.current = true;
      transitionVoiceState(VOICE_STATES.ERROR);
      setVoiceError('Voice recognition is unavailable in this browser.');
      return;
    }

    if (!lifecycleRef.current?.running && !lifecycleRef.current?.startRequested) {
      transitionVoiceState(VOICE_STATES.STARTING);
    }

    if (!lifecycleRef.current) {
      lifecycleRef.current = new SpeechRecognitionLifecycle({
        createRecognizer: () => new SpeechRecognition(),
        configureRecognizer: (recognition, isCurrent) => {
          configureRecognition(recognition, {
            language: languageRef.current,
            PhraseConstructor: window.SpeechRecognitionPhrase || window.webkitSpeechRecognitionPhrase,
          });

          recognition.onstart = () => {
            if (!isCurrent() || !lifecycleRef.current?.markStarted(recognition)) return;
            recognitionSessionRef.current += 1;
            transitionVoiceState(capturingRef.current
              ? VOICE_STATES.WAITING_FOR_SILENCE
              : isSpeakingRef.current
                ? VOICE_STATES.SPEAKING
                : deriveVoiceFlags(voiceStateRef.current).conversationActive
                  ? VOICE_STATES.CONVERSATION_LISTENING
                  : VOICE_STATES.LISTENING);
            setVoiceError('');
            clearTimer(healthyTimerRef);
            healthyTimerRef.current = setTimeout(() => {
              restartAttemptRef.current = 0;
            }, HEALTHY_SESSION_RESET_MS);
          };

          recognition.onresult = (event) => {
            if (!isCurrent()) return;
            processResult(event);
          };

          recognition.onerror = (event) => {
            if (!isCurrent()) return;
            const policy = classifyRecognitionError(event.error);
            if (policy.kind === 'silent') return;

            if (policy.kind === 'fatal') {
              fatalRef.current = true;
              clearTimer(restartTimerRef);
              transitionVoiceState(VOICE_STATES.ERROR);
              setVoiceError(policy.message);
              lifecycleRef.current?.abortForFreshSession();
              return;
            }

            // Network/service failures are visible but recoverable. Schedule
            // first, then end the unhealthy session; onend sees the pending
            // timer and cannot create a duplicate retry.
            transitionVoiceState(VOICE_STATES.RECONNECTING);
            setVoiceError(policy.message);
            scheduleRestart(event.error);
            lifecycleRef.current?.abortForFreshSession();
          };

          recognition.onend = () => {
            if (!isCurrent() || !lifecycleRef.current?.markEnded(recognition)) return;
            clearTimer(healthyTimerRef);
            if (fatalRef.current) return;
            transitionVoiceState(deriveVoiceFlags(voiceStateRef.current).conversationActive
              ? VOICE_STATES.CONVERSATION_RECONNECTING
              : VOICE_STATES.RECONNECTING);

            if (capturingRef.current && captureTextRef.current.trim()) {
              // An end event means only that the browser service disconnected.
              // Preserve every captured word and restart; never flush a command
              // merely because Chrome/Edge split a recognition session.
              committedCommandTextRef.current = captureTextRef.current;
              transcriptBufferRef.current.reset();
              captureSessionRef.current = -1;
              wakeEndRef.current = 0;
              clearTimer(silenceTimerRef);
              armRestartRecoveryGrace();
              scheduleRestart('recognition ended during command');
              return;
            }
            transcriptBufferRef.current.reset();
            scheduleRestart('recognition ended');
          };
        },
      });
    }

    try {
      lifecycleRef.current.start();
    } catch (error) {
      if (error?.name !== 'InvalidStateError') {
        transitionVoiceState(VOICE_STATES.ERROR);
        setVoiceError('Voice recognition could not start in this browser.');
        scheduleRestart('initial start failed');
      }
    }
  }, [armRestartRecoveryGrace, clearTimer, processResult, scheduleRestart, transitionVoiceState]);

  const stop = useCallback(() => {
    // Manual mic-off is an explicit owner decision to finish the current turn.
    // Claim-and-dispatch once before teardown; browser end events are ignored
    // after lifecycle.dispose() invalidates this recognizer generation.
    if (capturingRef.current && captureTextRef.current.trim()) {
      dispatch(captureTextRef.current);
    }
    clearCaptureTimers();
    clearTimer(restartTimerRef);
    clearTimer(healthyTimerRef);
    // Invalidate the current recognizer before aborting it. Any delayed
    // callbacks emitted by a browser during cleanup fail lifecycle.isCurrent()
    // and cannot revive a manually stopped or StrictMode-replaced session.
    lifecycleRef.current?.dispose();
    resetCapture(true);
    transitionVoiceState(VOICE_STATES.VOICE_OFF);
  }, [clearCaptureTimers, clearTimer, dispatch, resetCapture, transitionVoiceState]);

  // A future settings UI can pass a different language without reaching into
  // hook internals. Browsers apply a changed language on their next session.
  useEffect(() => {
    const recognizer = lifecycleRef.current?.recognizer;
    if (recognizer && recognizer.lang !== effectiveLanguage) recognizer.lang = effectiveLanguage;
  }, [effectiveLanguage]);

  // TTS is owned by App.jsx, but its real playback state drives the hook. The
  // recognizer stays active during speech so a confirmed wake phrase can barge
  // in; it is never aborted merely because Ultron is talking.
  useEffect(() => {
    if (isSpeaking) {
      bargeInHandledRef.current = false;
      if (!capturingRef.current) transitionVoiceState(VOICE_STATES.SPEAKING);
      return;
    }
    if (voiceStateRef.current === VOICE_STATES.SPEAKING) {
      transitionVoiceState(deriveVoiceFlags(voiceStateRef.current).conversationActive
        ? VOICE_STATES.CONVERSATION_LISTENING
        : VOICE_STATES.LISTENING);
    }
  }, [isSpeaking, transitionVoiceState]);

  // The microphone stays armed for the full UI session by default. It stops
  // only when the owner presses the mic control, disables the page, or unmounts.
  useEffect(() => {
    if (enabled) {
      fatalRef.current = false;
      start();
    } else {
      stop();
    }
    return () => { stop(); };
  }, [enabled, start, stop]);

  return {
    isListening,
    wakeDetected,
    conversationActive,
    voiceState,
    heardText,
    voiceError,
    supported,
    start,
    stop,
  };
}
