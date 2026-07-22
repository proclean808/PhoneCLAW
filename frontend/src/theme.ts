// PlatFormula.ONE — theme tokens.
// Dark, confident, unapologetic. Depth via layering + a single vertical rail
// per timeline card. No purple/violet gradients on white — a single restrained
// accent (electric-lime) reserved for "assistant is acting on your behalf".

import { Platform } from "react-native";

export const palette = {
  bg: "#08080A",
  surface: "#111114",
  surfaceElev: "#17171B",
  surfaceHigh: "#1E1E24",
  border: "#26262E",
  borderStrong: "#33333D",

  textPrimary: "#F2F2F4",
  textSecondary: "#9EA0AB",
  textMuted: "#5A5C68",
  textInverse: "#0A0A0B",

  // Verdict rails on timeline cards
  verdictSuccess: "#5EE6A8",   // green — verified
  verdictPartial: "#F5B740",   // amber — partial / unverified
  verdictFailed:  "#F26466",   // red — failed / denied
  verdictPending: "#7A8194",   // slate — pending

  // Kind accents
  kindCall:    "#6FB4FF",
  kindMessage: "#B78BFF",
  kindSystem:  "#7A8194",
  kindExec:    "#5EE6A8",

  // Primary "act" accent — used sparingly, only on interactive assistant state
  act: "#C9FF3B",
  actMuted: "rgba(201, 255, 59, 0.14)",

  // Overlays
  scrim: "rgba(0,0,0,0.72)",
};

export const radii = { xs: 4, sm: 8, md: 12, lg: 16, xl: 22, pill: 999 };

export const spacing = (n: number) => n * 4;

export const type = {
  sans: Platform.select({ ios: "System", android: "sans-serif", default: "System" })!,
  mono: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" })!,
  sizeXs: 11,
  sizeSm: 13,
  sizeMd: 15,
  sizeLg: 17,
  sizeXl: 22,
  sizeXxl: 28,
};

export const shadows = {
  card: {
    shadowColor: "#000",
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
};

export const verdictColor = (v?: string) => {
  switch (v) {
    case "success": return palette.verdictSuccess;
    case "partial": return palette.verdictPartial;
    case "failed":
    case "denied":  return palette.verdictFailed;
    case "pending": return palette.verdictPending;
    default: return palette.verdictPending;
  }
};
