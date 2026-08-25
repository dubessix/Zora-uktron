# Browser Web Speech Voice Rebuild — Implementation Plan

## Status

- **Phase 0 — complete:** deterministic browser-voice foundation tests added.
- **Phase 1 — complete:** one-recognizer lifecycle owner is integrated into `useVoice`.
- **Phase 2 — complete:** browser-only recognition configuration, runtime language input, contextual phrase feature detection, and alternatives policy are added.
- **Phase 3 — complete:** conservative word-boundary wake aliases, wake-only alternative matching, and conversation-state transitions are added.
- **Phase 4 — complete:** session-indexed transcript buffering and preserved cross-session command text are added.
- **Phase 5 — complete:** only the confirmed silence timer or an explicit manual stop can dispatch; `onend` now preserves and restarts instead of flushing.
- **Phase 6 — complete:** browser errors have a bounded, visible restart policy with truthful terminal states.
- **Phase 7 — complete:** real Audio playback state drives wake-word barge-in; the separate microphone meter is removed.
- **Phase 8 — complete:** expanded deterministic browser-voice tests cover errors, endpointing, buffers, lifecycle, and TTS wiring.
- **Phase 9 — not started:** owner-hardware Chrome/Edge acceptance testing remains pending.

## Fixed scope

The voice-input implementation must use the browser-native `SpeechRecognition` / `webkitSpeechRecognition` API only.

It must **not** add:

- Whisper or whisper.cpp;
- Vosk;
- any downloaded/local STT model;
- any external STT API, SDK, key, or service;
- a second STT engine;
- a separate `getUserMedia`/`AnalyserNode` audio meter during this rebuild.

Target runtime: Chrome/Edge on the owner's 8 GB dual-core laptop. The default recognition language is `en-IN`.

## Product promise

Do not promise that a browser service can never disconnect. Promise this instead:

> The application must never silently discard recognised text, must never send a command solely because a browser result is `isFinal` or an `end` event fires, must never fabricate a command, and must show an honest state when recognition is unavailable.

The browser documentation defines `end` as the recognition service disconnecting, not as proof that a human finished a sentence. SpeechRecognition support is also not universal. See:

- https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition
- https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/end_event
- https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API

## Current project integration points

- `frontend/src/hooks/useVoice.js` owns browser recognition.
- `frontend/src/components/AppShell.jsx` creates the hook and owns the microphone control.
- `frontend/src/App.jsx` owns `stopSpeaking()` and `speakResponse()`.

The current TTS stop function is in `App.jsx`, not in `useVoice.js`. Immediate wake-word barge-in therefore requires a small callback path:

```text
App.stopSpeaking
  -> AppShell.onVoiceWake
  -> useVoice.onWake
```

This is necessary UI wiring, not a new TTS or backend implementation.

## Contradictions resolved before implementation

### 1. `onend` must not flush a pending command immediately

The supplied requirements contained both of these claims:

- only confirmed silence or an explicit manual stop may dispatch;
- a pending command should flush immediately on `onend`.

They conflict. The safe rule is:

> `onend` preserves the pending buffer and restarts recognition. It does not dispatch by itself.

Reason: a browser may emit `end` during a short internal split. Immediate flush is exactly how a command can be cut in the middle.

If there is a non-empty pending buffer on `onend`:

1. preserve the stable text;
2. enter `RECONNECTING`;
3. start one bounded restart sequence;
4. give the next session a recovery grace window;
5. reset the normal silence timer whenever new text arrives;
6. dispatch only after the silence deadline actually expires;
7. if recovery finally fails, retain the text in the visible `heardText` state and show an honest terminal error; do not silently dispatch or discard it.

An explicit manual microphone stop is different: the user asked to end the turn, so the hook may flush one non-empty pending command exactly once before fully stopping.

### 2. Conversation mode needs an additional state

The requested behaviour says that after one wake word, subsequent turns are implicit commands until the owner turns the mic off. That cannot be derived correctly from the original state list if every response returns to plain `LISTENING`.

Use these explicit states:

```text
VOICE_OFF
STARTING
LISTENING                 // wake word required
WAKE_DETECTED             // wake word confirmed, waiting for command
CAPTURING_COMMAND
WAITING_FOR_SILENCE
SENDING_COMMAND
SPEAKING                  // parent reports TTS active; wake word still required
CONVERSATION_LISTENING    // conversation active; wake no longer needed
RECONNECTING
ERROR
```

Derived return values:

- `isListening`: true only when the recognizer is actually running in a listening/capture state.
- `wakeDetected`: true only in `WAKE_DETECTED`, `CAPTURING_COMMAND`, and `WAITING_FOR_SILENCE` for a wake-required turn.
- `conversationActive`: true from the first confirmed wake until manual stop, including `CONVERSATION_LISTENING` and `SPEAKING`.
- `voiceState`: the authoritative state string for UI rendering.

Keep the existing public return values and add `voiceState`. Do not maintain separate booleans that can drift from the state machine.

### 3. TTS barge-in requires a parent callback and has an echo risk

