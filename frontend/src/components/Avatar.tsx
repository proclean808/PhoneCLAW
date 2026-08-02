// PlatFormula.ONE — the assistant's face.
//
// The avatar is a status instrument, not decoration: every visual state maps
// 1:1 to a real state of the execution pipeline, so a glance tells the owner
// whether the assistant is merely listening, reasoning locally, actually
// touching the device, or blocked waiting on them. Colours reuse the verdict
// palette so the avatar and the timeline never disagree about what happened.
//
// Built on the react-native Animated API rather than Reanimated so the same
// component renders in the Expo web preview and in the native dev-build
// without a worklet runtime.

import React, { useEffect, useRef } from "react";
import { View, Text, StyleSheet, Animated, Easing, Platform } from "react-native";
import { palette, radii, spacing, type } from "@/src/theme";

export type AvatarState =
  | "idle"        // configured, nothing in flight
  | "listening"   // capturing a transcript
  | "thinking"    // planning (llama_local or rule_based)
  | "acting"      // gateway calls in flight
  | "speaking"    // TTS is reading the result back
  | "awaiting"    // held on owner approval
  | "blocked"     // policy denial or failure
  | "offline";    // gateway/control-plane not reachable

// Driving transform/opacity on the native thread keeps the avatar smooth while
// the JS thread is busy with the plan; react-native-web has no native driver.
const NATIVE = Platform.OS !== "web";

const STATE_COLOR: Record<AvatarState, string> = {
  idle:      palette.textSecondary,
  listening: palette.kindCall,
  thinking:  palette.kindMessage,
  acting:    palette.act,
  speaking:  palette.verdictSuccess,
  awaiting:  palette.verdictPartial,
  blocked:   palette.verdictFailed,
  offline:   palette.textMuted,
};

const STATE_LABEL: Record<AvatarState, string> = {
  idle:      "READY",
  listening: "LISTENING",
  thinking:  "REASONING",
  acting:    "EXECUTING",
  speaking:  "SPEAKING",
  awaiting:  "NEEDS YOU",
  blocked:   "BLOCKED",
  offline:   "OFFLINE",
};

// Pulse period per state — a fast pulse reads as "working", slow as "at rest".
const PULSE_MS: Record<AvatarState, number> = {
  idle: 2600, listening: 1200, thinking: 900, acting: 620,
  speaking: 800, awaiting: 1800, blocked: 2400, offline: 3200,
};

interface Props {
  state: AvatarState;
  /** Optional line rendered under the state label, e.g. "step 2/3 · fs.list". */
  detail?: string;
  size?: number;
  testID?: string;
}

