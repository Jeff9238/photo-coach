// Rule engine for live coaching. Pure functions, no DOM, so it can be tested in Node.
//
// Input: MediaPipe pose landmarks (33 points, normalised to the frame) plus a small
// context object (zoom, phone tilt, light readings, user settings).
// Output: an ordered list of "fix" instructions and softer "tip" suggestions.
//
// The numbers in T are starting values taken from reports/Phone portrait coaching
// rules.md. Most of them are estimates there too, so expect to tune them on real photos.

export const T = {
  vis: 0.5,                 // landmark counts as visible above this score
  rollMax: 3,               // degrees off level before we ask to straighten
  pitchUprightMax: 12,      // natural style: how far from upright is still fine
  pitchPlaceUpMax: 22,      // looking up at a tall landmark is allowed further
  camNatural: [0.42, 0.8],  // camera height as a fraction of her height (hip..chest)
  camLongLegs: [0.12, 0.62],
  longLegsPitch: [-3, 20],
  closeDistance: 1.1,       // metres: half body or closer at 1x from nearer than this distorts
  longLegsMinDistance: 1.5,
  sizeHer: [0.5, 0.9],      // full-body height as a fraction of frame height
  sizeLongLegs: [0.42, 0.8],
  sizePlaceMin: 0.22,
  headroomNaturalMax: 0.35,
  headroomPlaceMax: 0.6,
  headroomLongLegs: [0.15, 0.5],
  headroomHalfMax: 0.24,
  headCut: 0.025,
  footEdge: 0.015,
  footroomNaturalMax: 0.25,
  footroomLongLegsMax: 0.13,
  wideCentre: 0.17,         // on a wide lens keep her face this close to the centre line
  backlitRatio: 0.6,
  backlitFaceMax: 95,
  darkScene: 40,
  faceTooBright: 235,
};

const I = {
  nose: 0, eyeL: 2, eyeR: 5, earL: 7, earR: 8, mouthL: 9, mouthR: 10,
  shL: 11, shR: 12, elL: 13, elR: 14, wrL: 15, wrR: 16,
  hipL: 23, hipR: 24, knL: 25, knR: 26, anL: 27, anR: 28,
  heelL: 29, heelR: 30, toeL: 31, toeR: 32,
};

const inFrame = (p, m = 0) => p.x >= -m && p.x <= 1 + m && p.y >= -m && p.y <= 1 + m;
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Average y of the points that pass a test; null when none do.
function avgY(points, test) {
  const ok = points.filter(test);
  return ok.length ? ok.reduce((s, p) => s + p.y, 0) / ok.length : null;
}

/**
 * Turn raw landmarks into the measurements the rules need.
 * ctx: { aspect, zoom, pitch, subjectHeightM }
 *   aspect  frame width / height
 *   zoom    effective zoom relative to the main lens (0.6, 1, 2, 3 ...)
 *   pitch   degrees the camera points above the horizon (negative = pointing down), or null
 */
