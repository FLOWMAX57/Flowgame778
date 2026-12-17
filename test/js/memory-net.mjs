// In-memory stand-in for the transport, used ONLY by unit tests of the room logic.
// The real transport is exercised separately (Java socket tests + test/js/e2e-real-sockets.mjs).

export class FakeClock {
  constructor() { this.t = 1_000_000; this.q = []; this.id = 0; }
  now = () => this.t;
  setTimeout = (fn, ms) => { const h = ++this.id; this.q.push({ h, at: this.t + ms, fn }); return h; };
  clearTimeout = (h) => { this.q = this.q.filter((x) => x.h !== h); };
  advance(ms) {
    const end = this.t + ms;
    for (;;) {
      this.q.sort((a, b) => a.at - b.at || a.h - b.h);
      const next = this.q[0];
      if (!next || next.at > end) break;
      this.q.shift();
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
  env(rng = () => 0.5) { return { now: this.now, setTimeout: this.setTimeout, clearTimeout: this.clearTimeout, rng }; }
}

export class Hub {
  constructor() {
    this.h = { up: [], down: [], line: [] };
    this.peers = new Map();
    this.next = 1;
  }

  hostNet() {
    return {
      broadcast: (l) => { for (const p of this.peers.values()) p.deliver(l); },
      send: (id, l) => { const p = this.peers.get(id); if (p) p.deliver(l); },
      kick: (id) => this._drop(id),
      onPeerUp: (f) => this.h.up.push(f),
      onPeerDown: (f) => this.h.down.push(f),
      onLine: (f) => this.h.line.push(f),
    };
  }

  /** Returns a client-side net plus test controls. */
  clientNet() {
    const hub = this;
    const c = {
      peerId: null, connected: false, lineH: [], linkH: [], sent: [],
      net: null,
      deliver(l) { if (c.connected) queueMicrotask(() => c.lineH.forEach((f) => f(l))); },
      connect() {
        c.peerId = hub.next++;
        c.connected = true;
        hub.peers.set(c.peerId, c);
        hub.h.up.forEach((f) => f(c.peerId));
        c.linkH.forEach((f) => f('connected', ''));
      },
      drop() { // simulates Wi-Fi loss: host notices, client goes into reconnecting
        if (!c.connected) return;
        const id = c.peerId;
        c.connected = false;
        hub.peers.delete(id);
        hub.h.down.forEach((f) => f(id));
        c.linkH.forEach((f) => f('reconnecting', 'io'));
      },
    };
    c.net = {
      send: (l) => { if (!c.connected) return false; c.sent.push(l); const id = c.peerId; queueMicrotask(() => hub.h.line.forEach((f) => f(id, l))); return true; },
      onLine: (f) => c.lineH.push(f),
      onLink: (f) => c.linkH.push(f),
    };
    return c;
  }

  _drop(id) {
    const p = this.peers.get(id);
    if (!p) return;
    p.connected = false;
    this.peers.delete(id);
    this.h.down.forEach((f) => f(id));
    p.linkH.forEach((f) => f('reconnecting', 'kicked'));
  }
}

export const tick = () => new Promise((r) => setImmediate(r));
