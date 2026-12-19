import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession, ClientSession, DEFAULTS, PROTO } from '../../www/js/room.js';
import { Hub, FakeClock, tick } from './memory-net.mjs';

function setup({ clients = 2, opts = {}, rng } = {}) {
  const clock = new FakeClock();
  const env = clock.env(rng);
  const hub = new Hub();
  const host = new HostSession(hub.hostNet(), { roomId: '7426', hostName: 'Player_One', opts, env });
  const cs = [];
  for (let i = 0; i < clients; i++) {
    const link = hub.clientNet();
    const sess = new ClientSession(link.net, { name: 'Player_' + (i + 2), roomId: '7426', env });
    cs.push({ link, sess });
  }
  return { clock, env, hub, host, cs };
}
async function joinAll(t) { for (const c of t.cs) { c.link.connect(); await tick(); } }
async function startMatch(t) {
  await joinAll(t);
  for (const c of t.cs) c.sess.setReady(true);
  await tick();
  assert.ok(t.host.startMatch());
  t.clock.advance(DEFAULTS.countdownMs);
  await tick();
  assert.equal(t.host.phase, 'playing');
}

test('join: welcome, roster sync, ready gating', async () => {
  const t = setup();
  await joinAll(t);
  assert.equal(t.host.players.size, 3);
  assert.ok(t.cs[0].sess.joined && t.cs[1].sess.joined);
  assert.equal(t.cs[0].sess.pid, 'p2');
  assert.equal(t.cs[0].sess.snap.players.length, 3);
  assert.equal(t.host.canStart(), false, 'clients not ready yet');
  t.cs[0].sess.setReady(true);
  await tick();
  assert.equal(t.host.canStart(), false, 'one client still not ready');
  t.cs[1].sess.setReady(true);
  await tick();
  assert.equal(t.host.canStart(), true);
  assert.equal(t.cs[1].sess.snap.players.find((p) => p.pid === 'p2').ready, true, 'READY state reached other clients');
  t.cs[0].sess.setReady(false);
  await tick();
  assert.equal(t.host.canStart(), false, 'un-ready blocks start again');
});

test('need at least 2 connected players', () => {
  const t = setup({ clients: 0 });
  assert.equal(t.host.canStart(), false);
});

test('deny: wrong room, wrong version, full room, match already started', async () => {
  const t = setup({ clients: 0, opts: { maxPlayers: 2 } });
  const mk = (hello) => {
    const link = t.hub.clientNet();
    const got = [];
    link.net.onLine((l) => got.push(JSON.parse(l)));
    link.connect();
    link.net.send(JSON.stringify(hello));
    return { link, got };
  };
  const wrongRoom = mk({ t: 'hello', v: PROTO, name: 'x', room: '0000' });
  const wrongVer = mk({ t: 'hello', v: 99, name: 'x' });
  await tick();
  assert.equal(wrongRoom.got[0].why, 'room');
  assert.equal(wrongVer.got[0].why, 'version');

  const ok = mk({ t: 'hello', v: PROTO, name: 'ok', room: '7426' });
  await tick();
  assert.equal(ok.got[0].t, 'welcome');
  const full = mk({ t: 'hello', v: PROTO, name: 'late', room: '7426' });
  await tick();
  assert.equal(full.got[0].why, 'full');

  ok.link.net.send(JSON.stringify({ t: 'ready', on: true }));
  await tick();
  t.host.startMatch();
  const late = mk({ t: 'hello', v: PROTO, name: 'late2', room: '7426' });
  await tick();
  assert.equal(late.got[0].why, 'started');
});

test('names are sanitised and made unique', async () => {
  const t = setup({ clients: 0, opts: { maxPlayers: 8 } });
  const mk = (name) => {
    const link = t.hub.clientNet();
    link.connect();
    link.net.send(JSON.stringify({ t: 'hello', v: PROTO, name }));
    return link;
  };
  mk('Player_One'); mk('Player_One'); mk('<b>x|y</b>'); mk('   ');
  await tick();
  const names = [...t.host.players.values()].map((p) => p.name);
  assert.deepEqual(names, ['Player_One', 'Player_One_2', 'Player_One_3', 'bxy/b', 'Player']);
  assert.ok(names.includes('Player_One_2') && names.includes('Player_One_3'));
  assert.ok(!names.some((n) => /[<>|]/.test(n)));
  assert.ok(names.includes('Player'));
});