export function computeMetrics(lm, ctx) {
  if (!lm || lm.length < 33) return { person: false };
  const aspect = ctx.aspect || 0.75;
  const P = (i) => ({ x: lm[i].x, y: lm[i].y, v: lm[i].visibility ?? 0 });
  const dist = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y); // in frame heights
  const seen = (p) => p.v >= T.vis && inFrame(p);

  const nose = P(I.nose), eyeL = P(I.eyeL), eyeR = P(I.eyeR), earL = P(I.earL), earR = P(I.earR);
  const mouthL = P(I.mouthL), mouthR = P(I.mouthR);
  const shL = P(I.shL), shR = P(I.shR), hipL = P(I.hipL), hipR = P(I.hipR);
  const knL = P(I.knL), knR = P(I.knR), anL = P(I.anL), anR = P(I.anR);
  const heelL = P(I.heelL), heelR = P(I.heelR), toeL = P(I.toeL), toeR = P(I.toeR);
  const elL = P(I.elL), elR = P(I.elR), wrL = P(I.wrL), wrR = P(I.wrR);

  const faceSeen = seen(nose);
  const shouldersSeen = shL.v >= T.vis && shR.v >= T.vis && inFrame(shL, 0.05) && inFrame(shR, 0.05);
  if (!faceSeen && !shouldersSeen) return { person: false };

  const eyeMid = mid(eyeL, eyeR), mouthMid = mid(mouthL, mouthR), earMid = mid(earL, earR);
  const shMid = mid(shL, shR), hipMid = mid(hipL, hipR);
  const shoulderW = dist(shL, shR);
  const hipsSeen = hipL.v >= T.vis && hipR.v >= T.vis && inFrame(hipMid);
  const torsoLen = dist(shMid, hipMid);
  const faceFront = eyeMid.v >= T.vis && mouthMid.v >= T.vis;
  const eyeMouth = faceFront ? dist(eyeMid, mouthMid) : null;

  // The pose model has no top-of-head point, so estimate it from face proportions.
  let headTopY = null;
  if (faceFront) headTopY = eyeMid.y - 1.9 * eyeMouth;
  else if (shouldersSeen && nose.v >= 0.3) headTopY = shMid.y - 1.75 * (shMid.y - nose.y);
  else if (shouldersSeen) headTopY = shMid.y - Math.max(0.9 * shoulderW, hipsSeen ? 0.62 * torsoLen : 0);

  // --- Where does the bottom edge of the frame meet her body? ---
  const sides = [
    { hip: hipL, knee: knL, ankle: anL, heel: heelL, toe: toeL },
    { hip: hipR, knee: knR, ankle: anR, heel: heelR, toe: toeR },
  ];
  let feetY = null;
  for (const s of sides) {
    if (s.ankle.v >= T.vis && s.ankle.y <= 0.995) {
      const low = Math.max(s.ankle.y, s.heel.y, s.toe.y);
      feetY = feetY === null ? low : Math.max(feetY, low);
    }
  }
  const feetIn = feetY !== null && feetY <= 1.0;

  let shot = 'close', cut = null, feetHidden = false;
  const kneeY = avgY([knL, knR], (p) => p.v >= T.vis && p.y < 1);
  const hipY = hipsSeen && hipMid.y < 1 ? hipMid.y : null;
  if (feetIn) {
    shot = 'full';
  } else if (feetY !== null) {
    shot = 'full'; cut = { part: 'feet', frac: 1 };          // ankles in, toes over the edge
  } else if (kneeY !== null) {
    const ankleY = (anL.y + anR.y) / 2;
    if (ankleY > 1) {
      const frac = clamp((1 - kneeY) / Math.max(ankleY - kneeY, 1e-3), 0, 1);
      shot = 'threeq'; cut = { part: 'shin', frac };
    } else { shot = 'full'; feetHidden = true; }             // long dress or something in front
  } else if (hipY !== null) {
    const kneePredY = (knL.y + knR.y) / 2;
    if (kneePredY > 1) {
      const frac = clamp((1 - hipY) / Math.max(kneePredY - hipY, 1e-3), 0, 1);
      shot = frac < 0.12 ? 'half' : 'threeq'; cut = { part: 'thigh', frac };
    } else { shot = 'threeq'; }                              // seated, legs hidden
  } else if (shouldersSeen) {
    const hipPredY = hipMid.y;
    const frac = hipPredY > shMid.y ? clamp((1 - shMid.y) / Math.max(hipPredY - shMid.y, 1e-3), 0, 2) : 0;
    shot = frac > 0.45 ? 'half' : 'close'; cut = { part: 'torso', frac };
  }

  // --- Arms cut by the left or right edge ---
  let sideCut = null;
  if (shouldersSeen && shL.x > 0.04 && shL.x < 0.96 && shR.x > 0.04 && shR.x < 0.96) {
    for (const p of [elL, elR, wrL, wrR]) {
      if (p.v >= 0.3 && inFrame(p, 0.15)) {
        if (p.x < 0.015) sideCut = 'left';
        else if (p.x > 0.985) sideCut = 'right';
      }
    }
  }

  // --- Size, position, facing ---
  const heightFrac = feetIn && headTopY !== null ? feetY - headTopY : null;
  const bodyCx = hipsSeen ? (shMid.x + hipMid.x) / 2 : shouldersSeen ? shMid.x : nose.x;
  const faceCx = faceSeen ? nose.x : shMid.x;
  const eyeY = eyeMid.v >= T.vis ? eyeMid.y : faceSeen ? nose.y : null;
  let facing = 0; // -1 looking toward the left edge, +1 toward the right edge
  if (faceSeen && earL.v >= 0.3 && earR.v >= 0.3 && shoulderW > 0) {
    const off = ((nose.x - earMid.x) * aspect) / shoulderW;
    if (off < -0.12) facing = -1; else if (off > 0.12) facing = 1;
  }

  // --- Rough distance from lens geometry (main lens assumed 24 mm equivalent) ---
  const focal = 24 * (ctx.zoom || 1);
  const frameHeightMM = aspect < 1 ? 34.6 : 34.6 / aspect;
  const H = ctx.subjectHeightM || 1.6;
  const est = [];
  if (hipsSeen && shouldersSeen && torsoLen > 0.02) est.push((0.29 * H * focal) / (torsoLen * frameHeightMM));
  if (shouldersSeen && shoulderW > 0.02) est.push((0.2 * H * focal) / (shoulderW * frameHeightMM));
  if (!est.length && eyeL.v >= T.vis && eyeR.v >= T.vis) {
    const eyeDist = dist(eyeL, eyeR);
    if (eyeDist > 0.005) est.push((0.062 * focal) / (eyeDist * frameHeightMM));
  }
  // Turning or leaning only ever makes a body part look shorter, so the nearest estimate is the best one.
  const distanceM = est.length ? Math.min(...est) : null;

  // --- Camera height: with a known tilt, the horizon row in the picture sits at lens height ---
  let camFrac = null, horizonY = null;
  if (typeof ctx.pitch === 'number' && Math.abs(ctx.pitch) < 60) {
    horizonY = 0.5 + (focal * Math.tan((ctx.pitch * Math.PI) / 180)) / frameHeightMM;
    if (heightFrac && heightFrac > 0.15) camFrac = (feetY - horizonY) / heightFrac;
  }

  // --- Simple pose reads for tips ---
  const squareOn = shouldersSeen && hipsSeen && torsoLen > 0 ? shoulderW / torsoLen : null;
  let armsPressed = false;
  if (shouldersSeen && hipsSeen && elL.v >= T.vis && elR.v >= T.vis && shoulderW > 0) {
    const gapL = (Math.abs(elL.x - shL.x) * aspect) / shoulderW;
    const gapR = (Math.abs(elR.x - shR.x) * aspect) / shoulderW;
    armsPressed = gapL < 0.16 && gapR < 0.16;
  }
  let feetParallel = false;
  if (feetIn && anL.v >= T.vis && anR.v >= T.vis && hipsSeen) {
    const hipW = dist(hipL, hipR), ankleW = Math.abs(anL.x - anR.x) * aspect;
    feetParallel = hipW > 0 && ankleW / hipW > 0.6 && ankleW / hipW < 1.6 && Math.abs(anL.y - anR.y) < 0.012;
  }

  const faceBox = faceSeen
    ? (() => {
        const r = eyeMouth ? eyeMouth * 1.3 : shoulderW * 0.3;
        return { x: nose.x - r / aspect, y: nose.y - r, w: (2 * r) / aspect, h: 2 * r };
      })()
    : null;

  return {
    person: true, shot, cut, feetIn, feetHidden, feetY, headTopY, heightFrac, sideCut,
    bodyCx, faceCx, eyeY, facing, distanceM, camFrac, horizonY, squareOn, armsPressed,
    feetParallel, faceBox, faceSeen, shouldersSeen,
    footroom: feetIn ? 1 - feetY : null,
  };
}

