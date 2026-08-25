"""Regressions for owner-reported touch, personality, and coding controls."""

from __future__ import annotations

import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "frontend" / "src" / "App.jsx"
SHELL = ROOT / "frontend" / "src" / "components" / "AppShell.jsx"
CONTAINER = ROOT / "frontend" / "src" / "components" / "widgets" / "WidgetContainer.jsx"
DRAG = ROOT / "frontend" / "src" / "hooks" / "useDraggable.js"
VOICE = ROOT / "frontend" / "src" / "hooks" / "useVoice.js"
VOICE_CONFIG = ROOT / "frontend" / "src" / "hooks" / "voiceRecognitionConfig.js"
WAKE_WORD = ROOT / "frontend" / "src" / "hooks" / "wakeWord.js"
VOICE_STATE = ROOT / "frontend" / "src" / "hooks" / "voiceState.js"
VOICE_ENDPOINT = ROOT / "frontend" / "src" / "hooks" / "voiceEndpointing.js"
VOICE_ERROR_POLICY = ROOT / "frontend" / "src" / "hooks" / "voiceErrorPolicy.js"
ROUTER = ROOT / "backend" / "app" / "router.py"


class TestTouchDraggableWidgets(unittest.TestCase):
    def test_drag_hook_uses_unified_pointer_events_for_mouse_and_touch(self):
        source = DRAG.read_text(encoding="utf-8")
        for contract in (
            "handlePointerDown",
            "pointermove",
            "pointerup",
            "pointercancel",
            "pointerId",
            "setPointerCapture",
        ):
            self.assertIn(contract, source)

    def test_widget_header_wires_pointer_drag_and_disables_touch_scrolling(self):
        source = CONTAINER.read_text(encoding="utf-8")
        self.assertIn("onPointerDown={handlePointerDown}", source)
        self.assertIn("touch-none", source)
        self.assertIn("no-drag", source)
        self.assertIn("onDoubleClick", source)


class TestPersistedBottomControls(unittest.TestCase):
    def test_personality_has_visible_pending_state_and_changes_only_after_api(self):
        source = APP.read_text(encoding="utf-8")
        self.assertIn("personalitySaving", source)
        block = re.search(r"const togglePersonality[\s\S]+?\n  };", source)
        self.assertIsNotNone(block)
        text = block.group(0)
        self.assertLess(text.index("await api('/api/personality'"), text.index("setActivePersonality(result.personality)"))
        self.assertIn("setPersonalitySaving(true)", text)
        self.assertIn("setPersonalitySaving(false)", text)
        self.assertIn("personalitySaving={personalitySaving}", source)

    def test_coding_control_uses_shared_api_helper_and_commits_reported_state(self):
        source = APP.read_text(encoding="utf-8")
        self.assertIn("codingModeSaving", source)
        block = re.search(r"const toggleCodingMode[\s\S]+?\n  };", source)
        self.assertIsNotNone(block)
        text = block.group(0)
        self.assertIn("await api('/api/coding-mode'", text)
        self.assertIn("setCodingMode(Boolean(result.coding_mode))", text)
        self.assertNotIn("setCodingMode(next);", text.split("try", 1)[0])
        self.assertIn("codingModeSaving={codingModeSaving}", source)

    def test_buttons_disable_while_backend_persistence_is_pending(self):
        source = SHELL.read_text(encoding="utf-8")
        self.assertIn("personalitySaving", source)
        self.assertIn("codingModeSaving", source)
        self.assertIn("disabled={personalitySaving}", source)
        self.assertIn("disabled={codingModeSaving}", source)
        self.assertIn("Saving", source)
        self.assertIn("Updating", source)


class TestVoiceFailureFeedback(unittest.TestCase):
    def test_remote_desktop_microphone_failure_is_visible_and_honest(self):
        voice = VOICE.read_text(encoding="utf-8")
        policy = VOICE_ERROR_POLICY.read_text(encoding="utf-8")
        shell = SHELL.read_text(encoding="utf-8")
        self.assertIn("classifyRecognitionError(event.error)", voice)
        self.assertIn("'audio-capture'", policy)
        self.assertIn("No microphone input is available.", policy)
        self.assertIn("voiceError", voice)
        self.assertIn("supported", voice)
        self.assertIn("voice.voiceError", shell)