test('garbage and out-of-order messages are ignored', async () => {
  const t = setup({ clients: 0 });
  const link = t.hub.clientNet();
  link.connect();
  link.net.send('not json');
  link.net.send(JSON.stringify({ t: 'ready', on: true })); // before hello
  link.net.send(JSON.stringify({ t: 'fire', target: 'p1' }));
  link.net.send(JSON.stringify({ nope: 1 }));
  await tick();
  assert.equal(t.host.players.size, 1);
});

test('no hello within timeout -> kicked', async () => {
  const t = setup({ clients: 0 });
  const link = t.hub.clientNet();
  link.connect();
  assert.ok(link.connected);
  t.clock.advance(DEFAULTS.helloTimeoutMs + 1);
  assert.equal(link.connected, false);
});

test('match start: countdown then playing with fresh stats; clients see both', async () => {
  const t = setup();
  const evs = [];
  const hostEvs = [];
  t.host.on('event', (e) => hostEvs.push(e.k));
  t.cs[0].sess.on('event', (e) => evs.push(e.k));
  await joinAll(t);
  t.cs.forEach((c) => c.sess.setReady(true));
  await tick();
  assert.ok(t.host.startMatch());
  await tick();
  assert.ok(hostEvs.includes('countdown'), 'the host itself must get the countdown event (it enters the match screen from it)');
  assert.equal(t.cs[0].sess.phase, 'countdown');
  assert.ok(evs.includes('countdown'));
  t.clock.advance(DEFAULTS.countdownMs);
  await tick();
  assert.equal(t.cs[0].sess.phase, 'playing');
  assert.ok(evs.includes('go'));
  assert.ok(t.cs[0].sess.snap.players.every((p) => p.hp === 100 && p.kills === 0));
  assert.equal(t.host.startMatch(), false, 'cannot start twice');
});

test('fire: damage 30-40, hp synced to everyone, kill after 3 hits, respawn with protection', async () => {
  const t = setup({ rng: () => 0.5 }); // dmg = 30 + floor(0.5*11) = 35
  await startMatch(t);
  const a = t.cs[0].sess, b = t.cs[1].sess;
  const hits = [];
  b.on('event', (e) => { if (e.k === 'hit') hits.push(e); });
  b.setMarker(true); await tick(); // B consented to marker identification

  assert.ok(a.fire('p3', 'marker'));
  await tick();
  assert.equal(hits.length, 1);
  assert.equal(hits[0].dmg, 35);
  assert.equal(b.meInfo.hp, 65, 'victim sees their own hp from the snapshot');
  assert.equal(a.snap.players.find((p) => p.pid === 'p3').hp, 65, 'shooter sees victim hp');
  assert.equal(a.meInfo.score, 10);

  t.clock.advance(300); assert.ok(a.fire('p3')); await tick();
  t.clock.advance(300); assert.ok(a.fire('p3')); await tick();
  assert.equal(b.meInfo.dead, true);
  assert.equal(b.meInfo.hp, 0);
  assert.equal(a.meInfo.kills, 1);
  assert.equal(b.meInfo.deaths, 1);
  assert.equal(b.fire('p2'), false, 'dead player cannot fire');

  t.clock.advance(300);
  assert.equal(a.fire('p3'), true); // client side allows, host must refuse a dead target
  await tick();
  assert.equal(a.snap.players.find((p) => p.pid === 'p3').hp, 0);
  assert.equal(a.meInfo.score, 10 + 10 + 10 + 50, 'no points for shooting a dead player');

  t.clock.advance(DEFAULTS.respawnMs);
  await tick();
  assert.equal(b.meInfo.dead, false);
  assert.equal(b.meInfo.hp, 100);
  t.clock.advance(300); a.fire('p3'); await tick();
  assert.equal(b.meInfo.hp, 100, 'respawn protection blocks damage');
  t.clock.advance(DEFAULTS.invulnMs);
  a.fire('p3'); await tick();
  assert.equal(b.meInfo.hp, 65);
});

