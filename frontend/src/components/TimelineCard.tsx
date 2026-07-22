// Timeline card — one moment in the founder's operational feed.
import React, { useState } from "react";
import { View, Text, StyleSheet, Pressable, LayoutAnimation, Platform, UIManager } from "react-native";
import { palette, radii, spacing, type, shadows } from "@/src/theme";
import { StatusChip, VerdictRail } from "./StatusChip";
import type { AuditRecord } from "@/src/api/client";
import { formatDistanceToNowStrict } from "date-fns";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const kindLabel: Record<string, string> = {
  execution: "EXEC",
  call: "CALL",
  message: "MSG",
  policy_denial: "POLICY",
  system: "SYS",
};

const toneForVerdict: Record<string, "ok" | "warn" | "bad" | "info" | "muted"> = {
  success: "ok",
  partial: "warn",
  failed: "bad",
  denied: "bad",
  pending: "muted",
};

export const TimelineCard: React.FC<{ record: AuditRecord }> = ({ record }) => {
  const [expanded, setExpanded] = useState(false);
  const toggle = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpanded((x) => !x);
  };
  const ts = (() => {
    try { return formatDistanceToNowStrict(new Date(record.started_at), { addSuffix: true }); }
    catch { return record.started_at; }
  })();

  return (
    <Pressable
      onPress={toggle}
      style={styles.card}
      testID={`timeline-card-${record.id}`}
      accessibilityRole="button"
      accessibilityHint="Tap to expand execution evidence"
    >
      <VerdictRail verdict={record.verdict} height={expanded ? undefined : 48} />
      <View style={styles.body}>
        <View style={styles.headRow}>
          <Text style={styles.kind} testID={`timeline-kind-${record.kind}`}>{kindLabel[record.kind] ?? record.kind.toUpperCase()}</Text>
          <View style={{ flex: 1 }} />
          <Text style={styles.ts}>{ts}</Text>
        </View>
        <Text style={styles.summary} numberOfLines={expanded ? undefined : 2}>
          {record.summary}
        </Text>
        <View style={styles.chipRow}>
          <StatusChip label={record.verdict} tone={toneForVerdict[record.verdict] ?? "muted"} testID={`chip-verdict-${record.verdict}`} />
          {record.capability_id ? (
            <StatusChip label={record.capability_id} tone="info" testID={`chip-cap-${record.capability_id}`} />
          ) : null}
          {record.tags.slice(0, 2).map((t) => (
            <StatusChip key={t} label={t} tone="muted" />
          ))}
        </View>
        {expanded ? (
          <View style={styles.details}>
            {record.evidence ? (
              <>
                <Row k="exit_code" v={String(record.evidence.exit_code)} tone={record.evidence.exit_code === 0 ? "ok" : "bad"} />
                <Row k="duration_ms" v={String(record.evidence.duration_ms)} />
                <Row k="gateway" v={record.evidence.gateway_reachable ? "reachable" : "UNREACHABLE"} tone={record.evidence.gateway_reachable ? "ok" : "bad"} />
                {record.evidence.stdout ? (
                  <PreBlock label="stdout" content={record.evidence.stdout} />
                ) : null}
                {record.evidence.stderr ? (
                  <PreBlock label="stderr" content={record.evidence.stderr} tone="bad" />
                ) : null}
                {record.evidence.verifications.length ? (
                  <>
                    <Text style={styles.detailLabel}>verifications</Text>
                    {record.evidence.verifications.map((v, i) => (
                      <Text key={i} style={styles.detailMono}>
                        {v.passed ? "✓" : "✗"} {v.kind} — {v.detail}
                      </Text>
                    ))}
                  </>
                ) : null}
              </>
            ) : null}
            {record.args ? (
              <PreBlock label="args" content={JSON.stringify(record.args, null, 2)} />
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
};

const Row: React.FC<{ k: string; v: string; tone?: "ok" | "bad" }> = ({ k, v, tone }) => (
  <View style={styles.row}>
    <Text style={styles.rowKey}>{k}</Text>
    <Text style={[styles.rowVal, tone === "ok" && { color: palette.verdictSuccess },
                              tone === "bad" && { color: palette.verdictFailed }]}>
      {v}
    </Text>
  </View>
);

const PreBlock: React.FC<{ label: string; content: string; tone?: "bad" }> = ({ label, content, tone }) => (
  <View style={{ marginTop: spacing(2) }}>
    <Text style={styles.detailLabel}>{label}</Text>
    <View style={[styles.pre, tone === "bad" && { borderColor: palette.verdictFailed + "55" }]}>
      <Text style={[styles.preText, tone === "bad" && { color: palette.verdictFailed }]}>{content.trim() || "∅"}</Text>
    </View>
  </View>
);

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    marginHorizontal: spacing(4),
    marginBottom: spacing(3),
    padding: spacing(3),
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    ...shadows.card,
  },
  body: { flex: 1, marginLeft: spacing(3) },
  headRow: { flexDirection: "row", alignItems: "center", marginBottom: spacing(1) },
  kind: {
    color: palette.textMuted,
    fontFamily: type.mono,
    fontSize: 10,
    letterSpacing: 1.2,
  },
  ts: { color: palette.textMuted, fontFamily: type.mono, fontSize: 10 },
  summary: {
    color: palette.textPrimary,
    fontSize: type.sizeMd,
    lineHeight: 20,
    marginBottom: spacing(2),
    fontFamily: type.sans,
  },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing(1.5) },
  details: {
    marginTop: spacing(3),
    paddingTop: spacing(3),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  row: { flexDirection: "row", justifyContent: "space-between", marginBottom: spacing(1) },
  rowKey: { color: palette.textMuted, fontFamily: type.mono, fontSize: 11 },
  rowVal: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 11 },
  detailLabel: {
    color: palette.textMuted,
    fontFamily: type.mono,
    fontSize: 10,
    letterSpacing: 1.1,
    marginTop: spacing(2),
    marginBottom: spacing(1),
  },
  detailMono: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 11, lineHeight: 16 },
  pre: {
    backgroundColor: palette.bg,
    borderColor: palette.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.sm,
    padding: spacing(2),
  },
  preText: {
    color: palette.textSecondary,
    fontFamily: type.mono,
    fontSize: 11,
    lineHeight: 16,
  },
});