const fix = (id, text, cue, say) => ({ kind: 'fix', id, text, cue, say: say || text });
const tip = (id, text, cue = 'pose') => ({ kind: 'tip', id, text, cue });

/**
 * Decide what to tell the photographer.
 * s (settings): { style: 'natural'|'longlegs', goal: 'her'|'place', target: 'auto'|'full'|'half'|'close' }
 * ctx: { zoom, canZoom, pitch, roll, light: { face, background, mean, skyClip, faceLeft, faceRight } }
 * Returns { state: 'search'|'fix'|'ready', fixes: [...], tips: [...] } with fixes in priority order.
 */
export function evaluate(m, s, ctx) {
  if (!m.person) return { state: 'search', fixes: [], tips: [] };
  const fixes = [], tips = [];
  const zoom = ctx.zoom || 1, canZoom = !!ctx.canZoom;
  const longLegs = s.style === 'longlegs', place = s.goal === 'place';
  const pitch = typeof ctx.pitch === 'number' ? ctx.pitch : null;
  const roll = typeof ctx.roll === 'number' ? ctx.roll : null;
  const full = m.shot === 'full', tight = m.shot === 'half' || m.shot === 'close';
  const d = m.distanceM;

  // 1. Lens and distance: the biggest movements come first.
  if (zoom < 0.9 && (tight || (d !== null && d < 1.5))) {
    fixes.push(fix('ultrawide-close', canZoom ? 'Too close for the wide lens. Tap 1x and step back.' : 'Too close for the wide lens. Step back.', 'back'));
  } else if (tight && zoom < 1.5 && d !== null && d < T.closeDistance) {
    fixes.push(fix('too-close', canZoom ? 'Too close: her face will look stretched. Step back and tap 2x.' : 'Too close: her face will look stretched. Step back.', 'back', 'Step back and tap two times zoom.'));
  }
  if (longLegs && full) {
    if (zoom > 1.4 && canZoom) fixes.push(fix('longlegs-lens', 'Long-legs look needs the wide lens. Tap 1x.', 'zoom'));
    else if (d !== null && d < T.longLegsMinDistance) fixes.push(fix('longlegs-close', 'Too close: her feet will look huge. Step back a little.', 'back'));
  }

  // 2. The shot the user asked for.
  if (s.target === 'full' && !full) {
    fixes.push(fix('want-full', 'Step back until her feet are in the picture.', 'back'));
  } else if (s.target === 'half' && full) {
    fixes.push(fix('want-half', canZoom ? 'Move closer or tap 2x: frame her from mid-thigh up.' : 'Move closer: frame her from mid-thigh up.', 'forward'));
  } else if (s.target === 'close' && (full || m.shot === 'threeq')) {
    fixes.push(fix('want-close', canZoom ? 'Tap 2x or 3x and frame her head and shoulders.' : 'Move closer: frame her head and shoulders.', 'forward'));
  }

  // 3. Where the frame cuts her body. "If it bends, don't crop it."
  if (s.target === 'auto' || s.target === m.shot || (s.target === 'half' && m.shot === 'threeq')) {
    const c = m.cut;
    if (c && c.part === 'feet') {
      fixes.push(fix('cut-toes', 'Her toes are cut off. Tilt down slightly or step back.', 'down'));
    } else if (c && c.part === 'shin' && c.frac > 0.72) {
      fixes.push(fix('cut-ankles', 'Frame cuts at her ankles. Step back to include her feet.', 'back'));
    } else if (c && c.part === 'shin' && c.frac < 0.25) {
      fixes.push(fix('cut-knees', 'Frame cuts at her knees. Step back, or move in to mid-thigh.', 'back'));
    } else if (c && c.part === 'thigh' && c.frac > 0.8) {
      fixes.push(fix('cut-knees', 'Frame cuts at her knees. Move in to mid-thigh, or step back.', 'forward'));
    }
  }
  if (m.headTopY !== null && m.headTopY < T.headCut && m.shot !== 'close') {
    fixes.push(fix('cut-head', 'The top of her head is cut. Tilt up slightly or step back.', 'up'));
  }

  // 4. Size in the frame (full body only).
  if (full && m.heightFrac !== null) {
    const [lo, hi] = longLegs ? T.sizeLongLegs : T.sizeHer;
    if (m.heightFrac > hi + 0.06) fixes.push(fix('too-big', 'Too tight. Step back a little.', 'back'));
    else if (!place && m.heightFrac < lo) fixes.push(fix('too-small', canZoom && zoom < 1.5 && !longLegs ? 'She is too small. Step closer or tap 2x.' : 'She is too small. Step closer.', 'forward'));
    else if (place && m.heightFrac < T.sizePlaceMin) tips.push(tip('small-figure', 'She is small in the frame: good for a big view. Bring her closer to you if her face matters.', 'forward'));
  }

  // 5. Phone height.
  if (full && m.camFrac !== null) {
    const [lo, hi] = longLegs ? T.camLongLegs : T.camNatural;
    if (m.camFrac > hi) {
      fixes.push(fix('cam-high', longLegs ? 'Go lower: phone at her hip or knee height.' : 'Lower the phone to her waist height and hold it upright.', 'lower', longLegs ? 'Go lower.' : 'Lower the phone to her waist.'));
    } else if (m.camFrac < lo) {
      fixes.push(fix('cam-low', longLegs ? 'Too low: her legs will look unnatural. Raise the phone a little.' : 'Raise the phone to her waist height.', 'raise'));
    }
  }
  // 6. Tilt.
  if (pitch !== null) {
    if (full && !longLegs) {
      const upMax = place ? T.pitchPlaceUpMax : T.pitchUprightMax;
      if (pitch < -T.pitchUprightMax && !fixes.some((f) => f.id === 'cam-high')) fixes.push(fix('pitch-down', 'The phone points down, which shortens her legs. Lower it and hold it upright.', 'lower'));
      else if (pitch > upMax && !fixes.some((f) => f.id === 'cam-low')) fixes.push(fix('pitch-up', 'The phone points up too much. Raise it and hold it upright.', 'raise'));
    } else if (full && longLegs) {
      if (pitch > T.longLegsPitch[1]) fixes.push(fix('pitch-over', 'Too much tilt: her legs will look stretched. Tilt back toward upright.', 'tilt'));
      else if (pitch < T.longLegsPitch[0] && !fixes.some((f) => f.id === 'cam-high')) fixes.push(fix('pitch-longlegs', 'Get low and tilt the top of the phone slightly toward you.', 'lower'));
    } else if (!full) {
      if (pitch > 14) fixes.push(fix('low-angle', 'Shooting from below shows under her chin. Raise the phone to her eye level.', 'raise'));
      else if (pitch < -22) fixes.push(fix('high-angle', 'Too high above her. Lower the phone toward her eye level.', 'lower'));
    }
  }
  if (roll !== null && Math.abs(roll) > T.rollMax) {
    fixes.push(fix('level', 'Straighten the phone: match the level line.', 'level', 'Straighten the phone.'));
  }

  // 7. Edges, space above and below.
  if (m.sideCut) fixes.push(fix('cut-arm', `Her arm is cut at the ${m.sideCut} edge. Turn the phone a little to the ${m.sideCut}, or step back.`, m.sideCut));
  if (full && m.headTopY !== null && m.footroom !== null) {
    if (longLegs) {
      if (m.headTopY < T.headroomLongLegs[0]) fixes.push(fix('headroom-longlegs', 'Leave the top part of the frame empty: tilt up slightly.', 'up'));
      else if (m.headTopY > T.headroomLongLegs[1]) fixes.push(fix('headroom-much', 'Too much empty space above her. Step closer.', 'forward'));
      if (m.footroom > T.footroomLongLegsMax) fixes.push(fix('footroom-longlegs', 'Bring her toes near the bottom edge: tilt up slightly.', 'up'));
    } else {
      const max = place ? T.headroomPlaceMax : T.headroomNaturalMax;
      if (m.headTopY > max) fixes.push(fix('headroom-much', 'Too much empty space above her. Tilt down slightly or step closer.', 'down'));
      else if (m.footroom > T.footroomNaturalMax && m.footroom > m.headTopY + 0.08) fixes.push(fix('footroom-much', 'Too much floor below her feet. Tilt up slightly.', 'up'));
    }
    if (m.footroom < T.footEdge) fixes.push(fix('foot-edge', 'Her feet touch the edge. Leave a little floor below them.', 'down'));
  } else if (m.shot !== 'full' && m.headTopY !== null) {
    const eyeLow = m.eyeY !== null && m.eyeY > 0.52;
    if (m.headTopY > T.headroomHalfMax || eyeLow) fixes.push(fix('headroom-half', 'Too much space above her head. Tilt down slightly or move closer.', 'down'));
  }

  // 8. Left-right placement.
  if (full && zoom < 1.3 && Math.abs(m.faceCx - 0.5) > T.wideCentre) {
    fixes.push(fix('wide-centre', 'On the wide lens, keep her near the centre: the edges stretch her.', m.faceCx < 0.5 ? 'left' : 'right'));
  } else if (m.facing !== 0 && ((m.facing < 0 && m.bodyCx < 0.4) || (m.facing > 0 && m.bodyCx > 0.6))) {
    tips.push(tip('lead-room', 'She is facing the near edge. Leave the open space on the side she looks toward.', m.facing < 0 ? 'left' : 'right'));
  } else if (place && Math.abs(m.bodyCx - 0.5) < 0.07 && zoom >= 1.3) {
    tips.push(tip('thirds', 'Try placing her on the left or right grid line, facing the open side.', 'pose'));
  }

  // 9. Light.
  addLight(ctx.light, fixes, tips);

  // 10. Softer suggestions: lens choice and things to say to her.
  if (ctx.others > 0) tips.push(tip('people', 'Other people are in the frame. Wait a moment, or try the "Hide the crowd" recipe.', 'search'));
  if (full && !longLegs && !place && canZoom && zoom < 1.5) {
    tips.push(tip('natural-2x', 'For natural proportions: step back to about 3 m and tap 2x.', 'back'));
  }
  if (m.feetHidden) tips.push(tip('feet-hidden', 'I cannot see her feet. Check they are inside the frame.', 'down'));
  if (m.cut && m.cut.part === 'thigh' && m.cut.frac < 0.25 && m.shot === 'threeq') tips.push(tip('cut-hips', 'The frame ends at her hips. Mid-thigh or just above the waist looks better.', 'pose'));
  if (m.shot !== 'close') {
    if (m.armsPressed) tips.push(tip('arms', 'Say: "Move your elbows away from your waist a little."'));
    if (m.squareOn !== null && m.squareOn > 0.72 && m.feetParallel) tips.push(tip('stance', 'Say: "Turn your body a little and put your weight on your back leg."'));
  }

  return { state: fixes.length ? 'fix' : 'ready', fixes, tips };
}

