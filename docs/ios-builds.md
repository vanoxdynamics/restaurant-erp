# Building the iOS app

This covers the owner and manager app (`apps/admin-app`, shown on the phone as "Vanox ERP"). The POS app's builds are in
`docs/pos-devices/03-android-builds.md`.

| Setting | Value |
|---|---|
| Bundle ID | `com.vanoxdynamics.admin` (set in `app.config.js`) |
| Version | `expo.version` in `app.json` |
| Build number | `APP_VERSION_CODE`, the same variable as the Android versionCode; App Store Connect refuses a build number it has already had for the same version |
| Expo project | `@vanox-dynamics/restaurant-admin` |
| Export compliance | `ITSAppUsesNonExemptEncryption` is false (the app uses only standard HTTPS), so TestFlight doesn't ask on every upload |

iOS apps need Xcode, which runs only on a Mac, so builds run on EAS (Expo's Mac build machines). The native `ios/` folder is
generated there from `app.json` and `app.config.js`; it is not committed.

## Compile check (no Apple account needed)

```bash
cd apps/admin-app
```

```bash
npx eas-cli build --platform ios --profile simulator
```

This makes an app for the iOS Simulator. It proves the app compiles for iOS, but it runs only in the Simulator on a Mac. It can't
be installed on an iPhone or run on Windows.

Status (2026-12-09): passed. EAS build `2ef95152` (SDK 58, version 1.0.0, build 1) ends with `** BUILD SUCCEEDED **` and no
errors. Its warnings all come from React Native and Expo library code, not from the app. Nobody has opened it in a Simulator
yet.

## TestFlight and the App Store (not set up yet)

These need, in this order:

1. **An Apple Developer Program membership** for Vanox Dynamics ($99 a year, at developer.apple.com). A company enrolment needs a
   D-U-N-S number and can take a few days.
2. **An app icon.** Set `icon` in `app.json` to a 1024×1024 PNG with no transparency. Without one, Expo puts a plain white
   square on the app, which is not fit for the store. Setting `icon` changes the Android launcher icon too.
3. **The API on a public HTTPS address**, set as `EXPO_PUBLIC_API_URL` in the EAS `production` environment. Without it the app
   points at `localhost` and can't sign in (the Android preview build has the same gap).
4. **A new `APP_VERSION_CODE` for every upload**, set as an EAS environment variable. The build machine can't see variables set
   in your own terminal, so without it every build is number 1.

Then run these yourself in a terminal. EAS asks you to sign in to your Apple account, then creates and stores the distribution
certificate and provisioning profile:

```bash
npx eas-cli build --platform ios --profile production
```

```bash
npx eas-cli submit --platform ios --latest
```

`eas submit` asks for your Apple ID the first time and uploads the build to App Store Connect. App Store Connect needs an app
record for `com.vanoxdynamics.admin`: if `eas submit` doesn't make one, create it there under Apps. The build appears in
TestFlight once Apple has processed it (usually 10 to 15 minutes). Testers on your own team can then install it from the
TestFlight app; outside testers also wait for Apple's beta review.

The App Store itself also needs, in App Store Connect: a privacy policy URL, the App Privacy answers, a demo account the
reviewer can sign in with, and iPhone and iPad screenshots (the app supports iPad, `supportsTablet` in `app.json`).

To put a build on a few iPhones without TestFlight, the `preview` profile makes an ad hoc build, but each iPhone has to be
registered first with `npx eas-cli device:create`.

## Updates without a new store build (EAS Update)

Since 2026-12-10 the app has `expo-updates`. A store build checks for a new JavaScript bundle each time it opens; a bundle that
arrives is used from the next launch. This applies to the Android builds too.

| What changed | How it reaches phones |
|---|---|
| Anything in the API (rules, taxes, permissions, modules per business type) | Deploy the server; the app needs nothing |
| Screens, layout, wording, JavaScript bug fixes in `apps/admin-app/src` or `packages/shared-ui` | `eas update` (below), no Apple review |
| A new native package, a new iOS permission, an Expo SDK upgrade, a change to `app.json` plugins | New `eas build` and `eas submit` |

Each build profile in `eas.json` has a channel of the same purpose: `production`, `preview`, and `development` (the simulator
profile). To publish to the App Store and Play Store builds:

```bash
cd apps/admin-app
```

```bash
npx eas-cli update --channel production --environment production --message "what changed"
```

`--environment production` matters: `EXPO_PUBLIC_API_URL` is baked into the bundle when it is made, and without the flag the
update can point every installed app at `localhost`. Try an update on the `preview` channel first.

`runtimeVersion` uses the `fingerprint` policy, a hash of the app's native code. An update only goes to builds with the same
fingerprint, so after a native change `eas update` reaches no one until a new store build is out. To see the current
fingerprint: `npx expo-updates fingerprint:generate`.

To undo a bad update: `npx eas-cli update:rollback` (or republish the previous commit).

Apple allows these updates as long as they don't change what the app is for (App Review Guideline 2.5.2). Use them for fixes
and changes to existing screens, and send larger new modules through a store build. Don't hide a module from the review demo
account and switch it on afterwards (Guideline 2.3.1).

Not yet tried: no build with `expo-updates` has been made, and no update has been published.

## Not yet seen on an iPhone

None of these has been checked on a device:

- **Printing and CSV files** (since 2026-12-10, in `apps/admin-app/src/lib/files.ts`). Barcode labels and customer
  statements open the system print sheet (AirPrint on iPhone) through `expo-print`. The import sheets' "Choose file" opens the
  Files picker and "Download template" opens the share sheet (Save to Files, Mail, WhatsApp). These are native packages, so
  builds made before 2026-12-10 don't have them. The iOS and web bundles compile and the web admin loads; on a device, check
  that a sticker-roll label sheet prints at the chosen size (iOS may ignore the page's `@page` size and use the printer's
  paper), and that a CSV saved from Excel or Google Sheets can be chosen.

- **Forms in bottom sheets.** iOS does not move a modal out of the keyboard's way. Since 2026-12-10 the shared `Modal`
  (`packages/shared-ui/src/Modal.tsx`, used by 13 admin screens and by the POS app) lifts the sheet above the keyboard and
  scrolls the field being typed in into view. The keyboard handling acts only on iOS; on Android and the web the sheet just
  gains two wrapper views (checked in the web preview). It has not been tried on a device, and builds made before
  2026-12-10, including `2ef95152` above, don't have it. In a new build, check a long form, such as adding a product, and a
  field near the bottom of a sheet.
- **Bottom tab bar.** Its iOS spacing is fixed (24 points of padding in `apps/admin-app/src/components/AppStoreBottomBar.tsx`,
  84 points kept free above it in `apps/admin-app/src/App.tsx`) instead of coming from the safe-area inset. Check it on an
  iPhone with Face ID and on one with a Home button.
