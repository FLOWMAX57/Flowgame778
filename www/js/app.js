import { HostSession, ClientSession, DEFAULTS } from './room.js';
import { isNative, nativeSignals, getPlugin, hostNetFor, clientNetFor, buildJoinCode, parseJoinCode, randomRoomId, removeAllListeners } from './net.js';
import { Camera, markerPayload, parseMarker, qrSvg, PLAYER_COLORS, colorIndexOfPid, frameOf, patchOf } from './ar.js';
import { findBlobs, Enroller, learntSig, paletteSig, frameToScreen, crosshairOn } from './track.js';
import { T, startI18n, setLang, lang, HOW } from './i18n.js';
import { checkUpdate, applyUpdate, currentVersion, registerSw, swSend } from './updater.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const params = new URLSearchParams(location.search);
const DEMO = params.get('demo'); // UI preview for desktop screenshots only, no networking

// ------------------------------------------------------------------------------ state
const defaults = { lang: 'ar', name: 'Player_' + Math.floor(100 + Math.random() * 900), aim: 'marker', sound: true, vibrate: true };
const settings = (() => { try { return { ...defaults, ...JSON.parse(localStorage.getItem('rs.settings') || '{}') }; } catch { return { ...defaults }; } })();
const saveSettings = () => { try { localStorage.setItem('rs.settings', JSON.stringify(settings)); } catch { /* ignore */ } };

function diag() { const g = nativeSignals(); return ' [cap:' + (g.cap ? 1 : 0) + ' plat:' + g.platform + ' br:' + (g.bridge ? 1 : 0) + ']'; }

const S = {
  sigs: {}, rel: {}, tracks: [], lo: [], abCd: {},
  plug: null, caps: null, mode: 'lan',
  role: null, host: null, client: null, session: null,
  snap: null, snapAt: 0, joinCode: '', hostInfo: null,
  cam: null, camOn: false,
  ammo: 12, reloading: false, lock: null, ready: false, matchActive: false,
  lastHpShown: 100, scanTimer: null, qrTimer: null, roomPushT: 0,
};
const MAG = 12;

// ------------------------------------------------------------------------------ helpers
function show(name) {
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 's-' + name));
}
let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const myPid = () => (S.role === 'host' ? S.host?.hostPid : S.client?.pid);
const meInfo = () => S.snap?.players.find((p) => p.pid === myPid()) || null;
const isHost = () => S.role === 'host';

let actx;
function beep(kind) {
  if (!settings.sound) return;
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    const [f0, f1, d] = kind === 'shot' ? [320, 80, 0.12] : kind === 'hit' ? [140, 50, 0.25] : kind === 'tick' ? [660, 660, 0.08] : [880, 1320, 0.2];
    o.type = kind === 'shot' ? 'sawtooth' : 'square';
    o.frequency.setValueAtTime(f0, actx.currentTime);
    o.frequency.exponentialRampToValueAtTime(f1, actx.currentTime + d);
    g.gain.setValueAtTime(0.12, actx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + d);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + d);
  } catch { /* audio is optional */ }
}
const buzz = (ms) => { if (settings.vibrate && navigator.vibrate) navigator.vibrate(ms); };

// ------------------------------------------------------------------------------ boot
async function boot() {
  startI18n();
  $('#howList').innerHTML = HOW[lang === 'ar' ? 'ar' : 'en'].map((x) => `<li>${x}</li>`).join('');
  $$('#setLang button').forEach((b) => { b.classList.toggle('on', b.dataset.lang === lang); b.addEventListener('click', () => { if (b.dataset.lang !== lang) setLang(b.dataset.lang); }); });
  $('#btnUpdate').addEventListener('click', () => doCheckUpdate(true));
  $('#apkGo').addEventListener('click', () => apkAction());
  $('#apkLater').addEventListener('click', apkSkip);
  $('#apkBrowser').addEventListener('click', () => { if (pendingApk && S.plug) S.plug.openUrl({ url: pendingApk.url }).catch(() => {}); });
  $('#apkClose').addEventListener('click', apkSkip);
  $('#updNow').addEventListener('click', () => installUpdate());
  $('#updLater').addEventListener('click', () => { $('#updBanner').hidden = true; });
  currentVersion().then((v) => { $('#verText').textContent = 'Version ' + v; });
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));
  $('#btnPlay').addEventListener('click', () => { show('lobby'); refreshCaps(); });
  $('#btnBack').addEventListener('click', () => { if (S.role) leaveRoom(); show('menu'); });

  // settings
  $('#setName').value = settings.name;
  $('#setName').addEventListener('input', (e) => { settings.name = e.target.value.trim().slice(0, 16) || defaults.name; saveSettings(); });
  $('#setSound').checked = settings.sound; $('#setVibrate').checked = settings.vibrate;
  $('#setSound').addEventListener('change', (e) => { settings.sound = e.target.checked; saveSettings(); });
  $('#setVibrate').addEventListener('change', (e) => { settings.vibrate = e.target.checked; saveSettings(); });
  const syncAim = () => $$('#setAim button').forEach((b) => b.classList.toggle('on', b.dataset.aim === settings.aim));
  $$('#setAim button').forEach((b) => b.addEventListener('click', () => { settings.aim = b.dataset.aim; saveSettings(); syncAim(); }));
  syncAim();

  // lobby actions
  $$('#modeSeg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('#btnCreate').addEventListener('click', createRoom);
  $('#btnJoin').addEventListener('click', openJoin);
  $('#btnReady').addEventListener('click', toggleReady);
  $('#btnStart').addEventListener('click', startMatch);
  $('#btnCopy').addEventListener('click', copyCode);
  $('#btnMarker').addEventListener('click', openMarker);
  $('#btnMarkerHud').addEventListener('click', openMarker);
  $('#btnCal').addEventListener('click', openCal);
  $('#loadout').addEventListener('click', (ev) => {
    const id = ev.target.dataset?.ab; if (!id) return;
    const cur = S.lo.includes(id) ? S.lo.filter((x) => x !== id) : [...S.lo, id].slice(-2);
    S.lo = cur; S.session?.setLoadout?.(cur); renderLoadout();
  });
  $('#btnCalHud').addEventListener('click', openCal);
  $('#calClose').addEventListener('click', () => { endCalScan(); $('#sheetCal').hidden = true; });
  $('#calCancel').addEventListener('click', endCalScan);
  $('#btnShowColor').addEventListener('click', () => { const col = PLAYER_COLORS[colorIndexOfPid(myPid())]; $('#colorFull').style.background = col.css; $('#colorFull').hidden = false; $('#sheetMarker').hidden = true; });
  $('#colorFull').addEventListener('click', () => { $('#colorFull').hidden = true; });

  // join sheet
  $('#joinClose').addEventListener('click', closeJoin);
  $$('#joinTabs button').forEach((b) => b.addEventListener('click', () => joinTab(b.dataset.tab)));
  $('#btnRescan').addEventListener('click', scanRooms);
  $('#btnJoinId').addEventListener('click', joinById);
  $('#btnJoinCode').addEventListener('click', () => joinByCode($('#joinCode').value));

  // marker sheet
  $('#markerClose').addEventListener('click', () => { $('#sheetMarker').hidden = true; });
  $('#consentMarker').addEventListener('change', onConsentToggle);

  // HUD
  $('#btnFire').addEventListener('click', onFire);
  $('#btnReload').addEventListener('click', reload);
  $('#btnPause').addEventListener('click', () => { $('#ovPause').hidden = false; });
  $('#btnResume').addEventListener('click', () => { $('#ovPause').hidden = true; });
  $('#btnLeave').addEventListener('click', () => { $('#ovPause').hidden = true; leaveRoom(); show('lobby'); });
  $('#btnExit').addEventListener('click', () => { leaveRoom(); show('lobby'); });
  $('#btnRematch').addEventListener('click', () => { if (isHost()) S.host.rematch(); else toast('Waiting for the host to start a rematch'); });

  setInterval(tickHud, 250);

  if (DEMO) return demo(DEMO);

  S.plug = getPlugin();
  if (!S.plug) $('#nativeWarn').hidden = false;
  S.cam = new Camera($('#cam'));
  await refreshCaps();
  await registerSw();
  swSend({ t: 'ok' }); // startup succeeded: an update that was just applied is good
  setTimeout(() => doCheckUpdate(false), 2500);
}

