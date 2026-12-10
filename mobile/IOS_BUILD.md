# Native iOS Build Guide (macOS + Xcode)

This document has everything an agent or developer on a Mac needs to compile, sign, run, and package the **Rheo** native iOS app from `mobile/`.

> **Expo Go will not work.** This app uses native modules (`@maplibre/maplibre-react-native`, `expo-location` with background tracking, `expo-notifications`, `expo-secure-store`, `react-native-reanimated`), so iOS builds require a native compile via Xcode (locally) or EAS Build.

---

## 1. Prerequisites (macOS)

- **macOS** with **Xcode** (latest stable matching the iOS SDK required by Expo SDK 58 / React Native 0.88) and **Xcode Command Line Tools** selected:
  ```bash
  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
  xcodebuild -version
  ```
- **Node.js** (LTS 20+ recommended) and `npm`.
- **CocoaPods** (installed via Homebrew is preferred over macOS system Ruby):
  ```bash
  brew install cocoapods
  pod --version
  ```
- **Watchman** (optional, recommended for Metro on macOS):
  ```bash
  brew install watchman
  ```
- **Apple account for physical devices:**
  - **Paid Apple Developer Program ($99/year):** Required for Push Notifications (APNs), TestFlight, Ad Hoc `.ipa` distribution, and App Store release.
  - **Free Apple ID (Personal Team):** Can install onto a USB-connected iPhone for 7-day local testing (CoreLocation + MapLibre work), **but** cannot sign the `Push Notifications` capability (see [Troubleshooting](#6-troubleshooting--gotchas)).

---

## 2. Project Configuration Facts

- **Expo CNG (Continuous Native Generation):** `mobile/ios/` is gitignored and generated on demand from [app.json](./app.json). **Never commit `mobile/ios/`** and avoid manual edits inside it unless strictly temporary for Xcode signing; put persistent native config in [app.json](./app.json).
- **Bundle Identifier:** `dev.carreras.app` (defined in `mobile/app.json` → `expo.ios.bundleIdentifier`).
  - If your Apple Team cannot claim `dev.carreras.app`, override it temporarily in `app.json` (or Xcode Signing & Capabilities) to a unique reverse-DNS ID (e.g. `com.<your-org>.rheo`).
- **iOS Location Permissions & Background Modes** (configured via the `expo-location` plugin in [app.json](./app.json)):
  - `NSLocationWhenInUseUsageDescription`
  - `NSLocationAlwaysAndWhenInUseUsageDescription`
  - `UIBackgroundModes`: `location` (`isIosBackgroundLocationEnabled: true`)
- **Native Push Notifications** ([src/notifications/push.ts](./src/notifications/push.ts)):
  - Uses Expo Push Tokens via `Notifications.getExpoPushTokenAsync({ projectId })` with `extra.eas.projectId = "4142bfaf-f5c1-4a66-81f5-46c4776fd424"`.
  - Push registration automatically no-ops on the iOS Simulator (`Device.isDevice === false`).
- **Build-time Environment Variables** ([src/api/api-url.ts](./src/api/api-url.ts)):
  - `EXPO_PUBLIC_API_URL` — Backend base URL baked into the JS bundle at build time (defaults to `http://localhost:3000`). For testing on a physical iPhone, set this to your HTTPS backend (e.g. `https://api-production-87da5661.up.railway.app` or your Mac's LAN IP `http://<lan-ip>:3000`).
  - `EXPO_PUBLIC_DEBUG_API` — Set to `true` for internal test builds to show the in-app API URL settings button.

---

## 3. Install Dependencies & Pre-Flight Checks

From the repository root:

```bash
cd mobile
npm install
npm run typecheck
npm test
npx expo-doctor
```

> `npm install` also runs `postinstall` (`node scripts/sync-maplibre-worker.mjs`).

---

## 4. Building & Running Locally on macOS

### Option A: iOS Simulator (fastest, no Apple signing required)

```bash
cd mobile
EXPO_PUBLIC_API_URL=http://localhost:3000 npx expo run:ios
```

This generates `mobile/ios/`, runs `pod install`, compiles with Xcode, boots the iOS Simulator, and launches the app with Metro.

- To simulate GPS movement in Simulator: **Features → Location → Custom Location / City Run**.

### Option B: Physical iPhone via USB (Debug / Development Build)

1. Connect the iPhone via USB, unlock it, and enable **Developer Mode** on the iPhone (*Settings → Privacy & Security → Developer Mode*).
2. Generate the native iOS project:
   ```bash
   cd mobile
   EXPO_PUBLIC_API_URL=https://api-production-87da5661.up.railway.app npx expo prebuild --platform ios
   ```
3. Run directly on the connected device:
   ```bash
   EXPO_PUBLIC_API_URL=https://api-production-87da5661.up.railway.app npx expo run:ios --device
   ```
   Or open the workspace in Xcode (always `.xcworkspace`, **never** `.xcodeproj`):
   ```bash
   open ios/*.xcworkspace
   ```
   In Xcode:
   - Select the app target → **Signing & Capabilities** → check **Automatically manage signing** and pick your **Team**.
   - Select your connected iPhone in the top device picker and click **Run (⌘R)**.

### Option C: Standalone Release Build / `.ipa` on macOS

#### C1. Using Xcode Archive (GUI)

1. Prebuild cleanly with the target API URL:
   ```bash
   cd mobile
   EXPO_PUBLIC_API_URL=https://api-production-87da5661.up.railway.app npx expo prebuild --platform ios --clean
   cd ios && pod install && cd ..
   open ios/*.xcworkspace
   ```
2. In Xcode:
   - Set destination to **Any iOS Device (arm64)**.
   - Verify **Signing & Capabilities** (Team, Bundle Identifier, Background Modes → Location updates, Push Notifications).
   - Run **Product → Archive**.
   - In the Organizer window, click **Distribute App** → choose **TestFlight & App Store**, **Release Testing (Ad Hoc)**, or **Debugging (Development)** to export an `.ipa` or upload to App Store Connect.

#### C2. Using `xcodebuild` (CLI / headless agent)

```bash
cd mobile
export EXPO_PUBLIC_API_URL=https://api-production-87da5661.up.railway.app
npx expo prebuild --platform ios --clean
cd ios
pod install

# Replace SCHEME and TEAM_ID with the generated scheme (typically Rheo) and your Apple Team ID.
xcodebuild \
  -workspace Rheo.xcworkspace \
  -scheme Rheo \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath ./build/Rheo.xcarchive \
  DEVELOPMENT_TEAM="<TEAM_ID>" \
  archive
```

Then export the `.ipa` with an `ExportOptions.plist`:

```bash
xcodebuild -exportArchive \
  -archivePath ./build/Rheo.xcarchive \
  -exportPath ./build/export \
  -exportOptionsPlist ./ExportOptions.plist
```

#### C3. Using EAS Build Locally on Mac

Uses [eas.json](./eas.json) profiles while compiling on the local Mac instead of Expo cloud workers:

```bash
cd mobile
npx eas-cli@latest build --platform ios --profile preview --local
```

> **Note:** In [eas.json](./eas.json), `EXPO_PUBLIC_API_URL` is currently defined on `preview` / `preview-debug` and **not** on `production`. When building `--profile production`, pass `EXPO_PUBLIC_API_URL` via EAS environment variables or add it to the `production` profile in `eas.json` first.

---

## 5. Verifying Native iOS Location & Permissions

When testing on a physical iPhone:
1. Launch the app and sign in as a **passenger** on an active pickup route.
2. Confirm iOS shows the native **CoreLocation** prompt (*"Allow While Using App"*).
3. Verify the passenger pin appears on the driver's map (and that the driver's pin moves live on the passenger's map).
4. For **driver** testing, confirm the *"Always Allow"* background location prompt appears and that GPS updates continue to `POST /location` while the iPhone screen is locked.

---

## 6. Troubleshooting & Gotchas

- **Always open `.xcworkspace`, never `.xcodeproj`:** CocoaPods links `@maplibre/maplibre-react-native` and Expo modules through the workspace. Opening `.xcodeproj` causes missing-header / linker errors.
- **Free Apple ID signing failure on Push Notifications:** Personal Teams do not support the `aps-environment` (Push Notifications) entitlement. For a quick local test without a paid Apple Developer account, remove the `Push Notifications` capability in Xcode's **Signing & Capabilities** tab (or temporarily remove `expo-notifications` from `app.json` plugins before prebuild) — GPS and maps will still work normally.
- **`EXPO_PUBLIC_API_URL` changes didn't take effect:** `EXPO_PUBLIC_*` values are inlined when Metro bundles JS. Clean/rebuild (`npx expo run:ios` or a fresh Xcode Archive) after changing them.
- **CocoaPods / MapLibre build errors after dependency updates:**
  ```bash
  cd mobile
  npx expo prebuild --platform ios --clean
  cd ios && pod repo update && pod install
  ```
- **Native code changes vs. JS-only changes:** Any edit to `app.json` plugins or native dependencies in `package.json` requires re-running `npx expo prebuild --platform ios` + `pod install` + rebuilding in Xcode. Pure TypeScript changes only need Metro reload (dev build) or a new Release archive.
