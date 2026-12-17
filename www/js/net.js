// Bridges the native plugin (RealStrikeNet, see android-native/) to the "net" objects room.js expects,
// and defines the join-code format used by the QR code / "Join code" box.

// ---- join code ---------------------------------------------------------------------------------
//   RS1|lan|<room>|<ip>|<port>
//   RS1|p2p|<room>|<ownerIp>|<port>|<ssid>|<pass>
export function buildJoinCode(o) {
  const base = ['RS1', o.mode, o.roomId, o.ip, o.port];
  if (o.mode === 'p2p') base.push(o.ssid, o.pass);
  return base.join('|');
}

export function parseJoinCode(text) {
  if (typeof text !== 'string') return null;
  const f = text.trim().split('|');
  if (f[0] !== 'RS1') return null;
  const port = Number(f[4]);
  if (!/^[0-9a-z]{3,8}$/i.test(f[2] || '') || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (f[1] === 'lan' && f.length === 5 && /^\d{1,3}(\.\d{1,3}){3}$/.test(f[3])) {
    return { mode: 'lan', roomId: f[2], ip: f[3], port };
  }
  if (f[1] === 'p2p' && f.length === 7 && /^\d{1,3}(\.\d{1,3}){3}$/.test(f[3]) && f[5].startsWith('DIRECT-') && f[6].length >= 8) {
    return { mode: 'p2p', roomId: f[2], ip: f[3], port, ssid: f[5], pass: f[6] };
  }
  return null;
}

export function randomRoomId() {
  const a = new Uint32Array(1);
  (globalThis.crypto || { getRandomValues: (x) => { x[0] = Math.floor(Math.random() * 2 ** 32); } }).getRandomValues(a);
  return String(1000 + (a[0] % 9000));
}

// ---- native plugin -------------------------------------------------------------------------------
export function nativeSignals() {
  const C = globalThis.Capacitor;
  let plat = '';
  try { plat = C && C.getPlatform ? C.getPlatform() : ''; } catch { /* ignore */ }
  return {
    cap: !!C,
    platform: plat || '-',
    bridge: !!globalThis.androidBridge,
    plugins: !!(C && C.Plugins && C.Plugins.RealStrikeNet),
  };
}

export function isNative() {
  const C = globalThis.Capacitor;
  try { if (C && C.isNativePlatform && C.isNativePlatform()) return true; } catch { /* ignore */ }
  const s = nativeSignals();
  return !!(C && (s.platform === 'android' || s.bridge || s.plugins));
}

export function getPlugin() {
  if (!isNative()) return null;
  const C = globalThis.Capacitor;
  if (C.Plugins && C.Plugins.RealStrikeNet) return C.Plugins.RealStrikeNet;
  return C.registerPlugin('RealStrikeNet');
}

/** net object for HostSession */
export function hostNetFor(plugin) {
  const h = { up: [], down: [], line: [] };
  plugin.addListener('peerUp', (e) => h.up.forEach((f) => f(e.id)));
  plugin.addListener('peerDown', (e) => h.down.forEach((f) => f(e.id, e.reason)));
  plugin.addListener('line', (e) => h.line.forEach((f) => f(e.id, e.line)));
  return {
    broadcast: (line) => { plugin.hostBroadcast({ line }); },
    send: (id, line) => { plugin.hostSend({ id, line }); },
    kick: (id) => { plugin.hostKick({ id }); },
    onPeerUp: (f) => h.up.push(f),
    onPeerDown: (f) => h.down.push(f),
    onLine: (f) => h.line.push(f),
  };
}

/** net object for ClientSession */
export function clientNetFor(plugin) {
  const lineH = [];
  const linkH = [];
  plugin.addListener('cline', (e) => lineH.forEach((f) => f(e.line)));
  plugin.addListener('link', (e) => linkH.forEach((f) => f(e.state, e.detail)));
  return {
    send: (line) => { plugin.clientSend({ line }); return true; },
    onLine: (f) => lineH.push(f),
    onLink: (f) => linkH.push(f),
  };
}

export async function removeAllListeners(plugin) {
  try { await plugin.removeAllListeners(); } catch { /* ignore */ }
}
