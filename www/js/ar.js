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
