import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';
import { computeMetrics, evaluate, SHOT_NAMES } from './coach.js';
import { Camera, LightMeter } from './camera.js';
import { Tilt } from './sensors.js';
import { drawOverlay } from './overlay.js';
import { cueSvg } from './icons.js';
import { demoScene } from './demo.js';

const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has('demo');
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ---------- Settings (kept on this phone only) ----------
const DEFAULTS = {
  style: 'natural', goal: 'her', target: 'auto', heightCm: 160,
  grid: true, voice: false, vibrate: true, hud: true, hq: true, autosave: true,
  cameraId: null, lensBase: {},
};
const STORE_KEY = 'photocoach.settings.v1';
const settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); } catch { /* private mode */ }
const saveSettings = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* ignore */ } };

const LABELS = {
  style: { natural: 'Natural', longlegs: 'Long legs' },
  goal: { her: 'Her', place: 'Her + place' },
};
const STYLE_HINTS = {
  natural: 'True proportions: stand further back, zoom 2x, phone upright at her waist height.',
  longlegs: 'Longer legs: 1x lens, phone low, her toes near the bottom edge. Looks stylised.',
};

// ---------- Elements ----------
const app = $('app'), stage = $('stage'), frame = $('frame'), video = $('video'), overlay = $('overlay');
const coachText = $('coach-text'), coachIcon = $('coach-icon'), tipEl = $('tip'), hud = $('hud');
const octx = overlay.getContext('2d');

const camera = new Camera(video);
const tilt = new Tilt();
const meter = new LightMeter();
let landmarker = null;
let rearCameras = [];
let running = false;

// ---------- Pose model ----------
async function loadModel() {
  const base = new URL('../vendor/mediapipe/', import.meta.url).href;
  const fileset = await FilesetResolver.forVisionTasks(base + 'wasm');
  const make = (delegate) =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: base + 'pose_landmarker_full.task', delegate },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
  try { return await make('GPU'); } catch { return make('CPU'); }
}
const modelReady = DEMO ? Promise.resolve(null) : loadModel();
modelReady.catch(() => {}); // reported when the user presses Start

// ---------- Layout: the preview box always has the exact shape of the photo ----------
function layout() {
  const sw = stage.clientWidth, sh = stage.clientHeight;
  if (!sw || !sh) return;
  const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : sw > sh ? 4 / 3 : 3 / 4;
  let w = sw, h = sw / aspect;
  if (h > sh) { h = sh; w = sh * aspect; }
  frame.style.width = `${Math.round(w)}px`;
  frame.style.height = `${Math.round(h)}px`;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr);
}
new ResizeObserver(layout).observe(stage);
video.addEventListener('loadedmetadata', layout);
video.addEventListener('resize', layout);

// ---------- Settings UI ----------
function refreshSettingsUI() {
  document.querySelectorAll('.seg[data-setting]').forEach((seg) => {
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(settings[seg.dataset.setting] === b.dataset.value)));
  });
  document.querySelectorAll('input[type="checkbox"][data-setting]').forEach((c) => { c.checked = !!settings[c.dataset.setting]; });
  $('btn-style').textContent = LABELS.style[settings.style];
  $('btn-goal').textContent = LABELS.goal[settings.goal];
  $('style-hint').textContent = STYLE_HINTS[settings.style];
  $('set-height').value = settings.heightCm;
  hud.hidden = !settings.hud;
}
function setSetting(key, value) {
  settings[key] = value; saveSettings(); refreshSettingsUI();
  shown.key = null; // re-announce with the new rules
}
document.querySelectorAll('.seg[data-setting]').forEach((seg) => {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (b) setSetting(seg.dataset.setting, b.dataset.value);
  });
});
document.querySelectorAll('input[type="checkbox"][data-setting]').forEach((c) => {
  c.addEventListener('change', () => setSetting(c.dataset.setting, c.checked));
});
$('btn-style').addEventListener('click', () => setSetting('style', settings.style === 'natural' ? 'longlegs' : 'natural'));
$('btn-goal').addEventListener('click', () => setSetting('goal', settings.goal === 'her' ? 'place' : 'her'));
$('set-height').addEventListener('change', (e) => {
  const v = Number(e.target.value);
  if (v >= 120 && v <= 200) setSetting('heightCm', v); else refreshSettingsUI();
});
$('btn-settings').addEventListener('click', () => { $('sheet').hidden = false; });
$('btn-sheet-close').addEventListener('click', () => { $('sheet').hidden = true; });
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').hidden = true; });

// ---------- Zoom, brightness, camera choice ----------
const lensBase = () => Number(settings.lensBase[camera.deviceId] || 1);
const effectiveZoom = () => (DEMO ? demoZoom : camera.zoom * lensBase());
let demoZoom = 2;

