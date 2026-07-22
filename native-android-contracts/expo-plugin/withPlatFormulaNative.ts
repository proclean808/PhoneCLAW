// PlatFormula.ONE — Expo config plugin.
// SOURCE ONLY. Reference from app.json after `expo prebuild` is wired.
//
//  "plugins": [
//     "expo-router",
//     ["./native-android-contracts/expo-plugin/withPlatFormulaNative", { }]
//  ]

import { ConfigPlugin, withAndroidManifest, withDangerousMod } from "@expo/config-plugins";
import * as fs from "node:fs";
import * as path from "node:path";

const PERMISSIONS = [
  "android.permission.READ_CALL_LOG",
  "android.permission.READ_PHONE_STATE",
  "android.permission.ANSWER_PHONE_CALLS",
  "android.permission.BIND_SCREENING_SERVICE",
  "android.permission.RECORD_AUDIO",
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MICROPHONE",
  "android.permission.BIND_ACCESSIBILITY_SERVICE",
  "com.termux.permission.RUN_COMMAND",
];

const withPermissions: ConfigPlugin = (config) =>
  withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    manifest["uses-permission"] = manifest["uses-permission"] ?? [];
    for (const name of PERMISSIONS) {
      const already = manifest["uses-permission"].some(
        (p: any) => p.$?.["android:name"] === name,
      );
      if (!already) manifest["uses-permission"].push({ $: { "android:name": name } });
    }
    return cfg;
  });

const withKotlinSources: ConfigPlugin = (config) =>
  withDangerousMod(config, [
    "android",
    async (cfg) => {
      const src = path.join(__dirname, "..", "kotlin");
      const dst = path.join(
        cfg.modRequest.platformProjectRoot,
        "app/src/main/java/one/platformula/native",
      );
      fs.mkdirSync(dst, { recursive: true });
      for (const file of fs.readdirSync(src)) {
        fs.copyFileSync(path.join(src, file), path.join(dst, file));
      }
      return cfg;
    },
  ]);

const withPlatFormulaNative: ConfigPlugin = (config) => {
  config = withPermissions(config);
  config = withKotlinSources(config);
  return config;
};

export default withPlatFormulaNative;
