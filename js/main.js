import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';
import { computeMetrics, evaluate, evaluateRecipe, pickSubject, recipeGhost, recipeZoom, RECIPES, SHOT_NAMES } from './coach.js';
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
  grid: true, voice: false, vibrate: true, hud: true, photoSize: 'max', autosave: true,
  cameraId: null, lensBase: {}, aiModel: 'claude-opus-5-5',
};
const STORE_KEY = 'photocoach.settings.v1';
const settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); } catch { /* private mode */ }
if (settings.hq === false) settings.photoSize = 'preview'; // setting from the first version
delete settings.hq;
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
      runningMode: 'VIDEO', numPoses: 3, // her, plus up to two people behind her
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
  $('set-ai-model').value = settings.aiModel;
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

// ---------- Shot recipes ----------
let recipe = null;        // id of the active recipe, or null for free coaching
let recipePos = 'middle'; // 'left' | 'middle' | 'right', or 'auto' for the diagonal recipe

// Small picture of the target position, drawn from the same numbers as the live outline.
function recipeThumb(id) {
  const box = '<rect x="1" y="1" width="28" height="38" rx="3" fill="#1d242c" stroke="#3a4450"/>';
  if (!id) return `<svg viewBox="0 0 30 40" aria-hidden="true">${box}<path d="M10.5 1v38M19.5 1v38M1 13.5h28M1 26.5h28" stroke="#55616e" stroke-width=".7"/></svg>`;
  const g = recipeGhost(id, null);
  const H = (g.bottom - g.top) * 40, cx = g.x * 30, top = g.top * 40;
  const r = g.headR ? g.headR * 40 : Math.min(0.075 * H, 3.4), bw = g.bodyW ? g.bodyW * 40 : g.wide * H;
  const line = g.line ? `<path d="M3 ${g.line * 40}h24" stroke="#ff7a59" stroke-width="1"/>` : '';
  return `<svg viewBox="0 0 30 40" aria-hidden="true">${box}<g fill="#f2f4f6"><circle cx="${cx}" cy="${top + r}" r="${r}"/><rect x="${cx - bw / 2}" y="${top + 2.4 * r}" width="${bw}" height="${Math.min(g.bottom * 40, 38.5) - top - 2.4 * r}" rx="${Math.min(bw * 0.35, 3)}"/></g>${line}</svg>`;
}
function buildRecipes() {
  const card = (id, name, lens, when, how) =>
    `<button class="recipe" data-recipe="${id}">${recipeThumb(id)}<span><b>${name}</b>${lens ? `<i>${lens}</i>` : ''}<small>${when}</small>${how ? `<small>${how}</small>` : ''}</span></button>`;
  $('recipe-list').innerHTML =
    card('', 'Free coaching', '', 'No recipe. The coach checks distance, phone height, framing and light.', '') +
    RECIPES.map((r) => card(r.id, r.name, r.lens, r.when, r.how)).join('');
  setRecipe(null);
}
function setRecipe(id) {
  recipe = id || null;
  recipePos = recipe === 'diagonal' ? 'auto' : 'middle';
  refreshPos();
  $('btn-recipe').textContent = recipe ? RECIPES.find((r) => r.id === recipe).short : 'Recipes';
  $('btn-recipe').classList.toggle('active', !!recipe);
  $('btn-style').hidden = !!recipe; $('btn-goal').hidden = !!recipe; // the look and goal belong to free coaching
  document.querySelectorAll('#recipe-list .recipe').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.recipe || null) === recipe)));
  shown.key = null; tipState.id = null;
  const lim = zoomLimits();
  if (recipe && lim) setEffectiveZoom(recipeZoom(recipe, lim.max)); // start on the lens the recipe uses
}
// Where she stands left to right. Diagonal offers "Auto" in the middle: the side follows the way she faces.
function refreshPos() {
  const box = $('pos');
  box.hidden = !recipe;
  box.querySelector('[data-pos="middle"]').textContent = recipe === 'diagonal' ? 'Auto' : 'Middle';
  box.querySelectorAll('button').forEach((b) => {
    const value = b.dataset.pos === 'middle' && recipe === 'diagonal' ? 'auto' : b.dataset.pos;
    b.setAttribute('aria-pressed', String(value === recipePos));
  });
}
function setPos(p) {
  recipePos = recipe === 'diagonal' && p === 'middle' ? 'auto' : p;
  refreshPos();
  shown.key = null;
}
$('pos').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pos]');
  if (b) setPos(b.dataset.pos);
});
$('btn-recipe').addEventListener('click', () => { $('recipes').hidden = false; });
$('btn-recipes-close').addEventListener('click', () => { $('recipes').hidden = true; });
$('recipes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-recipe]');
  if (b) setRecipe(b.dataset.recipe);
  if (b || e.target === $('recipes')) $('recipes').hidden = true;
});

