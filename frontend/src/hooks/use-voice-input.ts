// PlatFormula.ONE — speech-to-text capture.
//
// Honesty rule for this file: it reports exactly one of three states —
// capturing, unsupported-with-a-reason, or errored-with-a-reason. It never
// pretends to have heard something.
//
// Platform reality:
//   - Web preview: the browser's SpeechRecognition API is real STT and is used
//     when the browser exposes it (Chrome/Edge; Firefox does not).
//   - Native Android dev-build: on-device STT needs the compiled
//     VoiceCaptureForegroundService in /native-android-contracts, which is
//     source-only until the owner runs `expo prebuild`. Until then this hook
//     reports `unsupported` and the UI keeps text input as the way in.
//
// TTS is a separate matter — expo-speech works everywhere, so the assistant
// can always speak back even when it cannot listen.

import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

export type VoiceAvailability =
  | { supported: true; engine: "web-speech" }
  | { supported: false; reason: string };

export interface VoiceInput {
  availability: VoiceAvailability;
  listening: boolean;
  /** Live partial transcript while the user is still talking. */
  partial: string;
  error?: string;
  start: () => void;
  stop: () => void;
}

function getRecognitionCtor(): any | null {
  if (Platform.OS !== "web") return null;
  if (typeof window === "undefined") return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
}

export function detectVoiceAvailability(): VoiceAvailability {
  if (Platform.OS === "web") {
    return getRecognitionCtor()
      ? { supported: true, engine: "web-speech" }
      : { supported: false, reason: "This browser does not expose the SpeechRecognition API." };
  }
  return {
    supported: false,
    reason:
      "Hands-free capture needs the native VoiceCaptureService — build it with `expo prebuild` " +
      "using the config plugin in native-android-contracts/, then grant the microphone permission.",
  };
}

/**
 * @param onFinal called once with the completed transcript when capture ends.
 */
export function useVoiceInput(onFinal: (transcript: string) => void): VoiceInput {
  const [availability] = useState<VoiceAvailability>(() => detectVoiceAvailability());
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState("");
  const [error, setError] = useState<string | undefined>();
  const recognitionRef = useRef<any>(null);
  // Keeps the callback fresh without tearing down an in-flight recognition session.
  const onFinalRef = useRef(onFinal);
  useEffect(() => { onFinalRef.current = onFinal; }, [onFinal]);

  const stop = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try { rec.stop(); } catch { /* already stopped */ }
    }
    setListening(false);
  }, []);

  const start = useCallback(() => {
    if (!availability.supported) {
      setError(availability.reason);
      return;
    }
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      setError("SpeechRecognition disappeared after the initial capability check.");
      return;
    }
    setError(undefined);
    setPartial("");

    const rec = new Ctor();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = "en-US";

    let finalText = "";

    rec.onresult = (event: any) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interim += result[0].transcript;
      }
      setPartial(finalText + interim);
    };
    rec.onerror = (event: any) => {
      // "no-speech" and "aborted" are ordinary outcomes, not failures worth
      // shouting about in the UI.
      if (event?.error === "no-speech" || event?.error === "aborted") {
        setListening(false);
        return;
      }
      setError(`speech recognition error: ${event?.error ?? "unknown"}`);
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      const text = finalText.trim();
      if (text) onFinalRef.current(text);
      setPartial("");
    };

    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch (e: any) {
      setError(`could not start capture: ${e?.message ?? String(e)}`);
      setListening(false);
    }
  }, [availability]);

  // Never leave the microphone hot when the screen goes away.
  useEffect(() => () => {
    const rec = recognitionRef.current;
    if (rec) { try { rec.abort(); } catch { /* ignore */ } }
  }, []);

  return { availability, listening, partial, error, start, stop };
}
