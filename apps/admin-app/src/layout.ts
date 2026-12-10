import { Platform } from 'react-native';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { spacing } from '@repo/shared-ui';

/** Height of the floating glass tab bar. */
export const BAR_HEIGHT = 64;

/** The device's bottom safe area: the iPhone home indicator, or Android's navigation bar when the app draws edge to edge. */
const SAFE_BOTTOM = initialWindowMetrics?.insets.bottom ?? 0;

/**
 * How far the floating bar sits above the very bottom edge of the screen. On an iPhone with a home indicator it rests just above
 * the indicator, as the App Store's bar does, rather than a full safe area plus a margin above it.
 */
export const BAR_OFFSET = Platform.OS === 'ios' ? Math.max(SAFE_BOTTOM - 12, 16) : SAFE_BOTTOM + 16;

/**
 * Screens scroll the full height, behind the glass bar; each list ends with this much room so its last row can scroll clear of
 * the bar with a small gap above it.
 */
export const BOTTOM_BAR_CLEARANCE = BAR_HEIGHT + BAR_OFFSET + spacing.lg;