// ------------------------------------------------------------------------------ in-app update
let pendingUpdate = null;
async function doCheckUpdate(manual) {
  if (S.plug) { // installed app: a new full APK takes priority over web-only updates
    try { if (await checkApk(manual)) return; } catch { /* fall through to the web update check */ }
  }
  try {
    const u = await checkUpdate();
    if (!u) { if (manual) toast('You have the latest version'); return; }
    const level = S.caps?.nativeLevel || 1;
    if (u.native > level) { if (manual) toast('This update needs a new APK (native change)', 5000); return; }
    pendingUpdate = u;
    $('#updText').textContent = `Update available (v${u.v})`;
    $('#updBanner').hidden = false;
    if (manual) { show('menu'); }
  } catch { if (manual) toast('Could not check for updates (offline?)'); }
}
// ---- full APK update (download inside the app, then hand it to the system installer)
const APK_MANIFEST = 'https://raw.githubusercontent.com/FLOWMAX57/Flowgame778/main/apk.json';
let pendingApk = null, apkStage = 'idle', dlHandle = null, instHandle = null;
function installFailText(msg) {
  if (/INCOMPATIBLE|signature/i.test(msg)) return 'The installed copy was signed with a different key. Uninstall REAL STRIKE once, then install the new APK.';
  if (/STORAGE/i.test(msg)) return 'Not enough storage on the phone.';
  return 'Android refused the install: ' + msg;
}
async function listenInstall() {
  if (instHandle || !S.plug) return;
  instHandle = await S.plug.addListener('installState', (e) => {
    const go = $('#apkGo');
    if (e.state === 'failed') {
      $('#apkStatus').textContent = installFailText(e.message || ('code ' + e.code));
      go.disabled = false; go.textContent = 'RETRY'; apkStage = 'downloaded';
      $('#apkBrowser').hidden = false;
    } else if (e.state === 'pending') {
      $('#apkStatus').textContent = 'The installer is open. Confirm to finish the update.';
    }
  });
}
function apkSkipped(code) { try { return localStorage.getItem('rs.apkSkip') === String(code) && Date.now() - Number(localStorage.getItem('rs.apkSkipAt') || 0) < 24 * 3600e3; } catch { return false; } }
function apkSkip() { try { if (pendingApk) { localStorage.setItem('rs.apkSkip', String(pendingApk.versionCode)); localStorage.setItem('rs.apkSkipAt', String(Date.now())); } } catch { /* ignore */ } $('#sheetApk').hidden = true; }
const fmtMB = (n) => (n / 1048576).toFixed(1) + ' MB';

