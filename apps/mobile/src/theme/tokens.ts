export interface ThemeColors {
  background: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  text: string;
  textMuted: string;
  textOnAccent: string;
  accent: string;
  accentLavender: string;
  danger: string;
  dangerBg: string;
  warning: string;
  warningBg: string;
}

export type ThemeName = "midnightViolet" | "light";

export const midnightViolet: ThemeColors = {
  background: "#141024",
  surface: "#1B1630",
  surfaceElevated: "#241D3F",
  border: "#3B3163",
  text: "#F4F2FF",
  textMuted: "#B5ACD6",
  textOnAccent: "#141024",
  accent: "#A6F4C5",
  accentLavender: "#C9B8FF",
  danger: "#FF9AA2",
  dangerBg: "#3A1926",
  warning: "#FFD699",
  warningBg: "#352815",
};

export const lightColors: ThemeColors = {
  background: "#F7F5FF",
  surface: "#FFFFFF",
  surfaceElevated: "#EFEBFF",
  border: "#CBC2EA",
  text: "#1B1530",
  textMuted: "#524973",
  textOnAccent: "#FFFFFF",
  accent: "#146C43",
  accentLavender: "#5B3FD9",
  danger: "#9E1F36",
  dangerBg: "#FCECEF",
  warning: "#7A4A00",
  warningBg: "#FFF4E0",
};

export const themes = {
  midnightViolet,
  light: lightColors,
} as const;

/** Default dark midnight-violet token set. */
export const colors: ThemeColors = midnightViolet;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radii = {
  sm: 6,
  md: 10,
  lg: 14,
  xl: 20,
  pill: 999,
} as const;

export const typography = {
  title: {
    fontSize: 24,
    lineHeight: 32,
    fontWeight: "700" as const,
  },
  heading: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "600" as const,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "400" as const,
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "400" as const,
  },
  button: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600" as const,
  },
} as const;

function parseHexColor(hex: string): [number, number, number] {
  const normalized = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(normalized)) {
    const r = parseInt(normalized.charAt(0).repeat(2), 16);
    const g = parseInt(normalized.charAt(1).repeat(2), 16);
    const b = parseInt(normalized.charAt(2).repeat(2), 16);
    return [r, g, b];
  }
  if (/^[0-9a-fA-F]{6}$/.test(normalized)) {
    const r = parseInt(normalized.slice(0, 2), 16);
    const g = parseInt(normalized.slice(2, 4), 16);
    const b = parseInt(normalized.slice(4, 6), 16);
    return [r, g, b];
  }
  throw new Error(`Invalid hex color: ${hex}`);
}

function channelLuminance(value: number): number {
  const srgb = value / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex);
  return (
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b)
  );
}

/** Compute the WCAG 2.1 contrast ratio between two hex colors (range 1..21). */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Check whether two hex colors meet WCAG 2.1 AA contrast requirements. */
export function meetsWcagAA(
  hexA: string,
  hexB: string,
  isLargeText = false
): boolean {
  const threshold = isLargeText ? 3 : 4.5;
  return contrastRatio(hexA, hexB) >= threshold;
}