// ---------- AI Coach ----------
// One camera frame goes to Claude, only when the user taps the AI button. The API key is
// the user's own and never leaves this phone except in that request.
const KEY_STORE = 'photocoach.apikey';
const getKey = () => { try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; } };
function refreshAiUI() {
  const has = !!getKey();
  $('ai-key-state').textContent = has ? 'A key is saved on this phone.' : 'No key saved yet.';
  $('btn-ai-forget').hidden = !has;
  $('set-ai-key').value = '';
  $('set-ai-key').placeholder = has ? 'Paste a new key to replace it' : 'Paste your API key';
}
$('btn-ai-save').addEventListener('click', () => {
  const value = $('set-ai-key').value.trim();
  if (!value) return;
  try { localStorage.setItem(KEY_STORE, value); } catch { /* private mode */ }
  refreshAiUI();
});
$('btn-ai-forget').addEventListener('click', () => {
  try { localStorage.removeItem(KEY_STORE); } catch { /* ignore */ }
  refreshAiUI();
});
$('set-ai-model').addEventListener('change', (e) => setSetting('aiModel', e.target.value));

let aiBusy = false, aiAdvice = null;
function showAiStatus(text) {
  $('ai-card').hidden = false; $('ai-body').hidden = true; $('btn-ai-use').hidden = true;
  $('ai-status').hidden = false; $('ai-status').textContent = text;
}
function showAiAdvice(advice) {
  aiAdvice = advice;
  const r = RECIPES.find((x) => x.id === advice.recipe);
  const where = advice.position === 'left' ? 'on the left' : advice.position === 'right' ? 'on the right' : 'in the middle';
  $('ai-status').hidden = true; $('ai-body').hidden = false; $('ai-card').hidden = false;
  $('ai-scene').textContent = advice.scene || '';
  $('ai-suggest').textContent = r ? `Try "${r.name}", with her ${where}.` : `Free coaching suits this, with her ${where}.`;
  $('ai-reason').textContent = advice.reason || '';
  const list = $('ai-fixes'); list.replaceChildren();
  for (const f of advice.fixes) { const li = document.createElement('li'); li.textContent = f; list.append(li); }
  list.hidden = !advice.fixes.length;
  $('ai-pose').textContent = advice.pose ? `Say to her: ${advice.pose}` : '';
  $('btn-ai-use').hidden = false;
  $('btn-ai-use').textContent = r ? 'Use this recipe' : 'Use free coaching';
}
async function askAi() {
  if (aiBusy) return;
  if (DEMO) { showAiStatus('AI Coach needs the real camera. It is off in practice mode.'); return; }
  if (!getKey()) {
    $('sheet').hidden = false;
    $('ai-section').scrollIntoView({ block: 'start' });
    return;
  }
  if (!running || !video.videoWidth) return;
  aiBusy = true; $('btn-ai').classList.add('busy');
  showAiStatus('Looking at the scene…');
  try {
    const { askCoach, frameToBase64 } = await import('./ai.js'); // loaded only when first used
    const m = lastMetrics;
    const measurements = {
      person_detected: !!m.person,
      shot: m.person ? SHOT_NAMES[m.shot] : null,
      distance_m: m.person && m.distanceM ? Math.round(m.distanceM * 10) / 10 : null,
      zoom: Math.round(zoomNow * 10) / 10,
      zoom_buttons: [...$('zooms').querySelectorAll('button')].map((b) => `${b.dataset.zoom}x`),
      phone_tilt_deg: tilt.available && typeof tilt.pitch === 'number' ? Math.round(tilt.pitch) : null,
      other_people_detected: crowd > 0.5,
      current_mode: recipe ? `recipe "${recipe}", her position ${recipePos}` : `free coaching, ${settings.style} look, photo about ${settings.goal}`,
    };
    const res = await askCoach({ apiKey: getKey(), model: settings.aiModel, imageBase64: frameToBase64(video), measurements });
    if (res.ok) showAiAdvice(res.advice); else showAiStatus(res.message);
  } catch {
    showAiStatus('The AI Coach could not start. Check your internet and try again.');
  }
  aiBusy = false; $('btn-ai').classList.remove('busy');
}
$('btn-ai').addEventListener('click', askAi);
$('btn-ai-close').addEventListener('click', () => { $('ai-card').hidden = true; });
$('btn-ai-use').addEventListener('click', () => {
  if (!aiAdvice) return;
  const known = RECIPES.some((r) => r.id === aiAdvice.recipe);
  setRecipe(known ? aiAdvice.recipe : null);
  if (known) setPos(aiAdvice.position);
  $('ai-card').hidden = true;
});

