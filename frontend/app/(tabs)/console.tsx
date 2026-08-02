// Command console — the "act on my behalf" surface.
//
// Runs the vertical slice: transcript → plan → policy → gateway → audit.
// The pipeline is multi-step: every step is executed sequentially, each
// produces its own audit record, and the console shows a per-step ledger
// so the user can see exactly what happened at each hop.
//
// Voice honesty note: hands-free STT requires the native
// VoiceCaptureForegroundService (see /app/native-android-contracts). Until
// that is compiled and installed, the console accepts typed input and
// speaks the final message via expo-speech (TTS is universally available).

import React, { useCallback, useEffect, useState } from "react";
import {
  View, Text, TextInput, StyleSheet, Pressable, ScrollView,
  KeyboardAvoidingView, Platform, ActivityIndicator,
} from "react-native";
import * as Speech from "expo-speech";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter, useFocusEffect } from "expo-router";

import { palette, radii, spacing, type, verdictColor } from "@/src/theme";
import { StatusChip } from "@/src/components/StatusChip";
import { planFromTranscript, executePlan, RunResult } from "@/src/planner";
import { api } from "@/src/api/client";
import { config } from "@/src/state/config";
import { healthCheck } from "@/src/api/llamaClient";

export default function Console() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [gateway, setGateway] = useState({ url: "", token: false });
  const [llama, setLlama] = useState({ url: "", healthy: false });
  const [tier, setTier] = useState<"llama_local" | "rule_based">("rule_based");

  useEffect(() => { refresh(); }, []);
  useFocusEffect(useCallback(() => { refresh(); }, []));

  const refresh = async () => {
    const g = await config.getGateway();
    const t = await config.getGatewayToken();
    const l = await config.getLlama();
    const cur = await config.getTier();
    setGateway({ url: g.url, token: !!t });
    setTier(cur);
    if (l.url) {
      const h = await healthCheck({ url: l.url });
      setLlama({ url: l.url, healthy: h.ok });
    } else {
      setLlama({ url: "", healthy: false });
    }
  };

  const run = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setResult(null);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});

    try {
      const step1 = await planFromTranscript(text.trim());
      if (!step1.plan) {
        const r: RunResult = {
          transcript: text.trim(),
          reasoning_source: step1.reasoning_source,
          verdict: "failed",
          stepOutcomes: [],
          message: step1.reasoning_reason || "No usable plan could be built from that command.",
        };
        setResult(r);
        speak(r.message);
        await api.createAudit({
          kind: "system", verdict: "failed", summary: r.message,
          tags: ["planner", step1.reasoning_source],
        }).catch(() => {});
        return;
      }
      const outcome = await executePlan(step1.plan, step1.memorySlugs ?? []);
      if (step1.reasoning_reason) outcome.reasoning_reason = step1.reasoning_reason;
      if (step1.reasoning_audit_id) outcome.reasoning_audit_id = step1.reasoning_audit_id;
      setResult(outcome);
      speak(outcome.message);
    } catch (e: any) {
      const r: RunResult = {
        transcript: text.trim(),
        reasoning_source: "rule_based",
        verdict: "failed",
        stepOutcomes: [],
        message: e?.message || "Unhandled error",
      };
      setResult(r);
      speak(r.message);
    } finally {
      setBusy(false);
    }
  };

  const speak = (msg: string) => {
    try { Speech.speak(msg, { pitch: 1.0, rate: 1.0 }); } catch { /* ignore */ }
  };

  const gatewayReady = !!gateway.url && !!gateway.token;
  const reasoningReady = tier === "rule_based" || (tier === "llama_local" && llama.healthy);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: spacing(20) }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.header}>
          <Text style={styles.h1}>COMMAND</Text>
          <Text style={styles.h1sub}>Speak or type. The plan is built, checked, and executed.</Text>
        </View>

        <View style={styles.readyRow} testID="console-status">
          <StatusChip
            label={gatewayReady ? "gateway ready" : "gateway not configured"}
            tone={gatewayReady ? "ok" : "warn"}
            testID="chip-gateway-ready"
          />
          <StatusChip
            label={
              tier === "llama_local"
                ? (llama.healthy ? "local reasoning up" : "local reasoning down")
                : "rule-based reasoning"
            }
            tone={reasoningReady ? "ok" : "warn"}
            testID="chip-reasoning-ready"
          />
        </View>

        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View style={styles.inputWrap}>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="e.g. show me uptime and then list files in ~/workspace"
              placeholderTextColor={palette.textMuted}
              style={styles.input}
              multiline
              editable={!busy}
              testID="console-input"
            />
            <View style={styles.inputHintRow}>
              <Text style={styles.hint}>
                Multi-step commands are supported when local reasoning produces
                more than one step. Hands-free capture needs the native
                VoiceCaptureService.
              </Text>
            </View>
          </View>
        </KeyboardAvoidingView>

        <Pressable
          onPress={run}
          disabled={busy || !text.trim()}
          style={({ pressed }) => [
            styles.runBtn,
            (!text.trim() || busy) && styles.runBtnDisabled,
            pressed && { opacity: 0.85 },
          ]}
          testID="console-run"
        >
          {busy ? (
            <ActivityIndicator color={palette.textInverse} />
          ) : (
            <>
              <Ionicons name="play" size={16} color={palette.textInverse} />
              <Text style={styles.runText}>EXECUTE</Text>
            </>
          )}
        </Pressable>

        {result ? <ResultBlock r={result} onOpenAudit={(id) => router.push(`/audit/${id}` as any)} /> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const ResultBlock: React.FC<{ r: RunResult; onOpenAudit: (id: string) => void }> = ({ r, onOpenAudit }) => (
  <View style={styles.result} testID="console-result">
    <View style={{ flexDirection: "row", gap: spacing(1.5), flexWrap: "wrap", marginBottom: spacing(2) }}>
      <StatusChip
        label={r.verdict}
        tone={
          r.verdict === "success" ? "ok"
          : r.verdict === "partial" ? "warn"
          : r.verdict === "pending" ? "muted"
          : "bad"
        }
        testID={`result-verdict-${r.verdict}`}
      />
      <StatusChip label={`source: ${r.reasoning_source}`} tone="info" />
      {r.plan ? <StatusChip label={`${r.plan.steps.length} step${r.plan.steps.length === 1 ? "" : "s"}`} tone="muted" /> : null}
    </View>
    <Text style={styles.resultMsg}>{r.message}</Text>
    {r.reasoning_reason ? (
      <Text style={styles.reasoningReason} testID="result-reasoning-reason">Reasoning note: {r.reasoning_reason}</Text>
    ) : null}
    {r.reasoning_audit_id ? (
      <Pressable onPress={() => onOpenAudit(r.reasoning_audit_id!)} testID="open-reasoning-audit">
        <Text style={styles.openLink}>Inspect the reasoning transaction →</Text>
      </Pressable>
    ) : null}

    {r.stepOutcomes.length > 0 ? (
      <View style={styles.steps} testID="result-steps">
        <Text style={styles.stepsLabel}>STEPS</Text>
        {r.stepOutcomes.map((s) => (
          <View key={s.step_index} style={styles.stepRow} testID={`step-${s.step_index}`}>
            <View style={{ width: 3, alignSelf: "stretch", backgroundColor: verdictColor(s.verdict), marginRight: spacing(2), borderRadius: 2 }} />
            <View style={{ flex: 1 }}>
              <Text style={styles.stepHead}>
                {s.step_index + 1}. {s.capability_id}
              </Text>
              <View style={{ flexDirection: "row", gap: spacing(1), marginTop: 3 }}>
                <StatusChip label={s.verdict} tone={
                  s.verdict === "success" ? "ok" :
                  s.verdict === "partial" ? "warn" :
                  s.verdict === "denied" || s.verdict === "failed" ? "bad" :
                  "muted"
                } />
                {s.audit_id ? (
                  <Pressable onPress={() => onOpenAudit(s.audit_id!)} testID={`open-step-audit-${s.step_index}`}>
                    <Text style={styles.openInline}>audit →</Text>
                  </Pressable>
                ) : null}
              </View>
              <Text style={styles.stepMsg}>{s.message}</Text>
              {s.outcome?.response?.stdout ? (
                <View style={styles.miniPre}>
                  <Text style={styles.miniPreText}>{s.outcome.response.stdout.trim().slice(0, 320)}</Text>
                </View>
              ) : null}
            </View>
          </View>
        ))}
      </View>
    ) : null}
  </View>
);

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: { paddingHorizontal: spacing(4), paddingTop: spacing(2), paddingBottom: spacing(3) },
  h1: {
    color: palette.textPrimary, fontFamily: type.mono, fontSize: 22,
    letterSpacing: 3, fontWeight: "700",
  },
  h1sub: { color: palette.textSecondary, fontFamily: type.sans, marginTop: spacing(1), fontSize: 13 },
  readyRow: {
    flexDirection: "row", gap: spacing(2),
    paddingHorizontal: spacing(4), marginBottom: spacing(3), flexWrap: "wrap",
  },
  inputWrap: {
    marginHorizontal: spacing(4),
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    padding: spacing(3),
  },
  input: {
    color: palette.textPrimary,
    fontFamily: type.mono,
    fontSize: 15,
    minHeight: 88,
    textAlignVertical: "top",
  },
  inputHintRow: {
    marginTop: spacing(2),
    borderTopColor: palette.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing(2),
  },
  hint: { color: palette.textMuted, fontFamily: type.mono, fontSize: 10, lineHeight: 15 },
  runBtn: {
    marginTop: spacing(4),
    marginHorizontal: spacing(4),
    backgroundColor: palette.act,
    borderRadius: radii.pill,
    paddingVertical: spacing(3.5),
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: spacing(2),
  },
  runBtnDisabled: { opacity: 0.4 },
  runText: {
    color: palette.textInverse,
    fontFamily: type.mono,
    fontWeight: "700",
    letterSpacing: 2,
    fontSize: 13,
  },
  result: {
    marginHorizontal: spacing(4),
    marginTop: spacing(4),
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    padding: spacing(3),
  },
  resultMsg: { color: palette.textPrimary, fontSize: 15, lineHeight: 22 },
  reasoningReason: {
    color: palette.verdictPartial, fontFamily: type.mono, fontSize: 11,
    marginTop: spacing(2), lineHeight: 16,
  },
  openLink: { color: palette.act, fontFamily: type.mono, fontSize: 12, marginTop: spacing(2), letterSpacing: 0.8 },
  openInline: { color: palette.act, fontFamily: type.mono, fontSize: 11 },
  steps: {
    marginTop: spacing(3),
    paddingTop: spacing(3),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  stepsLabel: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.2,
    marginBottom: spacing(2),
  },
  stepRow: { flexDirection: "row", marginBottom: spacing(2) },
  stepHead: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 13 },
  stepMsg: { color: palette.textSecondary, fontFamily: type.sans, fontSize: 12, marginTop: 4, lineHeight: 17 },
  miniPre: {
    marginTop: spacing(1.5), backgroundColor: palette.bg, borderRadius: radii.sm,
    padding: spacing(1.5), borderColor: palette.border, borderWidth: StyleSheet.hairlineWidth,
  },
  miniPreText: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 11, lineHeight: 15 },
});
