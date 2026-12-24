import React from 'react';
import { View } from 'react-native';
import { Button, spacing } from '@repo/shared-ui';
import { useEntryStore } from '../entry';

/** In the combined Vanox app: the way from the staff sign-in to the owner and manager sign-in. Nothing in the standalone POS app. */
export const OwnerSignInLink: React.FC = () => {
  const toOwner = useEntryStore((s) => s.toOwner);
  if (!toOwner) return null;
  return (
    <View style={{ marginTop: spacing.lg, alignSelf: 'stretch' }}>
      <Button title="Owner or manager? Sign in with password" variant="secondary" onPress={toOwner} />
    </View>
  );
};
