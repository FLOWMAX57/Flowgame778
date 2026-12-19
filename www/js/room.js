// REAL STRIKE – room + match logic. Environment-agnostic (no DOM, no Capacitor): it only needs a
// "net" object, so the exact same code runs on the phones (native TCP transport) and in the Node tests.
//
// Authority model: the phone that created the room is the HOST and the only source of truth.
// Clients send intentions (hello / ready / fire), the host validates them and broadcasts the result.
// A "hit" never comes from a camera stream: nothing but small JSON lines crosses the network.

export const PROTO = 1;
/** Abilities: overclock = no reload delay for a while, flash = every opponent is blinded and cannot fire, shield = invulnerable. */
export const ABILITIES = ['overclock', 'flash', 'shield'];
export function cleanLoadout(l) {
  if (!Array.isArray(l)) return [];
  const out = [];
  for (const x of l) if (ABILITIES.includes(x) && !out.includes(x) && out.length < 2) out.push(x);
  return out;
}

export const DEFAULTS = {
  maxPlayers: 4,
  goalKills: 5,
  timeLimitMs: 5 * 60 * 1000,
  countdownMs: 3000,
  respawnMs: 3000,
  invulnMs: 2000,
  fireCooldownMs: 250,
  graceMs: 30000, // how long a dropped player keeps their slot
  helloTimeoutMs: 5000,
  dmgMin: 30,
  dmgMax: 40,
  hitScore: 10,
  killScore: 50,
  maxHp: 100,
  abilityCdMs: 20000,
  flashMs: 2500,
  shieldMs: 3000,
  overclockMs: 4000,
  overclockFireMs: 80,
};

function defaultEnv() {
  return {
    now: () => Date.now(),
    setTimeout: (f, ms) => setTimeout(f, ms),
    clearTimeout: (h) => clearTimeout(h),
    rng: () => Math.random(),
  };
}

function randId(env, len) {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += abc[Math.floor(env.rng() * abc.length)];
  return s;
}

function cleanName(raw, fallback) {
  let n = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f<>|]/g, '').trim().slice(0, 16) : '';
  return n || fallback;
}

class Emitter {
  constructor() { this._h = {}; }
  on(ev, fn) { (this._h[ev] ||= []).push(fn); return () => { this._h[ev] = this._h[ev].filter((f) => f !== fn); }; }
  emit(ev, ...a) { for (const f of this._h[ev] || []) { try { f(...a); } catch (e) { console.error('[room] handler error', e); } } }
}

// =============================================================================================
// HOST
// net: { broadcast(line), send(peerId,line), kick(peerId), onPeerUp(fn(peerId)), onPeerDown(fn(peerId)), onLine(fn(peerId,line)) }
// =============================================================================================
export class HostSession extends Emitter {
  constructor(net, { roomId, hostName = 'Host', opts = {}, env = defaultEnv() } = {}) {
    super();
    this.net = net;
    this.env = env;
    this.cfg = { ...DEFAULTS, ...opts };
    this.roomId = roomId;
    this.mk = randId(env, 6); // marker key: only players of this room can produce valid AR markers
    this.phase = 'lobby'; // lobby | countdown | playing | ended
    this.seq = 0;
    this.players = new Map();
    this.peerToPid = new Map();
    this.pendingHello = new Map();
    this.timers = new Set();
    this.endsAt = 0;
    this.winner = null;
    this.endReason = null;
    this._counter = 0;
    this._closed = false;

    const host = this._newPlayer(cleanName(hostName, 'Host'));
    host.conn = true;
    host.isHost = true;
    host.ready = true;
    this.hostPid = host.pid;

    net.onPeerUp((peerId) => this._peerUp(peerId));
    net.onPeerDown((peerId) => this._peerDown(peerId));
    net.onLine((peerId, line) => this._line(peerId, line));
  }

  // ---- public API ---------------------------------------------------------------------------
  get me() { return this.players.get(this.hostPid); }

  connectedCount() { let n = 0; for (const p of this.players.values()) if (p.conn) n++; return n; }

