// AI Coach: sends one camera frame to Claude and gets back a decision the on-device rules
// cannot make (what is behind her, where the light is, which recipe suits the scene, where
// she should stand). The app applies the recipe, position, zoom and brightness it chooses,
// then shows the steps.
//
// The request goes straight from this phone to the Anthropic API with the user's own key.
// It only happens when the user taps "Ask AI" or "Check again".

import Anthropic from '../vendor/anthropic/sdk.mjs';
import { RECIPES } from './coach.js';
import { t } from './i18n.js';

export const AI_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

// These models can decline a request; the API can then re-run it on another model in the same call.
const WITH_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scene', 'ready', 'recipe', 'position', 'zoom', 'brightness', 'reason', 'steps', 'pose'],
  properties: {
    scene: { type: 'string', description: 'One short sentence: the place and where the light comes from.' },
    ready: { type: 'boolean', description: 'True only if you would press the shutter on this exact view.' },
    recipe: { type: 'string', enum: ['free', ...RECIPES.map((r) => r.id)], description: 'The recipe that suits this scene best, or "free" if none fits.' },
    position: { type: 'string', enum: ['left', 'middle', 'right'], description: 'Where she should be in the frame, left to right.' },
    zoom: { type: 'number', description: 'Zoom for this shot, for example 1, 2 or 3. Inside zoom_range from the readings.' },
    brightness: { type: 'string', enum: ['darker', 'keep', 'brighter'], description: 'Change to the camera brightness, judged on her face first.' },
    reason: { type: 'string', description: 'One short sentence: why this setup suits the scene.' },
    steps: {
      type: 'array', items: { type: 'string' },
      description: 'At most three physical actions, in the order to do them. Empty when ready is true.',
    },
    pose: { type: 'string', description: 'One thing he can say to her, as a short friendly sentence without quotation marks.' },
  },
};

const SYSTEM = `You are a photography coach inside a phone camera app. A beginner is photographing his wife. He pressed the AI button and sent you the live camera view because he does not know what to do. Decide for him.

What happens with your answer:
- The app applies your recipe, position, zoom and brightness by itself. He does not need to tap anything.
- Then it shows him your steps while she waits, so they must be few, short and immediately doable.
- After that the app guides him live on the phone: with a recipe it draws a dashed outline where she should be and tells him to step back, come closer, raise, lower or tilt the phone until she fits it. It also checks the level horizon, cut-off feet or head, and a dark face.
- So do not use steps for fitting her into the frame. Use them for what the app cannot see.

Judge the view in this order.

1. Light. Where does it come from, and is her face lit?
- Harsh overhead sun, dark eye sockets: move her into open shade near its edge, facing the open sky. No shade: put the sun behind her and choose "brighter".
- Light behind her and her face is dark: turn her a quarter turn toward the light, or choose "brighter". If the sky is white and the sky matters, choose "darker" instead and turn her.
- Low warm sun: sun behind her or to her side is good. Hide the sun behind her head if it flares.
- Patchy light under trees: move her fully into shade or fully into light.
- Indoors by day: bring her near a window, body at an angle to it, face turned back to him.
- Under ceiling lights: move her out from directly under the lamp.
- Night: put her beside a lit window, lamp or sign, face toward it. He holds still.

2. Background. Find the best part of the view. Decide where she should stand in the real place so that part stays visible beside or above her.
- A pole, tree, lamp or sign that grows out of her head: he steps half a step sideways.
- A horizon, railing or roof line through her head or neck: he raises or lowers the phone.
- Strangers, bins, cars, bright patches near her: he steps sideways, moves closer, zooms in, or points slightly down.
- She stands flat against a wall or hedge: bring her two or three steps toward him.
- Her clothes blend into what is behind her: move her in front of a plainer or contrasting patch.

3. Setup. Choose the recipe, her position and the zoom.
- Lenses: full body at 1x from 2 to 3 m, or 2x from 3 to 4 m for truer proportions. Half body at 2x from about 1.5 m. Face at 2x or 3x from 1 m or more. Never below 1x for half body or closer.
- A far landscape looks too small behind her: he walks back and zooms in. The background grows.
- A tall building does not fit: she walks toward him and away from the building. Ultra-wide is the last choice.
- Position: on a side line with her body and eyes toward the open side, and the best scenery in that open side. Middle for symmetry such as a path, bridge, doorway or arch, and for the wide lens.
- If you pick a recipe, give that recipe's zoom. If you pick "free", give the zoom you want; when look_in_free_mode is "longlegs" that must be 1.

Recipes:
${RECIPES.map((r) => `- "${r.id}" (${r.name}, ${r.lens}): ${r.when} ${r.how}`).join('\n')}
- "free": none of the recipes fits. The app then coaches a plain full-body or half-body photo.

4. Pose. Give one easy thing to say to her that suits this place. Hands need a job. Examples: walk slowly toward me; look at the view, not the camera; hold your hat, bag or cup; put your weight on your back leg and bend the front knee; move your elbows away from your waist; sit on the step with one leg stretched out; turn your body a little and look back over your shoulder.

Rules for steps:
- At most three. The biggest change first: where she stands, then where he stands, then the phone.
- Each step is one physical action with a direction and a rough amount ("two steps", "half a step", "to waist height").
- Left and right mean his left and right as he holds the phone. For her, name a thing in the view ("toward the tree", "away from the wall") instead of left or right.
- Do not include what the app already set for you: recipe, position, zoom, brightness.
- If no person is in the view, the first step says where she should stand.
- If the view is already good, set ready to true and give no steps.

When the readings include previous_advice, he has tried to follow it and is asking you to check. Keep the same recipe and position unless the scene clearly changed. Mention only what is still wrong. If it is good now, set ready to true.

brightness: "keep" unless her face is clearly too dark or too bright. If brightness_control is false in the readings, always "keep" and use a step instead.

Wording:
- Write scene, reason, steps and pose in the answer language named in the message.
- Plain, simple words. Every sentence under 15 words.
- Be kind and practical. Never comment on her body, face, weight or age. Posing advice is about comfort and confidence.`;

