// Camera + AR marker helpers. Everything here stays on the phone:
//  - the rear camera is only shown on the player's own screen, never sent anywhere;
//  - nothing tries to recognise people. A "hit" needs either a REAL STRIKE marker (a QR the target chose to
//    show, see docs/PRIVACY.md) or the shooter manually locking a room member;
//  - frames are decoded only when the player presses FIRE (or while the join-QR scanner is open), so there is
//    no continuous image processing draining the battery.

export const markerPayload = (mk, pid) => `RSM1|${mk}|${pid}`;

export function parseMarker(text) {
  if (typeof text !== 'string') return null;
  const f = text.split('|');
  if (f.length !== 3 || f[0] !== 'RSM1' || !/^[a-z0-9]{3,12}$/i.test(f[1]) || !/^p\d{1,3}$/.test(f[2])) return null;
  return { mk: f[1], pid: f[2] };
}

// ---- player colours: a second, consent-based way to tell players apart (no faces, no recognition of people) ----
// Each player in a room gets one strong colour. A player may show it (a full-screen colour on a phone, or something
// they wear). The crosshair only reacts to a large patch of exactly that colour.
export const PLAYER_COLORS = [
  { name: 'Red', hue: 0, css: '#ff0000' },
  { name: 'Yellow', hue: 50, css: '#ffd400' },
  { name: 'Green', hue: 120, css: '#00e000' },
  { name: 'Blue', hue: 222, css: '#0050ff' },
  { name: 'Magenta', hue: 300, css: '#e000e0' },
];
export const colorIndexOfPid = (pid) => { const n = parseInt(String(pid).replace(/\D/g, ''), 10); return Number.isFinite(n) && n > 0 ? (n - 1) % PLAYER_COLORS.length : 0; };

/** RGBA pixels -> { idx, share } of the player colour that clearly dominates, or null. Skin, walls, sky, grey: ignored (low saturation). */
export function classifyColor(data, w, h, tolDeg = 22) {
  const counts = new Array(PLAYER_COLORS.length).fill(0);
  const total = w * h;
  for (let i = 0; i < total; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const d = mx - mn;
    if (mx < 90 || d / mx < 0.55) continue; // too dark or not saturated enough
    let hue;
    if (mx === r) hue = ((g - b) / d) % 6; else if (mx === g) hue = (b - r) / d + 2; else hue = (r - g) / d + 4;
    hue = (hue * 60 + 360) % 360;
    let best = -1, bd = 999;
    for (let k = 0; k < PLAYER_COLORS.length; k++) {
      const dd = Math.min(Math.abs(hue - PLAYER_COLORS[k].hue), 360 - Math.abs(hue - PLAYER_COLORS[k].hue));
      if (dd < bd) { bd = dd; best = k; }
    }
    if (bd <= tolDeg) counts[best]++;
  }
  let top = 0;
  for (let k = 1; k < counts.length; k++) if (counts[k] > counts[top]) top = k;
  const second = Math.max(0, ...counts.filter((_, k) => k !== top));
  const share = counts[top] / total;
  return share >= 0.2 && counts[top] >= 2 * second ? { idx: top, share } : null;
}

/** Whole camera view at low resolution, for tracking colours (RGBA pixels). */
export function frameOf(cam, w = 320, h = 180) {
  const v = cam.video;
  if (!cam.stream || !v.videoWidth) return null;
  if (!cam.trk) cam.trk = document.createElement('canvas');
  if (cam.trk.width !== w) { cam.trk.width = w; cam.trk.height = h; }
  const ctx = cam.trk.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(v, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}
/** Small square at the centre of the view (what the player points at while teaching a clothing colour). */
export function patchOf(cam, frac = 0.35, size = 64) {
  const v = cam.video;
  if (!cam.stream || !v.videoWidth) return null;
  const side = Math.min(v.videoWidth, v.videoHeight) * frac;
  if (!cam.pch) cam.pch = document.createElement('canvas');
  if (cam.pch.width !== size) { cam.pch.width = size; cam.pch.height = size; }
  const ctx = cam.pch.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size);
}

export class Camera {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.work = null; // one reusable canvas: no per-frame allocations
  }

  async start() {
    if (this.stream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no-camera-api');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
    });
    this.video.srcObject = this.stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play();
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  get active() { return !!this.stream; }

  /**
   * Looks for a QR code in the centre of the current frame (where the crosshair is).
   * frac = part of the shorter side to analyse; returns the decoded text or null.
   */
  decodeCentre(frac = 0.6, size = 320) {
    const jsQR = globalThis.jsQR;
    const v = this.video;
    if (!jsQR || !this.stream || !v.videoWidth) return null;
    const side = Math.min(v.videoWidth, v.videoHeight) * frac;
    const sx = (v.videoWidth - side) / 2;
    const sy = (v.videoHeight - side) / 2;
    return this._decode(sx, sy, side, side, size);
  }

  /** Dominant player colour in a small square at the crosshair, or null. */
  centreColor(frac = 0.3, size = 40) {
    const v = this.video;
    if (!this.stream || !v.videoWidth) return null;
    const side = Math.min(v.videoWidth, v.videoHeight) * frac;
    if (!this.work) this.work = document.createElement('canvas');
    if (this.work.width !== size) this.work.width = size;
    if (this.work.height !== size) this.work.height = size;
    const ctx = this.work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, size, size);
    return classifyColor(ctx.getImageData(0, 0, size, size).data, size, size);
  }

  /** Whole frame, used by the join-by-QR scanner. */
  decodeFrame(maxSide = 480) {
    const jsQR = globalThis.jsQR;
    const v = this.video;
    if (!jsQR || !this.stream || !v.videoWidth) return null;
    return this._decode(0, 0, v.videoWidth, v.videoHeight, maxSide);
  }

  _decode(sx, sy, sw, sh, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    if (!this.work) this.work = document.createElement('canvas');
    if (this.work.width !== w) this.work.width = w;
    if (this.work.height !== h) this.work.height = h;
    const ctx = this.work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(this.video, sx, sy, sw, sh, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const res = globalThis.jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
    return res ? res.data : null;
  }
}

/** SVG markup of a QR code (qrcode-generator is vendored at build time), or '' when the library is missing. */
export function qrSvg(text, margin = 2) {
  const qrcode = globalThis.qrcode;
  if (!qrcode) return '';
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + margin},${r + margin}h1v1h-1z`;
  const size = n + margin * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