  canStart() {
    if (this.phase !== 'lobby' || this.connectedCount() < 2) return false;
    for (const p of this.players.values()) if (p.conn && !p.isHost && !p.ready) return false;
    return true;
  }

  setReady(on) { if (this.phase === 'lobby') { this.me.ready = !!on; this._pushSnap(); } }

  /** Opt in/out of being identified by an AR marker (consent). Other players' marker hits only count while on. */
  setMarker(on) { this.me.marker = !!on; this._pushSnap(); }

  /** Choose up to two abilities before the match (lobby only). */
  setLoadout(l) { if (this.phase === 'lobby') { this.me.lo = cleanLoadout(l); this._pushSnap(); } }

  useAbility(id) { return this._useAbility(this.hostPid, id); }

  startMatch() {
    if (!this.canStart()) return false;
    this.phase = 'countdown';
    this._event({ k: 'countdown', in: this.cfg.countdownMs }); // via _event so the HOST's own screen also enters the match
    this._pushSnap();
    this._timer(this.cfg.countdownMs, () => this._go());
    return true;
  }

  rematch() {
    if (this.phase !== 'ended') return false;
    this._clearTimers();
    for (const [pid, p] of [...this.players]) {
      if (!p.conn) { this.players.delete(pid); continue; }
      this._resetStats(p);
      p.ready = !!p.isHost;
    }
    this.phase = 'lobby';
    this.winner = null;
    this.endReason = null;
    this.endsAt = 0;
    this._pushSnap();
    return true;
  }

  /** Host's own shot goes through the same validation as everybody else's. */
  fire(targetPid, via = 'lock') { this._applyFire(this.hostPid, targetPid, via); }

  kickPlayer(pid) {
    const p = this.players.get(pid);
    if (!p || p.isHost) return;
    if (p.peer != null) this.net.kick(p.peer);
    this._removePlayer(pid);
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    this._broadcast({ t: 'closed' });
    this._clearTimers();
  }

  snapshot() {
    const now = this.env.now();
    return {
      t: 'snap',
      seq: this.seq,
      room: this.roomId,
      phase: this.phase,
      goal: this.cfg.goalKills,
      maxHp: this.cfg.maxHp,
      endsIn: this.phase === 'playing' ? Math.max(0, this.endsAt - now) : 0,
      winner: this.winner,
      reason: this.endReason,
      max: this.cfg.maxPlayers,
      players: [...this.players.values()].map((p) => ({
        pid: p.pid, name: p.name, host: !!p.isHost, ready: p.ready, conn: p.conn, marker: p.marker, lo: p.lo,
        hp: p.hp, kills: p.kills, deaths: p.deaths, score: p.score, dead: p.dead,
        respIn: p.dead ? Math.max(0, p.respawnAt - now) : 0,
      })),
    };
  }

  // ---- internals ----------------------------------------------------------------------------
  _newPlayer(name) {
    const pid = 'p' + (++this._counter);
    const p = {
      pid, name, tok: randId(this.env, 12), peer: null, conn: false, ready: false, isHost: false,
      hp: this.cfg.maxHp, kills: 0, deaths: 0, score: 0, dead: false, respawnAt: 0, invulnUntil: 0,
      lastFire: 0, graceTimer: null, marker: false, lo: [], abReady: {}, flashUntil: 0, oclUntil: 0, // marker = this player agreed to be identified by an AR marker
    };
    this.players.set(pid, p);
    return p;
  }

  _resetStats(p) {
    p.hp = this.cfg.maxHp; p.kills = 0; p.deaths = 0; p.score = 0;
    p.dead = false; p.respawnAt = 0; p.invulnUntil = 0; p.lastFire = 0;
    p.abReady = {}; p.flashUntil = 0; p.oclUntil = 0;
  }

  _timer(ms, fn) {
    const h = this.env.setTimeout(() => { this.timers.delete(h); if (!this._closed) fn(); }, ms);
    this.timers.add(h);
    return h;
  }
  _clearTimers() { for (const h of this.timers) this.env.clearTimeout(h); this.timers.clear(); }

