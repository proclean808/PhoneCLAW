// Live-toggle strip — always visible at the top of the app.
// Persona · Listening · Reasoning tier. These are the only "settings"
// exposed at the surface level — everything else lives inside cards.

import React, { useEffect, useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import * as Haptics from "expo-haptics";
import { palette, radii, spacing, type } from "@/src/theme";
import { config, ReasoningTier } from "@/src/state/config";
import { api, Persona } from "@/src/api/client";

interface Props {
  onChange?: () => void;
}

export const LiveToggles: React.FC<Props> = ({ onChange }) => {
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [activePersonaId, setActivePersonaId] = useState<string>("persona-owner");
  const [listening, setListening] = useState(false);
  const [tier, setTier] = useState<ReasoningTier>("rule_based");

  useEffect(() => {
    (async () => {
      const [p, ap, l, t] = await Promise.all([
        api.listPersonas().catch(() => []),
        config.getPersona(),
        config.getListening(),
        config.getTier(),
      ]);
      setPersonas(p);
      setActivePersonaId(ap);
      setListening(l);
      setTier(t);
    })();
  }, []);

  const persona = personas.find((p) => p.id === activePersonaId);

  const cyclePersona = async () => {
    if (personas.length === 0) return;
    const idx = personas.findIndex((p) => p.id === activePersonaId);
    const next = personas[(idx + 1) % personas.length];
    setActivePersonaId(next.id);
    await config.setPersona(next.id);
    Haptics.selectionAsync().catch(() => {});
    onChange?.();
  };

  const toggleListening = async () => {
    const next = !listening;
    setListening(next);
    await config.setListening(next);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onChange?.();
  };

  const cycleTier = async () => {
    const next: ReasoningTier = tier === "llama_local" ? "rule_based" : "llama_local";
    setTier(next);
    await config.setTier(next);
    Haptics.selectionAsync().catch(() => {});
    onChange?.();
  };

  return (
    <View style={styles.row} testID="live-toggles">
      <Pressable
        style={[styles.toggle]}
        onPress={cyclePersona}
        testID="toggle-persona"
        accessibilityRole="button"
      >
        <Text style={styles.toggleLabel}>PERSONA</Text>
        <Text style={styles.toggleValue}>{persona?.label ?? "—"}</Text>
      </Pressable>
      <Pressable
        style={[styles.toggle, listening && styles.toggleAct]}
        onPress={toggleListening}
        testID="toggle-listening"
        accessibilityRole="button"
      >
        <Text style={styles.toggleLabel}>LISTENING</Text>
        <Text style={[styles.toggleValue, listening && { color: palette.act }]}>
          {listening ? "ON" : "OFF"}
        </Text>
      </Pressable>
      <Pressable
        style={[styles.toggle]}
        onPress={cycleTier}
        testID="toggle-tier"
        accessibilityRole="button"
      >
        <Text style={styles.toggleLabel}>REASONING</Text>
        <Text style={styles.toggleValue}>
          {tier === "llama_local" ? "LOCAL" : "RULES"}
        </Text>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: spacing(2),
    paddingHorizontal: spacing(4),
    paddingVertical: spacing(2),
    backgroundColor: palette.bg,
  },
  toggle: {
    flex: 1,
    backgroundColor: palette.surface,
    borderRadius: radii.md,
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(2),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
  },
  toggleAct: { borderColor: palette.act + "aa", backgroundColor: palette.actMuted },
  toggleLabel: {
    color: palette.textMuted,
    fontFamily: type.mono,
    fontSize: 9,
    letterSpacing: 1.2,
    marginBottom: 2,
  },
  toggleValue: {
    color: palette.textPrimary,
    fontFamily: type.sans,
    fontSize: 13,
    fontWeight: "600",
  },
});
