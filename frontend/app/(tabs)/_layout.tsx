// Tab shell — bottom-nav using expo-router.
// Assistant is first and is where the app lands: it is the surface the owner
// speaks to. The rest are the accountability surfaces behind it —
// Timeline · Console · Capabilities · Policy · Settings.

import React from "react";
import { Tabs } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { View, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { palette, spacing } from "@/src/theme";

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.act,
        tabBarInactiveTintColor: palette.textMuted,
        tabBarStyle: {
          backgroundColor: palette.surface,
          borderTopColor: palette.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          height: 60 + insets.bottom,
          paddingBottom: insets.bottom,
          paddingTop: spacing(1.5),
        },
        tabBarLabelStyle: {
          fontSize: 10,
          letterSpacing: 0.6,
          textTransform: "uppercase",
          fontWeight: "600",
        },
        sceneStyle: { backgroundColor: palette.bg },
      }}
    >
      <Tabs.Screen
        name="avatar"
        options={{
          title: "Assistant",
          tabBarIcon: ({ color, size }) => (
            <View testID="tab-icon-avatar">
              <Ionicons name="sparkles-outline" color={color} size={size} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="index"
        options={{
          title: "Timeline",
          tabBarIcon: ({ color, size }) => (
            <View testID="tab-icon-timeline">
              <Ionicons name="list-outline" color={color} size={size} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="console"
        options={{
          title: "Console",
          tabBarIcon: ({ color, size }) => (
            <View testID="tab-icon-console">
              <Ionicons name="mic-outline" color={color} size={size} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="capabilities"
        options={{
          title: "Capabilities",
          tabBarIcon: ({ color, size }) => (
            <View testID="tab-icon-capabilities">
              <Ionicons name="grid-outline" color={color} size={size} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="policy"
        options={{
          title: "Policy",
          tabBarIcon: ({ color, size }) => (
            <View testID="tab-icon-policy">
              <Ionicons name="shield-checkmark-outline" color={color} size={size} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Settings",
          tabBarIcon: ({ color, size }) => (
            <View testID="tab-icon-settings">
              <Ionicons name="cog-outline" color={color} size={size} />
            </View>
          ),
        }}
      />
    </Tabs>
  );
}