export const Avatar: React.FC<Props> = ({ state, detail, size = 168, testID }) => {
  const pulse = useRef(new Animated.Value(0)).current;
  const ring = useRef(new Animated.Value(0)).current;
  const spin = useRef(new Animated.Value(0)).current;

  const color = STATE_COLOR[state];
  const busy = state === "thinking" || state === "acting";
  const emitting = state === "listening" || state === "speaking" || state === "acting";

  // Core breathing pulse — always running, rate carries the state.
  useEffect(() => {
    pulse.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1, duration: PULSE_MS[state] / 2,
          easing: Easing.inOut(Easing.ease), useNativeDriver: NATIVE,
        }),
        Animated.timing(pulse, {
          toValue: 0, duration: PULSE_MS[state] / 2,
          easing: Easing.inOut(Easing.ease), useNativeDriver: NATIVE,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [state, pulse]);

  // Outward rings — only while the assistant is emitting or acting.
  useEffect(() => {
    ring.setValue(0);
    if (!emitting) return;
    const loop = Animated.loop(
      Animated.timing(ring, {
        toValue: 1, duration: 1900, easing: Easing.out(Easing.ease), useNativeDriver: NATIVE,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [emitting, ring]);

  // Orbiting arc — the "work in progress" tell.
  useEffect(() => {
    spin.setValue(0);
    if (!busy) return;
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1, duration: state === "acting" ? 1100 : 1800,
        easing: Easing.linear, useNativeDriver: NATIVE,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [busy, state, spin]);

  const coreScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.06] });
  const coreOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.72, 1] });
  const ringScale = ring.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1.55] });
  const ringOpacity = ring.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.42, 0] });
  const spinDeg = spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });

  const core = size * 0.46;

  return (
    <View style={[styles.wrap, { width: size, height: size }]} testID={testID ?? `avatar-${state}`}>
      {/* Emitted ring — presence of motion means the assistant is doing something. */}
      {emitting ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.ring,
            {
              width: size * 0.8, height: size * 0.8, borderRadius: size,
              borderColor: color,
              transform: [{ scale: ringScale }],
              opacity: ringOpacity,
            },
          ]}
        />
      ) : null}

      {/* Static halo so the avatar still reads as "on" when at rest. */}
      <View
        pointerEvents="none"
        style={[
          styles.halo,
          { width: size * 0.78, height: size * 0.78, borderRadius: size, borderColor: color + "33" },
        ]}
      />

      {/* Orbiting arc while planning or executing. */}
      {busy ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.arc,
            {
              width: size * 0.74, height: size * 0.74, borderRadius: size,
              borderTopColor: color, transform: [{ rotate: spinDeg }],
            },
          ]}
        />
      ) : null}

      {/* Core. */}
      <Animated.View
        style={[
          styles.core,
          {
            width: core, height: core, borderRadius: core / 2,
            backgroundColor: color,
            transform: [{ scale: coreScale }],
            opacity: coreOpacity,
          },
        ]}
      />

      <View style={styles.labelWrap} pointerEvents="none">
        <Text style={[styles.label, { color }]} testID="avatar-state-label">
          {STATE_LABEL[state]}
        </Text>
        {detail ? (
          <Text style={styles.detail} numberOfLines={2} testID="avatar-state-detail">
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { alignItems: "center", justifyContent: "center", alignSelf: "center" },
  ring: { position: "absolute", borderWidth: 1.5 },
  halo: { position: "absolute", borderWidth: StyleSheet.hairlineWidth },
  arc: {
    position: "absolute",
    borderWidth: 2,
    borderColor: "transparent",
  },
  core: {
    alignItems: "center",
    justifyContent: "center",
  },
  labelWrap: { position: "absolute", bottom: -6, alignItems: "center", paddingHorizontal: spacing(2) },
  label: {
    fontFamily: type.mono, fontSize: 10, letterSpacing: 2, fontWeight: "700",
  },
  detail: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 9,
    marginTop: 2, textAlign: "center", lineHeight: 13,
  },
});

/** Maps a pipeline verdict onto the avatar's resting state. */
export function verdictToAvatarState(verdict?: string): AvatarState {
  switch (verdict) {
    case "success": return "idle";
    case "partial": return "awaiting";
    case "pending": return "awaiting";
    case "denied":
    case "failed":  return "blocked";
    default:        return "idle";
  }
}

/** Small badge used next to the avatar for device-feature state. */
export const FeaturePill: React.FC<{
  label: string; value: string; on?: boolean; testID?: string;
}> = ({ label, value, on, testID }) => (
  <View
    style={[featureStyles.pill, on ? featureStyles.pillOn : null]}
    testID={testID}
  >
    <Text style={featureStyles.label}>{label}</Text>
    <Text style={[featureStyles.value, on ? { color: palette.act } : null]}>{value}</Text>
  </View>
);

const featureStyles = StyleSheet.create({
  pill: {
    backgroundColor: palette.surface,
    borderRadius: radii.md,
    paddingHorizontal: spacing(2.5),
    paddingVertical: spacing(1.5),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    minWidth: 76,
  },
  pillOn: { borderColor: palette.act + "aa", backgroundColor: palette.actMuted },
  label: { color: palette.textMuted, fontFamily: type.mono, fontSize: 8, letterSpacing: 1.1 },
  value: { color: palette.textPrimary, fontFamily: type.sans, fontSize: 12, fontWeight: "600", marginTop: 1 },
});
