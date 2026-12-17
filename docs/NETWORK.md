# Network design

## Why a native plugin
A WebView can't open a listening socket, can't use Wi-Fi Direct (`WifiP2pManager`) and can't broadcast on the LAN.
WebRTC alone doesn't help either: it needs a signalling channel, and it does **not** discover devices over Wi-Fi Direct.
So the app uses a small Capacitor plugin (`RealStrikeNet`) and keeps all game logic in JavaScript.

## Layers
| Layer | File | What it does |
|---|---|---|
| Transport | `RsServer.java`, `RsClient.java` | TCP, one text line per message, ping/pong every 2 s, drop after 6 s of silence, client auto-reconnect with backoff, `networkChanged()` skips the wait |
| Discovery | `Beacon.java` | UDP broadcast probe `RSQ`, host answers `RSA` (room id, name, port, players, state) |
| Wi-Fi Direct | `P2pController.java` | `createGroup` (named `DIRECT-RS-<room>`, random passphrase), DNS-SD advertisement, join by QR credentials (Android 10+) or by device with the system invitation |
| Bridge | `RealStrikeNetPlugin.java`, `www/js/net.js` | permissions, capability check, locks, events to JS |
| Game | `www/js/room.js` | host-authoritative room: roster, READY, start/end, HP, damage, respawn, rejoin by token |

Topology: the creator's phone is the host (server) and the only source of truth; clients send intentions, the host
validates (cooldown, alive, target, consent) and broadcasts snapshots/events.

## Connection modes
* **Local Wi-Fi**: both phones on one network (router or a phone's hotspot). Search = UDP broadcast; Room ID = same search filtered; QR/code carries IP+port.
* **Wi-Fi Direct**: host becomes Group Owner; joiners scan the QR (name+passphrase, no prompt on Android 10+) or pick the room from NEARBY (host accepts the Android invitation). Needs `NEARBY_WIFI_DEVICES` (Android 13+) or location permission (12-).
* `capabilities()` reports `wifiDirect`, `wifiDirectQrJoin`, Wi-Fi/location state; the UI disables Wi-Fi Direct on phones without it.

## Sync (all via the host)
players, READY, HP, damage, kills/score, match start (countdown) and end, disconnect (`down`/`back` events + `conn` flag).
A dropped player keeps the slot for 30 s: the client reconnects by itself (re-resolving the host address) and re-sends
`hello` with its player id + secret token, so HP/kills survive. Wrong token = refused.

## Camera / privacy
* No camera frames leave the phone. Hits are text messages.
* No automatic person recognition. A hit needs an **AR marker** (QR of `RSM1|roomKey|playerId`) of a room member **who opted in** (host enforces it), or the shooter's **manual lock** on a room member.
* A frame is analysed only when FIRE is pressed (centre crop 320 px), or while the join-QR scanner is open.

## Battery / memory
Heartbeat is one 2-byte line per 2 s; no polling timers when idle; Wi-Fi low-latency lock and multicast lock are held only while a room is open/joined; screen-on flag only during a match; one reusable canvas.

## Tested vs not tested
Tested here (`npm test`): framing/UTF-8, 500-message ordering, full room, silent-peer timeout, oversized lines, reconnect after host restart,
give-up/failed states, UDP discovery, all room rules, and an end-to-end run with three JVM processes over real TCP (join, ready, start,
damage, forced drop + auto-reconnect, killed process + token rejoin, match end).
**Not testable without phones:** the Android glue (`RealStrikeNetPlugin`, `P2pController`), real Wi-Fi Direct, camera/QR decoding.
They compile in CI (APK job) but must be checked on two real devices; first things to try are listed below.

## Known limits
* Routers with "AP/client isolation" (guest Wi-Fi) block broadcast and phone-to-phone traffic: use a hotspot or Wi-Fi Direct.
* Wi-Fi Direct behaviour varies by manufacturer; some phones can't be on router Wi-Fi and in a Direct group at once.
* QR markers are readable only at short range (a few metres for an A5 print); use Manual lock for longer distances.
* Joining by Room ID is Local Wi-Fi only (Wi-Fi Direct needs the QR or NEARBY because the group password travels there).
