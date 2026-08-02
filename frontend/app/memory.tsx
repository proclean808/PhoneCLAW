// PlatFormula.ONE — Memory.
//
// Skills were API-only, which meant the owner could not see what the
// assistant believed about them without curling the control plane. Memory you
// cannot inspect is memory you cannot trust, and the whole premise here is a
// body of knowledge the owner governs rather than one a model accumulates
// invisibly.
//
// This screen shows what is known, where it came from, how often it has
// actually been used, and what the shared folder looks like — including the
// conflict copies a sync client leaves behind, which need a human.

import React, { useCallback, useEffect, useState } from "react";
import {
  View, Text, StyleSheet, Pressable, ScrollView, TextInput,
  ActivityIndicator, KeyboardAvoidingView, Platform,
} from "react-native";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter, useFocusEffect } from "expo-router";

import { palette, radii, spacing, type } from "@/src/theme";
import { StatusChip } from "@/src/components/StatusChip";
import { api, Skill, MemoryStatus, SyncReport } from "@/src/api/client";

export default function Memory() {
  const router = useRouter();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [report, setReport] = useState<SyncReport | null>(null);
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const [s, st] = await Promise.all([
        api.listSkills({ includeArchived: true }),
        api.memoryStatus(),
      ]);
      setSkills(s);
      setStatus(st);
    } catch (e: any) {
      // Most likely the owner token is not set yet — say so plainly rather
      // than rendering an empty list that looks like "you know nothing".
      setError(e?.message || String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const sync = async (dryRun: boolean) => {
    setBusy(true);
    setReport(null);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    try {
      const r = await api.syncMemory({ dry_run: dryRun });
      setReport(r);
      if (!dryRun) await load();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const visible = showArchived ? skills : skills.filter((s) => s.status === "active");

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingBottom: spacing(24) }} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <Pressable
              onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/avatar" as any))}
              hitSlop={12}
              style={styles.backRow}
              testID="memory-back"
            >
              <Ionicons name="chevron-back" size={18} color={palette.textSecondary} />
              <Text style={styles.backText}>ASSISTANT</Text>
            </Pressable>
            <Text style={styles.h1}>MEMORY</Text>
            <Text style={styles.sub}>
              What the assistant knows. Shared as Agent Skills files, so other
              tools can read and write the same memory.
            </Text>
          </View>

          {error ? (
            <View style={styles.errorBox} testID="memory-error">
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          {status ? (
            <View style={styles.statusCard} testID="memory-status">
              <View style={styles.chipRow}>
                <StatusChip label={`${status.skills_active} active`} tone="ok" />
                <StatusChip label={`${status.revisions} revisions`} tone="muted" />
                <StatusChip label={`${status.files} files`} tone="info" />
                {!status.configured ? (
                  <StatusChip label="local only" tone="warn" testID="memory-chip-local-only" />
                ) : null}
              </View>
              <Text style={styles.pathLabel}>FOLDER</Text>
              <Text style={styles.path} selectable testID="memory-folder">{status.memory_dir}</Text>
              {!status.configured ? (
                <Text style={styles.note}>
                  Not in a replicated folder. Set PF1_MEMORY_LOCAL_DIR to a
                  directory Drive Desktop, Syncthing or rclone already syncs to
                  share this memory across devices.
                  {status.detected_sync_roots.length > 0
                    ? `\n\nDetected on this machine:\n${status.detected_sync_roots.join("\n")}`
                    : ""}
                </Text>
              ) : null}

              {status.conflict_files.length > 0 ? (
                <View style={styles.conflictBox} testID="memory-conflicts">
                  <Text style={styles.conflictTitle}>
                    {status.conflict_files.length} CONFLICT COPY(S) — NEEDS YOU
                  </Text>
                  <Text style={styles.conflictNote}>
                    Your sync client could not merge concurrent edits and left
                    these behind. They are excluded from sync until you resolve
                    them by hand.
                  </Text>
                  {status.conflict_files.map((f) => (
                    <Text key={f} style={styles.conflictFile}>{f}</Text>
                  ))}
                </View>
              ) : null}

              <View style={styles.syncRow}>
                <Pressable
                  onPress={() => sync(true)}
                  disabled={busy}
                  style={[styles.secondaryBtn, busy && styles.disabled]}
                  testID="memory-dry-run"
                >
                  <Text style={styles.secondaryBtnText}>DRY RUN</Text>
                </Pressable>
                <Pressable
                  onPress={() => sync(false)}
                  disabled={busy}
                  style={[styles.primaryBtn, busy && styles.disabled]}
                  testID="memory-sync"
                >
                  {busy
                    ? <ActivityIndicator color={palette.textInverse} size="small" />
                    : <Text style={styles.primaryBtnText}>SYNC</Text>}
                </Pressable>
              </View>

              {report ? (
                <View style={styles.reportBox} testID="memory-report">
                  <Text style={styles.reportSummary}>
                    {report.dry_run ? "Would apply: " : ""}{report.summary}
                  </Text>
                  {report.actions.map((a) => (
                    <Text key={a.slug} style={styles.reportLine}>
                      {a.slug} → {a.action}{a.detail ? ` · ${a.detail}` : ""}
                    </Text>
                  ))}
                  {report.errors.map((e) => (
                    <Text key={e} style={styles.reportError}>{e}</Text>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}

          <View style={styles.listHeader}>
            <Text style={styles.listTitle}>SKILLS</Text>
            <Pressable onPress={() => setShowArchived((v) => !v)} testID="memory-toggle-archived">
              <Text style={styles.toggleText}>
                {showArchived ? "hide archived" : "show archived"}
              </Text>
            </Pressable>
          </View>

          {visible.length === 0 ? (
            <Text style={styles.empty} testID="memory-empty">
              Nothing remembered yet. Tell the assistant &quot;remember that…&quot;,
              or drop a SKILL.md into the folder above.
            </Text>
          ) : null}

          {visible.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              expanded={expanded === skill.id}
              onToggle={() => setExpanded(expanded === skill.id ? null : skill.id)}
              onSaved={load}
            />
          ))}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const SkillCard: React.FC<{
  skill: Skill;
  expanded: boolean;
  onToggle: () => void;
  onSaved: () => void;
}> = ({ skill, expanded, onToggle, onSaved }) => {
  const [body, setBody] = useState(skill.body);
  const [description, setDescription] = useState(skill.description);
  const [saving, setSaving] = useState(false);

  // Re-seed the draft when the underlying skill changes (a sync can pull a
  // newer revision while this card is open).
  useEffect(() => {
    setBody(skill.body);
    setDescription(skill.description);
  }, [skill.body, skill.description]);

  const dirty = body !== skill.body || description !== skill.description;

  const save = async () => {
    setSaving(true);
    try {
      await api.updateSkill(skill.slug, { body, description, source_agent: "owner" });
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  const archive = async () => {
    setSaving(true);
    try {
      await api.updateSkill(skill.slug, {
        status: skill.status === "archived" ? "active" : "archived",
      });
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={[styles.card, skill.status === "archived" && styles.cardArchived]}
          testID={`memory-skill-${skill.slug}`}>
      <Pressable onPress={onToggle} style={styles.cardHead}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>{skill.title}</Text>
          <Text style={styles.cardSlug}>{skill.slug}</Text>
        </View>
        <Ionicons
          name={expanded ? "chevron-up" : "chevron-down"}
          size={16}
          color={palette.textMuted}
        />
      </Pressable>

      <Text style={styles.cardDesc} numberOfLines={expanded ? undefined : 2}>
        {skill.description}
      </Text>

      <View style={styles.chipRow}>
        <StatusChip label={`rev ${skill.revision}`} tone="muted" />
        <StatusChip label={skill.source_agent} tone="info" />
        {skill.used_count > 0 ? (
          <StatusChip label={`used ${skill.used_count}×`} tone="ok" />
        ) : null}
        {skill.status === "archived" ? <StatusChip label="archived" tone="warn" /> : null}
        {skill.tags.map((t) => <StatusChip key={t} label={t} tone="muted" />)}
      </View>

      {expanded ? (
        <View style={styles.editor}>
          <Text style={styles.fieldLabel}>DESCRIPTION — what other agents match on</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            style={styles.input}
            multiline
            testID={`memory-desc-${skill.slug}`}
          />
          <Text style={styles.fieldLabel}>BODY</Text>
          <TextInput
            value={body}
            onChangeText={setBody}
            style={[styles.input, { minHeight: 120 }]}
            multiline
            testID={`memory-body-${skill.slug}`}
          />
          <View style={styles.editorRow}>
            <Pressable
              onPress={save}
              disabled={!dirty || saving}
              style={[styles.primaryBtn, (!dirty || saving) && styles.disabled]}
              testID={`memory-save-${skill.slug}`}
            >
              <Text style={styles.primaryBtnText}>{dirty ? "SAVE" : "SAVED"}</Text>
            </Pressable>
            <Pressable
              onPress={archive}
              disabled={saving}
              style={[styles.secondaryBtn, saving && styles.disabled]}
              testID={`memory-archive-${skill.slug}`}
            >
              <Text style={styles.secondaryBtnText}>
                {skill.status === "archived" ? "RESTORE" : "ARCHIVE"}
              </Text>
            </Pressable>
          </View>
          <Text style={styles.note}>
            Saving creates a new revision; the previous one is kept. Archiving
            is reversible and never deletes history.
          </Text>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: { paddingHorizontal: spacing(4), paddingTop: spacing(2), paddingBottom: spacing(3) },
  backRow: { flexDirection: "row", alignItems: "center", gap: 2, marginBottom: spacing(2) },
  backText: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.4 },
  h1: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 22, letterSpacing: 3, fontWeight: "700" },
  sub: { color: palette.textSecondary, fontFamily: type.sans, marginTop: spacing(1), fontSize: 13, lineHeight: 19 },

  errorBox: {
    marginHorizontal: spacing(4), padding: spacing(3), borderRadius: radii.md,
    backgroundColor: "rgba(242,100,102,0.10)", borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.verdictFailed + "66", marginBottom: spacing(3),
  },
  errorText: { color: palette.verdictFailed, fontFamily: type.mono, fontSize: 11, lineHeight: 16 },

  statusCard: {
    marginHorizontal: spacing(4), padding: spacing(3), borderRadius: radii.lg,
    backgroundColor: palette.surface, borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border, marginBottom: spacing(4),
  },
  chipRow: { flexDirection: "row", gap: spacing(1.5), flexWrap: "wrap", marginBottom: spacing(2) },
  pathLabel: { color: palette.textMuted, fontFamily: type.mono, fontSize: 9, letterSpacing: 1.2, marginTop: spacing(1) },
  path: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 11, marginTop: 2 },
  note: { color: palette.textMuted, fontFamily: type.mono, fontSize: 10, lineHeight: 15, marginTop: spacing(2) },

  conflictBox: {
    marginTop: spacing(3), padding: spacing(2.5), borderRadius: radii.md,
    backgroundColor: "rgba(245,183,64,0.10)", borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.verdictPartial + "66",
  },
  conflictTitle: {
    color: palette.verdictPartial, fontFamily: type.mono, fontSize: 10,
    letterSpacing: 1.2, fontWeight: "700",
  },
  conflictNote: { color: palette.textSecondary, fontSize: 11, lineHeight: 16, marginTop: 4 },
  conflictFile: { color: palette.verdictPartial, fontFamily: type.mono, fontSize: 10, marginTop: 3 },

  syncRow: { flexDirection: "row", gap: spacing(2), marginTop: spacing(3) },
  primaryBtn: {
    flex: 1, backgroundColor: palette.act, borderRadius: radii.pill,
    paddingVertical: spacing(2.5), alignItems: "center", justifyContent: "center",
  },
  primaryBtnText: { color: palette.textInverse, fontFamily: type.mono, fontSize: 11, fontWeight: "700", letterSpacing: 1.2 },
  secondaryBtn: {
    flex: 1, borderRadius: radii.pill, paddingVertical: spacing(2.5), alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.borderStrong,
  },
  secondaryBtnText: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 11, fontWeight: "700", letterSpacing: 1.2 },
  disabled: { opacity: 0.4 },

  reportBox: {
    marginTop: spacing(3), paddingTop: spacing(2),
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border,
  },
  reportSummary: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 12 },
  reportLine: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 10, marginTop: 3 },
  reportError: { color: palette.verdictFailed, fontFamily: type.mono, fontSize: 10, marginTop: 3 },

  listHeader: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    paddingHorizontal: spacing(4), marginBottom: spacing(2),
  },
  listTitle: { color: palette.textMuted, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.4 },
  toggleText: { color: palette.act, fontFamily: type.mono, fontSize: 10 },
  empty: {
    color: palette.textMuted, fontFamily: type.sans, fontSize: 13, lineHeight: 20,
    paddingHorizontal: spacing(4),
  },

  card: {
    marginHorizontal: spacing(4), marginBottom: spacing(2), padding: spacing(3),
    borderRadius: radii.lg, backgroundColor: palette.surface,
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
  },
  cardArchived: { opacity: 0.6 },
  cardHead: { flexDirection: "row", alignItems: "center", gap: spacing(2) },
  cardTitle: { color: palette.textPrimary, fontSize: 15, fontWeight: "600" },
  cardSlug: { color: palette.textMuted, fontFamily: type.mono, fontSize: 10, marginTop: 2 },
  cardDesc: { color: palette.textSecondary, fontSize: 12, lineHeight: 18, marginVertical: spacing(2) },

  editor: {
    marginTop: spacing(2), paddingTop: spacing(2),
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border,
  },
  fieldLabel: { color: palette.textMuted, fontFamily: type.mono, fontSize: 9, letterSpacing: 1.1, marginBottom: 4, marginTop: spacing(2) },
  input: {
    color: palette.textPrimary, fontFamily: type.mono, fontSize: 12,
    backgroundColor: palette.bg, borderRadius: radii.sm, padding: spacing(2),
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border,
    textAlignVertical: "top",
  },
  editorRow: { flexDirection: "row", gap: spacing(2), marginTop: spacing(3) },
});
