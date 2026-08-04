// PlatFormula.ONE — Avatar assistant surface.
//
// This is the screen the owner actually talks to. It is a thin, honest shell
// over the same pipeline the Console runs (transcript → plan → policy →
// gateway → audit); it adds no execution path of its own, so anything the
// avatar claims to have done has a real audit record behind it.
//
// The avatar's visual state is derived from the pipeline, never set
// decoratively: REASONING means a planner call is genuinely in flight,
// EXECUTING means gateway requests are open, NEEDS YOU means the control
// plane is holding approvals, BLOCKED means a policy denial or a failed step.
//
// Device features exposed here (persona, voice-out, reasoning tier, capture)
// are the real persisted config values — the same ones Settings writes.

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View, Text, TextInput, StyleSheet, Pressable, ScrollView,
  ActivityIndicator, Platform, KeyboardAvoidingView,
} from "react-native";
import * as Speech from "expo-speech";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter, useFocusEffect } from "expo-router";

import { palette, radii, spacing, type } from "@/src/theme";
import { Avatar, AvatarState, FeaturePill } from "@/src/components/Avatar";
import { StatusChip } from "@/src/components/StatusChip";
import { useVoiceInput } from "@/src/hooks/use-voice-input";
import { planFromTranscript, executePlan, runApprovedPlan, RunResult } from "@/src/planner";
import { api, Persona } from "@/src/api/client";
import { config, ReasoningTier } from "@/src/state/config";

// Deliberately read-only and low-risk: these are the commands that are safe to
// fire from a single tap without reading a confirmation first.
const QUICK_ACTIONS: { label: string; icon: any; transcript: string }[] = [
  { label: "Uptime",   icon: "pulse-outline",     transcript: "show me uptime" },
  { label: "Files",    icon: "folder-outline",    transcript: "list files in ~/workspace" },
  { label: "Git",      icon: "git-branch-outline", transcript: "git status in ~/workspace" },
];

