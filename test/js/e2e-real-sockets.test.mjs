// END-TO-END over REAL TCP sockets: three separate JVM processes (host + 2 phones' transports),
// each talking through the real RsServer/RsClient, driving the real room.js game logic.
// Nothing here is simulated except that the three "phones" live on one machine (127.0.0.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HostSession, ClientSession } from '../../www/js/room.js';
import { hostBridge, clientBridge } from './bridge-net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const classes = join(root, 'build', 'e2e-classes');

function walk(d) {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.java') ? [p] : [];
  });
}

async function until(cond, ms = 8000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail('timed out waiting for: ' + what);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('real sockets: join, ready, start, fire, kill, reconnect, rejoin, end', { timeout: 60000 }, async () => {
  mkdirSync(classes, { recursive: true });
  execFileSync('javac', ['-d', classes, ...walk(join(root, 'android-native/core')), join(root, 'test/java/Bridge.java')],
    { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, JAVA_TOOL_OPTIONS: '', _JAVA_OPTIONS: '' } });

  const procs = [];
  try {
    // ---- host phone -------------------------------------------------------------------------
    const hb = hostBridge(classes);
    procs.push(hb);
    const port = await hb.ready;
    assert.ok(port > 0);
    const host = new HostSession(hb.net, {
      roomId: '7426', hostName: 'Player_One',
      opts: { countdownMs: 300, respawnMs: 300, invulnMs: 0, goalKills: 2, graceMs: 20000 },
    });

    // ---- two client phones --------------------------------------------------------------------
    const mkClient = (name, seed) => {
      const cb = clientBridge(classes, port);
      procs.push(cb);
      const sess = new ClientSession(cb.net, { name, roomId: '7426' });
      if (seed) { sess.pid = seed.pid; sess.tok = seed.tok; }
      return { cb, sess };
    };
    const A = mkClient('Player_Two');
    const B = mkClient('Player_Three');

    await until(() => A.sess.joined && B.sess.joined, 8000, 'both clients joined');
    assert.equal(host.players.size, 3);
    assert.equal(A.sess.snap.players.length, 3, 'roster synced to client A');
    assert.equal(B.sess.snap.players.length, 3, 'roster synced to client B');

    // ---- READY sync ---------------------------------------------------------------------------
    assert.equal(host.canStart(), false);
    A.sess.setReady(true);
    B.sess.setReady(true);
    await until(() => host.canStart(), 4000, 'ready states reached host');
    await until(() => A.sess.snap.players.every((p) => p.ready), 4000, 'ready states reached clients');

    // ---- match start sync -----------------------------------------------------------------------
    assert.ok(host.startMatch());
    await until(() => A.sess.phase === 'playing' && B.sess.phase === 'playing', 5000, 'match started on both clients');

    // ---- damage + HP sync -----------------------------------------------------------------------
    const hits = [];
    B.sess.on('event', (e) => { if (e.k === 'hit' && e.vic === B.sess.pid) hits.push(e); });
    B.sess.setMarker(true); // B consents to marker identification
    await until(() => A.sess.snap.players.find((p) => p.pid === B.sess.pid).marker === true, 3000, 'consent synced');
    assert.ok(A.sess.fire(B.sess.pid, 'marker'));
    await until(() => hits.length === 1, 4000, 'victim received hit event');
    assert.ok(hits[0].dmg >= 30 && hits[0].dmg <= 40);
    await until(() => B.sess.meInfo.hp === 100 - hits[0].dmg, 3000, 'victim hp synced');
    assert.equal(host.players.get(B.sess.pid).hp, 100 - hits[0].dmg);

    // ---- forced link drop: Java client must reconnect on its own and the slot must be kept -----
    const aPid = A.sess.pid;
    const aPeer = host.players.get(aPid).peer;
    const linkStates = [];
    A.sess.on('link', (s) => linkStates.push(s));
    hb.net.kick(aPeer); // host side closes the socket, like a router dropping the phone
    await until(() => host.players.get(aPid).conn === false || linkStates.includes('reconnecting'), 4000, 'drop noticed');
    await until(() => A.sess.link === 'connected' && host.players.get(aPid).conn === true, 8000, 'auto-reconnect + rejoin');
    assert.equal(A.sess.pid, aPid, 'same player slot after reconnect');
    assert.equal(host.players.size, 3, 'no duplicate player');
    assert.equal(A.sess.phase, 'playing', 'rejoined into the running match');

    // ---- kill: B dies (3 hits total), respawns ---------------------------------------------------
    for (let i = 0; i < 4 && !host.players.get(B.sess.pid).dead; i++) {
      await sleep(300);
      A.sess.fire(B.sess.pid, 'lock');
      await sleep(100);
    }
    await until(() => host.players.get(B.sess.pid).dead, 4000, 'B killed');
    await until(() => B.sess.meInfo.dead && A.sess.meInfo.kills === 1, 3000, 'kill visible on clients');
    await until(() => !B.sess.meInfo.dead && B.sess.meInfo.hp === 100, 4000, 'B respawned with full hp');

    // ---- phone B vanishes (process killed: no goodbye) -> host detects, slot kept --------------
    const bSeed = { pid: B.sess.pid, tok: B.sess.tok };
    B.cb.kill();
    await until(() => host.players.get(bSeed.pid).conn === false, 6000, 'host detected B gone');
    await until(() => A.sess.snap.players.find((p) => p.pid === bSeed.pid).conn === false, 3000, 'A was told B is offline');

    // ---- B comes back (new process, remembered token) --------------------------------------------
    const B2 = mkClient('Player_Three', bSeed);
    await until(() => host.players.get(bSeed.pid).conn === true, 8000, 'B rejoined');
    assert.equal(B2.sess.pid, bSeed.pid);
    assert.equal(host.players.size, 3);
    assert.equal(B2.sess.meInfo.deaths, 1, 'B kept its stats');
    assert.equal(B2.sess.phase, 'playing');

    // ---- finish: A reaches the kill goal -> match end synced ------------------------------------
    const ended = [];
    B2.sess.on('event', (e) => { if (e.k === 'end') ended.push(e); });
    for (let i = 0; i < 12 && host.phase === 'playing'; i++) {
      await sleep(320);
      A.sess.fire(bSeed.pid, 'lock');
    }
    await until(() => host.phase === 'ended', 6000, 'match ended on host');
    await until(() => B2.sess.phase === 'ended' && A.sess.phase === 'ended', 3000, 'end synced to clients');
    assert.equal(host.winner, aPid);
    assert.equal(ended[0]?.winner, aPid);
    assert.equal(ended[0]?.reason, 'goal');

    host.close();
  } finally {
    for (const p of procs) { try { p.kill(); } catch { /* already gone */ } }
  }
});