function buildZoomChips() {
  const box = $('zooms'); box.innerHTML = '';
  const range = DEMO ? { min: 1, max: 3 } : camera.zoomRange;
  if (!range) return;
  const base = DEMO ? 1 : lensBase();
  const steps = [0.6, 1, 2, 3, 5].filter((z) => z / base >= range.min - 0.02 && z / base <= range.max + 0.02);
  if (!steps.some((z) => Math.abs(z - base) < 0.05)) steps.push(base);
  steps.sort((a, b) => a - b);
  for (const z of steps) {
    const b = document.createElement('button');
    b.className = 'chip'; b.textContent = `${z}x`; b.dataset.zoom = z;
    b.addEventListener('click', async () => {
      if (DEMO) demoZoom = z; else await camera.setZoom(z / base);
      markZoom();
    });
    box.append(b);
  }
  markZoom();
}
function markZoom() {
  const now = effectiveZoom();
  let best = null, bestDiff = Infinity;
  $('zooms').querySelectorAll('button').forEach((b) => {
    const d = Math.abs(Number(b.dataset.zoom) - now);
    if (d < bestDiff) { best = b; bestDiff = d; }
    b.setAttribute('aria-pressed', 'false');
  });
  if (best && bestDiff < 0.26) best.setAttribute('aria-pressed', 'true');
}

function buildBrightness() {
  const r = camera.brightnessRange;
  $('brightness-row').hidden = !r; $('row-brightness').hidden = !r;
  if (!r) return;
  for (const el of [$('brightness'), $('set-brightness')]) {
    el.min = r.min; el.max = r.max; el.step = r.step; el.value = 0;
    el.oninput = () => {
      camera.setBrightness(Number(el.value));
      $('brightness').value = el.value; $('set-brightness').value = el.value;
    };
  }
}

async function buildCameraList() {
  rearCameras = await camera.listRearCameras().catch(() => []);
  const sel = $('set-camera');
  sel.innerHTML = rearCameras.map((c, i) => `<option value="${c.id}">${c.label.replace(/[<>&"]/g, '') || `Camera ${i + 1}`}</option>`).join('');
  sel.value = camera.deviceId || '';
  $('row-camera').hidden = rearCameras.length < 2;
  $('btn-flip').style.visibility = rearCameras.length < 2 ? 'hidden' : 'visible';
  $('set-lens').value = String(lensBase());
}
async function switchCamera(id) {
  try {
    await camera.start(id);
    settings.cameraId = camera.deviceId; saveSettings();
  } catch {
    await camera.start(null).catch(() => {});
  }
  afterCameraStart();
}
function afterCameraStart() {
  layout(); buildZoomChips(); buildBrightness();
  $('set-camera').value = camera.deviceId || '';
  $('set-lens').value = String(lensBase());
}
$('set-camera').addEventListener('change', (e) => switchCamera(e.target.value));
$('btn-flip').addEventListener('click', () => {
  if (rearCameras.length < 2) return;
  const i = rearCameras.findIndex((c) => c.id === camera.deviceId);
  switchCamera(rearCameras[(i + 1) % rearCameras.length].id);
});
$('set-lens').addEventListener('change', (e) => {
  if (camera.deviceId) { settings.lensBase[camera.deviceId] = Number(e.target.value); saveSettings(); }
  buildZoomChips();
});

// Tap the preview to focus and set brightness on that spot.
frame.addEventListener('click', (e) => {
  if (!running || DEMO) return;
  const r = frame.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  camera.meterAt(x, y);
  const ring = $('focus-ring');
  ring.style.left = `${x * 100}%`; ring.style.top = `${y * 100}%`;
  ring.classList.remove('on'); void ring.offsetWidth; ring.classList.add('on');
});

// ---------- Coaching display ----------
// An instruction must hold for a moment before it is shown, so the banner does not flicker.
const candidate = { key: null, since: 0 };
const shown = { key: null };
let lastSpoken = { text: '', at: 0 };
const HOLD = { search: 900, ready: 650, fix: 380 };

function present(result, now) {
  const top = result.state === 'fix' ? result.fixes[0] : null;
  const key = top ? top.id : result.state;
  if (key !== candidate.key) { candidate.key = key; candidate.since = now; }
  if (key === shown.key || now - candidate.since < HOLD[result.state]) return;
  shown.key = key;
  app.dataset.state = result.state;
  if (top) {
    coachText.textContent = top.text; coachIcon.innerHTML = cueSvg(top.cue); speak(top.say);
  } else if (result.state === 'ready') {
    coachText.textContent = 'Good. Take the shot.'; coachIcon.innerHTML = cueSvg('ok'); speak('Good. Take the shot.');
    if (settings.vibrate && navigator.vibrate) navigator.vibrate(40);
  } else {
    coachText.textContent = 'Point the camera at her.'; coachIcon.innerHTML = cueSvg('search');
  }
}

