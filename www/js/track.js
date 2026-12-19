// Colour signatures: learn the colour of an opponent's clothing (or use a preset player colour) and find it anywhere in the
// camera frame. Pure functions: no DOM, so they are unit-tested. Only a few numbers (hue, saturation, brightness) are kept,
// never pictures, and nothing is recognised by face or body: grey / white / black / skin-tone clothing simply cannot be tracked.

export function rgb2hsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return [h, mx === 0 ? 0 : d / mx, mx / 255];
}
export const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

const PALETTE_HUES = [0, 50, 120, 222, 300];
/** Preset player colour (works without calibration, for a strongly coloured patch). */
export const paletteSig = (idx) => ({ h: PALETTE_HUES[idx % PALETTE_HUES.length], s: 0.8, v: 0.75, tolH: 22, tolS: 0.25, tolV: 0.4, minS: 0.5 });
/** Signature learnt from clothing. */
export const learntSig = (h, s, v) => ({ h, s, v, tolH: 16, tolS: 0.3, tolV: 0.35, minS: 0.25 });

function matches(h, s, v, sig) {
  return s >= sig.minS && hueDist(h, sig.h) <= sig.tolH && Math.abs(s - sig.s) <= sig.tolS && Math.abs(v - sig.v) <= sig.tolV;
}

/**
 * Finds, for every signature { pid, ...sig }, the largest connected patch of its colour.
 * Works on 4x4-pixel cells so camera noise does not matter. Boxes are fractions of the frame (0..1).
 */
export function findBlobs(data, w, h, sigs, { cell = 4, minFill = 0.35, minCells = 2 } = {}) {
  const cw = Math.floor(w / cell), ch = Math.floor(h / cell);
  const grid = new Int16Array(cw * ch).fill(-1);
  const cnt = new Uint16Array(sigs.length);
  const need = cell * cell * minFill;
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      cnt.fill(0);
      for (let y = 0; y < cell; y++) {
        let i = ((cy * cell + y) * w + cx * cell) * 4;
        for (let x = 0; x < cell; x++, i += 4) {
          const [hh, ss, vv] = rgb2hsv(data[i], data[i + 1], data[i + 2]);
          let best = -1, bd = 999;
          for (let k = 0; k < sigs.length; k++) {
            if (!matches(hh, ss, vv, sigs[k])) continue;
            const d = hueDist(hh, sigs[k].h);
            if (d < bd) { bd = d; best = k; }
          }
          if (best >= 0) cnt[best]++;
        }
      }
      let top = -1, tc = 0;
      for (let k = 0; k < sigs.length; k++) if (cnt[k] > tc) { tc = cnt[k]; top = k; }
      if (top >= 0 && tc >= need) grid[cy * cw + cx] = top;
    }
  }
  const seen = new Uint8Array(cw * ch);
  const best = new Map();
  const stack = [];
  for (let s0 = 0; s0 < grid.length; s0++) {
    if (grid[s0] < 0 || seen[s0]) continue;
    const k = grid[s0];
    let n = 0, x0 = cw, y0 = ch, x1 = 0, y1 = 0;
    stack.push(s0); seen[s0] = 1;
    while (stack.length) {
      const c = stack.pop();
      const x = c % cw, y = (c - x) / cw;
      n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
        const ni = ny * cw + nx;
        if (!seen[ni] && grid[ni] === k) { seen[ni] = 1; stack.push(ni); }
      }
    }
    if (n >= minCells && (!best.has(k) || best.get(k).cells < n)) {
      best.set(k, { pid: sigs[k].pid, x: (x0 * cell) / w, y: (y0 * cell) / h, w: ((x1 - x0 + 1) * cell) / w, h: ((y1 - y0 + 1) * cell) / h, cells: n });
    }
  }
  return [...best.values()];
}

/** Learns one clothing colour from ~10 s of frames pointed at it. */
export class Enroller {
  constructor() { this.sin = 0; this.cos = 0; this.sumS = 0; this.sumV = 0; this.n = 0; this.pixels = 0; this.frames = 0; this.hues = []; this.bins = new Float64Array(36); }
  addFrame(data, w, h) {
    const total = w * h;
    const fb = new Float64Array(36);
    let colored = 0;
    const store = [];
    for (let i = 0; i < total; i++) {
      const [hh, ss, vv] = rgb2hsv(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      if (ss < 0.3 || vv < 0.2) continue;
      colored++; fb[Math.floor(hh / 10) % 36]++;
      store.push(hh, ss, vv);
    }
    this.pixels += total; this.frames++;
    if (colored < total * 0.2) return; // not enough clothing in view this frame
    // dominant window of 3 bins this frame
    let bi = 0, bv = -1;
    for (let b = 0; b < 36; b++) { const v = fb[(b + 35) % 36] + fb[b] + fb[(b + 1) % 36]; if (v > bv) { bv = v; bi = b; } }
    if (bv < colored * 0.5) return; // mixed colours: ignore frame
    const centre = bi * 10 + 5;
    let fs = 0, fv = 0, fn = 0, fsin = 0, fcos = 0;
    for (let j = 0; j < store.length; j += 3) {
      if (hueDist(store[j], centre) <= 15) { const r = (store[j] * Math.PI) / 180; fsin += Math.sin(r); fcos += Math.cos(r); fs += store[j + 1]; fv += store[j + 2]; fn++; }
    }
    if (!fn) return;
    this.sin += fsin; this.cos += fcos; this.sumS += fs; this.sumV += fv; this.n += fn;
    this.hues.push((Math.atan2(fsin, fcos) * 180 / Math.PI + 360) % 360);
  }
  /** { ok, reason?, sig } ; reasons: 'view' (not enough colour in view), 'unstable', 'skin' */
  result() {
    if (this.hues.length < Math.max(8, this.frames * 0.4) || !this.n) return { ok: false, reason: 'view' };
    const h = (Math.atan2(this.sin, this.cos) * 180 / Math.PI + 360) % 360;
    const spread = Math.sqrt(this.hues.reduce((a, x) => a + hueDist(x, h) ** 2, 0) / this.hues.length);
    if (spread > 18) return { ok: false, reason: 'unstable' };
    const s = this.sumS / this.n, v = this.sumV / this.n;
    if (h >= 0 && h <= 45 && s < 0.65) return { ok: false, reason: 'skin' };
    return { ok: true, sig: { h, s, v }, spread };
  }
}

/** Maps a box in video fractions to screen pixels for a video shown with object-fit: cover. */
export function frameToScreen(b, vw, vh, W, H) {
  const sc = Math.max(W / vw, H / vh);
  const ox = (W - vw * sc) / 2, oy = (H - vh * sc) / 2;
  return { x: ox + b.x * vw * sc, y: oy + b.y * vh * sc, w: b.w * vw * sc, h: b.h * vh * sc };
}
/** Is the crosshair (screen centre) close enough to the tracked patch to count as aiming at that player? */
export function crosshairOn(box, W, H) {
  const cx = W / 2, cy = H / 2;
  const mx = Math.max(box.w * 1.5, W * 0.06), my = Math.max(box.h * 2.2, H * 0.1);
  const bx = box.x + box.w / 2, by = box.y + box.h / 2;
  return Math.abs(cx - bx) <= mx && Math.abs(cy - by) <= my;
}
