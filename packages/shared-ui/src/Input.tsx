import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TextInputProps,
  StyleSheet,
  ViewStyle,
} from 'react-native';
import { colors, radii, spacing, typography, fontFace, IOS } from './theme';

export interface InputProps extends TextInputProps {
  label?: string;
  error?: string;
  helper?: string;
  prefix?: string;
  suffix?: string;
  containerStyle?: ViewStyle;
}

export const Input: React.FC<InputProps> = ({
  label,
  error,
  helper,
  prefix,
  suffix,
  containerStyle,
  style,
  onFocus,
  onBlur,
  ...rest
}) => {
  const [focused, setFocused] = useState(false);

  return (
    <View style={[styles.container, containerStyle]}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View
        style={[
          styles.inputWrapper,
          focused ? styles.inputFocused : null,
          error ? styles.inputError : null,
          rest.editable === false ? styles.inputDisabled : null,
        ]}
      >
        {prefix ? <Text style={styles.affix}>{prefix}</Text> : null}
        <TextInput
          placeholderTextColor={colors.textMuted}
          accessibilityLabel={label}
          style={[styles.input, style]}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          {...rest}
        />
        {suffix ? <Text style={styles.affix}>{suffix}</Text> : null}
      </View>
      {error ? (
        <Text style={styles.errorText}>{error}</Text>
      ) : helper ? (
        <Text style={styles.helperText}>{helper}</Text>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    marginBottom: spacing.lg,
  },
  label: {
    ...typography.caption,
    ...(IOS ? { fontSize: 13, textTransform: 'uppercase' as const, letterSpacing: 0 } : null),
    color: IOS ? colors.textMuted : colors.text,
    ...fontFace.semibold,
    marginBottom: 6,
  },
  // iOS fields are filled grey with no outline (a thin green ring shows focus); elsewhere white with a border.
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    backgroundColor: IOS ? 'rgba(118, 118, 128, 0.12)' : colors.surface,
    borderWidth: IOS ? 1 : 1.5,
    borderColor: IOS ? 'transparent' : colors.surfaceBorder,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
  },
  inputFocused: {
    borderColor: colors.primary,
  },
  input: {
    ...fontFace.regular,
    flex: 1,
    color: colors.text,
    fontSize: IOS ? 17 : 15,
    paddingVertical: spacing.md,
  },
  inputError: {
    borderColor: colors.danger,
  },
  inputDisabled: {
    backgroundColor: colors.surfaceLight,
    opacity: 0.7,
  },
  affix: {
    color: colors.textMuted,
    fontSize: 15,
    ...fontFace.semibold,
    marginHorizontal: spacing.xs,
  },
  errorText: {
    ...typography.caption,
    color: colors.danger,
    marginTop: 6,
  },
  helperText: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 6,
  },
});
