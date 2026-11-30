// Drawing on top of the camera preview: grid, level line, body markers and the
// area the current instruction is about.

import { t } from './i18n.js';

const FIX = '#ffb53e', READY = '#37d67a';

// Which landmark pairs to join so the user can see what the app is tracking.
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28], [11, 13], [12, 14], [13, 15], [14, 16]];
const JOINTS = [11, 12, 23, 24, 25, 26, 27, 28];

export function drawOverlay(ctx, w, h, { landmarks, metrics, state, fixId, settings, roll, ghost }) {
  ctx.clearRect(0, 0, w, h);
  const u = Math.max(1, Math.round(w / 360)); // line-width unit that scales with the preview
  if (ghost) drawGhost(ctx, w, h, ghost, state === 'ready', u);

  if (settings.grid) {
    ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.lineWidth = u;
    ctx.beginPath();
    for (const f of [1 / 3, 2 / 3]) {
      ctx.moveTo(w * f, 0); ctx.lineTo(w * f, h);
      ctx.moveTo(0, h * f); ctx.lineTo(w, h * f);
    }
    ctx.stroke();
  }

  // Long-legs look: show where her toes should sit.
  if (settings.style === 'longlegs') {
    ctx.save();
    ctx.setLineDash([6 * u, 6 * u]); ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = u;
    ctx.beginPath(); ctx.moveTo(w * 0.2, h * 0.94); ctx.lineTo(w * 0.8, h * 0.94); ctx.stroke();
    ctx.restore();
    label(ctx, t('toesHere'),w * 0.5, h * 0.94 - 6 * u, u);
  }

  // Highlight the part of the frame the current instruction talks about.
  if (fixId && metrics && metrics.person) {
    ctx.fillStyle = 'rgba(255,181,62,.22)'; ctx.strokeStyle = FIX; ctx.lineWidth = 3 * u;
    const edge = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
    if (/^cut-(toes|ankles|knees)|foot-edge|want-full/.test(fixId)) edge(0, h - 2 * u, w, h - 2 * u);
    else if (fixId === 'cut-head') edge(0, 2 * u, w, 2 * u);
    else if (fixId === 'cut-arm') { const x = metrics.sideCut === 'left' ? 2 * u : w - 2 * u; edge(x, 0, x, h); }
    else if (/^headroom-(much|half)/.test(fixId) && metrics.headTopY > 0) ctx.fillRect(0, 0, w, metrics.headTopY * h);
    else if (/^footroom/.test(fixId) && metrics.feetY) ctx.fillRect(0, metrics.feetY * h, w, h - metrics.feetY * h);
    else if (fixId === 'wide-centre') { ctx.setLineDash([8 * u, 6 * u]); ctx.strokeRect(w * 0.33, 0, w * 0.34, h); ctx.setLineDash([]); }
  }

  // Body markers.
  if (landmarks && metrics && metrics.person) {
    const colour = state === 'ready' ? READY : 'rgba(255,255,255,.85)';
    const ok = (i) => (landmarks[i].visibility ?? 0) >= 0.5;
    ctx.strokeStyle = state === 'ready' ? 'rgba(55,214,122,.55)' : 'rgba(255,255,255,.35)'; ctx.lineWidth = 2 * u;
    ctx.beginPath();
    for (const [a, b] of BONES) {
      if (ok(a) && ok(b)) { ctx.moveTo(landmarks[a].x * w, landmarks[a].y * h); ctx.lineTo(landmarks[b].x * w, landmarks[b].y * h); }
    }
    ctx.stroke();
    ctx.fillStyle = colour;
    for (const i of JOINTS) {
      if (ok(i)) { ctx.beginPath(); ctx.arc(landmarks[i].x * w, landmarks[i].y * h, 3.5 * u, 0, Math.PI * 2); ctx.fill(); }
    }
    // Estimated top of head and lowest foot point: the two ends the framing rules use.
    ctx.strokeStyle = colour; ctx.lineWidth = 2 * u;
    const tick = (y) => { ctx.beginPath(); ctx.moveTo(metrics.faceCx * w - 14 * u, y); ctx.lineTo(metrics.faceCx * w + 14 * u, y); ctx.stroke(); };
    if (metrics.headTopY !== null && metrics.headTopY > 0) tick(metrics.headTopY * h);
    if (metrics.feetIn) tick(metrics.feetY * h);
  }

  // Level line: stays horizontal in the real world, so the user lines it up with the two marks.
  if (typeof roll === 'number') {
    const cx = w / 2, cy = h / 2, len = w * 0.14, off = Math.abs(roll) > 3;
    ctx.lineWidth = 2 * u; ctx.strokeStyle = 'rgba(255,255,255,.7)';
    ctx.beginPath();
    ctx.moveTo(cx - len - 14 * u, cy); ctx.lineTo(cx - len - 4 * u, cy);
    ctx.moveTo(cx + len + 4 * u, cy); ctx.lineTo(cx + len + 14 * u, cy);
    ctx.stroke();
    if (off || fixId === 'level') {
      ctx.save(); ctx.translate(cx, cy); ctx.rotate((-roll * Math.PI) / 180);
      ctx.strokeStyle = off ? FIX : READY; ctx.lineWidth = 3 * u;
      ctx.beginPath(); ctx.moveTo(-len, 0); ctx.lineTo(len, 0); ctx.stroke();
      ctx.restore();
    }
  }
}

// Recipe target: a simple head-and-body outline showing where she should be in the frame.
function drawGhost(ctx, w, h, g, matched, u) {
  const H = (g.bottom - g.top) * h, top = g.top * h, cx = g.x * w;
  const r = g.headR ? g.headR * h : Math.min(0.075 * H, 0.085 * h);
  const bw = g.bodyW ? g.bodyW * h : g.wide * H, bodyTop = top + 2.4 * r;
  ctx.save();
  ctx.setLineDash([7 * u, 6 * u]); ctx.lineWidth = 2.5 * u;
  ctx.strokeStyle = matched ? READY : 'rgba(255,255,255,.85)';
  ctx.fillStyle = matched ? 'rgba(55,214,122,.10)' : 'rgba(255,255,255,.08)';
  ctx.beginPath(); ctx.arc(cx, top + r, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.beginPath();
  const rad = bw * 0.35, x0 = cx - bw / 2, y1 = g.bottom * h;
  if (ctx.roundRect) ctx.roundRect(x0, bodyTop, bw, y1 - bodyTop, rad); else ctx.rect(x0, bodyTop, bw, y1 - bodyTop);
  ctx.fill(); ctx.stroke();
  ctx.restore();
  if (g.line) {
    ctx.strokeStyle = matched ? READY : FIX; ctx.lineWidth = 2 * u;
    ctx.beginPath(); ctx.moveTo(w * 0.12, g.line * h); ctx.lineTo(w * 0.88, g.line * h); ctx.stroke();
    label(ctx, t('feetHere'),w * 0.84, g.line * h - 6 * u, u);
  }
}

function label(ctx, text, x, y, u) {
  ctx.font = `600 ${11 * u}px system-ui, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif`; ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillText(text, x + u, y + u);
  ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillText(text, x, y);
}
