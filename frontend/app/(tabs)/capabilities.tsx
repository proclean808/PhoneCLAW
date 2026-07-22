// Capability registry viewer + real per-capability diagnostics.
// Health checks fire against the gateway; failures are reported literally.

import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, FlatList, Pressable, ActivityIndicator, RefreshControl } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { api, Capability } from "@/src/api/client";
import { palette, radii, spacing, type } from "@/src/theme";
import { StatusChip } from "@/src/components/StatusChip";
import { config } from "@/src/state/config";
import { callGateway } from "@/src/api/termuxGateway";

type Health = "unknown" | "ok" | "down" | "denied";

export default function Capabilities() {
  const [caps, setCaps] = useState<Capability[]>([]);
  const [health, setHealth] = useState<Record<string, { state: Health; detail: string }>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listCapabilities();
      setCaps(list);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const runHealth = async (cap: Capability) => {
    setHealth((h) => ({ ...h, [cap.id]: { state: "unknown", detail: "checking…" } }));
    const gw = await config.getGateway();
    const token = await config.getGatewayToken();
    if (!gw.url || !token) {
      setHealth((h) => ({ ...h, [cap.id]: { state: "denied", detail: "gateway not configured" } }));
      return;
    }
    // We invoke the executable with `--version` where possible; otherwise the
    // gateway falls back to `which` per its own health-check kind.
    const outcome = await callGateway(
      { url: gw.url, authToken: token },
      { ...cap, args: [], verifications: [{ kind: "exit_code_zero", args: {} }] } as Capability,
      {},
    );
    if (!outcome.reachable) {
      setHealth((h) => ({ ...h, [cap.id]: { state: "down", detail: outcome.reason || "unreachable" } }));
    } else {
      setHealth((h) => ({
        ...h,
        [cap.id]: {
          state: outcome.response!.exit_code === 0 ? "ok" : "down",
          detail: `exit=${outcome.response!.exit_code} in ${outcome.response!.duration_ms}ms`,
        },
      }));
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Text style={styles.h1}>CAPABILITIES</Text>
        <Text style={styles.sub}>{caps.length} registered · tap to health-check</Text>
      </View>
      {loading ? (
        <View style={styles.center}><ActivityIndicator color={palette.act} /></View>
      ) : (
        <FlatList
          data={caps}
          keyExtractor={(c) => c.id}
          contentContainerStyle={{ paddingBottom: spacing(20) }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={palette.act} />}
          testID="capabilities-list"
          renderItem={({ item }) => {
            const h = health[item.id];
            return (
              <Pressable
                onPress={() => runHealth(item)}
                style={styles.row}
                testID={`capability-${item.id}`}
              >
                <View style={{ flex: 1 }}>
                  <View style={styles.rowHead}>
                    <Text style={styles.capId}>{item.id}</Text>
                    {item.requires_approval ? (
                      <StatusChip label="approval" tone="warn" />
                    ) : null}
                  </View>
                  <Text style={styles.capLabel}>{item.label}</Text>
                  <Text style={styles.capDesc} numberOfLines={2}>{item.description}</Text>
                  <View style={styles.tagRow}>
                    {item.tags.map((t) => <StatusChip key={t} label={t} tone="muted" />)}
                    <StatusChip
                      label={h ? h.state : "unchecked"}
                      tone={
                        !h ? "muted"
                        : h.state === "ok" ? "ok"
                        : h.state === "down" ? "bad"
                        : "warn"
                      }
                      testID={`health-${item.id}`}
                    />
                  </View>
                  {h ? (
                    <Text style={styles.hDetail} testID={`health-detail-${item.id}`}>{h.detail}</Text>
                  ) : null}
                </View>
              </Pressable>
            );
          }}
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
  row: {
    marginHorizontal: spacing(4),
    marginBottom: spacing(2),
    padding: spacing(3),
    backgroundColor: palette.surface,
    borderRadius: radii.lg,
    borderColor: palette.border,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rowHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  capId: { color: palette.act, fontFamily: type.mono, fontSize: 13, letterSpacing: 1, fontWeight: "600" },
  capLabel: { color: palette.textPrimary, fontFamily: type.sans, marginTop: 2, fontSize: 15 },
  capDesc: { color: palette.textSecondary, fontFamily: type.sans, marginTop: 4, fontSize: 12, lineHeight: 17 },
  tagRow: { flexDirection: "row", gap: spacing(1.5), marginTop: spacing(2), flexWrap: "wrap" },
  hDetail: { color: palette.textMuted, fontFamily: type.mono, fontSize: 11, marginTop: spacing(1.5) },
});
