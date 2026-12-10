import React, { useEffect, useRef } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal as RNModal,
  Platform,
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  ViewStyle,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radii, shadows, spacing, typography, fontFace, IOS } from './theme';

export interface ModalProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  contentStyle?: ViewStyle;
  /** Always a dialog in the middle of the screen, even on phones (for "are you sure?" prompts). */
  centered?: boolean;
}

/** The body's top padding: in the scroll view, the content starts this far down. */
const BODY_PADDING_TOP = spacing.sm;

/**
 * Bottom sheet on phones (thumb-reachable), centered dialog on tablets.
 *
 * iOS does not move a modal out of the keyboard's way, so there the sheet or dialog is lifted above the keyboard, and the
 * field being typed in is scrolled into view.
 */
export const Modal: React.FC<ModalProps> = ({
  visible,
  onClose,
  title,
  subtitle,
  children,
  footer,
  contentStyle,
  centered = false,
}) => {
  const { width } = useWindowDimensions();
  const asSheet = width < 600 && !centered;
  // A bottom sheet runs to the screen's edge: keep its last row above Android's navigation bar or the iPhone home indicator,
  // and its top below the status bar when it is tall.
  const insets = useSafeAreaInsets();
  // In a sheet with no footer that gap is the bottom of the scroll view. While the keyboard is up it sits under the keyboard
  // (see keyboardVerticalOffset below), so it is not visible.
  const hiddenBelow = asSheet && !footer ? insets.bottom : 0;

  const scrollRef = useRef<ScrollView>(null);
  const contentRef = useRef<View>(null);
  const scrollY = useRef(0);
  const viewportHeight = useRef(0);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !visible) return;
    // Lifting the sheet shortens its scroll view, which can leave the field just tapped below the part still visible.
    // Once the keyboard is up, scroll that field back into view.
    const subscription = Keyboard.addListener('keyboardDidShow', () => {
      const input = TextInput.State.currentlyFocusedInput();
      const content = contentRef.current;
      if (!input || !content) return;
      input.measureLayout(
        content,
        (_x, y, _width, height) => {
          const margin = spacing.md;
          const fieldTop = y + BODY_PADDING_TOP;
          const fieldBottom = fieldTop + height;
          const viewTop = scrollY.current;
          const viewHeight = viewportHeight.current - hiddenBelow;
          let target: number | null = null;
          // Above the visible part, or too tall to fit: show its top. Below it: bring its bottom up.
          if (fieldTop - margin < viewTop || height + 2 * margin > viewHeight) target = fieldTop - margin;
          else if (fieldBottom + margin > viewTop + viewHeight) target = fieldBottom + margin - viewHeight;
          if (target !== null) scrollRef.current?.scrollTo({ y: Math.max(target, 0), animated: true });
        },
        () => {
          // The field is not in this modal.
        },
      );
    });
    return () => subscription.remove();
  }, [visible, hiddenBelow]);

  return (
    <RNModal
      visible={visible}
      transparent
      animationType={asSheet ? 'slide' : 'fade'}
      onRequestClose={onClose}
    >
      {/* On iOS this lifts the sheet or dialog above the keyboard; elsewhere it is a plain view. It carries the backdrop
          colour, so the dimming also runs under the keyboard. */}
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        // A sheet's bottom row already clears the home indicator. Let that gap slide under the keyboard instead of
        // leaving it as empty space above the keyboard.
        keyboardVerticalOffset={asSheet ? -insets.bottom : 0}
      >
        <View style={[styles.layer, asSheet ? styles.overlaySheet : styles.overlayDialog, asSheet ? { paddingTop: insets.top } : null]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
          <View style={[styles.dialog, asSheet ? styles.sheet : styles.centered, contentStyle]}>
            {asSheet ? <View style={styles.grabber} /> : null}
            <View style={styles.header}>
              <View style={{ flex: 1 }}>
                <Text style={[IOS ? typography.h3 : typography.h2, { color: colors.text }]}>{title}</Text>
                {subtitle ? (
                  <Text style={[typography.caption, { color: colors.textSecondary, marginTop: 2 }]}>
                    {subtitle}
                  </Text>
                ) : null}
              </View>
              <Pressable
                onPress={onClose}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Close"
                style={({ pressed }) => [styles.closeBtn, pressed ? { backgroundColor: colors.surfaceBorder } : null]}
              >
                <Text style={styles.closeGlyph}>×</Text>
              </Pressable>
            </View>

            <ScrollView
              ref={scrollRef}
              style={styles.body}
              contentContainerStyle={{ paddingBottom: spacing.lg + hiddenBelow }}
              keyboardShouldPersistTaps="handled"
              onLayout={(event) => {
                viewportHeight.current = event.nativeEvent.layout.height;
              }}
              onScroll={(event) => {
                scrollY.current = event.nativeEvent.contentOffset.y;
              }}
              scrollEventThrottle={16}
            >
              <View ref={contentRef}>{children}</View>
            </ScrollView>

            {footer ? (
              <View style={[styles.footer, asSheet ? { paddingBottom: spacing.xl + insets.bottom } : null]}>{footer}</View>
            ) : null}
          </View>
        </View>
      </KeyboardAvoidingView>
    </RNModal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
  },
  layer: {
    flex: 1,
  },
  overlaySheet: {
    justifyContent: 'flex-end',
  },
  overlayDialog: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xxl,
  },
  dialog: {
    backgroundColor: colors.surface,
    overflow: 'hidden',
    ...shadows.raised,
  },
  sheet: {
    width: '100%',
    maxHeight: '92%',
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
  },
  centered: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '90%',
    borderRadius: radii.xl,
  },
  grabber: {
    alignSelf: 'center',
    width: IOS ? 36 : 40,
    height: IOS ? 5 : 4,
    borderRadius: 3,
    backgroundColor: colors.surfaceBorder,
    marginTop: spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
  },
  closeBtn: {
    width: IOS ? 30 : 32,
    height: IOS ? 30 : 32,
    borderRadius: 16,
    backgroundColor: IOS ? 'rgba(120, 120, 128, 0.16)' : colors.surfaceLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: spacing.md,
  },
  closeGlyph: {
    color: colors.textSecondary,
    fontSize: 20,
    lineHeight: 22,
    ...fontFace.medium,
  },
  body: {
    paddingHorizontal: spacing.xl,
    paddingTop: BODY_PADDING_TOP,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.surfaceBorder,
  },
});