export default function AvatarScreen() {
  const router = useRouter();

  const [state, setState] = useState<AvatarState>("idle");
  const [detail, setDetail] = useState<string>("");
  const [said, setSaid] = useState<string>("Ready when you are.");
  const [heard, setHeard] = useState<string>("");
  const [text, setText] = useState("");
  const [result, setResult] = useState<RunResult | null>(null);
  const [busy, setBusy] = useState(false);

  // Device-feature state
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [personaId, setPersonaId] = useState("persona-owner");
  const [tier, setTier] = useState<ReasoningTier>("rule_based");
  const [voiceOut, setVoiceOut] = useState(true);
  const [ready, setReady] = useState({ gateway: false, controlPlane: false });

  // Guards a late pipeline callback from overwriting state after unmount.
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; Speech.stop(); }, []);

  /**
   * Says `msg` and settles on `resting` once speech ends.
   *
   * `resting` matters: when the pipeline is holding on approval or has been
   * blocked, the avatar has to go back to showing *that*, not to READY.
   * Speaking is a transient overlay on the pipeline state, never a reset of
   * it — and TTS end events fire immediately on platforms with no voice
   * installed, so this path runs constantly.
   */
  const speak = useCallback((msg: string, resting: AvatarState = "idle") => {
    setSaid(msg);
    if (!voiceOut) {
      setState(resting);
      return;
    }
    const settle = () => {
      if (mounted.current) setState((s) => (s === "speaking" ? resting : s));
    };
    try {
      Speech.stop();
      setState("speaking");
      Speech.speak(msg, { pitch: 1.0, rate: 1.0, onDone: settle, onStopped: settle, onError: settle });
    } catch {
      // TTS is a nicety; a failure here must not swallow the written answer
      // or strand the avatar in a state the pipeline is not actually in.
      setState(resting);
    }
  }, [voiceOut]);

  const refresh = useCallback(async () => {
    const [p, pid, t, g, token] = await Promise.all([
      api.listPersonas().catch(() => [] as Persona[]),
      config.getPersona(),
      config.getTier(),
      config.getGateway(),
      config.getGatewayToken(),
    ]);
    if (!mounted.current) return;
    setPersonas(p);
    setPersonaId(pid);
    setTier(t);
    const cpOk = await api.status().then((s) => s.ok).catch(() => false);
    if (!mounted.current) return;
    setReady({ gateway: !!g.url && !!token, controlPlane: cpOk });
    setState((s) => (s === "idle" && !cpOk ? "offline" : s === "offline" && cpOk ? "idle" : s));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));

  // ---- the pipeline ------------------------------------------------------

  const submit = useCallback(async (transcript: string) => {
    const t = transcript.trim();
    if (!t || busy) return;
    setBusy(true);
    setHeard(t);
    setResult(null);
    setText("");
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});

    try {
      setState("thinking");
      setDetail(tier === "llama_local" ? "local model" : "rule parser");
      const planned = await planFromTranscript(t);

      if (!planned.plan) {
        const msg = planned.reasoning_reason
          || "I could not turn that into a plan I am allowed to run.";
        setDetail("");
        speak(msg, "blocked");
        await api.createAudit({
          kind: "system", verdict: "failed", summary: msg,
          tags: ["avatar", "planner", planned.reasoning_source],
        }).catch(() => {});
        return;
      }

      setState("acting");
      setDetail(`${planned.plan.steps.length} step${planned.plan.steps.length === 1 ? "" : "s"}`);
      const outcome = await executePlan(planned.plan, planned.memorySlugs ?? []);
      if (planned.reasoning_reason) outcome.reasoning_reason = planned.reasoning_reason;
      if (planned.reasoning_audit_id) outcome.reasoning_audit_id = planned.reasoning_audit_id;
      if (!mounted.current) return;

      setResult(outcome);
      setDetail("");
      if (outcome.requiresApproval) {
        speak(outcome.message, "awaiting");
      } else if (outcome.verdict === "denied" || outcome.verdict === "failed") {
        speak(outcome.message, "blocked");
      } else {
        speak(spokenSummary(outcome), outcome.verdict === "partial" ? "awaiting" : "idle");
      }
    } catch (e: any) {
      if (!mounted.current) return;
      setDetail("");
      speak(e?.message || "Something failed before I could run that.", "blocked");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [busy, tier, speak]);

  const resolveApprovals = useCallback(async (decision: "approved" | "denied") => {
    if (!result?.approvalIds?.length || !result.plan || !result.evaluation) return;
    setBusy(true);
    Haptics.impactAsync(
      decision === "approved" ? Haptics.ImpactFeedbackStyle.Heavy : Haptics.ImpactFeedbackStyle.Light,
    ).catch(() => {});
    try {
      for (const id of result.approvalIds) {
        await api.resolveApproval(id, decision).catch(() => {});
      }
      if (decision === "denied") {
        const msg = "Denied. Nothing was run.";
        await api.createAudit({
          kind: "policy_denial", plan_id: result.plan.id, verdict: "denied",
          summary: `Owner denied ${result.approvalIds.length} held step(s) from the avatar.`,
          tags: ["avatar", "approval", "denied"],
          completed_at: new Date().toISOString(),
        }).catch(() => {});
        setResult({ ...result, requiresApproval: false, verdict: "denied", message: msg });
        speak(msg, "blocked");
        return;
      }
      setState("acting");
      setDetail("owner approved");
      // Carry the memory selection across the approval hold, so skills that
      // shaped a plan the owner approved still get reinforced.
      const ran = await runApprovedPlan(result.plan, result.evaluation,
                                        result.memorySlugs ?? []);
      if (!mounted.current) return;
      setResult(ran);
      setDetail("");
      speak(
        spokenSummary(ran),
        ran.verdict === "failed" || ran.verdict === "denied" ? "blocked"
        : ran.verdict === "partial" ? "awaiting"
        : "idle",
      );
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [result, speak]);

  const voice = useVoiceInput(submit);

  // The avatar shows LISTENING for as long as the microphone is genuinely open.
  useEffect(() => {
    if (voice.listening) setState("listening");
    else setState((s) => (s === "listening" ? "idle" : s));
  }, [voice.listening]);

  // ---- device features ---------------------------------------------------

  const cyclePersona = async () => {
    if (personas.length === 0) return;
    const idx = personas.findIndex((p) => p.id === personaId);
    const next = personas[(idx + 1) % personas.length];
    setPersonaId(next.id);
    await config.setPersona(next.id);
    Haptics.selectionAsync().catch(() => {});
  };

  const cycleTier = async () => {
    const next: ReasoningTier = tier === "llama_local" ? "rule_based" : "llama_local";
    setTier(next);
    await config.setTier(next);
    Haptics.selectionAsync().catch(() => {});
  };

  const toggleVoiceOut = () => {
    setVoiceOut((v) => {
      if (v) Speech.stop();
      return !v;
    });
    Haptics.selectionAsync().catch(() => {});
  };

  const persona = personas.find((p) => p.id === personaId);
  const micDisabled = busy || !voice.availability.supported;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: spacing(20) }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.header}>
          <Text style={styles.h1}>ASSISTANT</Text>
          <View style={{ flexDirection: "row", gap: spacing(4), alignItems: "center" }}>
          <Pressable
            onPress={() => router.push("/memory" as any)}
            hitSlop={10}
            testID="avatar-open-memory"
          >
            <Ionicons name="library-outline" size={20} color={palette.textMuted} />
          </Pressable>
          <Pressable
            onPress={() => router.push("/settings" as any)}
            hitSlop={10}
            testID="avatar-open-settings"
          >
            <Ionicons name="cog-outline" size={20} color={palette.textMuted} />
          </Pressable>
          </View>
        </View>

        <View style={styles.stage}>
          <Avatar state={state} detail={detail} testID="avatar" />
        </View>

        {/* What it heard / what it said — the conversation record. */}
        <View style={styles.dialogue}>
          {heard ? (
            <View style={styles.heardBubble} testID="avatar-heard">
              <Text style={styles.bubbleLabel}>YOU</Text>
              <Text style={styles.heardText}>{heard}</Text>
            </View>
          ) : null}
          {voice.partial ? (
            <View style={styles.heardBubble} testID="avatar-partial">
              <Text style={styles.bubbleLabel}>HEARING…</Text>
              <Text style={styles.partialText}>{voice.partial}</Text>
            </View>
          ) : null}
          <View style={styles.saidBubble} testID="avatar-said">
            <Text style={styles.bubbleLabel}>ASSISTANT</Text>
            <Text style={styles.saidText}>{said}</Text>
            {result?.reasoning_audit_id ? (
              <Pressable onPress={() => router.push(`/audit/${result.reasoning_audit_id}` as any)}>
                <Text style={styles.link}>inspect reasoning →</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Approval hold — the assistant will not proceed without a tap here. */}
        {result?.requiresApproval ? (
          <View style={styles.approval} testID="avatar-approval">
            <Text style={styles.approvalTitle}>APPROVAL REQUIRED</Text>
            {result.evaluation?.decisions
              .map((d, i) => ({ d, i }))
              .filter((x) => x.d.effect === "require_approval")
              .map(({ d, i }) => (
                <Text key={i} style={styles.approvalReason}>
                  {d.capability_id} — {d.reason}
                </Text>
              ))}
            <View style={styles.approvalRow}>
              <Pressable
                style={[styles.approveBtn, busy && styles.btnDisabled]}
                onPress={() => resolveApprovals("approved")}
                disabled={busy}
                testID="avatar-approve"
              >
                <Text style={styles.approveText}>APPROVE &amp; RUN</Text>
              </Pressable>
              <Pressable
                style={[styles.denyBtn, busy && styles.btnDisabled]}
                onPress={() => resolveApprovals("denied")}
                disabled={busy}
                testID="avatar-deny"
              >
                <Text style={styles.denyText}>DENY</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Per-step ledger — the avatar never summarises without the receipts. */}
        {result && result.stepOutcomes.length > 0 ? (
          <View style={styles.steps} testID="avatar-steps">
            {result.stepOutcomes.map((s) => (
              <Pressable
                key={s.step_index}
                style={styles.stepRow}
                onPress={() => s.audit_id && router.push(`/audit/${s.audit_id}` as any)}
                disabled={!s.audit_id}
                testID={`avatar-step-${s.step_index}`}
              >
                <StatusChip
                  label={s.verdict}
                  tone={
                    s.verdict === "success" ? "ok"
                    : s.verdict === "partial" ? "warn"
                    : s.verdict === "failed" || s.verdict === "denied" ? "bad"
                    : "muted"
                  }
                />
                <Text style={styles.stepText} numberOfLines={1}>
                  {s.capability_id}
                </Text>
                {s.audit_id ? <Text style={styles.stepAudit}>audit →</Text> : null}
              </Pressable>
            ))}
          </View>
        ) : null}

        {/* Quick actions. */}
        <View style={styles.quickRow}>
          {QUICK_ACTIONS.map((q) => (
            <Pressable
              key={q.label}
              style={[styles.quick, busy && styles.btnDisabled]}
              onPress={() => submit(q.transcript)}
              disabled={busy}
              testID={`avatar-quick-${q.label.toLowerCase()}`}
            >
              <Ionicons name={q.icon} size={16} color={palette.textSecondary} />
              <Text style={styles.quickText}>{q.label}</Text>
            </Pressable>
          ))}
        </View>

        {/* Input row: mic + text. */}
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View style={styles.inputRow}>
            <Pressable
              onPress={() => (voice.listening ? voice.stop() : voice.start())}
              disabled={micDisabled}
              style={[
                styles.mic,
                voice.listening && styles.micLive,
                micDisabled && styles.btnDisabled,
              ]}
              testID="avatar-mic"
            >
              <Ionicons
                name={voice.listening ? "stop" : "mic"}
                size={20}
                color={voice.listening ? palette.textInverse : palette.textSecondary}
              />
            </Pressable>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="Ask for something…"
              placeholderTextColor={palette.textMuted}
              style={styles.input}
              editable={!busy}
              onSubmitEditing={() => submit(text)}
              returnKeyType="send"
              testID="avatar-input"
            />
            <Pressable
              onPress={() => submit(text)}
              disabled={busy || !text.trim()}
              style={[styles.send, (busy || !text.trim()) && styles.btnDisabled]}
              testID="avatar-send"
            >
              {busy
                ? <ActivityIndicator color={palette.textInverse} size="small" />
                : <Ionicons name="arrow-up" size={20} color={palette.textInverse} />}
            </Pressable>
          </View>
        </KeyboardAvoidingView>

        {!voice.availability.supported ? (
          <Text style={styles.micNote} testID="avatar-mic-note">
            {voice.availability.reason}
          </Text>
        ) : null}

        {/* On-device recognition needs its language model installed once.
            Prompting for it beats the first capture failing for a reason that
            looks like a bug. */}
        {voice.availability.supported && !voice.modelReady ? (
          <Pressable
            onPress={() => voice.downloadModel()}
            disabled={voice.downloadingModel}
            style={[styles.modelBtn, voice.downloadingModel && styles.btnDisabled]}
            testID="avatar-download-model"
          >
            {voice.downloadingModel
              ? <ActivityIndicator color={palette.act} size="small" />
              : <Text style={styles.modelBtnText}>INSTALL ON-DEVICE SPEECH MODEL</Text>}
          </Pressable>
        ) : null}

        {/* Whether audio is leaving the phone is never allowed to be
            invisible — it is the one promise this project is built on. */}
        {voice.availability.supported ? (
          <Text
            style={[styles.micNote, voice.usingNetwork && { color: palette.verdictPartial }]}
            testID="avatar-mic-privacy"
          >
            {voice.usingNetwork
              ? "Speech is transcribed off-device by the browser's recogniser — audio leaves this machine."
              : "Speech is transcribed on-device. Audio does not leave the phone."}
          </Text>
        ) : null}

        {voice.error ? <Text style={styles.micError} testID="avatar-mic-error">{voice.error}</Text> : null}

        {/* Device features the avatar controls. */}
        <View style={styles.features}>
          <Pressable onPress={cyclePersona} testID="avatar-feature-persona">
            <FeaturePill label="PERSONA" value={persona?.label ?? "—"} />
          </Pressable>
          <Pressable onPress={cycleTier} testID="avatar-feature-tier">
            <FeaturePill
              label="REASONING"
              value={tier === "llama_local" ? "LOCAL AI" : "RULES"}
              on={tier === "llama_local"}
            />
          </Pressable>
          <Pressable onPress={toggleVoiceOut} testID="avatar-feature-voice">
            <FeaturePill label="VOICE OUT" value={voiceOut ? "ON" : "OFF"} on={voiceOut} />
          </Pressable>
        </View>

        <View style={styles.readyRow}>
          <StatusChip
            label={ready.controlPlane ? "control plane up" : "control plane down"}
            tone={ready.controlPlane ? "ok" : "bad"}
            testID="avatar-chip-control-plane"
          />
          <StatusChip
            label={ready.gateway ? "gateway ready" : "gateway not configured"}
            tone={ready.gateway ? "ok" : "warn"}
            testID="avatar-chip-gateway"
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/** Reads back the outcome with the detail a person actually wants spoken. */
function spokenSummary(r: RunResult): string {
  const firstWithOutput = r.stepOutcomes.find((s) => s.outcome?.response?.stdout?.trim());
  const stdout = firstWithOutput?.outcome?.response?.stdout?.trim();
  if (r.verdict === "success" && stdout) {
    const oneLine = stdout.split("\n")[0].slice(0, 180);
    return r.stepOutcomes.length === 1 ? oneLine : `${r.message} ${oneLine}`;
  }
  // Steps with no stdout — memory writes especially — carry their result in
  // the step message. "Completed 1 step(s)" tells the owner nothing about
  // what was actually remembered.
  if (r.verdict === "success" && r.stepOutcomes.length === 1) {
    const only = r.stepOutcomes[0];
    if (only.message && only.message !== "Done.") return only.message;
  }
  return r.message;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: spacing(4), paddingTop: spacing(2), paddingBottom: spacing(1),
  },
  h1: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 20, letterSpacing: 3, fontWeight: "700" },
  stage: { paddingTop: spacing(5), paddingBottom: spacing(6), alignItems: "center" },

  dialogue: { paddingHorizontal: spacing(4), gap: spacing(2) },
  heardBubble: {
    backgroundColor: palette.surfaceElev, borderRadius: radii.lg,
    padding: spacing(3), borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
  },
  saidBubble: {
    backgroundColor: palette.surface, borderRadius: radii.lg,
    padding: spacing(3), borderWidth: StyleSheet.hairlineWidth, borderColor: palette.borderStrong,
  },
  bubbleLabel: { color: palette.textMuted, fontFamily: type.mono, fontSize: 9, letterSpacing: 1.4, marginBottom: 4 },
  heardText: { color: palette.textSecondary, fontSize: 14, lineHeight: 20 },
  partialText: { color: palette.kindCall, fontSize: 14, lineHeight: 20, fontStyle: "italic" },
  saidText: { color: palette.textPrimary, fontSize: 15, lineHeight: 22 },
  link: { color: palette.act, fontFamily: type.mono, fontSize: 11, marginTop: spacing(2) },

  approval: {
    marginHorizontal: spacing(4), marginTop: spacing(3), padding: spacing(3),
    backgroundColor: "rgba(245,183,64,0.08)", borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.verdictPartial + "66",
  },
  approvalTitle: {
    color: palette.verdictPartial, fontFamily: type.mono, fontSize: 10,
    letterSpacing: 1.6, fontWeight: "700", marginBottom: spacing(2),
  },
  approvalReason: { color: palette.textSecondary, fontSize: 12, lineHeight: 18, marginBottom: 4 },
  approvalRow: { flexDirection: "row", gap: spacing(2), marginTop: spacing(3) },
  approveBtn: {
    flex: 1, backgroundColor: palette.act, borderRadius: radii.pill,
    paddingVertical: spacing(2.5), alignItems: "center",
  },
  approveText: { color: palette.textInverse, fontFamily: type.mono, fontSize: 11, fontWeight: "700", letterSpacing: 1.2 },
  denyBtn: {
    flex: 1, backgroundColor: "transparent", borderRadius: radii.pill,
    paddingVertical: spacing(2.5), alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.verdictFailed,
  },
  denyText: { color: palette.verdictFailed, fontFamily: type.mono, fontSize: 11, fontWeight: "700", letterSpacing: 1.2 },

  steps: { marginHorizontal: spacing(4), marginTop: spacing(3), gap: spacing(1.5) },
  stepRow: {
    flexDirection: "row", alignItems: "center", gap: spacing(2),
    backgroundColor: palette.surface, borderRadius: radii.md, padding: spacing(2.5),
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
  },
  stepText: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 12, flex: 1 },
  stepAudit: { color: palette.act, fontFamily: type.mono, fontSize: 10 },

  quickRow: {
    flexDirection: "row", gap: spacing(2), paddingHorizontal: spacing(4),
    marginTop: spacing(4), flexWrap: "wrap",
  },
  quick: {
    flexDirection: "row", alignItems: "center", gap: spacing(1.5),
    backgroundColor: palette.surface, borderRadius: radii.pill,
    paddingHorizontal: spacing(3), paddingVertical: spacing(2),
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
  },
  quickText: { color: palette.textSecondary, fontFamily: type.sans, fontSize: 12, fontWeight: "600" },

  inputRow: {
    flexDirection: "row", alignItems: "center", gap: spacing(2),
    paddingHorizontal: spacing(4), marginTop: spacing(3),
  },
  mic: {
    width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
  },
  micLive: { backgroundColor: palette.kindCall, borderColor: palette.kindCall },
  input: {
    flex: 1, color: palette.textPrimary, fontSize: 15,
    backgroundColor: palette.surface, borderRadius: radii.pill,
    paddingHorizontal: spacing(4), paddingVertical: spacing(3),
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
  },
  send: {
    width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.act,
  },
  btnDisabled: { opacity: 0.4 },
  micNote: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 9, lineHeight: 14,
    paddingHorizontal: spacing(4), marginTop: spacing(2),
  },
  micError: {
    color: palette.verdictFailed, fontFamily: type.mono, fontSize: 10,
    paddingHorizontal: spacing(4), marginTop: spacing(1),
  },
  modelBtn: {
    marginHorizontal: spacing(4), marginTop: spacing(2),
    paddingVertical: spacing(2), alignItems: "center",
    borderRadius: radii.pill, borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.act + "aa", backgroundColor: palette.actMuted,
  },
  modelBtnText: {
    color: palette.act, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.2, fontWeight: "700",
  },

  features: {
    flexDirection: "row", gap: spacing(2), paddingHorizontal: spacing(4),
    marginTop: spacing(4), flexWrap: "wrap",
  },
  readyRow: {
    flexDirection: "row", gap: spacing(2), paddingHorizontal: spacing(4),
    marginTop: spacing(3), flexWrap: "wrap",
  },
});
