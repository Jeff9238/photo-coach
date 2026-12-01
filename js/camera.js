// Camera access through the browser. Everything optional (zoom, brightness, full-quality
// stills) is feature-checked, because Chrome on Android and Safari on iPhone expose
// different controls.

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

export class Camera {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.track = null;
    this.caps = {};
    this.deviceId = null;
  }

  get active() { return !!this.track && this.track.readyState === 'live'; }

  /** True when the browser can take a separate full-resolution still (Chrome on Android). */
  get hasStillCapture() { return 'ImageCapture' in window; }

  /**
   * streamSize: preview size to ask for. Where the browser has no still capture (iPhone),
   * the saved photo is a preview frame, so this is also the photo size.
   */
  async start(deviceId, streamSize = { w: 1920, h: 1440 }) {
    this.stop();
    const size = { width: { ideal: streamSize.w }, height: { ideal: streamSize.h } }; // 4:3, like a normal photo
    const video = deviceId
      ? { deviceId: { exact: deviceId }, ...size }
      : { facingMode: { ideal: 'environment' }, ...size };
    this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    this.track = this.stream.getVideoTracks()[0];
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => {});
    this.caps = (this.track.getCapabilities && this.track.getCapabilities()) || {};
    this.deviceId = this.track.getSettings().deviceId || deviceId || null;
    return this;
  }

  stop() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null; this.track = null; this.caps = {}; this._photoCaps = undefined;
  }

  /** Largest still photo the camera offers, as { w, h }, or null when unknown. */
  async photoMax() {
    if (this._photoCaps !== undefined) return this._photoCaps;
    this._photoCaps = null;
    if (this.hasStillCapture && this.track) {
      try {
        const c = await new ImageCapture(this.track).getPhotoCapabilities();
        if (c.imageWidth && c.imageWidth.max && c.imageHeight && c.imageHeight.max) {
          this._photoCaps = { w: c.imageWidth.max, h: c.imageHeight.max };
        }
      } catch { /* not supported on this camera */ }
    }
    return this._photoCaps;
  }

  /** Rear cameras the browser lists. Labels are only filled in after permission is granted. */
  async listRearCameras() {
    const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const rear = all.filter((d) => !/front|user|selfie/i.test(d.label));
    return (rear.length ? rear : all).map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  }

  get zoomRange() {
    const z = this.caps.zoom;
    return z && typeof z.max === 'number' && z.max > z.min ? { min: z.min, max: z.max } : null;
  }

  get zoom() {
    const s = this.track && this.track.getSettings();
    return s && typeof s.zoom === 'number' ? s.zoom : 1;
  }

  async setZoom(value) {
    const r = this.zoomRange;
    if (!r) return false;
    const zoom = Math.min(r.max, Math.max(r.min, value));
    try { await this.track.applyConstraints({ advanced: [{ zoom }] }); return true; } catch { return false; }
  }

  get brightnessRange() {
    const e = this.caps.exposureCompensation;
    return e && typeof e.max === 'number' && e.max > e.min ? { min: e.min, max: e.max, step: e.step || 0.1 } : null;
  }

  async setBrightness(value) {
    if (!this.brightnessRange) return false;
    try { await this.track.applyConstraints({ advanced: [{ exposureCompensation: value }] }); return true; } catch { return false; }
  }

  /** Ask the camera to focus and meter at a point (0..1 in the frame). Not every phone honours it. */
  async meterAt(x, y) {
    if (!this.track) return false;
    const advanced = { pointsOfInterest: [{ x, y }] };
    if (Array.isArray(this.caps.focusMode) && this.caps.focusMode.includes('continuous')) advanced.focusMode = 'continuous';
    if (Array.isArray(this.caps.exposureMode) && this.caps.exposureMode.includes('continuous')) advanced.exposureMode = 'continuous';
    try { await this.track.applyConstraints({ advanced: [advanced] }); return true; } catch { return false; }
  }

  /**
   * Take a photo.
   *   megapixels: a number (12, 8, 3 ...) for roughly that size, null for the largest
   *   the camera offers, or 'preview' to save the preview frame (fastest).
   * The still-capture path is tried first; if it fails or stalls we save the preview frame.
   */
  async capture(megapixels) {
    const v = this.video;
    const previewPixels = v.videoWidth * v.videoHeight;
    if (megapixels !== 'preview' && this.hasStillCapture && this.track) {
      // Always ask for a size by name. Left to itself, takePhoto() on some phones returns
      // a photo no bigger than the live view.
      const attempts = [];
      const max = await this.photoMax();
      if (max) {
        const k = typeof megapixels === 'number' && megapixels * 1e6 < max.w * max.h ? Math.sqrt((megapixels * 1e6) / (max.w * max.h)) : 1;
        attempts.push({ imageWidth: Math.round(max.w * k), imageHeight: Math.round(max.h * k) });
      }
      attempts.push({});
      let best = null;
      for (const settings of attempts) {
        try {
          const blob = await withTimeout(new ImageCapture(this.track).takePhoto(settings), 8000);
          if (!blob || blob.size < 20000) continue;
          const size = await jpegSize(blob);
          const shot = { blob, source: 'still', size };
          if (!best || (size && best.size && size.w * size.h > best.size.w * best.size.h)) best = shot;
          // Good enough when it is clearly larger than the live view; otherwise try the next way.
          if (!size || size.w * size.h > previewPixels * 1.2 || megapixels !== null) break;
        } catch { /* try the next option, then the preview frame */ }
      }
      if (best) return best;
    }
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    canvas.getContext('2d').drawImage(v, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    return { blob, source: 'preview', size: { w: v.videoWidth, h: v.videoHeight } };
  }
}