function addLight(L, fixes, tips) {
  if (!L || typeof L.mean !== 'number') return;
  if (L.mean < T.darkScene) {
    fixes.push(fix('dark', 'Very dark here. Move her next to a light and hold still.', 'light'));
  } else if (typeof L.face === 'number') {
    if (L.face < T.backlitFaceMax && L.face < L.background * T.backlitRatio) {
      fixes.push(fix('backlit', 'Her face is in shadow. Raise the brightness, or turn her toward the light.', 'light', 'Her face is dark. Turn her toward the light.'));
    } else if (L.face > T.faceTooBright) {
      fixes.push(fix('face-bright', 'Her face is too bright. Lower the brightness.', 'light'));
    } else if (typeof L.faceLeft === 'number' && Math.min(L.faceLeft, L.faceRight) < 0.5 * Math.max(L.faceLeft, L.faceRight) && Math.max(L.faceLeft, L.faceRight) > 60) {
      tips.push(tip('side-light', 'One side of her face is dark. Ask her to turn her face toward the light.', 'light'));
    }
  }
  if (typeof L.skyClip === 'number' && L.skyClip > 0.35 && !fixes.some((f) => f.id === 'backlit')) {
    tips.push(tip('sky', 'The sky is washed out. Lower the brightness a little if you want its colour.', 'light'));
  }
}

