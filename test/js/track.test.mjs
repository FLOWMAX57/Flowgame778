import test from 'node:test';
import assert from 'node:assert/strict';
import { findBlobs, Enroller, learntSig, paletteSig, rgb2hsv, frameToScreen, crosshairOn } from '../../www/js/track.js';

const W = 320, H = 180;
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function frame(bg, patches = []) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c = bg;
    for (const p of patches) if (x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h) c = p.c;
    const j = (rnd() - 0.5) * 30, i = (y * W + x) * 4;
    d[i] = Math.max(0, Math.min(255, c[0] + j)); d[i + 1] = Math.max(0, Math.min(255, c[1] + j)); d[i + 2] = Math.max(0, Math.min(255, c[2] + j)); d[i + 3] = 255;
  }
  return d;
}
const WALL = [200, 190, 175], BLUE_SHIRT = [30, 70, 160], RED_SHIRT = [170, 30, 40], GREEN = [40, 150, 70];

test('learn a shirt colour from noisy frames, then find that shirt anywhere with its box', () => {
  const en = new Enroller();
  for (let f = 0; f < 40; f++) {
    const k = 0.7 + rnd() * 0.5; // exposure changes
    en.addFrame(frame(WALL, [{ x: 100, y: 40, w: 120, h: 100, c: BLUE_SHIRT.map((v) => v * k) }]), W, H);
  }
  const r = en.result();
  assert.ok(r.ok, r.reason);
  const [h] = rgb2hsv(...BLUE_SHIRT);
  assert.ok(Math.abs(r.sig.h - h) < 8, 'hue learnt ' + r.sig.h + ' vs ' + h);
  const sigs = [{ pid: 'p2', ...learntSig(r.sig.h, r.sig.s, r.sig.v) }];
  // the player moved to the far left, smaller
  const blobs = findBlobs(frame(WALL, [{ x: 20, y: 60, w: 30, h: 50, c: BLUE_SHIRT }]), W, H, sigs);
  assert.equal(blobs.length, 1);
  assert.equal(blobs[0].pid, 'p2');
  assert.ok(blobs[0].x < 0.15 && blobs[0].x > 0.03 && blobs[0].w > 0.07 && blobs[0].w < 0.14, JSON.stringify(blobs[0]));
});
test('two players, two shirts: each box belongs to the right player; a third colour is ignored', () => {
  const sigs = [{ pid: 'p2', ...learntSig(...(() => { const a = rgb2hsv(...BLUE_SHIRT); return [a[0], a[1], a[2]]; })()) }, { pid: 'p3', ...learntSig(...(() => { const a = rgb2hsv(...RED_SHIRT); return [a[0], a[1], a[2]]; })()) }];
  const blobs = findBlobs(frame(WALL, [{ x: 10, y: 50, w: 40, h: 60, c: BLUE_SHIRT }, { x: 250, y: 50, w: 40, h: 60, c: RED_SHIRT }, { x: 130, y: 10, w: 40, h: 40, c: GREEN }]), W, H, sigs);
  const by = Object.fromEntries(blobs.map((b) => [b.pid, b]));
  assert.ok(by.p2 && by.p3 && blobs.length === 2);
  assert.ok(by.p2.x < 0.3 && by.p3.x > 0.7);
});
test('nothing in view -> no boxes; tiny speck ignored', () => {
  const sigs = [{ pid: 'p2', ...learntSig(...rgb2hsv(...BLUE_SHIRT)) }];
  assert.equal(findBlobs(frame(WALL), W, H, sigs).length, 0);
  assert.equal(findBlobs(frame(WALL, [{ x: 50, y: 50, w: 3, h: 3, c: BLUE_SHIRT }]), W, H, sigs).length, 0);
});
test('clothes that cannot be tracked are refused with a reason', () => {
  const tryColor = (c, bg = [90, 120, 90]) => { const e = new Enroller(); for (let f = 0; f < 30; f++) e.addFrame(frame(bg, [{ x: 60, y: 20, w: 200, h: 140, c }]), W, H); return e.result(); };
  assert.equal(tryColor([20, 20, 22], WALL).reason, 'view');     // black
  assert.equal(tryColor([245, 245, 245], WALL).reason, 'view');  // white
  assert.equal(tryColor([128, 128, 130], WALL).reason, 'view');  // grey
  assert.equal(tryColor([225, 170, 135], WALL).reason, 'skin');  // skin-like (orange, low saturation)
});
test('a wandering view (colours change every frame) is "unstable"', () => {
  const e = new Enroller(); const cols = [BLUE_SHIRT, RED_SHIRT, GREEN];
  for (let f = 0; f < 30; f++) e.addFrame(frame(WALL, [{ x: 40, y: 20, w: 240, h: 140, c: cols[f % 3] }]), W, H);
  assert.equal(e.result().ok, false);
});
test('preset palette colours work without calibration', () => {
  const sigs = [{ pid: 'p1', ...paletteSig(0) }, { pid: 'p2', ...paletteSig(3) }];
  const blobs = findBlobs(frame(WALL, [{ x: 30, y: 30, w: 40, h: 40, c: [255, 0, 0] }, { x: 200, y: 90, w: 40, h: 40, c: [0, 80, 255] }]), W, H, sigs);
  assert.deepEqual(blobs.map((b) => b.pid).sort(), ['p1', 'p2']);
});
test('screen mapping (object-fit: cover) and crosshair zone', () => {
  const s = frameToScreen({ x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, 1280, 720, 800, 360);
  assert.ok(Math.abs(s.x - 400) < 1 && Math.abs(s.y - 180) < 1);
  assert.ok(crosshairOn({ x: 380, y: 160, w: 30, h: 30 }, 800, 360));
  assert.ok(!crosshairOn({ x: 20, y: 160, w: 30, h: 30 }, 800, 360));
});