// ---------- Zoom, brightness, camera choice ----------
// Zoom is tracked as "effective" zoom relative to the main lens (1x), whatever lens is in use.
const PRESETS = [0.6, 1, 2, 3, 5];
const lensBase = () => (DEMO ? 1 : Number(settings.lensBase[camera.deviceId] || 1));
let zoomNow = 2;                 // current effective zoom
let zoomWant = null, zoomBusy = false;
const effectiveZoom = () => zoomNow;
const fmtZoom = (z) => `${Math.round(z * 10) / 10}x`;

function zoomLimits() {
  if (DEMO) return { min: 0.6, max: 5 };
  const r = camera.zoomRange;
  return r ? { min: r.min * lensBase(), max: r.max * lensBase() } : null;
}
// Pull toward a preset when close to it, so 1x and 2x are easy to hit exactly.
const snapZoom = (z) => PRESETS.find((p) => Math.abs(z / p - 1) < 0.035) || z;

async function setEffectiveZoom(z) {
  const lim = zoomLimits();
  if (!lim) return;
  zoomNow = Math.min(lim.max, Math.max(lim.min, z));
  markZoom(); showZoomReadout();
  if (DEMO) return;
  // The camera applies zoom asynchronously: while one change is in flight, keep only the newest request.
  zoomWant = zoomNow;
  if (zoomBusy) return;
  zoomBusy = true;
  while (zoomWant !== null) {
    const v = zoomWant; zoomWant = null;
    await camera.setZoom(v / lensBase());
  }
  zoomBusy = false;
}

function buildZoomChips() {
  const box = $('zooms'); box.innerHTML = '';
  if (!DEMO) zoomNow = camera.zoom * lensBase();
  const lim = zoomLimits();
  if (!lim) return;
  const steps = PRESETS.filter((z) => z >= lim.min - 0.02 && z <= lim.max + 0.02);
  if (!steps.some((z) => Math.abs(z - lensBase()) < 0.05)) steps.push(lensBase());
  steps.sort((a, b) => a - b);
  for (const z of steps) {
    const b = document.createElement('button');
    b.className = 'chip'; b.dataset.zoom = z;
    b.addEventListener('click', () => setEffectiveZoom(z));
    box.append(b);
  }
  markZoom();
}
// The chip at or just below the current zoom is lit and shows the exact value (for example 1.3x).
function markZoom() {
  const chips = [...$('zooms').querySelectorAll('button')];
  let active = chips[0];
  for (const b of chips) if (Number(b.dataset.zoom) <= zoomNow + 0.04) active = b;
  for (const b of chips) {
    const on = b === active;
    b.setAttribute('aria-pressed', String(on));
    b.textContent = on ? fmtZoom(zoomNow) : `${b.dataset.zoom}x`;
  }
}
let readoutTimer = 0;
function showZoomReadout() {
  const el = $('zoom-readout');
  el.textContent = fmtZoom(zoomNow); el.classList.add('on');
  clearTimeout(readoutTimer);
  readoutTimer = setTimeout(() => el.classList.remove('on'), 900);
}