async function checkApk(manual) {
  const r = await fetch(APK_MANIFEST + '?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('http ' + r.status);
  const m = await r.json();
  const info = await S.plug.appInfo();
  if (!(m.versionCode > info.versionCode)) { S.plug.clearUpdate().catch(() => {}); if (manual) toast('You have the latest version'); return false; }
  if (!manual && apkSkipped(m.versionCode)) return false;
  if (S.role) { if (manual) toast('Leave the room first'); return true; }
  pendingApk = m; apkStage = 'idle';
  $('#apkVer').textContent = 'v' + m.versionName;
  $('#apkSize').textContent = m.size ? fmtMB(m.size) : '';
  const notes = (m.notes && (m.notes[lang === 'ar' ? 'ar' : 'en'] || m.notes.en)) || [];
  $('#apkNotes').innerHTML = '';
  notes.forEach((x) => { const li = document.createElement('li'); li.textContent = x; li.dataset.noI18n = '1'; $('#apkNotes').appendChild(li); });
  $('#apkProg').hidden = true; $('#apkStatus').textContent = ''; $('#apkBrowser').hidden = true;
  $('#apkGo').disabled = false; $('#apkGo').textContent = 'DOWNLOAD & INSTALL';
  $('#sheetApk').hidden = false;
  return true;
}

async function apkAction() {
  if (!pendingApk || !S.plug) return;
  const go = $('#apkGo');
  if (apkStage === 'downloaded' || apkStage === 'perm') return apkInstall();
  go.disabled = true; $('#apkProg').hidden = false; $('#apkStatus').textContent = 'Downloading…';
  try {
    if (dlHandle) { try { await dlHandle.remove(); } catch { /* ignore */ } }
    dlHandle = await S.plug.addListener('dlProgress', (e) => {
      const pct = e.total > 0 ? Math.min(100, Math.floor((e.done / e.total) * 100)) : 0;
      $('#apkBar').style.width = pct + '%'; $('#apkPct').textContent = pct + '%';
      $('#apkStatus').textContent = e.waiting ? 'Connection lost. Waiting for the network, it will continue from where it stopped…' : 'Downloading…';
    });
    await S.plug.downloadApk({ url: pendingApk.url, sha256: pendingApk.sha256 || '' });
    $('#apkBar').style.width = '100%'; $('#apkPct').textContent = '100%';
    apkStage = 'downloaded';
    await apkInstall();
  } catch (e) {
    const m = String((e && e.message) || e);
    $('#apkStatus').textContent = /sha-mismatch/.test(m) ? 'The file did not match, try again.' : 'Connection lost. Press RETRY to continue from where it stopped.';
    go.disabled = false; go.textContent = 'RETRY'; apkStage = 'idle';
  } finally { if (dlHandle) { try { await dlHandle.remove(); } catch { /* ignore */ } dlHandle = null; } }
}

async function apkInstall() {
  const go = $('#apkGo');
  try {
    await listenInstall();
    const r = await S.plug.installApk();
    if (r && r.needsPermission) {
      apkStage = 'perm'; go.disabled = false; go.textContent = 'CONTINUE';
      $('#apkStatus').textContent = 'Allow "install unknown apps" for REAL STRIKE, come back and press CONTINUE.';
    } else {
      apkStage = 'downloaded'; go.disabled = false; go.textContent = 'INSTALL';
      $('#apkStatus').textContent = 'The installer is open. Confirm to finish the update.';
    }
  } catch (e) {
    const m = String((e && e.message) || e);
    if (/no-file/.test(m)) { apkStage = 'idle'; go.disabled = false; go.textContent = 'RETRY'; $('#apkStatus').textContent = 'The downloaded file is gone. Press RETRY to download it again.'; return; }
    $('#apkStatus').textContent = 'Could not open the installer: ' + m;
    go.disabled = false; go.textContent = 'RETRY'; apkStage = 'downloaded';
    $('#apkBrowser').hidden = false;
  }
}

async function installUpdate() {
  if (!pendingUpdate) return;
  if (S.role) return toast('Leave the room first');
  $('#updNow').disabled = true;
  try {
    await applyUpdate(pendingUpdate);
    toast('Update installed. Restarting…');
    setTimeout(() => location.reload(), 900);
  } catch { toast('Update failed. Nothing was changed.', 4000); $('#updNow').disabled = false; }
}

async function refreshCaps() {
  if (!S.plug) { S.caps = { wifiDirect: false, wifiEnabled: false, ip: '' }; renderMode(); return; }
  try { S.caps = await S.plug.capabilities(); } catch { S.caps = { wifiDirect: false }; }
  renderMode();
}

function setMode(m) {
  if (S.role) return toast('Leave the room first to change the connection type');
  if (m === 'p2p' && !S.caps?.wifiDirect) return toast('This phone does not support Wi-Fi Direct');
  S.mode = m; renderMode();
}

function renderMode() {
  $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
  $('#modeP2p').disabled = !!S.plug && !S.caps?.wifiDirect;
  const c = S.caps || {};
  let n;
  if (!S.plug) n = 'Preview only. Install the Android app to connect.';
  else if (S.mode === 'lan') n = c.wifiEnabled === false ? 'Wi-Fi is off. Turn it on (or start a hotspot).' : `Same router or hotspot. This phone: ${c.ip || 'no IP yet'}`;
  else n = !c.wifiDirect ? 'Wi-Fi Direct not available on this phone.' : (c.sdk >= 29 ? 'Phone-to-phone, no router. QR joins instantly.' : 'Phone-to-phone, no router. The host must accept the invitation.') + (c.locationEnabled === false && c.sdk < 33 ? ' Turn Location on.' : '');
  $('#modeNote').textContent = n;
}

// ------------------------------------------------------------------------------ rooms
async function ensureP2pPermission() {
  if (S.mode !== 'p2p' || S.caps?.p2pPermission) return true;
  try {
    const r = await S.plug.requestP2pPermission();
    if (r.granted) { S.caps.p2pPermission = true; return true; }
  } catch { /* fallthrough */ }
  toast('Wi-Fi Direct needs the "Nearby devices" permission');
  return false;
}

function newHostNet() { return hostNetFor(S.plug); }

async function createRoom() {
  if (!S.plug) return toast('Open the Android app to create a room' + diag());
  if (S.role) leaveRoom();
  if (S.mode === 'lan' && S.caps?.wifiEnabled === false) return toast('Turn Wi-Fi on first');
  if (!(await ensureP2pPermission())) return;
  const roomId = randomRoomId();
  $('#btnCreate').disabled = true;
  try {
    const res = await S.plug.startHost({ roomId, name: settings.name, maxPlayers: DEFAULTS.maxPlayers, mode: S.mode });
    if (S.mode === 'lan' && !res.ip) { await S.plug.stopHost(); throw new Error('no-ip'); }
    await removeAllListeners(S.plug);
    const host = new HostSession(newHostNet(), { roomId, hostName: settings.name });
    S.role = 'host'; S.host = host; S.session = host; S.hostInfo = res;
    S.joinCode = buildJoinCode({ mode: res.mode, roomId, ip: res.ip, port: res.port, ssid: res.ssid, pass: res.pass });
    host.on('snap', onSnap);
    host.on('event', onEvent);
    onSnap(host.snapshot());
    showRoom(roomId);
    toast(S.mode === 'lan' ? 'Room open. Friends on the same Wi-Fi can join.' : 'Wi-Fi Direct group ready. Friends scan the QR.');
  } catch (e) {
    const m = String(e?.message || e);
    toast(m === 'permission' ? 'Permission needed' : m === 'no-ip' ? 'No Wi-Fi address. Connect to Wi-Fi or start a hotspot.' : 'Could not create the room: ' + m);
  } finally { $('#btnCreate').disabled = false; }
}

function showRoom(roomId) {
  $('#roomEmpty').hidden = true; $('#roomFull').hidden = false;
  $('#roomId').textContent = roomId;
  const svg = S.joinCode ? qrSvg(S.joinCode) : '';
  const box = $('#qrBox');
  box.classList.toggle('none', !svg);
  box.innerHTML = svg || (S.role === 'host' ? 'QR unavailable<br>use Room ID' : 'Joined');
  $('#qrCaption').textContent = S.role === 'host' ? 'Scan to join' : 'Connected';
  $('#btnCopy').style.visibility = S.role === 'host' ? 'visible' : 'hidden';
  $('#btnMarker').hidden = false; $('#btnCal').hidden = false;
  if (S.role !== 'host') box.innerHTML = '<div style="font-size:42px;color:#2a9d4a">✔</div>';
  renderLobby();
}

function copyCode() {
  if (!S.joinCode) return;
  (navigator.clipboard?.writeText(S.joinCode) || Promise.reject()).then(() => toast('Join code copied'), () => toast(S.joinCode, 6000));
}

function leaveRoom() {
  S.sigs = {}; S.rel = {}; S.lo = []; renderLoadout();
  try { S.client?.leave(); } catch { /* ignore */ }
  try { S.host?.close(); } catch { /* ignore */ }
  if (S.plug) {
    if (S.role === 'host') S.plug.stopHost().catch(() => {});
    S.plug.disconnect().catch(() => {});
    S.plug.keepAwake({ on: false }).catch(() => {});
    removeAllListeners(S.plug);
  }
  stopCamera();
  Object.assign(S, { role: null, host: null, client: null, session: null, snap: null, joinCode: '', ready: false, matchActive: false, lock: null });
  $('#roomEmpty').hidden = false; $('#roomFull').hidden = true;
  ['ovCount', 'ovHit', 'ovDead', 'ovEnd', 'ovPause'].forEach((i) => { $('#' + i).hidden = true; });
  $('#netBanner').hidden = true;
  renderLobby();
}

// ------------------------------------------------------------------------------ joining
function openJoin() {
  if (!S.plug) return toast('Open the Android app to join a room' + diag());
  if (S.role) return toast('You are already in a room');
  $('#sheetJoin').hidden = false;
  joinTab('near');
}
function closeJoin() {
  $('#sheetJoin').hidden = true;
  stopQrScan();
}
function joinTab(t) {
  $$('#joinTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  $$('.tab').forEach((x) => x.classList.toggle('on', x.id === 'tab-' + t));
  stopQrScan();
  if (t === 'near') scanRooms();
  if (t === 'qr') startQrScan();
  if (t === 'id') $('#idNote').textContent = S.mode === 'p2p' ? 'Wi-Fi Direct: use NEARBY or SCAN QR (they carry the group password).' : '';
}

let scanSeq = 0;
async function scanRooms() {
  if (!(await ensureP2pPermission())) return;
  const seq = ++scanSeq;
  const list = $('#roomList');
  list.innerHTML = '';
  $('#scanState').textContent = 'Searching…';
  const add = (r) => {
    if (seq !== scanSeq || $$('#roomList li').some((li) => li.dataset.k === r.roomId + (r.ip || r.deviceAddress))) return;
    const li = document.createElement('li');
    li.dataset.k = r.roomId + (r.ip || r.deviceAddress);
    li.innerHTML = `<div class="rn">Room ${esc(r.roomId)} · ${esc(r.name || '?')}<small>${r.mode === 'lan' ? `${r.players}/${r.max} players · ${esc(r.state)}` : 'Wi-Fi Direct'}</small></div>`;
    const b = document.createElement('button');
    b.className = 'btn red sm'; b.textContent = 'JOIN';
    b.disabled = r.state === 'playing';
    b.addEventListener('click', () => joinWith({ ...r, mode: S.mode }));
    li.appendChild(b); list.appendChild(li);
  };
  const handle = await S.plug.addListener('room', add);
  try {
    const res = await S.plug.scan({ mode: S.mode, roomId: '*', timeoutMs: 3500 });
    (res.rooms || []).forEach(add);
    if (seq === scanSeq) $('#scanState').textContent = list.children.length ? 'Rooms found' : 'No rooms found. Ask the host to check the connection type.';
  } catch (e) {
    if (seq === scanSeq) $('#scanState').textContent = 'Search failed: ' + (e?.message || e);
  } finally { handle.remove(); }
}

async function joinById() {
  const id = $('#joinId').value.trim();
  if (!/^\d{4}$/.test(id)) return toast('Room ID is 4 digits');
  if (S.mode === 'p2p') return toast('Wi-Fi Direct: use NEARBY or SCAN QR');
  $('#idNote').textContent = 'Looking for room ' + id + '…';
  try {
    const res = await S.plug.scan({ mode: 'lan', roomId: id, timeoutMs: 3000 });
    const r = (res.rooms || [])[0];
    if (!r) { $('#idNote').textContent = 'Room not found. Same Wi-Fi? Some routers block discovery: use SCAN QR.'; return; }
    joinWith({ ...r, mode: 'lan' });
  } catch (e) { $('#idNote').textContent = 'Search failed: ' + (e?.message || e); }
}

function joinByCode(text) {
  const t = parseJoinCode(text);
  if (!t) return toast('That join code is not valid');
  if (t.mode !== S.mode) { S.mode = t.mode; renderMode(); }
  joinWith(t);
}

async function startQrScan() {
  const hint = $('#qrState');
  if (!globalThis.jsQR) { hint.textContent = 'QR scanner not bundled in this build. Use NEARBY or CODE.'; return; }
  try { await startCamera(); } catch { hint.textContent = 'Camera permission is needed to scan.'; return; }
  hint.textContent = "Point at the host's QR code";
  const sv = $('#scanCam');
  if (sv && S.cam.stream) { sv.srcObject = S.cam.stream; sv.muted = true; sv.play().catch(() => {}); }
  S.qrTimer = setInterval(() => {
    const txt = S.cam.decodeFrame(640);
    const t = txt && parseJoinCode(txt);
    if (t) { stopQrScan(); beep('ok'); joinByCode(txt); }
  }, 160);
}
function stopQrScan() {
  clearInterval(S.qrTimer); S.qrTimer = null;
  const sv = $('#scanCam'); if (sv) sv.srcObject = null;
  if (!S.matchActive && !S.role) stopCamera();
}

async function joinWith(t) {
  if (!(await ensureP2pPermission())) return;
  closeJoin();
  await removeAllListeners(S.plug);
  const net = clientNetFor(S.plug);
  const client = new ClientSession(net, { name: settings.name, roomId: t.roomId });
  S.role = 'client'; S.client = client; S.session = client; S.hostInfo = t; S.joinCode = '';
  client.on('snap', onSnap);
  client.on('event', onEvent);
  client.on('joined', () => { showRoom(client.roomId); toast('Joined room ' + client.roomId); });
  client.on('denied', (why) => {
    const m = { full: 'Room is full', started: 'Match already started', room: 'Wrong room', version: 'Update the app (different version)', token: 'Could not rejoin' }[why] || 'Join refused';
    toast(m); leaveRoom();
  });
  client.on('closed', () => { toast('The host closed the room'); leaveRoom(); show('lobby'); });
  client.on('link', onLink);
  $('#roomEmpty').hidden = true; $('#roomFull').hidden = false; $('#roomId').textContent = t.roomId;
  $('#qrBox').innerHTML = '<div class="dim" style="color:#333">Connecting…</div>';
  try {
    await S.plug.connect({ mode: t.mode, ip: t.ip || '', port: t.port, roomId: t.roomId, ssid: t.ssid || '', pass: t.pass || '', deviceAddress: t.deviceAddress || '' });
  } catch (e) { toast('Could not connect: ' + (e?.message || e)); leaveRoom(); }
}

function onLink(state, detail) {
  const b = $('#netBanner');
  if (state === 'connected') { b.hidden = true; if (S.matchActive) toast('Reconnected'); }
  else if (state === 'reconnecting') { b.hidden = false; b.className = 'banner'; b.textContent = 'Connection lost. Reconnecting…'; }
  else if (state === 'failed') { toast(detail === 'full' ? 'Room is full' : 'Could not reach the room. Same network? Is the host still open?', 4000); leaveRoom(); }
  else if (state === 'lost') { toast('Disconnected from the host', 4000); leaveRoom(); show('lobby'); }
  wifi(state === 'connected' ? 'ok' : state === 'reconnecting' || state === 'connecting' ? 'mid' : 'bad');
}
const wifi = (k) => { $('#wifiDot').className = 'wifi ' + k; };

// ------------------------------------------------------------------------------ marker / consent
function openMarker() {
  const s = S.session;
  const pid = myPid();
  if (!s || !pid) return;
  const mk = isHost() ? s.mk : s.mk;
  $('#markerQr').innerHTML = qrSvg(markerPayload(mk, pid), 1) || '<div class="dim" style="color:#333">QR library missing</div>';
  const col = PLAYER_COLORS[colorIndexOfPid(pid)];
  $('#myColor').style.background = col.css; $('#myColorName').textContent = col.name;
  $('#consentMarker').checked = !!meInfo()?.marker;
  $('#sheetMarker').hidden = false;
}
function onConsentToggle(e) {
  const on = e.target.checked;
  if (on && !confirm(T('Allow players in THIS room to identify you with your AR marker?\n\nIt only works while you show the marker, and you can switch it off at any time.'))) { e.target.checked = false; return; }
  isHost() ? S.host.setMarker(on) : S.client.setMarker(on);
}

// ------------------------------------------------------------------------------ session events
function onSnap(snap) {
  S.snap = snap; S.snapAt = Date.now();
  renderLobby();
  if (S.matchActive || snap.phase === 'playing') renderHud();
  if (snap.phase === 'lobby' && S.matchActive) endMatchUi();
  if (isHost()) {
    const now = Date.now();
    if (now - S.roomPushT > 400) {
      S.roomPushT = now;
      S.plug?.setRoomInfo({ players: S.host.connectedCount(), state: snap.phase === 'lobby' ? 'lobby' : 'playing' }).catch(() => {});
    }
  }
}

const AB_LABEL = { overclock: '⚡ OVERCLOCK', flash: '✦ FLASH', shield: '🛡 SHIELD' };
function renderLoadout() { document.querySelectorAll('#loadout button').forEach((b) => b.classList.toggle('on', S.lo.includes(b.dataset.ab))); }
function renderAbBar() {
  const bar = $('#abBar'); bar.textContent = '';
  const mine = meInfo()?.lo || S.lo;
  for (const id of mine) {
    const b = document.createElement('button'); b.textContent = AB_LABEL[id]; b.dataset.ab = id;
    b.disabled = (S.abCd[id] || 0) > Date.now();
    b.addEventListener('click', () => { if (S.session?.useAbility(id)) { S.abCd[id] = Date.now() + 20000; renderAbBar(); setTimeout(renderAbBar, 20100); } });
    bar.appendChild(b);
  }
}
function onEvent(e) {
  const me = myPid();
  switch (e.k) {
    case 'countdown': enterMatchUi(e.in); break;
    case 'go': $('#ovCount').hidden = true; beep('ok'); break;
    case 'ability':
      if (e.id === 'flash' && e.pid !== me) { flash('#ovFlash', e.ms); buzz(200); toast(nameOf(e.pid) + ' used FLASH!'); }
      else if (e.pid === me) toast(AB_LABEL[e.id] + ' ON');
      else toast(nameOf(e.pid) + ' used ' + e.id.toUpperCase());
      break;
    case 'hit':
      if (e.vic === me) {
        $('#hitDmg').textContent = e.dmg; flash('#ovHit', 900); beep('hit'); buzz(120);
      }
      if (e.by === me) popDamage(e.dmg);
      break;
    case 'kill':
      if (e.by === me) toast('ELIMINATED ' + nameOf(e.vic));
      if (e.vic === me) { $('#ovDead').hidden = false; S.lock = null; buzz([80, 60, 200]); }
      break;
    case 'respawn': if (e.pid === me) { $('#ovDead').hidden = true; S.ammo = MAG; renderAmmo(); } break;
    case 'blocked':
      if (e.by === me && e.reason === 'consent') toast(nameOf(e.vic) + ' has not enabled markers');
      if (e.by === me && e.reason === 'flash') toast('BLINDED!');
      break;
    case 'down': if (e.pid !== me) toast(nameOf(e.pid) + ' lost connection'); break;
    case 'back': if (e.pid !== me) toast(nameOf(e.pid) + ' is back'); break;
    case 'left': toast(nameOf(e.pid) + ' left'); break;
    case 'end': showResults(); break;
    default: break;
  }
}
const nameOf = (pid) => S.snap?.players.find((p) => p.pid === pid)?.name || 'player';
function flash(sel, ms) { const el = $(sel); el.hidden = false; clearTimeout(el._t); el._t = setTimeout(() => { el.hidden = true; }, ms); }
function popDamage(d) {
  const el = $('#dmgPop'); el.textContent = 'Damage: ' + d; el.classList.add('show');
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 700);
}

// ------------------------------------------------------------------------------ lobby rendering
function renderLobby() {
  const snap = S.snap;
  const list = $('#pList');
  const max = snap?.max || DEFAULTS.maxPlayers;
  $('#pCount').textContent = snap ? snap.players.filter((p) => p.conn).length : 0;
  $('#pMax').textContent = max;
  list.innerHTML = '';
  if (snap) {
    for (const p of snap.players) {
      const li = document.createElement('li');
      const st = !p.conn ? ['off', 'Offline'] : p.ready ? ['ready', 'Ready'] : ['wait', 'Not ready'];
      li.innerHTML = `<div class="av">${esc((p.name || '?')[0].toUpperCase())}</div><div class="pn">${p.host ? '<span class="crown">♛</span>' : ''}<bdi>${esc(p.name)}</bdi>${p.pid === myPid() ? ' <small class="dim">(you)</small>' : ''}</div><div class="st ${st[0]}">● <span>${st[1]}</span></div>`;
      list.appendChild(li);
    }
    for (let i = snap.players.length; i < max; i++) {
      const li = document.createElement('li'); li.className = 'slot';
      li.innerHTML = '<div class="av">＋</div><div class="pn">Invite Friend</div>';
      li.addEventListener('click', () => toast(isHost() ? 'Friends: JOIN ROOM → scan the QR or type the Room ID' : 'Only the host invites players'));
      list.appendChild(li);
    }
  }
  const lobbyPhase = !snap || snap.phase === 'lobby';
  const me = meInfo();
  $('#btnReady').disabled = !S.role || !lobbyPhase;
  $('#btnReady').innerHTML = me?.ready && !isHost() ? '✖ NOT READY' : '✔ READY';
  $('#btnStart').disabled = !(isHost() && S.host.canStart());
  $('#btnStart').style.visibility = !S.role || isHost() ? 'visible' : 'hidden';
  $('#btnCreate').disabled = !!S.role;
  $('#btnJoin').disabled = !!S.role;
  if (S.role && S.client?.link === 'connected') wifi('ok'); else if (isHost()) wifi('ok'); else if (!S.role) wifi('');
}

function toggleReady() {
  if (!S.role) return;
  startCamera().catch(() => {}); // asks for the camera permission now, on a tap, instead of at match start
  if (isHost()) { S.host.setReady(true); toast('Host is always ready. Press START MATCH when everyone is ready.'); return; }
  S.ready = !meInfo()?.ready;
  S.client.setReady(S.ready);
}

function startMatch() { if (isHost()) { startCamera().catch(() => {}); S.host.startMatch(); } }

// ------------------------------------------------------------------------------ camera
async function startCamera() {
  if (S.camOn) return;
  await S.cam.start();
  S.camOn = true; $('#cam').classList.add('on');
}
function stopCamera() {
  clearInterval(S.qrTimer); S.qrTimer = null;
  if (S.cam) S.cam.stop();
  S.camOn = false; $('#cam').classList.remove('on');
}

// ------------------------------------------------------------------------------ match UI
function enterMatchUi(ms) {
  S.awarded = false;
  S.abCd = {}; renderAbBar();
  S.matchActive = true; S.ammo = MAG; S.reloading = false; S.lock = null; renderAmmo();
  closeJoin(); $('#sheetMarker').hidden = true;
  $('#ovEnd').hidden = true; $('#ovDead').hidden = true;
  show('game');
  S.plug?.keepAwake({ on: true }).catch(() => {});
  startCamera().catch(() => toast('Camera unavailable. Use Manual lock.', 4000));
  startAutoLock();
  $('#ovCount').hidden = false;
  let n = Math.ceil(ms / 1000);
  const step = () => { $('#countNum').textContent = n; beep('tick'); if (--n >= 0 && !$('#ovCount').hidden) setTimeout(step, 1000); };
  step();
  renderHud();
}

// ---- Tracking (marker mode) ----
// Several times a second the whole camera view is searched for the colours of the players of THIS room who agreed to be
// found: either the colour taught in "calibrate" (their clothes) or their preset player colour. A box with the name follows
// each one on screen; when the crosshair is on an enemy's box it locks. Only colour numbers are used: no pictures are kept,
// and nothing is recognised by face or body.
const hsvCss = (h, s, v) => `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(v * 55)}%)`;
const relOf = (pid) => S.rel[pid] || 'enemy';

function sigsFor(snap, me) {
  const out = [];
  for (const p of snap.players) {
    if (p.pid === me.pid || !p.conn || !p.marker) continue; // only players who agreed
    const l = S.sigs[p.pid];
    out.push({ pid: p.pid, ...(l ? learntSig(l.h, l.s, l.v) : paletteSig(colorIndexOfPid(p.pid))) });
  }
  return out;
}

function computeTracks(snap, me) {
  const frame = S.camOn ? frameOf(S.cam) : null;
  if (!frame) return [];
  const sigs = sigsFor(snap, me);
  if (!sigs.length) return [];
  const v = S.cam.video;
  return findBlobs(frame.data, frame.width, frame.height, sigs).map((b) => ({ pid: b.pid, ...frameToScreen(b, v.videoWidth, v.videoHeight, innerWidth, innerHeight) }));
}

function lockFrom(tracks) {
  const on = tracks.filter((t) => crosshairOn(t, innerWidth, innerHeight));
  const enemy = on.find((t) => relOf(t.pid) === 'enemy');
  return { lock: enemy ? enemy.pid : null, friend: !enemy && on.length ? on[0].pid : null };
}

function drawTracks() {
  const box = $('#tracks');
  if (!box) return;
  box.innerHTML = '';
  for (const t of S.tracks || []) {
    const d = document.createElement('div');
    d.className = 'trk ' + (relOf(t.pid) === 'friend' ? 'friend' : 'enemy') + (S.autoLock && S.autoLock.pid === t.pid ? ' lock' : '');
    d.style.cssText = `left:${t.x}px;top:${t.y}px;width:${t.w}px;height:${t.h}px`;
    const b = document.createElement('b');
    b.textContent = nameOf(t.pid) + (relOf(t.pid) === 'friend' ? ' ✓' : '');
    d.appendChild(b);
    box.appendChild(d);
  }
}

function startAutoLock() {
  stopAutoLock();
  S.autoLock = null; S.tracks = [];
  let tick = 0;
  S.autoT = setInterval(() => {
    const snap = S.snap, me = meInfo();
    if (!S.matchActive || document.hidden || !snap || snap.phase !== 'playing' || !me || me.dead || S.reloading) return;
    if (settings.aim !== 'marker' || !S.camOn) return;
    S.tracks = computeTracks(snap, me);
    let { lock } = lockFrom(S.tracks);
    if (!lock && tick++ % 4 === 0) { // a QR marker is still understood, a little less often
      const mk = parseMarker(S.cam.decodeCentre(0.6, 256));
      if (mk && mk.mk === S.session.mk && mk.pid !== me.pid && relOf(mk.pid) === 'enemy' && snap.players.some((p) => p.pid === mk.pid && p.marker && p.conn)) lock = mk.pid;
    }
    if (lock) { if (!S.autoLock || S.autoLock.pid !== lock) beep('tick'); S.autoLock = { pid: lock, t: Date.now() }; }
    else if (S.autoLock && Date.now() - S.autoLock.t > 600) S.autoLock = null;
    drawTracks();
    showAutoLock();
  }, 250);
}
// What is aimed at right now (used when FIRE is pressed and no recent lock exists).
function aimTarget(snap, me) {
  const tracks = computeTracks(snap, me);
  const r = lockFrom(tracks);
  if (r.lock) return { pid: r.lock };
  if (r.friend) return { friend: r.friend };
  const mk = S.camOn ? parseMarker(S.cam.decodeCentre(0.6, 256)) : null;
  if (mk && mk.mk === S.session.mk && mk.pid !== me.pid && relOf(mk.pid) === 'enemy' && snap.players.some((p) => p.pid === mk.pid)) return { pid: mk.pid };
  return null;
}
function stopAutoLock() { clearInterval(S.autoT); S.autoT = null; S.autoLock = null; S.tracks = []; const b = $('#tracks'); if (b) b.innerHTML = ''; }
function showAutoLock() {
  const a = settings.aim === 'marker' ? S.autoLock : null;
  $('#cross').classList.toggle('locked', !!a || (settings.aim !== 'marker' && !!S.lock));
  if (settings.aim === 'marker') $('#lockName').textContent = a ? nameOf(a.pid) : '';
}

// ---- Calibration: 10 seconds pointed at a player's clothes -> their colour (numbers only) ----
const CAL_MS = 10000;
function openCal() {
  const snap = S.snap, me = meInfo();
  if (!snap || !me) return;
  renderCalList();
  $('#calScan').hidden = true;
  $('#sheetCal').hidden = false;
}
function renderCalList() {
  const snap = S.snap, me = meInfo();
  const list = $('#calList');
  list.innerHTML = '';
  for (const p of snap.players) {
    if (p.pid === me.pid) continue;
    const row = document.createElement('div');
    row.className = 'cal-row';
    const sw = document.createElement('div'); sw.className = 'sw';
    const l = S.sigs[p.pid];
    if (l) sw.style.background = hsvCss(l.h, l.s, l.v);
    const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = p.name + (p.marker ? '' : ' (not agreed yet)');
    const rel = document.createElement('button'); rel.className = 'btn'; rel.textContent = relOf(p.pid) === 'friend' ? 'FRIEND' : 'ENEMY';
    rel.addEventListener('click', () => { S.rel[p.pid] = relOf(p.pid) === 'friend' ? 'enemy' : 'friend'; renderCalList(); });
    const go = document.createElement('button'); go.className = 'btn red'; go.textContent = l ? 'RESCAN' : 'SCAN 10 s';
    go.addEventListener('click', () => startCalScan(p.pid));
    row.append(sw, nm, rel, go);
    list.appendChild(row);
  }
  if (!list.children.length) { const d = document.createElement('div'); d.className = 'dim'; d.textContent = 'No other players yet'; list.appendChild(d); }
}
async function startCalScan(pid) {
  try { await startCamera(); } catch { toast('Camera unavailable'); return; }
  const v = $('#calCam');
  if (S.cam.stream) { v.srcObject = S.cam.stream; v.muted = true; v.play().catch(() => {}); }
  $('#calList').hidden = true; $('#calScan').hidden = false;
  $('#calMsg').textContent = 'Point at ' + nameOf(pid) + "'s clothes and keep still";
  const en = new Enroller();
  const t0 = Date.now();
  clearInterval(S.calT);
  S.calT = setInterval(() => {
    const el = Date.now() - t0;
    const img = patchOf(S.cam);
    if (img) en.addFrame(img.data, img.width, img.height);
    $('#calBar').style.width = Math.min(100, (el / CAL_MS) * 100) + '%';
    if (el < CAL_MS) return;
    clearInterval(S.calT); S.calT = null;
    const r = en.result();
    if (r.ok) {
      const clash = Object.entries(S.sigs).find(([q, o]) => q !== pid && Math.abs(((o.h - r.sig.h + 540) % 360) - 180) < 25);
      if (clash) { toast('Too close to ' + nameOf(clash[0]) + "'s colour. Use different clothes", 2600); } else { S.sigs[pid] = r.sig; toast('Colour saved for ' + nameOf(pid)); buzz(30); }
    } else {
      toast({ view: 'Not enough colour in view. Point at clear coloured clothes', unstable: 'The colour moved around. Keep still and try again', skin: 'Too close to skin tone. Use other clothes' }[r.reason] || 'Try again', 2800);
    }
    endCalScan();
  }, 200);
}
function endCalScan() {
  clearInterval(S.calT); S.calT = null;
  const v = $('#calCam'); if (v) v.srcObject = null;
  $('#calScan').hidden = true; $('#calList').hidden = false; $('#calBar').style.width = '0';
  renderCalList();
}

function endMatchUi() {
  stopAutoLock();
  S.matchActive = false;
  S.plug?.keepAwake({ on: false }).catch(() => {});
  ['ovHit', 'ovDead', 'ovEnd', 'ovCount'].forEach((i) => { $('#' + i).hidden = true; });
  show('lobby');
}

function renderHud() {
  const snap = S.snap; const me = meInfo();
  if (!snap || !me) return;
  $('#hpNum').textContent = me.hp;
  $('#hpFill').style.width = (100 * me.hp / (snap.maxHp || 100)) + '%';
  $('#scoreNum').textContent = me.score;
  $('#killNum').textContent = me.kills;
  $('#goalNum').textContent = snap.goal;
  if (me.dead) { $('#respT').textContent = Math.max(0, Math.ceil(me.respIn / 1000)); $('#ovDead').hidden = false; }
  else if (!$('#ovDead').hidden) $('#ovDead').hidden = true;

  const box = $('#targets');
  box.innerHTML = '';
  for (const p of snap.players) {
    if (p.pid === me.pid) continue;
    const c = document.createElement('button');
    c.className = 'chip' + (S.lock === p.pid ? ' sel' : '') + (!p.conn ? ' off' : '') + (p.dead ? ' dead' : '');
    c.innerHTML = `${esc(p.name)}<div class="mini"><i style="width:${100 * p.hp / (snap.maxHp || 100)}%"></i></div>`;
    c.addEventListener('click', () => {
      if (settings.aim !== 'lock') return toast('Marker mode: aim the crosshair at their marker');
      S.lock = S.lock === p.pid ? null : p.pid; renderHud();
    });
    box.appendChild(c);
  }
  if (settings.aim === 'marker') showAutoLock();
  else { $('#lockName').textContent = S.lock ? nameOf(S.lock) : ''; $('#cross').classList.toggle('locked', !!S.lock); }
  $('#aimHint').textContent = settings.aim === 'marker'
    ? (globalThis.jsQR ? 'Aim at a player’s marker or colour: it locks automatically, then press FIRE' : 'Marker scanner missing in this build: switch to Manual lock')
    : (S.lock ? '' : 'Tap a player’s name to lock, then FIRE');
}

function tickHud() {
  if (!S.matchActive || !S.snap) return;
  const snap = S.snap;
  if (snap.phase === 'playing') {
    const left = Math.max(0, snap.endsIn - (Date.now() - S.snapAt));
    const s = Math.ceil(left / 1000);
    $('#clock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  const me = meInfo();
  if (me?.dead) $('#respT').textContent = Math.max(0, Math.ceil((me.respIn - (Date.now() - S.snapAt)) / 1000));
}

// ------------------------------------------------------------------------------ shooting
function renderAmmo() {
  $('#ammo').textContent = S.ammo;
  $('#btnReload').classList.toggle('busy', S.reloading);
}
function reload() {
  if (S.reloading || S.ammo === MAG) return;
  S.reloading = true; renderAmmo();
  setTimeout(() => { S.ammo = MAG; S.reloading = false; renderAmmo(); }, 1200);
}

function onFire() {
  const snap = S.snap; const me = meInfo();
  if (!snap || snap.phase !== 'playing' || !me || me.dead) return;
  if (S.reloading) return;
  if (S.ammo <= 0) return reload();
  S.ammo--; renderAmmo(); beep('shot'); buzz(25);
  const m = $('#muzzle'); m.classList.remove('show'); void m.offsetWidth; m.classList.add('show');

  let target = null, via = 'lock';
  if (settings.aim === 'marker') {
    // One decode, only now: the marker must be under the crosshair, belong to this room and be a player who opted in.
    const fresh = S.autoLock && Date.now() - S.autoLock.t < 900 ? S.autoLock : null;
    const t = fresh ? { pid: fresh.pid } : aimTarget(snap, me);
    if (t && t.pid) { target = t.pid; via = 'marker'; }
    else if (t && t.friend) toast(nameOf(t.friend) + ' is your friend', 900);
    else toast('No marker in the crosshair', 900);
  } else {
    target = S.lock;
    if (!target) toast('Tap a name to lock a target first', 1200);
  }
  if (target) (isHost() ? S.host.fire(target, via) : S.client.fire(target, via));
  if (S.ammo === 0) reload();
}

// ---- Local progress: XP, level and a daily reward. Stored only on this phone (no server, no internet).
const RANKS = ['ROOKIE', 'SCOUT', 'RANGER', 'ELITE', 'LEGEND'];
function progLoad() { try { return JSON.parse(localStorage.getItem('rs.prog')) || { xp: 0, day: '', games: 0 }; } catch { return { xp: 0, day: '', games: 0 }; } }
function levelOf(xp) { return 1 + Math.floor(Math.sqrt(xp / 100)); }
function awardMatch(me, won) {
  const pr = progLoad(); const before = levelOf(pr.xp);
  let gain = 20 + me.kills * 15 + Math.floor(me.score / 10) + (won ? 50 : 0);
  const today = new Date().toISOString().slice(0, 10); let daily = 0;
  if (pr.day !== today) { daily = 100; pr.day = today; }
  pr.xp += gain + daily; pr.games++;
  try { localStorage.setItem('rs.prog', JSON.stringify(pr)); } catch { /* ignore */ }
  const lv = levelOf(pr.xp);
  return { gain, daily, lv, up: lv > before, rank: RANKS[Math.min(RANKS.length - 1, Math.floor((lv - 1) / 3))], next: Math.pow(lv, 2) * 100 - pr.xp };
}
function showResults() {
  const snap = S.snap;
  if (!snap) return;
  const rows = [...snap.players].sort((a, b) => b.kills - a.kills || b.score - a.score);
  const won = snap.winner === myPid();
  $('#endTitle').textContent = won ? 'VICTORY' : 'MATCH OVER';
  $('#endSub').textContent = snap.reason === 'goal' ? 'Kill goal reached' : snap.reason === 'time' ? 'Time is up' : 'Not enough players left';
  $('#endList').innerHTML = rows.map((p) => `<li class="${p.pid === myPid() ? 'me' : ''}">${p.pid === snap.winner ? '♛ ' : ''}${esc(p.name)} — ${p.kills} kills · ${p.score} pts</li>`).join('');
  const mi = meInfo();
  if (mi && !S.awarded) {
    S.awarded = true; const r = awardMatch(mi, won);
    $('#endSub').textContent += ' · +' + r.gain + (r.daily ? ' +' + r.daily + ' (daily reward)' : '') + ' XP · LEVEL ' + r.lv + ' ' + r.rank + (r.up ? ' ▲ LEVEL UP!' : '');
  }
  $('#btnRematch').textContent = isHost() ? 'REMATCH' : 'WAIT FOR HOST';
  $('#ovEnd').hidden = false;
  S.plug?.keepAwake({ on: false }).catch(() => {});
}

// ------------------------------------------------------------------------------ demo (screenshots only)
function demo(kind) {
  $('#nativeWarn').hidden = false;
  const players = [
    { pid: 'p1', name: 'Player_One', host: true, ready: true, conn: true, hp: 100, kills: 2, deaths: 0, score: 150, dead: false, respIn: 0, marker: true },
    { pid: 'p2', name: 'Player_Two', host: false, ready: true, conn: true, hp: 64, kills: 3, deaths: 1, score: 210, dead: false, respIn: 0, marker: true },
  ];
  S.role = 'host'; S.host = { hostPid: 'p1', canStart: () => true, connectedCount: () => 2, mk: 'demo12' }; S.session = S.host;
  S.snap = { phase: kind === 'lobby' ? 'lobby' : 'playing', seq: 1, goal: 5, maxHp: 100, endsIn: 241000, max: 4, players, winner: 'p2', reason: 'goal' };
  S.snapAt = Date.now(); S.joinCode = 'RS1|lan|7426|192.168.1.23|47800';
  S.mode = 'lan';
  if (kind === 'menu') return show('menu');
  if (kind === 'lobby') { show('lobby'); showRoom('7426'); return; }
  if (kind === 'join') { show('lobby'); showRoom('7426'); $('#sheetJoin').hidden = false; return; }
  S.matchActive = true; show('game'); renderHud();
  if (kind === 'hit') { $('#hitDmg').textContent = 36; $('#ovHit').hidden = false; }
  if (kind === 'results') showResults();
  if (kind === 'game') { $('#dmgPop').textContent = 'Damage: 35'; $('#dmgPop').classList.add('show'); S.lock = 'p2'; settings.aim = 'lock'; renderHud(); }
}

boot();