  _send(peerId, obj) { this.net.send(peerId, JSON.stringify(obj)); }
  _broadcast(obj) { this.net.broadcast(JSON.stringify(obj)); }
  _pushSnap() { this.seq++; const s = this.snapshot(); this._broadcast(s); this.emit('snap', s); }
  _event(ev) { this._broadcast({ ...ev, t: 'ev' }); this.emit('event', ev); } // 't' is the message type, so event payloads never use that key

  _peerUp(peerId) {
    const h = this._timer(this.cfg.helloTimeoutMs, () => {
      if (this.pendingHello.has(peerId)) { this.pendingHello.delete(peerId); this.net.kick(peerId); }
    });
    this.pendingHello.set(peerId, h);
  }

  _peerDown(peerId) {
    const h = this.pendingHello.get(peerId);
    if (h) { this.env.clearTimeout(h); this.timers.delete(h); this.pendingHello.delete(peerId); }
    const pid = this.peerToPid.get(peerId);
    if (!pid) return;
    this.peerToPid.delete(peerId);
    const p = this.players.get(pid);
    if (!p || p.peer !== peerId) return; // already replaced by a newer connection
    p.conn = false;
    p.peer = null;
    p.ready = false;
    this._event({ k: 'down', pid });
    p.graceTimer = this._timer(this.cfg.graceMs, () => this._graceExpired(pid));
    this._pushSnap();
  }

  _graceExpired(pid) {
    const p = this.players.get(pid);
    if (!p || p.conn) return;
    this._removePlayer(pid);
  }

  _removePlayer(pid) {
    const p = this.players.get(pid);
    if (!p || p.isHost) return;
    if (p.graceTimer) { this.env.clearTimeout(p.graceTimer); this.timers.delete(p.graceTimer); }
    this.players.delete(pid);
    if (p.peer != null) this.peerToPid.delete(p.peer);
    this._event({ k: 'left', pid });
    if ((this.phase === 'playing' || this.phase === 'countdown') && this.connectedCount() < 2) {
      this._endMatch('not-enough-players');
    } else {
      this._pushSnap();
    }
  }

