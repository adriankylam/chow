# Chow for iPhone

A SwiftUI app around the same web app as the website (bundled in the app), with two native
screens where a phone needs to be quick.

- **Link**: on the web, Settings › Phones › Link a phone shows a QR code. The code holds the
  server and a device token made by Collar (`cl1_...`); the app keeps it in the Keychain and
  sends it as a bearer token to `/api/app/v1/*` (an Access Bypass path). Removing the phone in
  Settings › Phones, or pausing the person in Kennel's People tab, ends the token.
- **Today** (`TodayView.swift`): the next trip (from `GET /trips`) and the meal plan for the next 7 days from `GET /today`. Tabs: Today, Trips, Cards, Meals.
  Tapping a recipe opens it in the Recipes tab.
- Shopping lists live in Dogear's Shopping tab (Satchel's server keeps them), not in this app.
- **Trips** and **Cards** are the web app's trip planner and cards, in the same web view (each
  tab remembers where it was). Cards are stored only on the phone: one Keychain item per card,
  synchronizable (iCloud Keychain), in `CardStore.swift`; the page reads and writes them with
  `window.webkit.messageHandlers.cards.postMessage({ op })` (list, put, remove, wallet). "Scan
  the barcode" opens the iPhone's scanner (VisionKit, `Scanner.swift`) and "Add to Apple
  Wallet" sends that one card to the server to be signed (not saved) and shows Wallet's Add
  sheet. Signing out of Satchel leaves the cards on the phone.
- **Recipes** is the full web app in a web view (`WebHost.swift`), served from
  `chow-app://localhost`, with `/api/v1/*` passed to the server with the device token. The page
  never sees the token. Cooking mode, the meal planner, cookbooks and settings all live there.

Not yet: push notifications, widgets, iPad layout.

## Build

```sh
ios/scripts/bundle-web.sh       # copies public/ into ios/Web
cd ios && xcodegen generate     # makes Chow.xcodeproj
xcodebuild test -project Chow.xcodeproj -scheme Chow -destination 'platform=iOS Simulator,name=iPhone 16'
```

The workflow is `.github/workflows/ios.yml` (the repo is public, so the macOS minutes are free). It builds and
tests on every PR that touches `ios/` or `public/`, and after each merge to main signs and
uploads to TestFlight. That needs the same four repository secrets as Dogear and Pedigree
(`APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`) and an App Store Connect app
record with the bundle id `com.adrianlam.chow`.

**New-build alerts (Howl).** After each upload, the `howl` job in `ios.yml` asks App Store
Connect every 30 s until the build can be installed from TestFlight (usually 5-15 minutes),
then sends one Howl alert with what changed since the last build and a link that opens
TestFlight. A failed build, upload or Apple processing sends a high-priority alert instead.
It needs one more repository secret, `HOWL_TOKEN` = a Howl app token (howl.adrianlam.com ›
Apps › New app, e.g. "TestFlight"); without it the job only logs. Script:
`.github/testflight-howl.mjs` (the same file in Dogear, Satchel and Pedigree).

Test fixtures (`ChowTests/Fixtures`) are real answers from the local server
(`npm run serve`, seeded). When an answer changes on the server, copy a new one in.