export const SHOT_NAMES = { full: 'Full body', threeq: 'Three-quarter', half: 'Half body', close: 'Close-up' };

// ---------------------------------------------------------------------------------------
// Shot recipes: fixed compositions the user picks, each with a target position for her.
// These four come from a popular travel-photo tutorial; the numbers are read off its
// example frames, so treat them as starting values.
// ---------------------------------------------------------------------------------------
export const RECIPES = [
  { id: 'feet', name: 'Feet at the bottom', short: 'Feet low', lens: '1x',
    when: 'Tall scenery above her: trees, mountains, sky.',
    how: 'Step back, use 1x and put her feet on the bottom line.' },
  { id: 'far', name: 'Step back and zoom', short: 'Far + zoom', lens: '3x',
    when: 'Sea, lake or far hills behind her.',
    how: 'Stand further away, zoom to 3x and frame her from the thigh up.' },
  { id: 'clean', name: 'Hide the crowd', short: 'No crowd', lens: '3x',
    when: 'A busy place with people around.',
    how: 'Zoom to 3x, hold the phone higher and point it down, so only ground or water is behind her.' },
  { id: 'diagonal', name: 'Diagonal', short: 'Diagonal', lens: '3x',
    when: 'A line in the scene: shore, railing, hills.',
    how: 'Zoom to 3x and put her in a lower corner, looking toward the open side.' },
  { id: 'scale', name: 'Small her, big view', short: 'Big view', lens: '1x',
    when: 'A huge view: mountain range, beach, big building.',
    how: 'Stand far back at 1x. She is small, low in the frame, on a side line.' },
  { id: 'portrait', name: 'Close-up portrait', short: 'Portrait', lens: '2x',
    when: 'Her face and expression, soft light.',
    how: 'Use 2x from about 1.5 m, phone at her eye level, her eyes on the top grid line.' },
];

