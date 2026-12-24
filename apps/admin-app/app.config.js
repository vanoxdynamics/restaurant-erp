/**
 * The owner and manager app, for Android and iOS. The native projects (android/, ios/) are generated from this file and
 * app.json by `expo prebuild`; they are not committed (see docs/pos-devices/03-android-builds.md for the same setup in the POS app).
 * iOS builds, and what TestFlight still needs: docs/ios-builds.md.
 *
 * Build-time settings:
 *   APP_VERSION_CODE   Android versionCode and iOS buildNumber; raise it for every store upload
 *   EXPO_PUBLIC_API_URL the API the app talks to
 */
const APP_ID = 'com.vanoxdynamics.admin';

// One app for everyone: owners and managers sign in with a password and get these admin screens; staff sign in with their PIN
// and get the till screens from apps/pos-app (the waiter build: no printer or card machine). Set here, before the bundler reads
// it, so the till code inside this app knows what device it is on.
process.env.EXPO_PUBLIC_APP_VARIANT = 'waiter';

module.exports = ({ config }) => {
  const build = String(Number(process.env.APP_VERSION_CODE || 1));

  return {
    ...config,
    scheme: 'vanoxadmin',
    // Over-the-air JavaScript updates (EAS Update; see docs/ios-builds.md). The fingerprint is a hash of the native code, so
    // an update is only delivered to builds whose native side matches it; a native change needs a new store build.
    runtimeVersion: { policy: 'fingerprint' },
    updates: {
      url: `https://u.expo.dev/${config.extra.eas.projectId}`,
      // Check on launch, but never hold the app on the splash screen waiting for the download: a new update applies on
      // the launch after it arrives.
      checkAutomatically: 'ON_LOAD',
      fallbackToCacheTimeout: 0,
    },
    android: {
      ...config.android,
      package: APP_ID,
      versionCode: Number(build),
    },
    ios: {
      ...config.ios,
      bundleIdentifier: APP_ID,
      buildNumber: build,
      infoPlist: {
        ...config.ios?.infoPlist,
        // The app uses only standard HTTPS; this skips the export-compliance question on every TestFlight upload.
        ITSAppUsesNonExemptEncryption: false,
      },
    },
  };
};
