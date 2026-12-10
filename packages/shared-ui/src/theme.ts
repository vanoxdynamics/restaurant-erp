/**
 * Restaurant ERP design tokens — light theme.
 *
 * Neutral, crisp and dependable: near-white surfaces, hairline borders, near-black text and
 * one deep green for actions. Status colors are clear but not alarming, so a full floor plan
 * stays readable during a rush. Type is Inter, chosen for legibility at small sizes.
 */

import { Platform } from 'react-native';

/** A font face: Inter by name, or the iOS system font at a weight. */
export type FontFace = { fontFamily: string; fontWeight?: '400' | '500' | '600' | '700' };

/** One text style of the type scale. */
export type TypeStyle = FontFace & { fontSize: number; lineHeight?: number; letterSpacing?: number };

/**
 * On iPhone and iPad the app takes Apple's look: San Francisco type, the grey grouped background, borderless rounded cards and
 * Apple's type scale. Android and the web keep the Inter design below.
 */
export const IOS = Platform.OS === 'ios';

/** Inter faces loaded by the app (see `fontAssets`). Use these instead of fontWeight. */
export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
};

/**
 * A whole font face for a style: San Francisco (the system font, at a weight) on iOS, the matching Inter face elsewhere.
 * Spread it into a style: `{ ...fontFace.semibold, fontSize: 15 }`.
 */
export const fontFace: Record<keyof typeof fonts, FontFace> = IOS
  ? {
      regular: { fontFamily: 'System', fontWeight: '400' },
      medium: { fontFamily: 'System', fontWeight: '500' },
      semibold: { fontFamily: 'System', fontWeight: '600' },
      bold: { fontFamily: 'System', fontWeight: '700' },
    }
  : {
      regular: { fontFamily: fonts.regular },
      medium: { fontFamily: fonts.medium },
      semibold: { fontFamily: fonts.semibold },
      bold: { fontFamily: fonts.bold },
    };

export const colors = {
  // Brand: deep green for primary actions and selection
  primary: '#146c54',
  primaryLight: '#1d8a6c',
  primaryDark: '#0f5040',
  primaryGlow: '#e6f2ee',

  // Secondary accent for highlights (best sellers, featured)
  accent: '#c26b1a',
  accentLight: '#e0a465',
  accentDark: '#9a520f',
  accentBg: '#fbf0e4',

  // Legacy "cyan" slot follows the brand so every active state looks the same
  cyan: '#146c54',
  cyanDark: '#0f5040',

  // Table / service states
  available: '#1f8a4c',
  availableBg: '#e7f5ec',
  occupied: '#c2410c',
  occupiedBg: '#fdeee6',
  billed: '#b45309',
  billedBg: '#fdf3e2',
  dirty: '#6d4fc2',
  dirtyBg: '#f0ecfb',

  // Surfaces
  background: '#f5f6f8',
  backgroundSecondary: '#ffffff',
  surface: '#ffffff',
  surfaceLight: '#f0f2f5',
  surfaceBorder: '#e1e5ea',
  surfaceBorderLight: '#eceff3',

  // Text
  text: '#111827',
  textSecondary: '#4b5563',
  textMuted: '#6b7280',
  textInverse: '#ffffff',

  // Semantic
  success: '#1f8a4c',
  successBg: '#e7f5ec',
  warning: '#b45309',
  warningBg: '#fdf3e2',
  danger: '#c62828',
  dangerBg: '#fdecec',
  info: '#146c54',

  // 86 / sold out
  outOfStock: '#c62828',
  outOfStockBg: '#fdecec',

  overlay: 'rgba(17, 24, 39, 0.45)',
};

// Apple's system greys and red, for iOS only; the brand green and the table states stay the same everywhere.
if (IOS) {
  Object.assign(colors, {
    background: '#f2f2f7',
    backgroundSecondary: '#ffffff',
    surface: '#ffffff',
    surfaceLight: '#eeeef0',
    surfaceBorder: '#d1d1d6',
    surfaceBorderLight: '#e5e5ea',
    text: '#000000',
    textSecondary: '#3c3c43',
    textMuted: '#8a8a8e',
    danger: '#ff3b30',
    outOfStock: '#ff3b30',
    overlay: 'rgba(0, 0, 0, 0.4)',
  });
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
};