The microphone remains live while TTS plays, as requested. On a confirmed wake word while speaking, invoke `onWake()` immediately so `App.jsx` calls `stopSpeaking()`.

Browser SpeechRecognition does not expose its microphone constraints, so the hook cannot guarantee echo cancellation. Laptop speakers can make the assistant hear its own voice. Therefore:

- require a confirmed wake phrase before stopping TTS;
- never stop TTS from generic sound alone;
- test with laptop speakers and headphones;
- keep a user-visible `Barge-in` setting available for later if speaker echo proves unacceptable.

## Stable hook interface

Retain the existing public shape and add only the required state value:

```js
useVoice({
  enabled,
  onCommand,
  onWake,       // optional; called once after confirmed wake while TTS is active
  isSpeaking,   // optional; supplied by App's real audio playback state
  language,     // optional; defaults to VITE_VOICE_LANG || 'en-IN'
})

// returns
{
  isListening,
  wakeDetected,
  conversationActive,
  heardText,
  voiceError,
  supported,
  voiceState,
  start,
  stop,
}
```

`isSpeaking` must come from actual audio playback events, not a fixed timeout. This is a small parent-state correction required to make the `SPEAKING` state truthful.

## Tunable constants

Place all behaviour tuning in one documented block at the top of `useVoice.js`.

```text
DEFAULT_LANGUAGE            en-IN
MAX_ALTERNATIVES            3
SILENCE_BASE_MS             1400
SILENCE_SHORT_COMMAND_MS    1800   // fewer than three words
RESTART_BASE_MS             500
RESTART_MAX_MS              4000
RESTART_MAX_ATTEMPTS        5
RESTART_RECOVERY_GRACE_MS   2200
WAKE_WAIT_MS                6000
```

Do not shorten the silence deadline merely because a command is long. Every new or revised transcript resets the silence timer.

## Phase 0 — Create behavioural tests first

### Goal

Make the state machine testable before changing the hook.

### Tasks

- Extract pure text/buffer/state transition helpers from DOM side effects.
- Add real JavaScript hook/unit tests. Existing Python source-string tests cannot prove SpeechRecognition lifecycle behaviour.
- Use a fake `SpeechRecognition` implementation in tests.
- Verify React 18 StrictMode mount/unmount/mount does not create two recognizers.

### Pass criteria

Every state transition and every restart path is reproducible without a physical microphone.

## Phase 1 — One-recognizer lifecycle

### Goal

Exactly one `SpeechRecognition` object and one running recognition session at a time.

### Tasks

- Feature-detect `SpeechRecognition` and `webkitSpeechRecognition`.
- Make `start()` idempotent.
- Store one recognizer reference and one `recognizerRunningRef`.
- On React StrictMode cleanup, mark the old instance as stale before aborting it.
- Ignore callbacks emitted by a stale recognizer instance.
- `stop()` clears timers, flushes one pending explicit-stop command if appropriate, marks the hook `VOICE_OFF`, and prevents all auto-restarts.

### Pass criteria

Repeated clicks, start races, StrictMode, and delayed old callbacks cannot create duplicate commands or duplicate recognizers.

## Phase 2 — Recognition configuration

### Goal

Use the browser API correctly without relying on non-standard behaviour.

### Tasks

- Set `continuous = true`.
- Set `interimResults = true`.
- Set `maxAlternatives = 3`.
- Resolve language in this order:
  1. hook `language` argument;
  2. `VITE_VOICE_LANG`;
  3. `en-IN`.
- Keep confidence informational only. It must never reject or invent a user command.
- Feature-detect contextual phrase support. If supported, apply a small vocabulary:
  `Ultron`, `Zora`, `GitHub`, `calendar`, `reminder`, `task`, `weather`, `terminal`, `coding`.
- If contextual phrases are unsupported, continue silently without warning spam.

## Phase 3 — Wake-word handling

### Goal

Wake reliably without accidental substring matches.

### Tasks

- Export one editable `WAKE_ALIASES` constant.
- Default aliases only:
  - `hey ultron`
  - `ultron`
  - `ultran`
  - `alt run`
- Use word-boundary matching; never trigger inside a larger word.
- Check alternatives only when the primary alternative does not match a wake phrase.
- Same-utterance case:
  - `Ultron, show my tasks` enters capture with `show my tasks`.
- Separate-turn case:
  - `Ultron` enters `WAKE_DETECTED` and waits for the following speech.
- While `SPEAKING`, a confirmed wake calls `onWake()` once and transitions to `WAKE_DETECTED`.

### Pass criteria

Plain speech does nothing; valid wake phrases work; a wake phrase does not dispatch an empty command.

## Phase 4 — Transcript buffer correctness

### Goal

Never duplicate interim words and never lose stable text during a restart.

### Data model

Maintain separate values:

```text
committedCommandText  // stable captured text from previous recognition sessions
sessionFinalText      // final text from current recognition session
sessionInterimText    // mutable current hypothesis, replaced on each result
```

The visible/current command is always:

```text
committedCommandText + sessionFinalText + sessionInterimText
```

### Tasks

