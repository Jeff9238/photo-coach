// Phone tilt from the motion sensor.
//   pitch: degrees the rear camera points above the horizon (negative = pointing down)
//   roll:  degrees the phone is rotated away from level, in -45..45
//
// Gravity is used instead of the orientation angles because those become unstable
// exactly when the phone is held upright, which is the normal shooting position.

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export class Tilt {
  constructor() {
    this.pitch = null; this.roll = null; this.available = false;
    this._g = null;
    this._onMotion = this._onMotion.bind(this);
  }

  /** Must be called from a tap: iPhone only grants sensor access inside a user gesture. */
  async start() {
    if (typeof DeviceMotionEvent === 'undefined') return false;
    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      try { if ((await DeviceMotionEvent.requestPermission()) !== 'granted') return false; } catch { return false; }
    }
    window.addEventListener('devicemotion', this._onMotion);
    return true;
  }

  stop() { window.removeEventListener('devicemotion', this._onMotion); }

  _onMotion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x === null || a.y === null || a.z === null) return;
    // The standard says the reading points "up" (upright phone: y = +9.8). iPhone reports the opposite sign.
    const sign = isIOS ? -1 : 1;
    const raw = { x: a.x * sign, y: a.y * sign, z: a.z * sign };
    const k = 0.18; // smoothing: hands shake
    this._g = this._g
      ? { x: this._g.x + k * (raw.x - this._g.x), y: this._g.y + k * (raw.y - this._g.y), z: this._g.z + k * (raw.z - this._g.z) }
      : raw;
    const g = this._g;
    const flat = Math.hypot(g.x, g.y);
    const total = Math.hypot(flat, g.z);
    if (total < 5 || total > 15) return; // moving hard, reading is not gravity
    this.available = true;
    this.pitch = -Math.atan2(g.z, flat) * (180 / Math.PI);
    if (flat > 3) {
      // Angle from the nearest screen edge, so it works in portrait and landscape alike.
      let deg = Math.atan2(g.x, g.y) * (180 / Math.PI);
      deg = ((deg % 90) + 90) % 90;
      this.roll = -(deg > 45 ? deg - 90 : deg);
    } else {
      this.roll = null; // camera pointing nearly straight up or down
    }
  }
}
