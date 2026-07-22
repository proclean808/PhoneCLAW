// Timeline — the founder's operational feed.
// Newest at the top. Every call, message, exec, policy denial shows here.

import React, { useCallback, useEffect, useState } from "react";
import {
  View, Text, StyleSheet, FlatList, RefreshControl, Pressable, ActivityIndicator,
} from "react-native";
import { useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";

import { api, AuditRecord, ControlPlaneStatus } from "@/src/api/client";
import { palette, radii, spacing, type } from "@/src/theme";
import { TimelineCard } from "@/src/components/TimelineCard";
import { LiveToggles } from "@/src/components/LiveToggles";
import { StatusChip } from "@/src/components/StatusChip";

export default function Timeline() {
  const [records, setRecords] = useState<AuditRecord[]>([]);
  const [status, setStatus] = useState<ControlPlaneStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [r, s] = await Promise.all([api.listAudit(100), api.status()]);
      setRecords(r);
      setStatus(s);
    } catch (e: any) {
      setError(e?.message ?? "Failed to load timeline");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const onRefresh = () => { setRefreshing(true); load(); };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header} testID="timeline-header">
        <View>
          <Text style={styles.brand}>PLATFORMULA.ONE</Text>
          <Text style={styles.sub}>Founder assistant · S26 Ultra · V1</Text>
        </View>
        <View style={styles.headStatus}>
          <StatusChip
            label={status?.ok ? "on-line" : "off-line"}
            tone={status?.ok ? "ok" : "bad"}
            testID="chip-control-plane"
          />
        </View>
      </View>

      <LiveToggles onChange={load} />

      {loading ? (
        <View style={styles.center} testID="timeline-loading">
          <ActivityIndicator color={palette.act} />
        </View>
      ) : error ? (
        <View style={styles.center} testID="timeline-error">
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={load} style={styles.retryBtn} testID="timeline-retry">
            <Text style={styles.retryText}>RETRY</Text>
          </Pressable>
        </View>
      ) : records.length === 0 ? (
        <EmptyState />
      ) : (
        <FlatList
          data={records}
          keyExtractor={(r) => r.id}
          renderItem={({ item }) => <TimelineCard record={item} />}
          contentContainerStyle={{ paddingVertical: spacing(2), paddingBottom: spacing(12) }}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.act} />
          }
          testID="timeline-list"
        />
      )}
    </SafeAreaView>
  );
}

const EmptyState: React.FC = () => (
  <View style={styles.empty} testID="timeline-empty">
    <Ionicons name="pulse-outline" size={40} color={palette.textMuted} />
    <Text style={styles.emptyTitle}>Nothing has happened yet.</Text>
    <Text style={styles.emptyBody}>
      Head to the console, issue a command. Every action — allowed, denied,
      approved, executed — lands here with its full receipt.
    </Text>
  </View>
);

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: {
    paddingHorizontal: spacing(4),
    paddingTop: spacing(2),
    paddingBottom: spacing(2),
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
  },
  brand: {
    color: palette.textPrimary,
    fontFamily: type.mono,
    fontSize: 14,
    letterSpacing: 2,
    fontWeight: "700",
  },
  sub: { color: palette.textMuted, fontFamily: type.mono, fontSize: 10, marginTop: 2 },
  headStatus: { flexDirection: "row", gap: spacing(1.5), alignItems: "center" },
  center: { flex: 1, justifyContent: "center", alignItems: "center", padding: spacing(6) },
  errorText: { color: palette.verdictFailed, fontFamily: type.mono, textAlign: "center", marginBottom: spacing(3) },
  retryBtn: {
    paddingHorizontal: spacing(4), paddingVertical: spacing(2),
    borderRadius: radii.pill, borderWidth: 1, borderColor: palette.act,
  },
  retryText: { color: palette.act, fontFamily: type.mono, fontSize: 11, letterSpacing: 1 },
  empty: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: spacing(8),
  },
  emptyTitle: {
    color: palette.textPrimary,
    fontFamily: type.sans,
    fontSize: type.sizeLg,
    marginTop: spacing(3),
    marginBottom: spacing(2),
  },
  emptyBody: {
    color: palette.textSecondary,
    fontFamily: type.sans,
    fontSize: type.sizeSm,
    lineHeight: 20,
    textAlign: "center",
  },
});
