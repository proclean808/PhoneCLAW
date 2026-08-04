// PlatFormula.ONE — speech-to-text capture.
//
// Honesty rule for this file: it reports exactly one of three states —
// capturing, unsupported-with-a-reason, or errored-with-a-reason. It never
// pretends to have heard something.
//
// ## Why on-device recognition is not optional here
//
// Android's `SpeechRecognizer` is documented as *likely to stream audio to
// remote servers*. The default engine on most phones is Google's. Wiring that
// up would give this project working voice input while quietly breaking the
// one promise it is built on — that nothing leaves the device.
//
// So capture requests `requiresOnDeviceRecognition`, which maps to
// `createOnDeviceSpeechRecognizer()` on Android 13+ and refuses rather than
// silently falling back to the network. On-device recognition needs a
// language model downloaded first, so the hook exposes that as an explicit
// step instead of failing mysteriously the first time you hold the mic.
//
// `allowNetworkFallback` exists for an owner who decides the tradeoff is
// worth it, and it is off by default. When it is on, `usingNetwork` is true
// and the UI says so — the choice is never made silently.
//
// Platform coverage:
//   - Native (the S26): expo-speech-recognition, on-device.
//   - Web preview: the browser's SpeechRecognition API. Chrome's
//     implementation is cloud-backed, so the same warning applies and is
//     surfaced the same way.

import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from "expo-speech-recognition";

export type VoiceAvailability =
  | { supported: true; engine: "on-device" | "web-speech" }
  | { supported: false; reason: string };

export interface VoiceInput {
  availability: VoiceAvailability;
  listening: boolean;
  /** Live partial transcript while the user is still talking. */
  partial: string;
  error?: string;
  /** True when audio is going over the network rather than staying local. */
  usingNetwork: boolean;
  /** On-device language model state (Android 13+). */
  modelReady: boolean;
  downloadModel: () => Promise<void>;
  downloadingModel: boolean;
  start: () => void;
  stop: () => void;
}

export interface VoiceOptions {
  /** Permit cloud recognition if on-device is unavailable. Off by default. */
  allowNetworkFallback?: boolean;
  lang?: string;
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
  return { supported: true, engine: "on-device" };
}

/**
 * @param onFinal called once with the completed transcript when capture ends.
 */
export function useVoiceInput(
  onFinal: (transcript: string) => void,
  options: VoiceOptions = {},
): VoiceInput {
  const { allowNetworkFallback = false, lang = "en-US" } = options;

  const [availability] = useState<VoiceAvailability>(() => detectVoiceAvailability());
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [usingNetwork, setUsingNetwork] = useState(Platform.OS === "web");
  const [modelReady, setModelReady] = useState(Platform.OS !== "android");
  const [downloadingModel, setDownloadingModel] = useState(false);

  const recognitionRef = useRef<any>(null);
  // Keeps the callback fresh without tearing down an in-flight session.
  const onFinalRef = useRef(onFinal);
  useEffect(() => { onFinalRef.current = onFinal; }, [onFinal]);
  const nativeFinalRef = useRef("");

  // ---- native (expo-speech-recognition) ---------------------------------

  useSpeechRecognitionEvent("start", () => {
    nativeFinalRef.current = "";
    setListening(true);
  });

  useSpeechRecognitionEvent("end", () => {
    setListening(false);
    const text = nativeFinalRef.current.trim();
    setPartial("");
    if (text) onFinalRef.current(text);
  });

  useSpeechRecognitionEvent("result", (event: any) => {
    const transcript = event?.results?.[0]?.transcript ?? "";
    if (event?.isFinal) nativeFinalRef.current = transcript;
    setPartial(transcript);
  });

  useSpeechRecognitionEvent("error", (event: any) => {
    // "no-speech" and "aborted" are ordinary outcomes, not failures worth
    // shouting about in the UI.
    if (event?.error === "no-speech" || event?.error === "aborted") {
      setListening(false);
      return;
    }
    setError(`speech recognition error: ${event?.error ?? "unknown"}${
      event?.message ? ` — ${event.message}` : ""}`);
    setListening(false);
  });

  /**
   * Fetch the on-device language model. Android 13+ needs this once before
   * `createOnDeviceSpeechRecognizer` will work; without it the first capture
   * fails for a reason that looks like a bug.
   */
  const downloadModel = useCallback(async () => {
    if (Platform.OS !== "android") return;
    setDownloadingModel(true);
    setError(undefined);
    try {
      await ExpoSpeechRecognitionModule.androidTriggerOfflineModelDownload({ locale: lang });
      setModelReady(true);
    } catch (e: any) {
      setError(`could not install the on-device model: ${e?.message ?? String(e)}`);
    } finally {
      setDownloadingModel(false);
    }
  }, [lang]);

  const stop = useCallback(() => {
    if (Platform.OS === "web") {
      const rec = recognitionRef.current;
      if (rec) { try { rec.stop(); } catch { /* already stopped */ } }
      setListening(false);
      return;
    }
    try { ExpoSpeechRecognitionModule.stop(); } catch { /* not running */ }
  }, []);

  const startNative = useCallback(async () => {
    setError(undefined);
    setPartial("");
    const perms = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perms.granted) {
      setError("Microphone permission was denied, so there is nothing to listen with.");
      return;
    }
    try {
      ExpoSpeechRecognitionModule.start({
        lang,
        interimResults: true,
        continuous: false,
        // The whole point: keep the audio on the phone.
        requiresOnDeviceRecognition: !allowNetworkFallback,
        addsPunctuation: true,
      });
      setUsingNetwork(allowNetworkFallback);
    } catch (e: any) {
      setError(`could not start capture: ${e?.message ?? String(e)}`);
      setListening(false);
    }
  }, [lang, allowNetworkFallback]);

  const startWeb = useCallback(() => {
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
    rec.lang = lang;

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
  }, [lang]);

  const start = useCallback(() => {
    if (!availability.supported) {
      setError(availability.reason);
      return;
    }
    if (Platform.OS === "web") startWeb();
    else void startNative();
  }, [availability, startWeb, startNative]);

  // Never leave the microphone hot when the screen goes away.
  useEffect(() => () => {
    if (Platform.OS === "web") {
      const rec = recognitionRef.current;
      if (rec) { try { rec.abort(); } catch { /* ignore */ } }
    } else {
      try { ExpoSpeechRecognitionModule.abort(); } catch { /* ignore */ }
    }
  }, []);

  return {
    availability, listening, partial, error, usingNetwork,
    modelReady, downloadModel, downloadingModel,
    start, stop,
  };
}
