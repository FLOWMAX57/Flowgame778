# REAL STRIKE – AR Multiplayer

Real phone-to-phone multiplayer over **Local Wi-Fi** (same router or hotspot) and **Wi-Fi Direct** (no router).
No Firebase, no external server. Each phone uses its own rear camera; only tiny text messages cross the network.

```
www/                 UI (menu, lobby, HUD) + room/match logic (room.js) + AR helpers
android-native/      Java: TCP transport, UDP room discovery (pure Java, tested) + Capacitor plugin + Wi-Fi Direct
test/                Node + Java tests (real sockets)
scripts/             vendor QR libs, prepare the generated Android project
docs/NETWORK.md      how the connection works, what was tested, known limits
```

## Run the tests
```
npm test            # room logic, join codes, Java sockets, end-to-end over real sockets
```

## Build the APK
GitHub Actions (`.github/workflows/android.yml`) runs the tests, generates the Android project, installs the
native plugin and builds `app-debug.apk` (download it from the workflow's Artifacts). Locally:
```
npm install && npm run vendor && npx cap add android && npm run android:setup && npx cap sync android
cd android && ./gradlew assembleDebug
```

## Play
1. Phone A: **PLAY → CREATE ROOM** (pick LOCAL Wi-Fi or Wi-Fi DIRECT).
2. Phone B: **JOIN ROOM** → pick the room under NEARBY, type the Room ID, scan the QR, or paste the code.
3. Everyone taps READY, the host taps START MATCH.
4. Aim at a friend's AR marker (QR they chose to show) or use Manual lock, then FIRE.

See `docs/NETWORK.md` for the details and honest limits.

## In-app updates (no APK reinstall)
The app checks `update.json` on GitHub when it starts (and via Settings → CHECK FOR UPDATE). To publish a web/UI update:
```
npm run update          # bumps www/version.json and rewrites update.json (SHA-256 of every web file)
git add -A && git commit -m "update" && git push
```
Phones download the changed files, verify the hashes, swap them in all-or-nothing and restart. If an update breaks startup
three times in a row, the app drops it and runs the bundled version again. Java changes (network plugin) still need a new APK:
raise `NATIVE_LEVEL` in `scripts/make-update.mjs` and `nativeLevel` in the plugin when the web code depends on them.

## Languages
Arabic (default, RTL) and English: Settings → Language. Strings live in `www/js/i18n.js`.
