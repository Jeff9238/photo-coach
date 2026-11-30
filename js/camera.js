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

  async start(deviceId) {
    this.stop();
    const size = { width: { ideal: 1920 }, height: { ideal: 1440 } }; // 4:3, like a normal photo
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
    this.stream = null; this.track = null; this.caps = {};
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
   * Take a photo. With fullQuality the browser's still-capture path is tried first
   * (higher resolution on Android); if that fails or stalls we save the preview frame.
   */
  async capture(fullQuality) {
    if (fullQuality && 'ImageCapture' in window && this.track) {
      try {
        const blob = await withTimeout(new ImageCapture(this.track).takePhoto(), 5000);
        if (blob && blob.size > 20000) return { blob, source: 'still' };
      } catch { /* fall through to the preview frame */ }
    }
    const v = this.video;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    canvas.getContext('2d').drawImage(v, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    return { blob, source: 'preview' };
  }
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
