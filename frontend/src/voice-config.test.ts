// The Android manifest is *generated* from app.json by `expo prebuild`, so
// app.json is the only place the microphone permission is declared. If the
// plugin entry is dropped, prebuild silently stops emitting RECORD_AUDIO and
// the RecognitionService package-visibility query — and voice then fails on
// the device with a permission error that looks nothing like its cause.
//
// These assertions are cheap insurance against a config regression that would
// otherwise only surface on real hardware.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const appJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "..", "app.json"), "utf8"),
);
const plugins: unknown[] = appJson.expo.plugins ?? [];

function pluginEntry(name: string) {
  return plugins.find(
    (p) => p === name || (Array.isArray(p) && p[0] === name),
  );
}

describe("speech recognition config", () => {
  it("declares the expo-speech-recognition plugin", () => {
    expect(pluginEntry("expo-speech-recognition")).toBeDefined();
  });

  it("supplies both permission strings the plugin needs", () => {
    const entry = pluginEntry("expo-speech-recognition");
    expect(Array.isArray(entry)).toBe(true);
    const opts = (entry as unknown[])[1] as Record<string, string>;
    expect(opts.microphonePermission).toBeTruthy();
    expect(opts.speechRecognitionPermission).toBeTruthy();
  });

  it("tells the user in the permission prompt that audio stays on-device", () => {
    const entry = pluginEntry("expo-speech-recognition") as unknown[];
    const opts = entry[1] as Record<string, string>;
    const combined = `${opts.microphonePermission} ${opts.speechRecognitionPermission}`.toLowerCase();
    // The prompt is the one moment the owner decides; it must not overstate
    // or understate where the audio goes.
    expect(combined).toMatch(/on-device|not sent/);
  });

  it("keeps the package declared as a real dependency", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"),
    );
    expect(pkg.dependencies["expo-speech-recognition"]).toBeDefined();
  });
});
