// Settings — gateway + reasoning endpoint configuration.
//
// All values are stored on the device. The gateway auth token uses the
// secure keychain path in @/src/utils/storage. No config leaves the device
// except to reach the URLs the user configures.

import React, { useEffect, useState } from "react";
import {
  View, Text, StyleSheet, TextInput, Pressable, ScrollView, KeyboardAvoidingView, Platform,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";

import { palette, radii, spacing, type } from "@/src/theme";
import { StatusChip } from "@/src/components/StatusChip";
import { config } from "@/src/state/config";
import { resetControlTokenCache } from "@/src/api/client";
import { healthCheck } from "@/src/api/llamaClient";

const BACKEND = process.env.EXPO_PUBLIC_BACKEND_URL || "";

export default function Settings() {
  const router = useRouter();
  const [gwUrl, setGwUrl] = useState("");
  const [gwToken, setGwToken] = useState("");
  const [controlToken, setControlToken] = useState("");
  const [llamaUrl, setLlamaUrl] = useState("");
  const [llamaModel, setLlamaModel] = useState("");
  const [llamaHealth, setLlamaHealth] = useState<{ ok: boolean; detail: string } | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    (async () => {
      const g = await config.getGateway();
      const t = await config.getGatewayToken();
      const ct = await config.getControlToken();
      const l = await config.getLlama();
      setGwUrl(g.url);
      setGwToken(t);
      setControlToken(ct);
      setLlamaUrl(l.url);
      setLlamaModel(l.model ?? "");
    })();
  }, []);

  const save = async () => {
    await config.setGateway({ url: gwUrl.trim() });
    await config.setGatewayToken(gwToken.trim());
    await config.setControlToken(controlToken.trim());
    // The client caches the token; without this the app keeps sending the old
    // one until reload and every call 401s.
    resetControlTokenCache();
    await config.setLlama({ url: llamaUrl.trim(), model: llamaModel.trim() || undefined });
    setSaved(true);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setTimeout(() => setSaved(false), 1500);
  };

  const testLlama = async () => {
    const h = await healthCheck({ url: llamaUrl.trim() });
    setLlamaHealth({ ok: h.ok, detail: `${h.detail} · ${h.runtime_ms}ms` });
  };

  const copyExampleContract = async () => {
    await Clipboard.setStringAsync(
      "GET " + (gwUrl || "http://127.0.0.1:8788") + "/health\nAuthorization: Bearer <token>\n\n"
      + "POST " + (gwUrl || "http://127.0.0.1:8788") + "/exec\nAuthorization: Bearer <token>\n"
      + "content-type: application/json\n{\n  \"capability_id\": \"fs.list\",\n  \"args\": {\"path\":\".\"},\n"
      + "  \"cwd\": \"~/workspace\",\n  \"timeout_ms\": 15000,\n  \"nonce\": \"…\",\n  \"issued_at\": \"…\"\n}",
    );
    Haptics.selectionAsync().catch(() => {});
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ paddingBottom: spacing(24) }} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            {/* Settings is a pushed screen rather than a tab, so it has to
                carry its own way back. */}
            <Pressable
              onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/avatar" as any))}
              hitSlop={12}
              style={styles.backRow}
              testID="settings-back"
            >
              <Ionicons name="chevron-back" size={18} color={palette.textSecondary} />
              <Text style={styles.backText}>ASSISTANT</Text>
            </Pressable>
            <Text style={styles.h1}>SETTINGS</Text>
            <Text style={styles.sub}>All values are stored locally on device.</Text>
          </View>

          <Section title="CONTROL PLANE">
            <Label>Owner token</Label>
            <TextInput
              value={controlToken}
              onChangeText={setControlToken}
              placeholder="Printed by dev-up.sh, or backend/data/control.token"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.input}
              testID="settings-control-token"
            />
            <Text style={styles.note}>
              Gates approvals and the audit trail. Without it the control plane
              answers only liveness and status. Anything that can reach the
              port — another app, any process in Termux — needs this to release
              a held step.
            </Text>
          </Section>

          <Section title="TERMUX GATEWAY">
            <Label>URL</Label>
            <TextInput
              value={gwUrl}
              onChangeText={setGwUrl}
              placeholder="http://127.0.0.1:8788"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
              testID="settings-gateway-url"
            />
            <Label>Auth token</Label>
            <TextInput
              value={gwToken}
              onChangeText={setGwToken}
              placeholder="Bearer token issued by the gateway"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.input}
              testID="settings-gateway-token"
            />
            <View style={{ flexDirection: "row", gap: spacing(2), marginTop: spacing(2), flexWrap: "wrap" }}>
              <Pressable onPress={copyExampleContract} style={styles.smallBtn} testID="copy-contract">
                <Text style={styles.smallBtnText}>COPY EXPECTED CONTRACT →</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  // Preview-environment preset: routes through the backend proxy
                  // to the reference services running INSIDE this container.
                  // The gateway itself still requires the real bearer token
                  // (nothing is bypassed) — this only makes the URL reachable
                  // from a browser that can't hit container-local 127.0.0.1.
                  setGwUrl(`${BACKEND}/api/gateway`);
                  setGwToken("pf1-reference-token-abc123");
                  setLlamaUrl(`${BACKEND}/api/llama`);
                  setLlamaModel("local");
                }}
                style={[styles.smallBtn, { borderColor: palette.verdictPartial }]}
                testID="preset-preview"
              >
                <Text style={[styles.smallBtnText, { color: palette.verdictPartial }]}>USE PREVIEW REFERENCE</Text>
              </Pressable>
            </View>
          </Section>

          <View style={{ marginHorizontal: spacing(4), marginBottom: spacing(3) }}>
            <Pressable onPress={() => router.push("/personas" as any)} style={styles.linkRow} testID="settings-open-personas">
              <Text style={styles.linkRowLabel}>Personas</Text>
              <Text style={styles.linkRowArrow}>→</Text>
            </Pressable>
          </View>

          <Section title="LOCAL REASONING (llama.cpp)">
            <Label>llama-server URL</Label>
            <TextInput
              value={llamaUrl}
              onChangeText={setLlamaUrl}
              placeholder="http://127.0.0.1:8080"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
              testID="settings-llama-url"
            />
            <Label>Model identifier (optional)</Label>
            <TextInput
              value={llamaModel}
              onChangeText={setLlamaModel}
              placeholder="qwen2.5-3b-instruct-q4"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
              testID="settings-llama-model"
            />
            <View style={{ flexDirection: "row", gap: spacing(2), marginTop: spacing(2) }}>
              <Pressable onPress={testLlama} style={styles.smallBtn} testID="settings-llama-test">
                <Text style={styles.smallBtnText}>TEST /health</Text>
              </Pressable>
              {llamaHealth ? (
                <StatusChip
                  label={llamaHealth.ok ? "reachable" : "down"}
                  tone={llamaHealth.ok ? "ok" : "bad"}
                  testID="llama-health-chip"
                />
              ) : null}
            </View>
            {llamaHealth?.detail ? (
              <Text style={styles.detail} testID="llama-health-detail">{llamaHealth.detail}</Text>
            ) : null}
          </Section>

          <Section title="V1 SCOPE — HONESTY NOTES">
            <Text style={styles.body}>
              Cloud reasoning is intentionally not wired. If local reasoning is
              unreachable, the app drops to a labeled rule-based intent parser
              — never a hidden cloud call.
            </Text>
            <Text style={styles.body}>
              Call answering, in-call TTS, accessibility control and the Termux
              RUN_COMMAND intent live behind native contracts under
              /app/native-android-contracts. Those interfaces are documented
              and typed, but not compiled or claimed to work in this build.
            </Text>
          </Section>

          <Pressable onPress={save} style={styles.saveBtn} testID="settings-save">
            <Text style={styles.saveText}>{saved ? "SAVED" : "SAVE"}</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <View style={styles.section}>
    <Text style={styles.sectionLabel}>{title}</Text>
    {children}
  </View>
);

