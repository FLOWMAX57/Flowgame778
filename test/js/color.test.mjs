import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyColor, PLAYER_COLORS, colorIndexOfPid } from '../../www/js/ar.js';

const N = 40 * 40;
function fill(fn) { const d = new Uint8ClampedArray(N * 4); for (let i = 0; i < N; i++) { const [r, g, b] = fn(i); d.set([r, g, b, 255], i * 4); } return d; }
const hex = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const jitter = (rgb, a) => rgb.map((v) => Math.max(0, Math.min(255, v + (rnd() - 0.5) * a)));

test('each player colour is recognised, also dimmer and noisy (camera exposure)', () => {
  PLAYER_COLORS.forEach((c, idx) => {
    const base = hex(c.css);
    for (const k of [1, 0.75, 0.55]) {
      const d = fill(() => jitter(base.map((v) => v * k), 40));
      const r = classifyColor(d, 40, 40);
      assert.ok(r && r.idx === idx, `${c.name} at brightness ${k}`);
    }
  });
});
test('a colour covering only part of the crosshair still counts, a speck does not', () => {
  const red = hex(PLAYER_COLORS[0].css);
  const part = fill((i) => (i % 100 < 40 ? red : [90, 90, 95]));      // 40% red, rest grey
  assert.equal(classifyColor(part, 40, 40).idx, 0);
  const speck = fill((i) => (i % 100 < 8 ? red : [90, 90, 95]));      // 8%
  assert.equal(classifyColor(speck, 40, 40), null);
});
test('skin, walls, sky, grey, white and black never count', () => {
  for (const rgb of [[240, 200, 170], [200, 150, 120], [180, 180, 180], [255, 255, 255], [10, 10, 10], [200, 220, 240], [235, 225, 205]]) {
    assert.equal(classifyColor(fill(() => jitter(rgb, 20)), 40, 40), null, rgb.join());
  }
});
test('two player colours at once is ambiguous: no lock', () => {
  const a = hex(PLAYER_COLORS[0].css), b = hex(PLAYER_COLORS[3].css);
  assert.equal(classifyColor(fill((i) => (i % 2 ? a : b)), 40, 40), null);
});
test('pid -> colour is stable and spreads players', () => {
  assert.deepEqual(['p1', 'p2', 'p3', 'p4'].map(colorIndexOfPid), [0, 1, 2, 3]);
  assert.equal(new Set(['p1', 'p2', 'p3', 'p4', 'p5'].map(colorIndexOfPid)).size, 5);
});
