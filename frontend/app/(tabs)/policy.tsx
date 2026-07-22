// Policy rules — read-only viewer for V1. Rules are seeded server-side and
// evaluated by the control-plane; editing lives in a later cycle.

import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, FlatList, ActivityIndicator, Pressable } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";

import { api, PolicyRule, Approval } from "@/src/api/client";
import { palette, radii, spacing, type } from "@/src/theme";
import { StatusChip } from "@/src/components/StatusChip";

const effectTone = {
  allow: "ok",
  deny: "bad",
  require_approval: "warn",
} as const;

export default function PolicyScreen() {
  const [rules, setRules] = useState<PolicyRule[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, a] = await Promise.all([api.listRules(), api.listApprovals(true)]);
      setRules(r);
      setApprovals(a);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const resolve = async (ap: Approval, resolution: "approved" | "denied") => {
    await api.resolveApproval(ap.id, resolution);
    await api.createAudit({
      kind: "system",
      plan_id: ap.plan_id,
      capability_id: ap.capability_id,
      args: ap.args,
      verdict: resolution === "approved" ? "pending" : "denied",
      summary: resolution === "approved"
        ? `Owner approved ${ap.capability_id}. Awaiting execution.`
        : `Owner denied ${ap.capability_id}.`,
      tags: ["approval", resolution],
    });
    Haptics.notificationAsync(
      resolution === "approved" ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning,
    ).catch(() => {});
    load();
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.h1}>POLICY</Text>
        <Text style={styles.sub}>{rules.length} rules · {approvals.length} awaiting approval</Text>
      </View>
      {loading ? (
        <View style={styles.center}><ActivityIndicator color={palette.act} /></View>
      ) : (
        <FlatList
          ListHeaderComponent={
            approvals.length > 0 ? (
              <View style={styles.section}>
                <Text style={styles.sectionLabel}>OPEN APPROVALS</Text>
                {approvals.map((ap) => (
                  <View key={ap.id} style={styles.approvalCard} testID={`approval-${ap.id}`}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={styles.approvalCap}>{ap.capability_id}</Text>
                      <StatusChip label="pending" tone="warn" />
                    </View>
                    <Text style={styles.approvalReason}>{ap.reason}</Text>
                    <Text style={styles.approvalArgs}>{JSON.stringify(ap.args)}</Text>
                    <View style={styles.approvalBtns}>
                      <Pressable style={[styles.actBtn, styles.deny]} onPress={() => resolve(ap, "denied")} testID={`deny-${ap.id}`}>
                        <Text style={styles.denyText}>DENY</Text>
                      </Pressable>
                      <Pressable style={[styles.actBtn, styles.approve]} onPress={() => resolve(ap, "approved")} testID={`approve-${ap.id}`}>
                        <Text style={styles.approveText}>APPROVE</Text>
                      </Pressable>
                    </View>
                  </View>
                ))}
              </View>
            ) : null
          }
          data={rules}
          keyExtractor={(r) => r.id}
          contentContainerStyle={{ paddingBottom: spacing(20) }}
          testID="policy-rules"
          renderItem={({ item }) => (
            <View style={styles.rule} testID={`rule-${item.id}`}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={styles.rulePattern}>{item.match_capability}</Text>
                <StatusChip label={item.effect.replace("_", " ")} tone={effectTone[item.effect]} />
              </View>
              <Text style={styles.ruleReason}>{item.reason}</Text>
              <Text style={styles.rulePriority}>priority {item.priority}</Text>
            </View>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.bg },
  header: { paddingHorizontal: spacing(4), paddingTop: spacing(2), paddingBottom: spacing(3) },
  h1: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 20, letterSpacing: 2.5, fontWeight: "700" },
  sub: { color: palette.textSecondary, fontFamily: type.sans, marginTop: spacing(1) },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  section: { paddingHorizontal: spacing(4), marginBottom: spacing(3) },
  sectionLabel: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 10, letterSpacing: 1.4,
    marginBottom: spacing(2),
  },
  approvalCard: {
    backgroundColor: palette.surfaceElev,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: palette.verdictPartial + "55",
    padding: spacing(3),
    marginBottom: spacing(2),
  },
  approvalCap: { color: palette.act, fontFamily: type.mono, fontSize: 13, fontWeight: "600" },
  approvalReason: { color: palette.textSecondary, fontSize: 13, marginTop: spacing(1) },
  approvalArgs: {
    color: palette.textMuted, fontFamily: type.mono, fontSize: 11, marginTop: spacing(1.5),
    padding: spacing(1.5), backgroundColor: palette.bg, borderRadius: radii.sm,
  },
  approvalBtns: { flexDirection: "row", gap: spacing(2), marginTop: spacing(3) },
  actBtn: {
    flex: 1, paddingVertical: spacing(2.5), borderRadius: radii.pill, alignItems: "center",
  },
  approve: { backgroundColor: palette.act },
  approveText: { color: palette.textInverse, fontFamily: type.mono, fontWeight: "700", letterSpacing: 1 },
  deny: { borderColor: palette.verdictFailed, borderWidth: 1 },
  denyText: { color: palette.verdictFailed, fontFamily: type.mono, fontWeight: "700", letterSpacing: 1 },
  rule: {
    marginHorizontal: spacing(4),
    marginBottom: spacing(2),
    padding: spacing(3),
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    borderColor: palette.border,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rulePattern: { color: palette.textPrimary, fontFamily: type.mono, fontSize: 14, fontWeight: "600" },
  ruleReason: { color: palette.textSecondary, fontSize: 13, marginTop: spacing(1), lineHeight: 18 },
  rulePriority: { color: palette.textMuted, fontFamily: type.mono, fontSize: 10, marginTop: spacing(1.5) },
});