/** Zoom a recipe wants, limited to what this camera can reach. */
export function recipeZoom(id, zoomMax) {
  if (id === 'feet' || id === 'scale') return 1;
  return Math.min(id === 'portrait' ? 2 : 3, zoomMax || 3);
}

// Where she stands left to right. 'auto' (diagonal only) follows the way she faces.
export const POSITIONS = { left: 0.33, middle: 0.5, right: 0.67 };
const posX = (pos) => POSITIONS[pos] ?? 0.5;
const posName = (pos) => (pos === 'left' ? 'on the left line' : pos === 'right' ? 'on the right line' : 'in the middle');

/**
 * Where to draw the target outline (frame fractions): centre x, head top, body bottom,
 * and either `wide` (body width relative to figure height) or explicit headR / bodyW.
 * pos: 'left' | 'middle' | 'right' | 'auto'
 */
export function recipeGhost(id, m, pos = 'middle') {
  const x = posX(pos);
  if (id === 'feet') return { x, top: 0.45, bottom: 0.965, wide: 0.24, line: 0.965 };
  if (id === 'far') return { x, top: 0.3, bottom: 1.35, wide: 0.24 };
  if (id === 'clean') return { x, top: 0.2, bottom: 0.98, wide: 0.42 };
  if (id === 'scale') return { x, top: 0.62, bottom: 0.86, wide: 0.24 };
  if (id === 'portrait') return { x, top: 0.13, bottom: 1.3, headR: 0.13, bodyW: 0.55 };
  // Diagonal: she goes on the side opposite to where she looks, so the open space is in front of her.
  if (pos === 'left' || pos === 'right') return { x: pos === 'left' ? 0.3 : 0.7, top: 0.3, bottom: 1.5, wide: 0.24 };
  const left = m && m.person ? (m.facing > 0 || (m.facing === 0 && m.bodyCx < 0.5)) : false;
  return { x: left ? 0.3 : 0.7, top: 0.3, bottom: 1.5, wide: 0.24 };
}

/**
 * Same result shape as evaluate(), but checks the chosen recipe instead of the general rules.
 * ctx adds: pos ('left' | 'middle' | 'right' | 'auto'), zoomMax, others.
 */
