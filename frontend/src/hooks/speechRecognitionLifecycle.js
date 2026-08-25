/**
 * Owns exactly one browser SpeechRecognition instance for a mounted hook.
 *
 * It intentionally contains no voice-command policy. Wake words, transcript
 * buffering, endpointing, and retries remain in useVoice. Keeping lifecycle
 * ownership separate makes StrictMode and delayed browser callbacks testable.
 */
export class SpeechRecognitionLifecycle {
  constructor({ createRecognizer, configureRecognizer }) {
    this.createRecognizer = createRecognizer;
    this.configureRecognizer = configureRecognizer;
    this.recognizer = null;
    this.generation = 0;
    this.running = false;
    this.startRequested = false;
  }

  setConfigureRecognizer(configureRecognizer) {
    this.configureRecognizer = configureRecognizer;
  }

  _ensureRecognizer() {
    if (this.recognizer) return this.recognizer;
    const recognizer = this.createRecognizer();
    const generation = ++this.generation;
    this.recognizer = recognizer;
    this.configureRecognizer(recognizer, () => this.isCurrent(recognizer, generation));
    return recognizer;
  }

  isCurrent(recognizer, generation = this.generation) {
    return this.recognizer === recognizer && this.generation === generation;
  }

  /**
   * Start is idempotent. A duplicate start request never creates another
   * recognizer and never invokes the browser start method a second time.
   */
  start() {
    const recognizer = this._ensureRecognizer();
    if (this.running || this.startRequested) {
      return { recognizer, started: false, reason: 'already-active' };
    }

    this.startRequested = true;
    try {
      recognizer.start();
      return { recognizer, started: true, reason: 'started' };
    } catch (error) {
      this.startRequested = false;
      // Browsers throw InvalidStateError if a start won a close race. It means
      // the existing instance is active; creating a second one would be wrong.
      if (error?.name === 'InvalidStateError') {
        this.running = true;
        return { recognizer, started: false, reason: 'already-active' };
      }
      throw error;
    }
  }

  markStarted(recognizer) {
    if (!this.isCurrent(recognizer)) return false;
    this.running = true;
    this.startRequested = false;
    return true;
  }

  markEnded(recognizer) {
    if (!this.isCurrent(recognizer)) return false;
    this.running = false;
    this.startRequested = false;
    return true;
  }

  /** End the current recognition session but retain the same instance for restart. */
  abortForFreshSession() {
    const recognizer = this.recognizer;
    if (!recognizer) return false;
    this.running = false;
    this.startRequested = false;
    try {
      recognizer.abort();
    } catch (_error) {
      // Browser teardown races are harmless; the owning hook decides whether a
      // restart is needed when/if the end event follows.
    }
    return true;
  }

  /**
   * Invalidate this recognizer before aborting it. Late callbacks from the old
   * instance will fail isCurrent() and cannot change a new StrictMode session.
   */
  dispose() {
    const recognizer = this.recognizer;
    this.recognizer = null;
    this.generation += 1;
    this.running = false;
    this.startRequested = false;
    if (!recognizer) return;
    try {
      recognizer.abort();
    } catch (_error) {}
  }
}
