// A stick figure that stands in for the pose model. Used by the tests, and by the
// practice mode (open the app with ?demo) to see the coaching without a camera.

/**
 * Standing, front-facing figure with head top at `top` and feet at `bottom`
 * (fractions of frame height; values past 1 mean that part is outside the frame).
 */
export function standing({ top, bottom, cx = 0.5, elbowOut = 0.16, shoulderHalf = 0.1, aspect = 0.75, turn = 0 }) {
  const h = bottom - top;
  const at = (fy, dx = 0) => ({ x: cx + (dx * h) / aspect, y: top + fy * h });
  const pts = Array.from({ length: 33 }, () => at(0.5));
  const set = (i, fy, dx) => { pts[i] = at(fy, dx); };
  set(0, 0.09, turn * 0.035); // turn: -1 looks toward the left edge, +1 toward the right
  set(2, 0.07, 0.02); set(5, 0.07, -0.02);
  set(1, 0.07, 0.012); set(3, 0.07, 0.028); set(4, 0.07, -0.012); set(6, 0.07, -0.028);
  set(7, 0.075, 0.045); set(8, 0.075, -0.045);
  set(9, 0.115, 0.015); set(10, 0.115, -0.015);
  set(11, 0.18, shoulderHalf); set(12, 0.18, -shoulderHalf);
  set(13, 0.38, elbowOut); set(14, 0.38, -elbowOut);
  set(15, 0.5, elbowOut + 0.01); set(16, 0.5, -elbowOut - 0.01);
  for (const i of [17, 19, 21]) set(i, 0.53, elbowOut + 0.01);
  for (const i of [18, 20, 22]) set(i, 0.53, -elbowOut - 0.01);
  set(23, 0.48, 0.06); set(24, 0.48, -0.06);
  set(25, 0.72, 0.055); set(26, 0.72, -0.055);
  set(27, 0.95, 0.03); set(28, 0.95, -0.07);
  set(29, 0.97, 0.03); set(30, 0.97, -0.07);
  set(31, 0.985, 0.04); set(32, 0.985, -0.08);
  // The pose model reports points outside the frame with a low visibility score.
  return pts.map((p) => ({ ...p, visibility: p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 ? 0.95 : 0.1 }));
}

// Practice mode walks through common mistakes, a few seconds each.
const SCENES = [
  { pose: null },
  { pose: { top: 0.2, bottom: 0.88 }, pitch: -18, zoom: 1 },   // shooting down from eye level
  { pose: { top: 0.08, bottom: 1.04 }, pitch: 0, zoom: 1 },    // feet cut off
  { pose: { top: 0.14, bottom: 0.9 }, pitch: 1, roll: 7 },     // phone not level
  { pose: { top: 0.14, bottom: 0.9 }, pitch: 1, light: { mean: 150, face: 55, background: 170, skyClip: 0.1 } }, // backlit
  { pose: { top: 0.14, bottom: 0.9 }, pitch: 1 },              // good
];

// With a recipe chosen, practice mode alternates between a plain full-body framing and
// the framing that recipe is looking for, so the outline can be seen turning green.
const RECIPE_MATCH = {
  feet: { pose: { top: 0.45, bottom: 0.975 }, pitch: 0 },
  far: { pose: { top: 0.3, bottom: 1.5 }, pitch: 0 },
  clean: { pose: { top: 0.2, bottom: 0.95 }, pitch: -15 },
  diagonal: { pose: { top: 0.3, bottom: 1.9, cx: 0.7, turn: -1 }, pitch: 0 },
  scale: { pose: { top: 0.62, bottom: 0.86 }, pitch: 0 },
  portrait: { pose: { top: 0.13, bottom: 4.0 }, pitch: 0 },
};
const SIDE_X = { left: 0.33, right: 0.67 };

export function demoScene(timeMs, recipe = null, pos = 'middle') {
  const matched = Math.floor(timeMs / 5000) % 2 === 1;
  let match = recipe && RECIPE_MATCH[recipe];
  if (match && SIDE_X[pos]) {
    // Follow the chosen side; on the diagonal she looks back toward the open side.
    const cx = recipe === 'diagonal' ? (pos === 'left' ? 0.3 : 0.7) : SIDE_X[pos];
    match = { ...match, pose: { ...match.pose, cx, turn: recipe === 'diagonal' ? (pos === 'left' ? 1 : -1) : 0 } };
  }
  const s = match
    ? (matched ? match : { pose: { top: 0.2, bottom: 0.86 }, pitch: 0 })
    : SCENES[Math.floor(timeMs / 4500) % SCENES.length];
  return {
    landmarks: s.pose ? standing(s.pose) : null,
    pitch: s.pitch ?? 0, roll: s.roll ?? 0, zoom: s.zoom ?? 2,
    light: s.light ?? { mean: 120, face: 130, background: 120, skyClip: 0 },
  };
}
