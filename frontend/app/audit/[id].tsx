// Full audit record detail view. Reached from timeline / console cards.
import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, Pressable } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { api, AuditRecord } from "@/src/api/client";
import { palette, radii, spacing, type, verdictColor } from "@/src/theme";
import { StatusChip } from "@/src/components/StatusChip";

export default function AuditDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [rec, setRec] = useState<AuditRecord | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    api.getAudit(id).then(setRec).catch((e) => setErr(e.message));
  }, [id]);

  if (err) {
    return (
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <Text style={styles.err}>{err}</Text>
      </SafeAreaView>
    );
  }
  if (!rec) {
    return (
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
          <ActivityIndicator color={palette.act} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.back} testID="audit-back">
          <Ionicons name="chevron-back" size={20} color={palette.textPrimary} />
          <Text style={styles.backText}>Back</Text>
        </Pressable>
        <View style={{ width: 3, height: 40, backgroundColor: verdictColor(rec.verdict), borderRadius: 2 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: spacing(4), paddingBottom: spacing(20) }} testID="audit-detail">
        <Text style={styles.title}>{rec.summary}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing(1.5), marginTop: spacing(2) }}>
          <StatusChip label={rec.verdict} tone={
            rec.verdict === "success" ? "ok" :
            rec.verdict === "partial" ? "warn" :
            rec.verdict === "pending" ? "muted" : "bad"
          } />
          <StatusChip label={rec.kind} tone="info" />
          {rec.capability_id ? <StatusChip label={rec.capability_id} tone="info" /> : null}
        </View>
        <KV k="id" v={rec.id} />
        <KV k="started_at" v={rec.started_at} />
        {rec.completed_at ? <KV k="completed_at" v={rec.completed_at} /> : null}
        {rec.plan_id ? <KV k="plan_id" v={rec.plan_id} /> : null}
        {rec.persona_id ? <KV k="persona_id" v={rec.persona_id} /> : null}

        {rec.args ? (
          <Section label="args">
            <Text style={styles.mono}>{JSON.stringify(rec.args, null, 2)}</Text>
          </Section>
        ) : null}

        {rec.evidence ? (
          <Section label="evidence">
            <KV k="exit_code" v={String(rec.evidence.exit_code)} tone={rec.evidence.exit_code === 0 ? "ok" : "bad"} />
            <KV k="duration_ms" v={String(rec.evidence.duration_ms)} />
            <KV k="gateway" v={rec.evidence.gateway_reachable ? "reachable" : "UNREACHABLE"} tone={rec.evidence.gateway_reachable ? "ok" : "bad"} />
            {rec.evidence.stdout ? (
              <Section label="stdout" inner>
                <Text style={styles.mono}>{rec.evidence.stdout || "∅"}</Text>
              </Section>
            ) : null}
            {rec.evidence.stderr ? (
              <Section label="stderr" inner tone="bad">
                <Text style={[styles.mono, { color: palette.verdictFailed }]}>{rec.evidence.stderr}</Text>
              </Section>
            ) : null}
            {rec.evidence.verifications.length ? (
              <Section label="verifications" inner>
                {rec.evidence.verifications.map((v, i) => (
                  <Text key={i} style={styles.mono}>
                    {v.passed ? "✓" : "✗"} {v.kind} — {v.detail}
                  </Text>
                ))}
              </Section>
            ) : null}
          </Section>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const KV: React.FC<{ k: string; v: string; tone?: "ok" | "bad" }> = ({ k, v, tone }) => (
  <View style={{ flexDirection: "row", marginTop: spacing(1.5), justifyContent: "space-between" }}>
    <Text style={{ color: palette.textMuted, fontFamily: type.mono, fontSize: 11 }}>{k}</Text>
    <Text
      style={[
        { color: palette.textPrimary, fontFamily: type.mono, fontSize: 11, maxWidth: "60%" },
        tone === "ok" && { color: palette.verdictSuccess },
        tone === "bad" && { color: palette.verdictFailed },
      ]}
      selectable
    >
      {v}
    </Text>
  </View>
);

const Section: React.FC<{ label: string; inner?: boolean; tone?: "bad"; children: React.ReactNode }> = ({ label, inner, tone, children }) => (
  <View style={[styles.section, inner && styles.sectionInner, tone === "bad" && { borderColor: palette.verdictFailed + "55" }]}>
    <Text style={styles.sectionLabel}>{label}</Text>
    {children}
  </View>
);

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing(4),
    paddingVertical: spacing(2),
  },
  back: { flexDirection: "row", alignItems: "center", gap: spacing(1) },
  backText: { color: palette.textPrimary, fontFamily: type.sans, fontSize: 14 },
  title: { color: palette.textPrimary, fontSize: 20, fontFamily: type.sans, lineHeight: 26 },
  section: {
    marginTop: spacing(4),
    padding: spacing(3),
    backgroundColor: palette.surface,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
  },
  sectionInner: {
    marginTop: spacing(3),
    backgroundColor: palette.bg,
  },
  sectionLabel: {
    color: palette.textMuted,
    fontFamily: type.mono,
    fontSize: 10,
    letterSpacing: 1.4,
    marginBottom: spacing(2),
  },
  mono: {
    color: palette.textSecondary,
    fontFamily: type.mono,
    fontSize: 12,
    lineHeight: 17,
  },
  err: { color: palette.verdictFailed, padding: spacing(4), fontFamily: type.mono },
});