  _line(peerId, line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'hello') return this._hello(peerId, m);
    const pid = this.peerToPid.get(peerId);
    if (!pid) return; // must say hello first
    switch (m.t) {
      case 'ready': {
        const p = this.players.get(pid);
        if (p && this.phase === 'lobby') { p.ready = !!m.on; this._pushSnap(); }
        break;
      }
      case 'opt': {
        const p = this.players.get(pid);
        if (p) { p.marker = !!m.marker; this._pushSnap(); }
        break;
      }
      case 'lo': {
        const p = this.players.get(pid);
        if (p && this.phase === 'lobby') { p.lo = cleanLoadout(m.lo); this._pushSnap(); }
        break;
      }
      case 'ab': this._useAbility(pid, m.id); break;
      case 'fire': this._applyFire(pid, m.target, m.via); break;
      case 'bye': this.net.kick(peerId); this._removePlayer(pid); break;
      default: break;
    }
  }

  _hello(peerId, m) {
    const pend = this.pendingHello.get(peerId);
    if (pend) { this.env.clearTimeout(pend); this.timers.delete(pend); this.pendingHello.delete(peerId); }
    const deny = (why) => { this._send(peerId, { t: 'deny', why }); this.net.kick(peerId); };
    if (m.v !== PROTO) return deny('version');
    if (m.room && m.room !== this.roomId) return deny('room');

    // Rejoin: same slot, same stats, proven by the token we handed out in welcome
    if (m.pid && this.players.has(m.pid)) {
      const p = this.players.get(m.pid);
      if (!p.isHost && p.tok === m.tok) {
        if (p.peer != null && p.peer !== peerId) { this.peerToPid.delete(p.peer); this.net.kick(p.peer); }
        if (p.graceTimer) { this.env.clearTimeout(p.graceTimer); this.timers.delete(p.graceTimer); p.graceTimer = null; }
        p.peer = peerId; p.conn = true;
        this.peerToPid.set(peerId, p.pid);
        this._send(peerId, this._welcome(p));
        this._event({ k: 'back', pid: p.pid });
        this._pushSnap();
        return;
      }
      return deny('token');
    }

    if (this.phase !== 'lobby') return deny('started');
    if (this.players.size >= this.cfg.maxPlayers) return deny('full');
    let name = cleanName(m.name, 'Player');
    const taken = new Set([...this.players.values()].map((x) => x.name));
    if (taken.has(name)) { let i = 2; while (taken.has(`${name}_${i}`)) i++; name = `${name}_${i}`; }
    const p = this._newPlayer(name);
    p.peer = peerId; p.conn = true;
    this.peerToPid.set(peerId, p.pid);
    this._send(peerId, this._welcome(p));
    this._event({ k: 'joined', pid: p.pid });
    this._pushSnap();
  }

  _welcome(p) {
    return { t: 'welcome', v: PROTO, pid: p.pid, tok: p.tok, room: this.roomId, host: this.hostPid, mk: this.mk, snap: this.snapshot() };
  }

  _go() {
    this.phase = 'playing';
    for (const p of this.players.values()) this._resetStats(p);
    this.endsAt = this.env.now() + this.cfg.timeLimitMs;
    this._timer(this.cfg.timeLimitMs, () => this._endMatch('time'));
    this._event({ k: 'go' });
    this._pushSnap();
  }

  _useAbility(pid, id) {
    if (this.phase !== 'playing' || !ABILITIES.includes(id)) return false;
    const now = this.env.now();
    const p = this.players.get(pid);
    if (!p || !p.conn || p.dead || !p.lo.includes(id)) return false;
    if (now < (p.abReady[id] || 0)) return false;
    const c = this.cfg;
    p.abReady[id] = now + c.abilityCdMs;
    if (id === 'overclock') p.oclUntil = now + c.overclockMs;
    else if (id === 'shield') p.invulnUntil = Math.max(p.invulnUntil, now + c.shieldMs);
    else for (const o of this.players.values()) if (o !== p && !o.dead) o.flashUntil = now + c.flashMs;
    this._event({ k: 'ability', pid, id, ms: id === 'flash' ? c.flashMs : id === 'shield' ? c.shieldMs : c.overclockMs, cd: c.abilityCdMs });
    this._pushSnap();
    return true;
  }

  _applyFire(shooterPid, targetPid, via) {
    if (this.phase !== 'playing') return;
    const now = this.env.now();
    const s = this.players.get(shooterPid);
    const t = typeof targetPid === 'string' ? this.players.get(targetPid) : null;
    if (!s || !s.conn || s.dead) return;
    if (now < s.flashUntil) { this._event({ k: 'blocked', by: s.pid, vic: '', reason: 'flash' }); return; }
    const gap = now < s.oclUntil ? this.cfg.overclockFireMs : this.cfg.fireCooldownMs;
    if (now - s.lastFire < gap) return;
    s.lastFire = now;
    if (!t || t === s || !t.conn || t.dead) return;
    if (via === 'marker' && !t.marker) { this._event({ k: 'blocked', by: s.pid, vic: t.pid, reason: 'consent' }); return; }
    if (now < t.invulnUntil) { this._event({ k: 'blocked', by: s.pid, vic: t.pid }); return; }

    const c = this.cfg;
    const dmg = c.dmgMin + Math.floor(this.env.rng() * (c.dmgMax - c.dmgMin + 1));
    t.hp = Math.max(0, t.hp - dmg);
    s.score += c.hitScore;
    this._event({ k: 'hit', by: s.pid, vic: t.pid, dmg, hp: t.hp, via: via === 'marker' ? 'marker' : 'lock' });

    if (t.hp <= 0) {
      t.dead = true; t.deaths++; s.kills++; s.score += c.killScore;
      t.respawnAt = now + c.respawnMs;
      this._event({ k: 'kill', by: s.pid, vic: t.pid });
      const tp = t.pid;
      this._timer(c.respawnMs, () => {
        const x = this.players.get(tp);
        if (!x || this.phase !== 'playing') return;
        x.dead = false; x.hp = c.maxHp; x.invulnUntil = this.env.now() + c.invulnMs;
        this._event({ k: 'respawn', pid: tp });
        this._pushSnap();
      });
      if (s.kills >= c.goalKills) return this._endMatch('goal', s.pid);
    }
    this._pushSnap();
  }

  _endMatch(reason, winnerPid) {
    if (this.phase === 'ended') return;
    this._clearTimers();
    let w = winnerPid;
    if (!w) {
      let best = null;
      for (const p of this.players.values()) {
        if (!best || p.kills > best.kills || (p.kills === best.kills && p.score > best.score)) best = p;
      }
      w = best ? best.pid : null;
    }
    this.phase = 'ended';
    this.winner = w;
    this.endReason = reason;
    this.endsAt = 0;
    this._event({ k: 'end', winner: w, reason });
    this._pushSnap();
  }
}