class TestContinuousWakeWordVoice(unittest.TestCase):
    def test_wake_word_voice_stays_armed_with_state_driven_browser_configuration(self):
        voice = VOICE.read_text(encoding="utf-8")
        config = VOICE_CONFIG.read_text(encoding="utf-8")
        state = VOICE_STATE.read_text(encoding="utf-8")
        endpoint = VOICE_ENDPOINT.read_text(encoding="utf-8")
        shell = SHELL.read_text(encoding="utf-8")
        self.assertIn("const [voiceEnabled, setVoiceEnabled] = useState(true);", shell)
        self.assertIn("configureRecognition", voice)
        self.assertIn("recognition.continuous = true", config)
        self.assertIn("recognition.interimResults = true", config)
        self.assertIn("recognition.maxAlternatives = MAX_RECOGNITION_ALTERNATIVES", config)
        self.assertIn("confirmedSilenceDelay", voice)
        self.assertIn("SILENCE_BASE_MS = 1400", endpoint)
        self.assertIn("SILENCE_SHORT_COMMAND_MS = 1800", endpoint)
        self.assertIn("dispatchRef.current(captureTextRef.current)", voice)
        self.assertIn("SpeechRecognitionLifecycle", voice)
        self.assertIn("lifecycleRef.current?.markEnded(recognition)", voice)
        self.assertIn("voiceState", voice)
        self.assertIn("conversationActive", voice)
        self.assertIn("CONVERSATION_LISTENING", state)
        self.assertIn("committedCommandTextRef.current = captureTextRef.current", voice)
        self.assertIn("armRestartRecoveryGrace", voice)
        self.assertNotIn("dispatchRef.current(captureTextRef.current);\n              scheduleRestart('completed command')", voice)
        self.assertNotIn("if (final) dispatch", voice)

    def test_voice_quality_layer_is_browser_native_with_conservative_wake_alternatives(self):
        voice = VOICE.read_text(encoding="utf-8")
        wake_word = WAKE_WORD.read_text(encoding="utf-8")
        config = VOICE_CONFIG.read_text(encoding="utf-8")
        combined = voice + "\n" + wake_word + "\n" + config
        self.assertIn("WAKE_ALIASES", wake_word)
        self.assertIn("isWordCharacter", wake_word)
        self.assertIn("findWakeCandidate", wake_word)
        self.assertIn("usedAlternative", wake_word)
        self.assertIn("MAX_RECOGNITION_ALTERNATIVES", config)
        self.assertIn("resolveVoiceLanguage", config)
        self.assertIn("CONTEXTUAL_PHRASES", config)
        self.assertNotIn("whisper", combined.lower())
        self.assertNotIn("vosk", combined.lower())


class TestBrowserVoiceBargeIn(unittest.TestCase):
    def test_tts_playback_state_and_confirmed_wake_are_wired_without_second_mic_stream(self):
        app = APP.read_text(encoding="utf-8")
        shell = SHELL.read_text(encoding="utf-8")
        voice = VOICE.read_text(encoding="utf-8")
        self.assertIn("const [isSpeaking, setIsSpeaking]", app)
        self.assertIn("audio.onplay = () => setIsSpeaking(true)", app)
        self.assertIn("setIsSpeaking(false)", app)
        self.assertIn("isSpeaking={isSpeaking}", app)
        self.assertIn("onVoiceWake={stopSpeaking}", app)
        self.assertIn("isSpeaking: Boolean(isSpeaking)", shell)
        self.assertIn("onWake: () => onVoiceWake?.()", shell)
        self.assertIn("isSpeaking = false", voice)
        self.assertIn("onWakeRef.current?.()", voice)
        self.assertIn("if (isSpeakingRef.current)", voice)
        self.assertNotIn("getUserMedia", voice)
        self.assertNotIn("AnalyserNode", voice)


class TestCodingModeBackend(unittest.TestCase):
    def test_endpoint_updates_the_process_shared_orchestrator(self):
        source = ROUTER.read_text(encoding="utf-8")
        block = re.search(r"async def set_coding_mode[\s\S]+?\n    except Exception", source)
        self.assertIsNotNone(block)
        text = block.group(0)
        self.assertIn("get_orchestrator()", text)
        self.assertNotIn("CognitiveOrchestrator()", text)


if __name__ == "__main__":
    unittest.main()