test('host validates: cooldown, self-fire, unknown target, fire outside match', async () => {
  const t = setup({ rng: () => 0 }); // dmg 30
  await joinAll(t);
  t.cs.forEach((c) => c.sess.setReady(true)); await tick();
  const a = t.cs[0].sess;
  assert.equal(a.fire('p3'), false, 'not playing yet (client check)');
  t.host.startMatch(); t.clock.advance(DEFAULTS.countdownMs); await tick();

  // bypass the client-side cooldown to prove the HOST enforces it too
  const raw = JSON.stringify({ t: 'fire', shot: 1, target: 'p3', via: 'lock' });
  t.cs[0].link.net.send(raw); t.cs[0].link.net.send(raw); t.cs[0].link.net.send(raw);
  await tick();
  assert.equal(t.host.players.get('p3').hp, 70, 'only one of three instant shots counted');

  t.clock.advance(300);
  t.cs[0].link.net.send(JSON.stringify({ t: 'fire', target: 'p2' })); // self
  t.cs[0].link.net.send(JSON.stringify({ t: 'fire', target: 'p99' })); // nobody
  t.cs[0].link.net.send(JSON.stringify({ t: 'fire', target: { x: 1 } })); // junk
  await tick();
  assert.equal(t.host.players.get('p2').hp, 100);
  assert.equal(t.host.players.get('p2').score, 10);
});

test('host can play too (same validation path)', async () => {
  const t = setup({ clients: 1, rng: () => 0.99 }); // dmg 40
  await startMatch(t);
  t.host.fire('p2', 'lock');
  await tick();
  assert.equal(t.cs[0].sess.meInfo.hp, 60);
  assert.equal(t.host.me.score, 10);
});

test('match ends at kill goal and the winner is announced; rematch returns to lobby', async () => {
  const t = setup({ clients: 1, opts: { goalKills: 2, respawnMs: 100, invulnMs: 0 }, rng: () => 0.99 });
  await startMatch(t);
  const a = t.cs[0].sess;
  const ends = [];
  a.on('event', (e) => { if (e.k === 'end') ends.push(e); });
  for (let kill = 0; kill < 2; kill++) {
    for (let i = 0; i < 3; i++) { t.clock.advance(300); t.host.fire('p2'); }
    t.clock.advance(200);
  }
  await tick();
  assert.equal(t.host.phase, 'ended');
  assert.equal(t.host.winner, 'p1');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].winner, 'p1');
  assert.equal(ends[0].reason, 'goal');
  assert.equal(a.phase, 'ended');
  t.clock.advance(300);
  t.cs[0].link.net.send(JSON.stringify({ t: 'fire', target: 'p1' })); // late shot after the end
  await tick();
  assert.equal(t.host.players.get('p1').hp, 100, 'no damage after the match ended');

  assert.ok(t.host.rematch());
  await tick();
  assert.equal(a.phase, 'lobby');
  assert.equal(a.meInfo.ready, false);
  assert.equal(a.meInfo.kills, 0);
});

test('time limit ends the match; highest kills wins', async () => {
  const t = setup({ clients: 1, opts: { timeLimitMs: 10000, goalKills: 99, respawnMs: 100 }, rng: () => 0.99 });
  await startMatch(t);
  for (let i = 0; i < 3; i++) { t.clock.advance(300); t.cs[0].sess.fire('p1'); await tick(); }
  t.clock.advance(10000);
  await tick();
  assert.equal(t.host.phase, 'ended');
  assert.equal(t.host.endReason, 'time');
  assert.equal(t.host.winner, 'p2');
});

test('disconnect is detected, slot kept, and the SAME player rejoins with token (hp/kills preserved)', async () => {
  const t = setup({ rng: () => 0.5 });
  await startMatch(t);
  const a = t.cs[0], b = t.cs[1];
  a.sess.fire('p3'); await tick();
  assert.equal(b.sess.meInfo.hp, 65);

  b.link.drop();
  await tick();
  assert.equal(t.host.players.get('p3').conn, false, 'host noticed the drop');
  assert.equal(a.sess.snap.players.find((p) => p.pid === 'p3').conn, false, 'other clients were told');
  assert.equal(b.sess.link, 'reconnecting');

  t.clock.advance(5000); // Wi-Fi back
  b.link.connect();
  await tick();
  assert.equal(b.sess.link, 'connected');
  assert.equal(b.sess.pid, 'p3', 'same slot');
  assert.equal(t.host.players.get('p3').conn, true);
  assert.equal(b.sess.meInfo.hp, 65, 'state survived the reconnect');
  assert.equal(t.host.players.size, 3, 'no duplicate player created');
  assert.equal(b.sess.phase, 'playing', 'rejoined mid-match with the current phase');
});