function speak(text) {
  if (!settings.voice || !('speechSynthesis' in window)) return;
  const now = performance.now();
  if (text === lastSpoken.text && now - lastSpoken.at < 6000) return;
  lastSpoken = { text, at: now };
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US'; u.rate = 1.05;
  speechSynthesis.speak(u);
}

// Tips sit under the banner. Each one shows for a while, then rests so the next can appear.
const tipState = { id: null, since: 0, rest: new Map() };
function presentTip(result, now) {
  const next = result.state === 'search' ? null : result.tips.find((t) => (tipState.rest.get(t.id) || 0) < now);
  if (tipState.id && (!next || next.id !== tipState.id || now - tipState.since > 9000)) {
    if (now - tipState.since > 9000) tipState.rest.set(tipState.id, now + 30000);
    tipState.id = null;
  }
  if (!tipState.id && next && (tipState.rest.get(next.id) || 0) < now) {
    tipState.id = next.id; tipState.since = now; tipEl.textContent = next.text;
  }
  tipEl.hidden = !tipState.id;
}

function updateHud(m, ctx) {
  if (!settings.hud) return;
  const parts = [];
  if (m.person) {
    parts.push(SHOT_NAMES[m.shot]);
    if (m.distanceM) parts.push(`about ${m.distanceM < 10 ? m.distanceM.toFixed(1) : Math.round(m.distanceM)} m`);
  }
  if (typeof ctx.pitch === 'number') parts.push(`tilt ${ctx.pitch > 0 ? '+' : ''}${Math.round(ctx.pitch)}°`);
  parts.push(`${Math.round(ctx.zoom * 10) / 10}x`);
  hud.innerHTML = parts.map((p) => `<span>${p}</span>`).join('');
}

// ---------- Main loop ----------
let lastDetect = 0, lastLight = 0, light = null;
let smooth = null;      // landmarks smoothed over time to steady the markers
let lastMetrics = { person: false };

function smoothLandmarks(lm) {
  if (!lm) { smooth = null; return null; }
  if (!smooth) { smooth = lm.map((p) => ({ ...p })); return smooth; }
  const k = 0.55;
  for (let i = 0; i < lm.length; i++) {
    smooth[i].x += k * (lm[i].x - smooth[i].x);
    smooth[i].y += k * (lm[i].y - smooth[i].y);
    smooth[i].visibility = lm[i].visibility;
  }
  return smooth;
}

// In flex mode (Fold half-folded) the sensor may sit in the half lying flat, so tilt is not trusted.
const folded = () => !!(navigator.devicePosture && navigator.devicePosture.type === 'folded');

function tick() {
  if (!running) return;
  requestAnimationFrame(tick);
  const now = performance.now();
  if (now - lastDetect < 66) return;
  lastDetect = now;

  let landmarks = null, pitch = null, roll = null, zoom = 1;
  if (DEMO) {
    const s = demoScene(now);
    landmarks = s.landmarks; pitch = s.pitch; roll = s.roll; light = s.light; zoom = demoZoom;
  } else {
    if (video.readyState < 2 || !video.videoWidth) return;
    const res = landmarker.detectForVideo(video, now);
    landmarks = res.landmarks && res.landmarks[0] ? res.landmarks[0] : null;
    if (tilt.available && !folded()) { pitch = tilt.pitch; roll = tilt.roll; }
    zoom = effectiveZoom();
  }
  landmarks = smoothLandmarks(landmarks);

  const aspect = DEMO ? 0.75 : video.videoWidth / video.videoHeight;
  const ctx = { aspect, zoom, canZoom: $('zooms').childElementCount > 1, pitch, roll, subjectHeightM: settings.heightCm / 100, light };
  const m = computeMetrics(landmarks, ctx);
  lastMetrics = m;

  if (!DEMO && now - lastLight > 400) {
    lastLight = now;
    light = meter.read(video, m.person ? m.faceBox : null);
    ctx.light = light;
  }

  const result = evaluate(m, settings, ctx);
  present(result, now);
  presentTip(result, now);
  updateHud(m, ctx);
  const top = result.state === 'fix' ? result.fixes[0] : null;
  drawOverlay(octx, overlay.width, overlay.height, {
    landmarks, metrics: m, state: app.dataset.state, fixId: top && top.id === shown.key ? top.id : null, settings, roll,
  });
}

// ---------- Taking and saving photos ----------
let last = null, busy = false;
const shots = new Set();

