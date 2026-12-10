import React, { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, ViewStyle, Animated } from 'react-native';
import { colors, radii, shadows, IOS } from './theme';

export interface SwitchProps {
  value: boolean;
  onValueChange: (newValue: boolean) => void;
  disabled?: boolean;
  activeColor?: string;
  inactiveColor?: string;
  style?: ViewStyle;
  accessibilityLabel?: string;
}

export const Switch: React.FC<SwitchProps> = ({
  value,
  onValueChange,
  disabled = false,
  activeColor = colors.primary,
  inactiveColor = IOS ? '#e9e9eb' : colors.surfaceBorder,
  style,
  accessibilityLabel,
}) => {
  const position = useRef(new Animated.Value(value ? 1 : 0)).current;

  useEffect(() => {
    Animated.timing(position, { toValue: value ? 1 : 0, duration: 160, useNativeDriver: true }).start();
  }, [value, position]);

  return (
    <Pressable
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      hitSlop={8}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      style={[
        styles.track,
        { backgroundColor: value ? activeColor : inactiveColor, opacity: disabled ? 0.5 : 1 },
        style,
      ]}
    >
      <Animated.View
        style={[
          styles.thumb,
          { transform: [{ translateX: position.interpolate({ inputRange: [0, 1], outputRange: [0, 20] }) }] },
        ]}
      />
    </Pressable>
  );
};

const styles = StyleSheet.create({
  track: {
    width: IOS ? 51 : 48,
    height: IOS ? 31 : 28,
    borderRadius: radii.full,
    justifyContent: 'center',
    padding: 3,
  },
  thumb: {
    width: IOS ? 25 : 22,
    height: IOS ? 25 : 22,
    borderRadius: IOS ? 12.5 : 11,
    backgroundColor: '#ffffff',
    ...shadows.card,
    ...(IOS ? { shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 2 } } : null),
  },
});
