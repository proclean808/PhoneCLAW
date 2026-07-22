// Persona editor — CRUD for the persona registry.
// Personas map caller-number patterns to greetings + auto-answer + can-execute
// permissions. They drive the native CallScreeningService's decisions.

import React, { useCallback, useEffect, useState } from "react";
import {
  View, Text, TextInput, StyleSheet, Pressable, ScrollView,
  KeyboardAvoidingView, Platform, ActivityIndicator, Switch,
} from "react-native";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { palette, radii, spacing, type } from "@/src/theme";
import { StatusChip } from "@/src/components/StatusChip";

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL;

interface Persona {
  id: string;
  label: string;
  number_pattern: string;
  greeting: string;
  auto_answer: boolean;
  can_execute: boolean;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, {
    ...init,
    headers: { "content-type": "application/json", accept: "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(body?.detail ?? res.statusText);
  return body as T;
}

export default function Personas() {
  const router = useRouter();
  const [items, setItems] = useState<Persona[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Persona | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<Persona>({
    id: "", label: "", number_pattern: "", greeting: "",
    auto_answer: false, can_execute: false,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setItems(await req<Persona[]>("/personas")); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const openCreate = () => {
    setEditing(null); setCreating(true); setError(null);
    setDraft({ id: "", label: "", number_pattern: "", greeting: "", auto_answer: false, can_execute: false });
  };
  const openEdit = (p: Persona) => {
    setEditing(p); setCreating(false); setError(null); setDraft(p);
  };
  const cancel = () => { setEditing(null); setCreating(false); setError(null); };

  const save = async () => {
    setError(null); setSaving(true);
    try {
      if (creating) {
        const created = await req<Persona>("/personas", { method: "POST", body: JSON.stringify({
          label: draft.label, number_pattern: draft.number_pattern, greeting: draft.greeting,
          auto_answer: draft.auto_answer, can_execute: draft.can_execute,
        })});
        setItems((xs) => [created, ...xs]);
      } else if (editing) {
        const updated = await req<Persona>(`/personas/${editing.id}`, { method: "PATCH", body: JSON.stringify({
          label: draft.label, number_pattern: draft.number_pattern, greeting: draft.greeting,
          auto_answer: draft.auto_answer, can_execute: draft.can_execute,
        })});
        setItems((xs) => xs.map((x) => x.id === updated.id ? updated : x));
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      cancel();
    } catch (e: any) {
      setError(e?.message ?? "save failed");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    } finally { setSaving(false); }
  };

  const remove = async (p: Persona) => {
    setError(null);
    try {
      await req(`/personas/${p.id}`, { method: "DELETE" });
      setItems((xs) => xs.filter((x) => x.id !== p.id));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      cancel();
    } catch (e: any) { setError(e?.message ?? "delete failed"); }
  };

  const showForm = creating || editing;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} style={styles.back} testID="personas-back">
            <Ionicons name="chevron-back" size={20} color={palette.textPrimary} />
            <Text style={styles.backText}>Back</Text>
          </Pressable>
          <Text style={styles.h1}>PERSONAS</Text>
          <Pressable onPress={openCreate} style={styles.plus} testID="persona-new">
            <Ionicons name="add" size={18} color={palette.textInverse} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={{ paddingBottom: spacing(20) }} keyboardShouldPersistTaps="handled">
          {loading ? (
            <View style={styles.center}><ActivityIndicator color={palette.act} /></View>
          ) : (
            items.map((p) => (
              <Pressable key={p.id} onPress={() => openEdit(p)} style={styles.row} testID={`persona-${p.id}`}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text style={styles.rowLabel}>{p.label}</Text>
                    <View style={{ flexDirection: "row", gap: spacing(1) }}>
                      {p.auto_answer ? <StatusChip label="auto-answer" tone="info" /> : null}
                      {p.can_execute ? <StatusChip label="execute" tone="act" /> : null}
                    </View>
                  </View>
                  <Text style={styles.rowPattern}>pattern: {p.number_pattern}</Text>
                  <Text style={styles.rowGreeting} numberOfLines={2}>“{p.greeting}”</Text>
                </View>
              </Pressable>
            ))
          )}

          {showForm ? (
            <View style={styles.form} testID="persona-form">
              <Text style={styles.formTitle}>{creating ? "New persona" : `Edit — ${editing?.label}`}</Text>
              <Label>Label</Label>
              <TextInput value={draft.label} onChangeText={(v) => setDraft({ ...draft, label: v })}
                placeholder="Investor" placeholderTextColor={palette.textMuted}
                style={styles.input} testID="persona-label" />
              <Label>Number pattern (regex)</Label>
              <TextInput value={draft.number_pattern} onChangeText={(v) => setDraft({ ...draft, number_pattern: v })}
                placeholder="^\\+1415\\d{7}$" placeholderTextColor={palette.textMuted}
                autoCapitalize="none" autoCorrect={false}
                style={styles.input} testID="persona-pattern" />
              <Label>Greeting</Label>
              <TextInput value={draft.greeting} onChangeText={(v) => setDraft({ ...draft, greeting: v })}
                placeholder="This line is assistant-screened. State your name."
                placeholderTextColor={palette.textMuted}
                multiline style={[styles.input, { minHeight: 60, textAlignVertical: "top" }]}
                testID="persona-greeting" />
              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.switchLabel}>Auto-answer</Text>
                  <Text style={styles.switchHint}>App answers automatically when this pattern matches.</Text>
                </View>
                <Switch value={draft.auto_answer}
                  onValueChange={(v) => setDraft({ ...draft, auto_answer: v })}
                  trackColor={{ true: palette.act, false: palette.borderStrong }}
                  thumbColor={palette.textPrimary}
                  testID="persona-auto-answer" />
              </View>
              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.switchLabel}>Can execute</Text>
                  <Text style={styles.switchHint}>Persona can trigger capability execution during the call.</Text>
                </View>
                <Switch value={draft.can_execute}
                  onValueChange={(v) => setDraft({ ...draft, can_execute: v })}
                  trackColor={{ true: palette.act, false: palette.borderStrong }}
                  thumbColor={palette.textPrimary}
                  testID="persona-can-execute" />
              </View>
              {error ? <Text style={styles.err}>{error}</Text> : null}
              <View style={styles.actions}>
                {editing ? (
                  <Pressable onPress={() => remove(editing)} style={[styles.actBtn, styles.deleteBtn]} testID="persona-delete">
                    <Text style={styles.deleteText}>DELETE</Text>
                  </Pressable>
                ) : null}
                <Pressable onPress={cancel} style={[styles.actBtn, styles.cancel]} testID="persona-cancel">
                  <Text style={styles.cancelText}>CANCEL</Text>
                </Pressable>
                <Pressable onPress={save} disabled={saving} style={[styles.actBtn, styles.save]} testID="persona-save">
                  <Text style={styles.saveText}>{saving ? "…" : "SAVE"}</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text style={styles.label}>{children}</Text>
);

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: spacing(4), paddingVertical: spacing(2),
  },
  back: { flexDirection: "row", alignItems: "center", gap: spacing(1), minWidth: 64 },
  backText: { color: palette.textPrimary, fontFamily: type.sans, fontSize: 14 },
  h1: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 18, letterSpacing: 2.5, fontWeight: "700" },
  plus: {
    width: 36, height: 36, borderRadius: 18, backgroundColor: palette.act,
    justifyContent: "center", alignItems: "center",
  },
  center: { padding: spacing(10), alignItems: "center" },
  row: {
    marginHorizontal: spacing(4), marginBottom: spacing(2), padding: spacing(3),
    backgroundColor: palette.surface, borderRadius: radii.lg,
    borderColor: palette.border, borderWidth: StyleSheet.hairlineWidth,
  },
  rowLabel: { color: palette.textPrimary, fontSize: 15, fontWeight: "600" },
  rowPattern: { color: palette.textMuted, fontFamily: type.mono, fontSize: 11, marginTop: 4 },
  rowGreeting: { color: palette.textSecondary, fontSize: 12, marginTop: 4, lineHeight: 17, fontStyle: "italic" },
  form: {
    marginHorizontal: spacing(4), marginTop: spacing(3), padding: spacing(3),
    backgroundColor: palette.surface, borderRadius: radii.lg,
    borderColor: palette.act + "88", borderWidth: 1,
  },
  formTitle: { color: palette.act, fontFamily: type.mono, fontSize: 12, letterSpacing: 1.2, marginBottom: spacing(2) },
  label: { color: palette.textSecondary, fontFamily: type.mono, fontSize: 11, marginTop: spacing(2), marginBottom: spacing(1) },
  input: {
    color: palette.textPrimary, fontFamily: type.mono, fontSize: 13,
    backgroundColor: palette.bg, borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border, padding: spacing(2.5),
  },
  switchRow: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    marginTop: spacing(3), paddingTop: spacing(2), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border,
  },
  switchLabel: { color: palette.textPrimary, fontSize: 14 },
  switchHint: { color: palette.textMuted, fontSize: 11, marginTop: 2, lineHeight: 15 },
  actions: { flexDirection: "row", gap: spacing(2), marginTop: spacing(3) },
  actBtn: { flex: 1, paddingVertical: spacing(2.5), borderRadius: radii.pill, alignItems: "center" },
  save: { backgroundColor: palette.act },
  saveText: { color: palette.textInverse, fontFamily: type.mono, fontWeight: "700", letterSpacing: 1.2 },
  cancel: { borderColor: palette.borderStrong, borderWidth: 1 },
  cancelText: { color: palette.textSecondary, fontFamily: type.mono, letterSpacing: 1.2 },
  deleteBtn: { borderColor: palette.verdictFailed, borderWidth: 1 },
  deleteText: { color: palette.verdictFailed, fontFamily: type.mono, letterSpacing: 1.2 },
  err: { color: palette.verdictFailed, marginTop: spacing(2), fontFamily: type.mono, fontSize: 12 },
});