function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function download(photo) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(photo.blob);
  a.href = url; a.download = photo.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function demoPhoto() {
  const c = document.createElement('canvas'); c.width = 600; c.height = 800;
  const g = c.getContext('2d'); g.fillStyle = '#1b222b'; g.fillRect(0, 0, 600, 800);
  g.fillStyle = '#fff'; g.font = '28px system-ui'; g.fillText('Practice mode photo', 150, 400);
  return { blob: await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)), source: 'preview' };
}
async function shoot() {
  if (busy || !running) return;
  busy = true;
  const flash = $('flash'); flash.classList.remove('on'); void flash.offsetWidth; flash.classList.add('on');
  const m = lastMetrics;
  try {
    const { blob } = DEMO ? await demoPhoto() : await camera.capture(settings.hq);
    if (!blob) throw new Error('no photo');
    if (last) URL.revokeObjectURL(last.url);
    last = { blob, name: `PhotoCoach_${stamp()}.jpg`, url: URL.createObjectURL(blob) };
    $('btn-thumb').style.backgroundImage = `url(${last.url})`; $('btn-thumb').disabled = false;
    if (settings.autosave) download(last);
    const kind = !m.person ? 'detail' : m.shot === 'full' ? 'full' : m.shot === 'close' ? 'close' : 'half';
    shots.add(kind); refreshShots();
  } catch {
    coachText.textContent = 'Could not take the photo. Try again.';
    shown.key = null;
  }
  busy = false;
}
function refreshShots() {
  document.querySelectorAll('#shotlist span').forEach((s) => s.classList.toggle('done', shots.has(s.dataset.shot)));
}
$('btn-shutter').addEventListener('click', shoot);
$('btn-reset-shots').addEventListener('click', () => { shots.clear(); refreshShots(); });
$('btn-thumb').addEventListener('click', () => {
  if (!last) return;
  $('review-img').src = last.url; $('review').hidden = false;
  const file = new File([last.blob], last.name, { type: 'image/jpeg' });
  $('btn-review-share').hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
});
$('btn-review-close').addEventListener('click', () => { $('review').hidden = true; });
$('btn-review-save').addEventListener('click', () => { if (last) download(last); });
$('btn-review-share').addEventListener('click', async () => {
  if (!last) return;
  try { await navigator.share({ files: [new File([last.blob], last.name, { type: 'image/jpeg' })] }); } catch { /* cancelled */ }
});

// ---------- Start ----------
function startError(err) {
  const name = err && err.name;
  if (!navigator.mediaDevices) return 'The camera only works on a secure (https) address.';
  if (name === 'NotAllowedError') return 'Camera access was blocked. Allow the camera for this site in the browser settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No rear camera was found on this device.';
  if (name === 'NotReadableError') return 'The camera is in use by another app. Close it and try again.';
  return `Could not start: ${(err && err.message) || 'unknown error'}.`;
}

let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not critical */ }
}
document.addEventListener('visibilitychange', () => { if (running && document.visibilityState === 'visible') keepAwake(); });

$('btn-start').addEventListener('click', async () => {
  const btn = $('btn-start'), err = $('start-error');
  btn.disabled = true; btn.textContent = 'Starting…'; err.hidden = true;
  try {
    await tilt.start(); // first, while we are still inside the tap (iPhone requirement)
    if (!DEMO) {
      if (!navigator.mediaDevices) throw new Error('insecure');
      try { await camera.start(settings.cameraId); } catch (e) {
        if (settings.cameraId && e.name !== 'NotAllowedError') await camera.start(null); else throw e;
      }
      btn.textContent = 'Loading coach…';
      landmarker = await modelReady;
      await buildCameraList();
    } else {
      frame.style.background = 'linear-gradient(#2a3442, #11151a)';
      $('btn-flip').style.visibility = 'hidden';
    }
    afterCameraStart();
    $('start').hidden = true;
    running = true;
    keepAwake();
    requestAnimationFrame(tick);
  } catch (e) {
    camera.stop();
    err.textContent = startError(e); err.hidden = false;
    btn.disabled = false; btn.textContent = 'Start camera';
  }
});

// ---------- Install as an app ----------
let installEvent = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function refreshInstall() {
  const can = !!installEvent && !standalone();
  $('btn-install').hidden = !can; $('btn-install-start').hidden = !can;
  $('install-hint').textContent = standalone()
    ? 'Installed: you are using the app version.'
    : can ? 'Install puts Photo Coach on your home screen and lets it open without the browser bars.'
    : IS_IOS ? 'To install on iPhone: tap Share, then "Add to Home Screen".'
    : 'To install: open the Chrome menu (⋮) and choose "Install app" or "Add to Home screen".';
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; refreshInstall(); });
window.addEventListener('appinstalled', () => { installEvent = null; refreshInstall(); });
async function install() {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice.catch(() => {});
  installEvent = null; refreshInstall();
}
$('btn-install').addEventListener('click', install);
$('btn-install-start').addEventListener('click', install);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

refreshSettingsUI();
refreshInstall();
layout();
coachIcon.innerHTML = cueSvg('search');
