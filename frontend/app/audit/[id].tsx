// Full audit record detail — the trustworthy receipt.
// Shows verdict, evidence, and the ACTUAL request/response payloads that
// crossed the wire. The audit trail is the whole point.

import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, Pressable } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";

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
        <Text style={styles.err} testID="audit-error">{err}</Text>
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

  const reqPayload = rec.evidence?.request_payload ?? (rec.args as any)?.request_body;
  const respPayload = rec.evidence?.response_payload ?? (rec.args as any)?.response_body;
  const reasoningTx = rec.tags.includes("reasoning") && rec.args ? (rec.args as any) : null;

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
          {rec.tags.map((t) => <StatusChip key={t} label={t} tone="muted" />)}
        </View>
        <KV k="id" v={rec.id} />
        <KV k="started_at" v={rec.started_at} />
        {rec.completed_at ? <KV k="completed_at" v={rec.completed_at} /> : null}
        {rec.plan_id ? <KV k="plan_id" v={rec.plan_id} /> : null}
        {rec.persona_id ? <KV k="persona_id" v={rec.persona_id} /> : null}

        {rec.evidence ? (
          <Section label="evidence">
            <KV k="exit_code" v={String(rec.evidence.exit_code)} tone={rec.evidence.exit_code === 0 ? "ok" : "bad"} />
            <KV k="duration_ms" v={String(rec.evidence.duration_ms)} />
            <KV k="gateway" v={rec.evidence.gateway_reachable ? "reachable" : "UNREACHABLE"} tone={rec.evidence.gateway_reachable ? "ok" : "bad"} />
            {rec.evidence.gateway_url ? <KV k="gateway_url" v={rec.evidence.gateway_url} /> : null}
            {rec.evidence.stdout ? (
              <PreBlock label="stdout" content={rec.evidence.stdout} testID="evidence-stdout" />
            ) : null}
            {rec.evidence.stderr ? (
              <PreBlock label="stderr" content={rec.evidence.stderr} tone="bad" testID="evidence-stderr" />
            ) : null}
            {rec.evidence.verifications.length ? (
              <Section label="verifications" inner>
                {rec.evidence.verifications.map((v, i) => (
                  <Text key={i} style={styles.mono} testID={`verification-${i}`}>
                    {v.passed ? "✓" : "✗"} {v.kind} — {v.detail}
                  </Text>
                ))}
              </Section>
            ) : null}
          </Section>
        ) : null}

        {reqPayload ? (
          <PreBlock
            label="request payload sent to gateway (auth_token redacted)"
            content={JSON.stringify(reqPayload, null, 2)}
            testID="wire-request"
            copyable
          />
        ) : null}

        {respPayload ? (
          <PreBlock
            label="response payload received"
            content={JSON.stringify(respPayload, null, 2)}
            testID="wire-response"
            copyable
          />
        ) : null}

        {reasoningTx?.url ? (
          <Section label="reasoning transaction">
            <KV k="url" v={String(reasoningTx.url)} />
            {reasoningTx.model ? <KV k="model" v={String(reasoningTx.model)} /> : null}
            {reasoningTx.runtime_ms != null ? <KV k="runtime_ms" v={String(reasoningTx.runtime_ms)} /> : null}
            {reasoningTx.http_status != null ? <KV k="http_status" v={String(reasoningTx.http_status)} /> : null}
            {reasoningTx.raw_completion ? (
              <PreBlock label="model raw completion" content={String(reasoningTx.raw_completion)} testID="reasoning-raw" />
            ) : null}
          </Section>
        ) : null}

        {rec.args && !reqPayload && !respPayload && !reasoningTx?.url ? (
          <PreBlock label="args" content={JSON.stringify(rec.args, null, 2)} />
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

const Section: React.FC<{ label: string; inner?: boolean; children: React.ReactNode }> = ({ label, inner, children }) => (
  <View style={[styles.section, inner && styles.sectionInner]}>
    <Text style={styles.sectionLabel}>{label}</Text>
    {children}
  </View>
);

const PreBlock: React.FC<{ label: string; content: string; tone?: "bad"; testID?: string; copyable?: boolean }> = ({ label, content, tone, testID, copyable }) => {
  const copy = async () => {
    await Clipboard.setStringAsync(content);
    Haptics.selectionAsync().catch(() => {});
  };
  return (
    <View style={styles.section}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={styles.sectionLabel}>{label}</Text>
        {copyable ? (
          <Pressable onPress={copy} testID={`${testID}-copy`}>
            <Text style={styles.copyLink}>COPY</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={[styles.pre, tone === "bad" && { borderColor: palette.verdictFailed + "55" }]}>
        <Text style={[styles.preText, tone === "bad" && { color: palette.verdictFailed }]} selectable testID={testID}>
          {content.trim() || "∅"}
        </Text>
      </View>
    </View>
  );
};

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
  sectionInner: { marginTop: spacing(3), backgroundColor: palette.bg },
  sectionLabel: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.4,
    marginBottom: spacing(2),
  },
  copyLink: { color: palette.act, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.2 },
  pre: {
    marginTop: spacing(1),
    backgroundColor: palette.bg,
    borderColor: palette.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.sm,
    padding: spacing(2),
  },
  preText: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 12, lineHeight: 17 },
  mono: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 12, lineHeight: 17 },
  err: { color: palette.verdictFailed, padding: spacing(4), fontFamily: type.mono },
});