test('rejoin with a wrong token is refused (nobody can steal a slot)', async () => {
  const t = setup();
  await joinAll(t);
  t.cs[0].link.drop(); await tick();
  const thief = t.hub.clientNet();
  const got = [];
  thief.net.onLine((l) => got.push(JSON.parse(l)));
  thief.connect();
  thief.net.send(JSON.stringify({ t: 'hello', v: PROTO, name: 'thief', pid: 'p2', tok: 'wrong' }));
  await tick();
  assert.equal(got[0].why, 'token');
  assert.equal(t.host.players.get('p2').conn, false);
});

test('dropped player is removed after the grace period; match ends if too few remain', async () => {
  const t = setup({ clients: 1 });
  await startMatch(t);
  t.cs[0].link.drop(); await tick();
  assert.equal(t.host.phase, 'playing');
  t.clock.advance(DEFAULTS.graceMs + 1);
  await tick();
  assert.equal(t.host.players.size, 1);
  assert.equal(t.host.phase, 'ended');
  assert.equal(t.host.endReason, 'not-enough-players');
});

test('in the lobby a dropped player can rejoin within grace, ready resets', async () => {
  const t = setup({ clients: 1 });
  await joinAll(t);
  t.cs[0].sess.setReady(true); await tick();
  t.cs[0].link.drop(); await tick();
  assert.equal(t.host.canStart(), false);
  t.cs[0].link.connect(); await tick();
  assert.equal(t.cs[0].sess.pid, 'p2');
  assert.equal(t.cs[0].sess.meInfo.ready, false, 'must press READY again after reconnecting');
});

test('same player connecting twice: old connection is replaced', async () => {
  const t = setup({ clients: 1 });
  await joinAll(t);
  const sess = t.cs[0].sess;
  const second = t.hub.clientNet();
  second.connect();
  second.net.send(JSON.stringify({ t: 'hello', v: PROTO, name: 'x', pid: sess.pid, tok: sess.tok }));
  await tick();
  assert.equal(t.cs[0].link.connected, false, 'old link kicked');
  assert.equal(t.host.players.size, 2);
  assert.equal(t.host.players.get('p2').conn, true);
});

test('player leaving (bye) frees the slot immediately', async () => {
  const t = setup({ clients: 1 });
  await joinAll(t);
  t.cs[0].sess.leave();
  await tick();
  assert.equal(t.host.players.size, 1);
});

test('host closes the room: clients are told', async () => {
  const t = setup({ clients: 1 });
  await joinAll(t);
  let closed = false;
  t.cs[0].sess.on('closed', () => { closed = true; });
  t.host.close();
  await tick();
  assert.ok(closed);
});

test('client ignores stale / duplicated snapshots', async () => {
  const t = setup({ clients: 1 });
  await joinAll(t);
  const s = t.cs[0].sess;
  const newer = s.snap.seq;
  s._line(JSON.stringify({ t: 'snap', seq: newer - 1, phase: 'playing', players: [] }));
  assert.equal(s.snap.seq, newer);
  assert.notEqual(s.phase, 'playing');
});

test('marker consent: a marker hit on a player who did not opt in is refused (manual lock still works)', async () => {
  const t = setup({ rng: () => 0.5 });
  await startMatch(t);
  const a = t.cs[0].sess, b = t.cs[1].sess;
  const blocked = [];
  a.on('event', (e) => { if (e.k === 'blocked') blocked.push(e); });

  assert.equal(b.meInfo.marker, false, 'markers are off by default');
  a.fire('p3', 'marker'); await tick();
  assert.equal(b.meInfo.hp, 100, 'no damage without consent');
  assert.equal(blocked[0]?.reason, 'consent');

  t.clock.advance(300);
  b.setMarker(true); await tick();
  assert.equal(a.snap.players.find((p) => p.pid === 'p3').marker, true, 'consent visible to everyone');
  a.fire('p3', 'marker'); await tick();
  assert.equal(b.meInfo.hp, 65);

  t.clock.advance(300);
  b.setMarker(false); await tick();
  a.fire('p3', 'marker'); await tick();
  assert.equal(b.meInfo.hp, 65, 'withdrawing consent takes effect immediately');
  t.clock.advance(300);
  a.fire('p3', 'lock'); await tick();
  assert.equal(b.meInfo.hp, 30, 'manual lock is for room members and needs no marker');
});