export function evaluateRecipe(m, id, ctx) {
  if (!m.person) return { state: 'search', fixes: [], tips: [] };
  const fixes = [], tips = [];
  const F = (...a) => fixes.push(fix(...a));
  const zoom = ctx.zoom || 1, canZoom = !!ctx.canZoom;
  const pitch = typeof ctx.pitch === 'number' ? ctx.pitch : null;
  const roll = typeof ctx.roll === 'number' ? ctx.roll : null;
  const pos = ctx.pos || 'middle';
  const want = recipeZoom(id, ctx.zoomMax);
  const full = m.shot === 'full';
  const nearlyFull = full || (m.cut && m.cut.part === 'shin');
  // Turning the phone left slides her to the right in the picture, and the other way round.
  const place = (x, limit) => {
    const tx = posX(pos);
    if (Math.abs(x - tx) > limit) {
      const turn = x < tx ? 'left' : 'right';
      F('r-place', `Turn the phone a little to the ${turn} to put her ${posName(pos)}.`, turn);
    } else if (pos !== 'middle' && ((pos === 'left' && m.facing < 0) || (pos === 'right' && m.facing > 0))) {
      tips.push(tip('look-open', 'Say: "Turn your face toward the open side."'));
    }
  };
  const needZoom = () => {
    if (canZoom && zoom < want - 0.3) F('r-zoom', want >= 2.5 ? 'This recipe needs zoom. Tap 3x.' : want >= 1.8 ? 'This recipe needs zoom. Tap 2x.' : 'This recipe needs zoom. Zoom in as far as it goes.', 'zoom');
  };

  if (id === 'feet') {
    if (canZoom && (zoom < 0.9 || zoom > 1.4)) F('r-zoom', 'This recipe uses the wide lens. Tap 1x.', 'zoom');
    if (m.cut && m.cut.part === 'feet') {
      F('r-feet-in', 'Tilt down slightly so her whole feet are in.', 'down');
    } else if (m.feetHidden) {
      tips.push(tip('feet-hidden', 'I cannot see her feet. Put the bottom of her dress or shoes on the bottom line.', 'down'));
    } else if (!full) {
      F('r-step-back', 'Step back until her feet are in the picture.', 'back');
    } else if (m.heightFrac !== null) {
      if (m.heightFrac > 0.66) F('r-too-big', 'Step back: leave the top of the frame for the scenery.', 'back');
      else if (m.heightFrac < 0.3) F('r-too-small', 'Step closer: she is too small.', 'forward');
      if (m.footroom > 0.07) F('r-feet-line', 'Tilt up slightly until her feet reach the bottom line.', 'up');
      else if (m.footroom < 0.006) F('r-feet-edge', 'Tilt down a touch: keep her whole foot in.', 'down');
      place(m.faceCx, 0.12);
    }
    if (pitch !== null && pitch < -16) F('r-upright', 'Lower the phone and hold it more upright.', 'lower');
  } else if (id === 'far') {
    needZoom();
    if (nearlyFull) F('r-closer', 'Move closer: frame her from the thigh up.', 'forward');
    else if (m.shot === 'close') F('r-further', 'Step back: show her down to the waist.', 'back');
    else if (m.cut && m.cut.part === 'thigh' && m.cut.frac > 0.8) F('cut-knees', 'Frame ends at her knees. Move in a little.', 'forward');
    if (m.eyeY !== null) {
      if (m.eyeY < 0.24) F('r-more-scene', 'Tilt up slightly: leave more scenery above her head.', 'up');
      else if (m.eyeY > 0.52) F('r-less-scene', 'Tilt down slightly: she is too low in the frame.', 'down');
    }
    place(m.bodyCx, 0.14);
  } else if (id === 'clean') {
    needZoom();
    if (pitch !== null) {
      if (pitch > -5) F('r-angle', 'Hold the phone higher and point it down a little, so ground or water fills the background.', 'raise');
      else if (pitch < -45) F('r-steep', 'Too steep. Lower the phone a little.', 'lower');
    }
    if (ctx.others > 0) F('r-people', 'Someone is still behind her. Point down more, zoom in, or step sideways.', 'search');
    if (m.headTopY !== null) {
      if (m.headTopY < 0.05) F('r-head-space', 'Tilt up slightly: leave a little space above her head.', 'up');
      else if (m.headTopY > 0.42) F('r-fill', 'Step closer or zoom in: she should fill most of the frame.', 'forward');
    }
    place(m.bodyCx, 0.16);
  } else if (id === 'diagonal') {
    needZoom();
    if (nearlyFull) F('r-closer', 'Move closer: frame her from the waist up.', 'forward');
    const side = m.bodyCx < 0.5 ? 'left' : 'right';
    const chosen = pos === 'left' || pos === 'right' ? pos : null;
    const wantSide = chosen || (m.facing < 0 ? 'right' : m.facing > 0 ? 'left' : null);
    if ((wantSide && side !== wantSide) || Math.abs(m.bodyCx - 0.5) < 0.1) {
      const target = wantSide || side;
      const turn = target === 'right' ? 'left' : 'right';
      F('r-corner', `Put her in the lower ${target} corner: turn the phone a little to the ${turn}.`, turn);
    } else if (Math.abs(m.bodyCx - 0.5) > 0.36) {
      F('r-corner-far', 'She is too close to the edge. Turn the phone back toward her a little.', side);
    }
    if (m.eyeY !== null) {
      if (m.eyeY < 0.3) F('r-lower', 'Tilt up slightly: her head should sit near the middle, with scenery above.', 'up');
      else if (m.eyeY > 0.62) F('r-higher', 'Tilt down slightly: she is too low.', 'down');
    }
    const facesEdge = (side === 'left' && m.facing < 0) || (side === 'right' && m.facing > 0);
    if (m.facing === 0 || (chosen && facesEdge)) tips.push(tip('look-open', 'Say: "Turn your face toward the open side."'));
  } else if (id === 'scale') {
    if (canZoom && zoom > 1.4) F('r-zoom', 'This recipe uses the wide lens. Tap 1x.', 'zoom');
    if (!full) {
      F('r-step-back', 'Step far back: her whole body should be small in the view.', 'back');
    } else if (m.heightFrac !== null) {
      if (m.heightFrac > 0.36) F('r-too-big', 'Step further back: she should be small in a big view.', 'back');
      else if (m.heightFrac < 0.12) F('r-too-small', 'Step closer: she is too small to see.', 'forward');
      if (m.feetY < 0.6) F('r-low', 'Tilt up slightly: she should stand in the lower part of the frame.', 'up');
      else if (m.feetY > 0.96) F('r-feet-edge', 'Tilt down slightly: leave some ground below her feet.', 'down');
      place(m.bodyCx, 0.1);
    }
  } else if (id === 'portrait') {
    needZoom();
    if (m.shot === 'full' || m.shot === 'threeq') F('r-closer', 'Move closer: frame her head and shoulders.', 'forward');
    else if (zoom < 1.5 && m.distanceM !== null && m.distanceM < 0.8) F('too-close', 'Too close: her face will look stretched. Step back and zoom in.', 'back');
    if (pitch !== null) {
      if (pitch > 10) F('low-angle', 'Raise the phone to her eye level.', 'raise');
      else if (pitch < -15) F('high-angle', 'Lower the phone to her eye level.', 'lower');
    }
    if (m.eyeY !== null) {
      if (m.eyeY < 0.24) F('r-eyes-high', 'Tilt up slightly: put her eyes on the top grid line.', 'up');
      else if (m.eyeY > 0.46) F('r-eyes-low', 'Tilt down slightly: put her eyes on the top grid line.', 'down');
    }
    place(m.faceCx, 0.12);
  }

  if (roll !== null && Math.abs(roll) > T.rollMax) F('level', 'Straighten the phone: match the level line.', 'level', 'Straighten the phone.');
  addLight(ctx.light, fixes, tips);
  if (id !== 'clean' && ctx.others > 0) tips.push(tip('people', 'Other people are in the frame. Wait a moment, or try the "Hide the crowd" recipe.', 'search'));
  return { state: fixes.length ? 'fix' : 'ready', fixes, tips };
}

