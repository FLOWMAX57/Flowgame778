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