test('marker consent survives a reconnect', async () => {
  const t = setup({ clients: 1 });
  await joinAll(t);
  t.cs[0].sess.setMarker(true); await tick();
  t.cs[0].link.drop(); await tick();
  t.cs[0].link.connect(); await tick();
  assert.equal(t.cs[0].sess.meInfo.marker, true);
});

test('abilities: loadout validated, shield blocks damage, flash blinds opponents, cooldowns enforced by host', async () => {
  const t = setup({ rng: () => 0, clients: 2 });
  await joinAll(t);
  const [a, b] = t.cs.map((c) => c.sess);
  a.setLoadout(['flash', 'shield', 'overclock', 'bogus', 'flash']); await tick();
  assert.deepEqual(t.host.players.get('p2').lo, ['flash', 'shield'], 'max 2, valid, unique');
  b.setLoadout(['shield']); await tick();
  t.cs.forEach((c) => c.sess.setReady(true)); await tick();
  t.host.startMatch(); t.clock.advance(DEFAULTS.countdownMs); await tick();
  // not in loadout -> refused
  t.cs[0].link.net.send(JSON.stringify({ t: 'ab', id: 'overclock' })); await tick();
  assert.equal(t.host.players.get('p2').abReady.overclock, undefined);
  // lobby-only loadout change
  t.cs[0].link.net.send(JSON.stringify({ t: 'lo', lo: ['overclock'] })); await tick();
  assert.deepEqual(t.host.players.get('p2').lo, ['flash', 'shield']);
  // shield: p3 shields then p2 cannot hurt p3
  const evs = []; b.on && b.on('event', (e) => evs.push(e));
  assert.equal(b.useAbility('shield'), true); await tick();
  t.clock.advance(DEFAULTS.invulnMs + 1);
  t.clock.advance(300);
  a.fire('p3'); await tick();
  assert.equal(t.host.players.get('p3').hp, 100, 'shielded');
  // shield cooldown
  t.cs[1].link.net.send(JSON.stringify({ t: 'ab', id: 'shield' })); await tick();
  assert.ok(t.host.players.get('p3').abReady.shield > t.clock.now());
  // flash: p2 flashes -> p3 cannot fire; host (p1) too
  t.clock.advance(DEFAULTS.shieldMs);
  assert.equal(a.useAbility('flash'), true); await tick();
  t.clock.advance(300);
  b.fire('p2'); await tick();
  assert.equal(t.host.players.get('p2').hp, 100, 'flashed shooter cannot fire');
  t.host.fire('p2'); await tick();
  assert.equal(t.host.players.get('p2').hp, 100, 'host flashed too');
  t.clock.advance(DEFAULTS.flashMs);
  b.fire('p2'); await tick();
  assert.equal(t.host.players.get('p2').hp, 70, 'flash wore off');
});

test('overclock shortens the fire delay', async () => {
  const t = setup({ rng: () => 0, clients: 1 });
  await joinAll(t);
  const a = t.cs[0].sess;
  a.setLoadout(['overclock']); await tick();
  t.cs[0].sess.setReady(true); await tick();
  t.host.startMatch(); t.clock.advance(DEFAULTS.countdownMs); await tick();
  t.clock.advance(DEFAULTS.invulnMs);
  const raw = JSON.stringify({ t: 'fire', shot: 1, target: 'p1', via: 'lock' });
  assert.equal(a.useAbility('overclock'), true); await tick();
  t.cs[0].link.net.send(raw); await tick();
  t.clock.advance(DEFAULTS.overclockFireMs + 1);
  t.cs[0].link.net.send(raw); await tick();
  assert.equal(t.host.me.hp, 40, 'two shots within 250ms while overclocked');
});