export const radii = IOS
  ? { xs: 6, sm: 8, md: 12, lg: 16, xl: 24, full: 9999 }
  : {
      xs: 4,
      sm: 6,
      md: 10,
      lg: 12,
      xl: 16,
      full: 9999,
    };

const interTypography: Record<'display' | 'h1' | 'h2' | 'h3' | 'body' | 'bodyBold' | 'caption' | 'label' | 'code', TypeStyle> = {
  display: {
    fontFamily: fonts.bold,
    fontSize: 34,
    lineHeight: 40,
    letterSpacing: -0.8,
  },
  h1: {
    fontFamily: fonts.bold,
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.5,
  },
  h2: {
    fontFamily: fonts.bold,
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.3,
  },
  h3: {
    fontFamily: fonts.semibold,
    fontSize: 17,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  body: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
  },
  bodyBold: {
    fontFamily: fonts.semibold,
    fontSize: 16,
    lineHeight: 24,
  },
  caption: {
    fontFamily: fonts.medium,
    fontSize: 14,
    lineHeight: 20,
  },
  label: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
  },
  code: {
    fontFamily: fonts.medium,
    fontSize: 14,
    letterSpacing: 0.2,
  },
};

// Apple's text styles: large title, title 1, title 2, headline, body, subheadline and footnote.
const iosTypography: typeof interTypography = {
  display: { ...fontFace.bold, fontSize: 34, lineHeight: 41, letterSpacing: 0.37 },
  h1: { ...fontFace.bold, fontSize: 28, lineHeight: 34, letterSpacing: 0.36 },
  h2: { ...fontFace.bold, fontSize: 22, lineHeight: 28, letterSpacing: -0.26 },
  h3: { ...fontFace.semibold, fontSize: 17, lineHeight: 22, letterSpacing: -0.43 },
  body: { ...fontFace.regular, fontSize: 17, lineHeight: 22, letterSpacing: -0.43 },
  bodyBold: { ...fontFace.semibold, fontSize: 17, lineHeight: 22, letterSpacing: -0.43 },
  caption: { ...fontFace.regular, fontSize: 15, lineHeight: 20, letterSpacing: -0.23 },
  label: { ...fontFace.semibold, fontSize: 13, lineHeight: 18, letterSpacing: -0.08 },
  code: { fontFamily: 'Menlo', fontSize: 14, letterSpacing: 0 },
};

export const typography = IOS ? iosTypography : interTypography;

/** Subtle elevation; cards also carry a hairline border so edges stay crisp. */
export const shadows = {
  // iOS cards sit flat on the grey background, with no shadow.
  card: {
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: IOS ? 0 : 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  raised: {
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 8,
  },
};

/** Minimum comfortable touch target (Apple HIG / Material). */
export const touchTarget = 48;

export const theme = {
  colors,
  fonts,
  spacing,
  radii,
  typography,
  shadows,
};

export type Theme = typeof theme;

/** Map a numeric/keyword fontWeight to the matching Inter face. */
export function fontForWeight(weight?: string | number): string {
  const w = String(weight ?? '400');
  if (w === 'bold' || Number(w) >= 700) return fonts.bold;
  if (Number(w) >= 600) return fonts.semibold;
  if (Number(w) >= 500) return fonts.medium;
  return fonts.regular;
}

/**
 * Turn shouty status codes into readable labels: "OCCUPIED" -> "Occupied",
 * "PARTIALLY_PAID" -> "Partially paid". Mixed-case text is left alone.
 */
export function humanizeLabel(label: string): string {
  if (!label || label !== label.toUpperCase() || !/[A-Z]/.test(label)) return label;
  const words = label.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