/**
 * With several people detected, choose who the photo is of: the largest figure,
 * staying with the previous choice when it is still nearly as large.
 * Returns the chosen landmarks, how many other people are visible, and her centre.
 */
export function pickSubject(poses, prevCentre = null) {
  if (!poses || !poses.length) return { landmarks: null, others: 0, centre: null };
  const seen = [];
  for (const lm of poses) {
    let top = 1, bottom = 0, left = 1, right = 0, n = 0;
    for (const p of lm) {
      if ((p.visibility ?? 0) >= T.vis && inFrame(p)) {
        n++; top = Math.min(top, p.y); bottom = Math.max(bottom, p.y); left = Math.min(left, p.x); right = Math.max(right, p.x);
      }
    }
    if (n >= 4 && bottom - top > 0.03) seen.push({ lm, size: bottom - top, x: (left + right) / 2, y: (top + bottom) / 2 });
  }
  if (!seen.length) return { landmarks: poses[0], others: 0, centre: null };
  let main = seen.reduce((a, b) => (b.size > a.size ? b : a));
  if (prevCentre) {
    const near = (s) => Math.hypot(s.x - prevCentre.x, s.y - prevCentre.y);
    const keep = seen.filter((s) => s.size >= 0.7 * main.size).reduce((a, b) => (near(b) < near(a) ? b : a));
    if (near(keep) < 0.25) main = keep;
  }
  return { landmarks: main.lm, others: seen.length - 1, centre: { x: main.x, y: main.y } };
}