const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text style={styles.label}>{children}</Text>
);

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: { paddingHorizontal: spacing(4), paddingTop: spacing(2), paddingBottom: spacing(3) },
  backRow: { flexDirection: "row", alignItems: "center", gap: 2, marginBottom: spacing(2) },
  backText: {
    color: palette.textSecondary, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.4,
  },
  h1: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 20, letterSpacing: 2.5, fontWeight: "700" },
  sub: { color: palette.textSecondary, fontFamily: type.sans, marginTop: spacing(1) },
  note: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 10,
    lineHeight: 15, marginTop: spacing(2),
  },
  section: {
    marginHorizontal: spacing(4),
    marginBottom: spacing(3),
    padding: spacing(3),
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
  },
  sectionLabel: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.4,
    marginBottom: spacing(2),
  },
  label: {
    color: palette.textSecondary,
    fontFamily: type.mono,
    fontSize: 11,
    marginTop: spacing(1.5),
    marginBottom: spacing(1),
  },
  input: {
    color: palette.textPrimary,
    fontFamily: type.mono,
    fontSize: 13,
    backgroundColor: palette.bg,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    padding: spacing(2.5),
  },
  smallBtn: {
    alignSelf: "flex-start",
    marginTop: spacing(2),
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(1.5),
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: palette.act,
  },
  smallBtnText: { color: palette.act, fontFamily: type.mono, fontSize: 11, letterSpacing: 1 },
  detail: { color: palette.textMuted, fontFamily: type.mono, fontSize: 11, marginTop: spacing(1.5) },
  body: {
    color: palette.textSecondary,
    fontSize: 13,
    lineHeight: 20,
    marginBottom: spacing(2),
  },
  saveBtn: {
    marginHorizontal: spacing(4),
    marginTop: spacing(2),
    backgroundColor: palette.act,
    paddingVertical: spacing(3.5),
    borderRadius: radii.pill,
    alignItems: "center",
  },
  saveText: {
    color: palette.textInverse, fontFamily: type.mono, fontWeight: "700", letterSpacing: 2,
  },
  linkRow: {
    padding: spacing(3),
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  linkRowLabel: { color: palette.textPrimary, fontSize: 15 },
  linkRowArrow: { color: palette.act, fontFamily: type.mono, fontSize: 18 },
});