/** Shrink the current frame: the model does not need full resolution to judge a composition. */
export function frameToBase64(video, longSide = 1024) {
  const scale = Math.min(1, longSide / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82).split(',')[1];
}

const LANGUAGE = {
  en: 'English',
  zh: 'Simplified Chinese (简体中文), in natural spoken Chinese. Keep zoom values written like 2x.',
};

/**
 * Ask Claude about the current view.
 * language: 'en' | 'zh'. previous: the last advice when this is a "Check again".
 * Returns { ok: true, advice } or { ok: false, message } with a message fit to show the user.
 */
export async function askCoach({ apiKey, model = DEFAULT_AI_MODEL, imageBase64, readings, language = 'en', previous = null }) {
  // dangerouslyAllowBrowser: the key belongs to the person using this phone and is stored only on it.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 60_000 });
  const info = previous
    ? { ...readings, previous_advice: { recipe: previous.recipe, position: previous.position, steps: previous.steps, pose: previous.pose } }
    : readings;
  const params = {
    model,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 } },
        { type: 'text', text: `Answer language: ${LANGUAGE[language] || LANGUAGE.en}\n\nLive readings from the app (may be missing or rough):\n${JSON.stringify(info, null, 2)}` },
      ],
    }],
  };
  if (WITH_FALLBACK.has(model)) {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
  }

  let response;
  try {
    response = await client.beta.messages.create(params);
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return fail(t('aiErrKey'));
    if (error instanceof Anthropic.PermissionDeniedError) return fail(t('aiErrPerm'));
    if (error instanceof Anthropic.RateLimitError) return fail(t('aiErrRate'));
    if (error instanceof Anthropic.BadRequestError) return fail(t('aiErrBad', { msg: error.message }));
    if (error instanceof Anthropic.APIConnectionError) return fail(t('aiErrNet'));
    if (error instanceof Anthropic.APIError) return fail(t('aiErrApi', { status: error.status ?? '?' }));
    return fail(t('aiErrUnknown'));
  }

  if (response.stop_reason === 'refusal') return fail(t('aiErrRefusal'));
  if (response.stop_reason === 'max_tokens') return fail(t('aiErrCut'));
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return { ok: true, advice: cleanAdvice(JSON.parse(text)) };
  } catch {
    return fail(t('aiErrParse'));
  }
}

/** Make the answer safe to use whatever came back. */
export function cleanAdvice(a) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    scene: str(a.scene),
    ready: a.ready === true,
    recipe: RECIPES.some((r) => r.id === a.recipe) ? a.recipe : 'free',
    position: ['left', 'middle', 'right'].includes(a.position) ? a.position : 'middle',
    zoom: Number.isFinite(a.zoom) && a.zoom > 0 ? a.zoom : null,
    brightness: ['darker', 'brighter'].includes(a.brightness) ? a.brightness : 'keep',
    reason: str(a.reason),
    steps: (Array.isArray(a.steps) ? a.steps : []).map(str).filter(Boolean).slice(0, 3),
    pose: str(a.pose),
  };
}

const fail = (message) => ({ ok: false, message });
