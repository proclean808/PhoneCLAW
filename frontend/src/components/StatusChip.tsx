// Verdict pill / rail / status chip primitives.
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { palette, radii, spacing, verdictColor, type } from "@/src/theme";

export const VerdictRail: React.FC<{ verdict?: string; height?: number }> = ({ verdict, height }) => (
  <View
    style={{
      width: 3,
      alignSelf: "stretch",
      minHeight: height ?? 40,
      backgroundColor: verdictColor(verdict),
      borderRadius: 2,
    }}
    testID={`verdict-rail-${verdict ?? "unknown"}`}
  />
);

export const StatusChip: React.FC<{
  label: string;
  tone?: "ok" | "warn" | "bad" | "info" | "muted" | "act";
  testID?: string;
}> = ({ label, tone = "muted", testID }) => {
  const bg = {
    ok: "rgba(94,230,168,0.14)",
    warn: "rgba(245,183,64,0.14)",
    bad: "rgba(242,100,102,0.16)",
    info: "rgba(111,180,255,0.14)",
    muted: "rgba(154,158,171,0.10)",
    act: palette.actMuted,
  }[tone];
  const fg = {
    ok: palette.verdictSuccess,
    warn: palette.verdictPartial,
    bad: palette.verdictFailed,
    info: palette.kindCall,
    muted: palette.textSecondary,
    act: palette.act,
  }[tone];
  return (
    <View style={[styles.chip, { backgroundColor: bg, borderColor: fg + "44" }]} testID={testID}>
      <Text style={[styles.chipText, { color: fg }]}>{label.toUpperCase()}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  chip: {
    paddingHorizontal: spacing(2.5),
    paddingVertical: spacing(1),
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    alignSelf: "flex-start",
  },
  chipText: {
    fontFamily: type.mono,
    fontSize: 10,
    letterSpacing: 0.8,
  },
});