// Drag along the zoom buttons for in-between values such as 1.3x or 1.7x.
let zoomDrag = null, dragEndedAt = 0;
$('zooms').addEventListener('pointerdown', (e) => {
  if (zoomLimits()) zoomDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, z: zoomNow, moved: false };
});
$('zooms').addEventListener('pointermove', (e) => {
  if (!zoomDrag || e.pointerId !== zoomDrag.id) return;
  const vertical = getComputedStyle($('zooms')).flexDirection === 'column';
  const d = vertical ? e.clientY - zoomDrag.y : e.clientX - zoomDrag.x;
  if (!zoomDrag.moved && Math.abs(d) < 10) return;
  if (!zoomDrag.moved) {
    zoomDrag.moved = true;
    try { $('zooms').setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  }
  setEffectiveZoom(snapZoom(zoomDrag.z * 2 ** (d / 110))); // about 110 px of travel doubles the zoom
});
const endZoomDrag = () => { if (zoomDrag && zoomDrag.moved) dragEndedAt = performance.now(); zoomDrag = null; };
$('zooms').addEventListener('pointerup', endZoomDrag);
$('zooms').addEventListener('pointercancel', endZoomDrag);
$('zooms').addEventListener('click', (e) => {
  if (performance.now() - dragEndedAt < 350) { e.stopPropagation(); e.preventDefault(); } // a drag is not a tap
}, true);

// Pinch the preview with two fingers to zoom.
const touches = new Map();
let pinch = null, pinchEndedAt = 0;
const touchGap = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
frame.addEventListener('pointerdown', (e) => {
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 2 && zoomLimits()) pinch = { gap: touchGap(), z: zoomNow };
});
frame.addEventListener('pointermove', (e) => {
  if (!touches.has(e.pointerId)) return;
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && touches.size === 2 && pinch.gap > 10) setEffectiveZoom(snapZoom((pinch.z * touchGap()) / pinch.gap));
});
const endTouch = (e) => {
  touches.delete(e.pointerId);
  if (pinch && touches.size < 2) { pinch = null; pinchEndedAt = performance.now(); }
};
frame.addEventListener('pointerup', endTouch);
frame.addEventListener('pointercancel', endTouch);
frame.addEventListener('pointerleave', endTouch);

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

// Photo size. Chrome on Android can take a separate full-resolution still, so the size is
// chosen per shot. Elsewhere (iPhone) the photo is a preview frame, so the preview itself
// is opened larger or smaller.
const fmtMP = (mp) => `${mp >= 10 ? Math.round(mp) : Math.round(mp * 10) / 10} MP`;
const streamSize = () =>
  camera.hasStillCapture ? { w: 1920, h: 1440 } : settings.photoSize === '3' ? { w: 2048, h: 1536 } : { w: 3264, h: 2448 };
const captureSize = () => (settings.photoSize === 'max' ? null : settings.photoSize === 'preview' ? 'preview' : Number(settings.photoSize));