// =============================================================================================
// CLIENT
// net: { send(line)->bool, onLine(fn(line)), onLink(fn(state, detail)) }
//   link states: connecting | connected | reconnecting | lost | failed | closed
// =============================================================================================
export class ClientSession extends Emitter {
  constructor(net, { name = 'Player', roomId = '', env = defaultEnv() } = {}) {
    super();
    this.net = net;
    this.env = env;
    this.name = name;
    this.roomId = roomId;
    this.pid = null;
    this.tok = null;
    this.mk = null;
    this.snap = null;
    this.link = 'connecting';
    this.joined = false;
    this._shot = 0;
    this._lastFire = 0;
    this._lastSeq = -1;
    this._snapAt = 0;

    net.onLine((line) => this._line(line));
    net.onLink((state, detail) => this._onLink(state, detail));
  }

  get phase() { return this.snap ? this.snap.phase : 'lobby'; }
  get meInfo() { return this.snap && this.pid ? this.snap.players.find((p) => p.pid === this.pid) || null : null; }

  setReady(on) { return this.net.send(JSON.stringify({ t: 'ready', on: !!on })); }

  setLoadout(l) { return this.net.send(JSON.stringify({ t: 'lo', lo: cleanLoadout(l) })); }

  useAbility(id) {
    const me = this.meInfo;
    if (this.phase !== 'playing' || !me || me.dead || !ABILITIES.includes(id)) return false;
    return this.net.send(JSON.stringify({ t: 'ab', id }));
  }

  /** Consent to be identified by an AR marker (off by default). */
  setMarker(on) { return this.net.send(JSON.stringify({ t: 'opt', marker: !!on })); }

  /** targetPid: who the shooter is aiming at (marker scan or manual lock). */
  fire(targetPid, via = 'lock') {
    const me = this.meInfo;
    if (this.phase !== 'playing' || !me || me.dead || !targetPid) return false;
    const now = this.env.now();
    if (now - this._lastFire < DEFAULTS.fireCooldownMs) return false;
    this._lastFire = now;
    return this.net.send(JSON.stringify({ t: 'fire', shot: ++this._shot, target: targetPid, via }));
  }

  leave() {
    this.net.send(JSON.stringify({ t: 'bye' }));
  }

  _onLink(state, detail) {
    this.link = state;
    if (state === 'connected') this._hello();
    this.emit('link', state, detail);
  }

  _hello() {
    this.net.send(JSON.stringify({ t: 'hello', v: PROTO, name: this.name, room: this.roomId || undefined, pid: this.pid || undefined, tok: this.tok || undefined }));
  }

  _line(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'welcome':
        this.pid = m.pid; this.tok = m.tok; this.mk = m.mk; this.roomId = m.room;
        this.joined = true;
        this._acceptSnap(m.snap, true);
        this.emit('joined', { pid: this.pid, room: this.roomId });
        break;
      case 'deny': this.emit('denied', m.why); break;
      case 'closed': this.emit('closed'); break;
      case 'snap': this._acceptSnap(m, false); break;
      case 'ev': this.emit('event', m); break;
      default: break;
    }
  }

  _acceptSnap(s, force) {
    if (!s) return;
    if (!force && s.seq <= this._lastSeq) return; // stale / duplicate
    this._lastSeq = s.seq;
    this.snap = s;
    this._snapAt = this.env.now();
    this.emit('snap', s);
  }
}