/** Width and height of a JPEG, read from its header (no need to decode a 12 MP picture). */
export async function jpegSize(blob) {
  try {
    const d = new DataView(await blob.slice(0, 1024 * 1024).arrayBuffer());
    if (d.byteLength < 4 || d.getUint16(0) !== 0xffd8) return null;
    let i = 2;
    while (i + 9 < d.byteLength) {
      if (d.getUint8(i) !== 0xff) { i++; continue; }
      const marker = d.getUint8(i + 1);
      if (marker === 0xff) { i++; continue; }
      // Start-of-frame markers carry the picture size.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: d.getUint16(i + 5), w: d.getUint16(i + 7) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      i += 2 + d.getUint16(i + 2); // skip this segment (EXIF and its small thumbnail live in one)
    }
  } catch { /* fall through */ }
  return null;
}

/** Average brightness (0..255) of the frame, the face area and the top third. */
export class LightMeter {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 48; this.canvas.height = 64;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  read(video, faceBox) {
    const { width: w, height: h } = this.canvas;
    try { this.ctx.drawImage(video, 0, 0, w, h); } catch { return null; }
    const data = this.ctx.getImageData(0, 0, w, h).data;
    const luma = (i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    let sum = 0, skyClip = 0, skyN = 0;
    let fSum = 0, fN = 0, flSum = 0, flN = 0, frSum = 0, frN = 0;
    const fb = faceBox && {
      x0: Math.floor(faceBox.x * w), x1: Math.ceil((faceBox.x + faceBox.w) * w),
      y0: Math.floor(faceBox.y * h), y1: Math.ceil((faceBox.y + faceBox.h) * h),
    };
    const fMid = fb ? (fb.x0 + fb.x1) / 2 : 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const l = luma((y * w + x) * 4);
        sum += l;
        if (y < h / 3) { skyN++; if (l > 245) skyClip++; }
        if (fb && x >= fb.x0 && x < fb.x1 && y >= fb.y0 && y < fb.y1) {
          fSum += l; fN++;
          if (x < fMid) { flSum += l; flN++; } else { frSum += l; frN++; }
        }
      }
    }
    const n = w * h;
    const out = { mean: sum / n, skyClip: skyN ? skyClip / skyN : 0 };
    if (fN >= 4) {
      out.face = fSum / fN;
      out.background = (sum - fSum) / Math.max(1, n - fN);
      if (flN && frN) { out.faceLeft = flSum / flN; out.faceRight = frSum / frN; }
    }
    return out;
  }
}