- Rebuild `sessionFinalText`/`sessionInterimText` using `event.resultIndex`; do not append full interim hypotheses repeatedly.
- On each new result, replace the mutable interim part rather than adding duplicate words.
- If the recognizer ends during capture, merge the current stable candidate into `committedCommandText`, clear only session-local result indexes, and preserve the full command buffer.
- New result content resets the silence timer.
- Empty/noise-only content never becomes a command.

## Phase 5 — Confirmed silence endpointing

### Goal

Never send a command solely because `isFinal` or `onend` fires.

### Rules

1. `isFinal` updates text only.
2. `speechend` arms the silence timer; it never dispatches immediately.
3. A new result resets the timer.
4. A short command of fewer than three words waits 1800 ms.
5. Other commands wait 1400 ms.
6. `onend` preserves/restarts; it does not dispatch.
7. Explicit manual stop may flush exactly once.
8. A valid silence timer dispatches exactly once, changes state to `SENDING_COMMAND`, clears that turn's buffer, and prevents a duplicate dispatch.

### Restart grace

If `onend` occurs during capture, the silence deadline is extended to at least `RESTART_RECOVERY_GRACE_MS`. This prevents the app from sending a partial command while it is restarting recognition.

## Phase 6 — Error and restart policy

### Silent/expected paths

| Browser signal | Required action |
|---|---|
| `no-speech` | restart quietly |
| `aborted` by this hook | do not restart if manual stop; otherwise use expected restart path |
| ordinary `end` with no pending speech | restart quietly |

### Recoverable visible paths

| Browser signal | Required action |
|---|---|
| `network` | state `RECONNECTING`; bounded retry |
| `service-not-allowed` | state `RECONNECTING`; bounded retry |

### Fatal paths

| Browser signal | Honest message |
|---|---|
| `not-allowed` | Microphone permission was denied. |
| `audio-capture` | No microphone input is available. |
| `language-not-supported` | Selected voice language is unavailable. |
| `bad-grammar` | Browser speech grammar configuration is unavailable. |
| restart maximum reached | Voice recognition could not restart. |

### Backoff

Use 500 ms, 1000 ms, 2000 ms, 4000 ms, 4000 ms. After five failed retries, enter `ERROR`; do not pretend that the hook is listening.

## Phase 7 — UI wiring and truthful speaking state

### Goal

The UI shows real states and supports barge-in.

### Tasks

- Pass `stopSpeaking` from `App.jsx` through `AppShell` as `onVoiceWake`.
- Maintain a real `isSpeaking` flag from `Audio.onplay`, `Audio.onended`, `Audio.onerror`, and explicit stop—not from a fixed timeout.
- Pass `isSpeaking` and `onVoiceWake` to `useVoice`.
- Render `voiceState` directly in the UI:
  - Starting microphone
  - Listening — say Ultron
  - Wake detected
  - Hearing command
  - Waiting for silence
  - Sending command
  - Speaking
  - Reconnecting
  - Voice unavailable
- Remove the separate microphone meter from the browser-only STT path.

## Phase 8 — Automated acceptance tests

The following tests are mandatory:

1. No wake phrase: no command dispatch.
2. `Ultron, show my tasks`: exactly one complete command.
3. `Ultron` then separate command: exactly one complete command.
4. Long command with an interim/final micro-pause: no early dispatch.
5. `onend` during capture: buffer survives, recognition restarts, no duplicate/partial dispatch.
6. StrictMode lifecycle: exactly one active recognition instance.
7. Confirmed wake while `isSpeaking`: `onWake` runs once and state becomes `WAKE_DETECTED`.
8. Manual mic stop during capture: buffer dispatches once, then no restart.
9. Permission denied: terminal honest error, no false listening state.
10. `network` and `service-not-allowed`: `RECONNECTING`, bounded retries, terminal error only after retry exhaustion.
11. Alternatives improve wake matching only; they do not rewrite commands.
12. Language selection reaches the recognizer without rewriting hook internals.

## Phase 9 — Real owner acceptance test

Automated tests cannot exercise the browser provider's real transcription quality. Test Chrome and Edge on the owner's actual laptop.

Run at least 20 commands in each of `en-IN` and `en-US`, including:

- short command;
- long multi-clause command;
- deliberate mid-sentence pause;
- wake then separate command;
- speaking interruption;
- normal room noise;
- laptop speakers and headphones.

Record only non-sensitive test phrases and these values:

```text
browser
language
wake detected?
full command received?
cut off?
duplicate?
latency after silence
false wake?
notes
```

Pick `en-IN` only if it performs as well as or better than `en-US` for the owner. Otherwise save the demonstrated winner as default.

## Completion definition

This task is complete only when:

- no command is dispatched by `isFinal` or `onend` alone;
- pending text is preserved over an unexpected `onend`;
- no wake phrase means no command;
- manual off stops voice and prevents restart;
- all fatal errors are truthful;
- all retry states are visible;
- no duplicate recognizers or duplicate command dispatches occur;
- all automated acceptance tests pass;
- owner hardware testing documents 20+ commands and no unresolved mid-sentence cutoff.