async function buildPhotoSizes() {
  const opts = [];
  if (camera.hasStillCapture && !DEMO) {
    const max = await camera.photoMax();
    const maxMP = max ? (max.w * max.h) / 1e6 : null;
    opts.push(['max', max ? `Highest: ${fmtMP(maxMP)} (${max.w} × ${max.h})` : 'Highest the camera offers']);
    for (const mp of [50, 12, 8, 3]) if (maxMP && mp < maxMP * 0.9) opts.push([String(mp), `About ${mp} MP`]);
    opts.push(['preview', 'Preview frame: fastest, about 3 MP']);
  } else {
    opts.push(['max', 'High: about 8 MP'], ['3', 'Standard: about 3 MP']);
  }
  const sel = $('set-photo');
  sel.innerHTML = opts.map(([v, label]) => `<option value="${v}">${label}</option>`).join('');
  sel.value = opts.some(([v]) => v === settings.photoSize) ? settings.photoSize : 'max';
}
$('set-photo').addEventListener('change', (e) => {
  setSetting('photoSize', e.target.value);
  if (!camera.hasStillCapture && running && !DEMO) switchCamera(camera.deviceId);
});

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
    await camera.start(id, streamSize());
    settings.cameraId = camera.deviceId; saveSettings();
  } catch {
    await camera.start(null, streamSize()).catch(() => {});
  }
  afterCameraStart();
}
function afterCameraStart() {
  layout(); buildZoomChips(); buildBrightness(); buildPhotoSizes();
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
  if (!running || DEMO || performance.now() - pinchEndedAt < 400) return;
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
    // Far away she can be too small to detect, so the outline is the guide.
    coachText.textContent = recipe === 'scale' ? 'I cannot see her. If she is far away, line her up with the outline.' : 'Point the camera at her.';
    coachIcon.innerHTML = cueSvg('search');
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
let subjectCentre = null; // where she was last frame, to stay on her when others walk in
let crowd = 0;             // 0..1, how steadily other people are being seen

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
    const s = demoScene(now, recipe, recipePos);
    landmarks = s.landmarks; pitch = s.pitch; roll = s.roll; light = s.light; zoom = effectiveZoom();
  } else {
    if (video.readyState < 2 || !video.videoWidth) return;
    const res = landmarker.detectForVideo(video, now);
    const pick = pickSubject(res.landmarks, subjectCentre);
    landmarks = pick.landmarks; subjectCentre = pick.centre;
    crowd += 0.3 * ((pick.others > 0 ? 1 : 0) - crowd); // strangers flicker in and out: react to steady sightings only
    if (tilt.available && !folded()) { pitch = tilt.pitch; roll = tilt.roll; }
    zoom = effectiveZoom();
  }
  landmarks = smoothLandmarks(landmarks);

  const aspect = DEMO ? 0.75 : video.videoWidth / video.videoHeight;
  const lim = zoomLimits();
  const ctx = {
    aspect, zoom, canZoom: $('zooms').childElementCount > 1, zoomMax: lim ? lim.max : zoom, pitch, roll,
    subjectHeightM: settings.heightCm / 100, light, others: crowd > 0.5 ? 1 : 0, pos: recipePos,
  };
  const m = computeMetrics(landmarks, ctx);
  lastMetrics = m;

  if (!DEMO && now - lastLight > 400) {
    lastLight = now;
    light = meter.read(video, m.person ? m.faceBox : null);
    ctx.light = light;
  }

  const result = recipe ? evaluateRecipe(m, recipe, ctx) : evaluate(m, settings, ctx);
  present(result, now);
  presentTip(result, now);
  updateHud(m, ctx);
  const top = result.state === 'fix' ? result.fixes[0] : null;
  drawOverlay(octx, overlay.width, overlay.height, {
    landmarks, metrics: m, state: app.dataset.state, fixId: top && top.id === shown.key ? top.id : null, roll,
    settings: recipe ? { ...settings, style: 'natural' } : settings,
    ghost: recipe ? recipeGhost(recipe, m, recipePos) : null,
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
    const { blob } = DEMO ? await demoPhoto() : await camera.capture(captureSize());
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
  $('review-size').textContent = '';
  $('review-img').onload = (e) => { $('review-size').textContent = `${e.target.naturalWidth} × ${e.target.naturalHeight}`; };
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
      try { await camera.start(settings.cameraId, streamSize()); } catch (e) {
        if (settings.cameraId && e.name !== 'NotAllowedError') await camera.start(null, streamSize()); else throw e;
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
refreshAiUI();
buildRecipes();
refreshInstall();
layout();
coachIcon.innerHTML = cueSvg('search');
