import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { AccessLockScreen, Button, colors, Input, radii, spacing, typography, fontFace } from '@repo/shared-ui';
import { AccessBlockedError, ApiError } from '@repo/api-client';
import { useAuthStore } from '../stores/authStore';
import { useEntryStore } from '../../../pos-app/src/entry';

export const SignInScreen: React.FC = () => {
  const login = useAuthStore((s) => s.login);
  const setMode = useEntryStore((s) => s.setMode);
  const { blocked, blockedUsername, dismissBlocked } = useAuthStore();
  // After a lock in the middle of a session the name is known; only the password has to be typed again.
  const [username, setUsername] = useState(blockedUsername);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const canSubmit = username.trim().length > 0 && password.length > 0 && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await login(username, password);
    } catch (e) {
      // A locked business replaces this form with the lock screen, which says why.
      if (e instanceof AccessBlockedError) return setNote(null);
      setError(e instanceof ApiError ? e.message : 'Sign-in failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // "Try again" on the lock screen. Refused at sign-in: the same name and password are tried again. Locked in the middle of a
  // session: there is no session left to ask with, so it goes to the sign-in form.
  const tryAgain = async () => {
    if (!canSubmit) return dismissBlocked();
    setSubmitting(true);
    setNote(null);
    try {
      await login(username, password);
    } catch (e) {
      if (e instanceof AccessBlockedError) return setNote('Checked just now: still locked.');
      const message = e instanceof ApiError ? e.message : 'Could not check. Try again.';
      if (e instanceof ApiError && e.status === 0) return setNote(message);
      // No longer about the lock (the password changed meanwhile, say): the form shows it.
      setError(message);
      dismissBlocked();
    } finally {
      setSubmitting(false);
    }
  };

  const signOut = () => {
    setUsername('');
    setPassword('');
    setNote(null);
    dismissBlocked();
  };

  if (blocked) {
    return (
      <AccessLockScreen
        message={blocked.message}
        supportContact={blocked.supportContact}
        note={note}
        checking={submitting}
        onTryAgain={() => void tryAgain()}
        onSignOut={signOut}
      />
    );
  }

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card}>
        <View style={styles.logo}>
          <Text style={styles.logoText}>R</Text>
        </View>
        <Text style={styles.title}>Vanox ERP</Text>
        <Text style={styles.subtitle}>Owners and managers sign in here</Text>

        <Input
          label="Username"
          value={username}
          onChangeText={setUsername}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username"
          textContentType="username"
          returnKeyType="next"
        />
        <Input
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="password"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={handleSubmit}
        />

        {error ? (
          <View style={styles.errorBox} accessibilityLiveRegion="polite">
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        <Button title="Sign in" size="lg" onPress={handleSubmit} loading={submitting} disabled={!canSubmit} />
        <View style={{ marginTop: spacing.md }}>
          <Button title="Staff? Sign in with your PIN" variant="secondary" onPress={() => setMode('staff')} />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: spacing.xxl,
  },
  logo: {
    width: 48,
    height: 48,
    borderRadius: radii.lg,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  logoText: {
    color: colors.textInverse,
    fontSize: 22,
    ...fontFace.bold,
  },
  title: {
    ...typography.h1,
    color: colors.text,
  },
  subtitle: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: spacing.xs,
    marginBottom: spacing.xxl,
  },
  errorBox: {
    backgroundColor: colors.dangerBg,
    borderRadius: radii.md,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  errorText: {
    ...typography.caption,
    color: colors.danger,
  },
});
