// AI Coach: sends one camera frame to Claude and gets back advice the on-device rules
// cannot give (what is behind her, which recipe suits the scene, where she should stand).
//
// The request goes straight from this phone to the Anthropic API with the user's own key.
// It only happens when the user taps "Ask AI".

import Anthropic from '../vendor/anthropic/sdk.mjs';
import { RECIPES } from './coach.js';

export const AI_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5: best advice' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5: faster, lower cost' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5: fastest, lowest cost' },
];
export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

// These models can decline a request; the API can then re-run it on another model in the same call.
const WITH_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scene', 'recipe', 'position', 'reason', 'fixes', 'pose'],
  properties: {
    scene: { type: 'string', description: 'One short sentence describing the place and the light.' },
    recipe: { type: 'string', enum: ['free', ...RECIPES.map((r) => r.id)], description: 'The recipe that suits this scene best, or "free" if none fits.' },
    position: { type: 'string', enum: ['left', 'middle', 'right'], description: 'Where she should be in the frame, left to right.' },
    reason: { type: 'string', description: 'One short sentence: why this recipe and position suit the scene.' },
    fixes: {
      type: 'array', items: { type: 'string' },
      description: 'At most three things to change, most important first. Empty if the frame is already good.',
    },
    pose: { type: 'string', description: 'One thing the photographer can say to her, as a short friendly sentence.' },
  },
};

const SYSTEM = `You are a photography coach inside a phone camera app. A beginner is about to photograph his wife and has sent you the current camera view. He will read your answer on the phone while she waits, so it must be short and immediately usable.

The app already checks these on the phone, so do not repeat them unless they are badly wrong: distance and zoom, phone height and tilt, level horizon, whether her feet or head are cut off, space above her head, and whether her face is dark.

Look at what the app cannot see:
- the background: clutter, strangers, bright objects, a pole, tree or horizon line that runs through her head or neck
- where the best part of the scenery is, and so where she should stand in the frame
- the direction and quality of the light on her
- whether her clothes stand out from or blend into the background

Choose the recipe that suits the scene:
${RECIPES.map((r) => `- "${r.id}" (${r.name}): ${r.when} ${r.how}`).join('\n')}
- "free": none of the recipes fits, ordinary coaching is best.

Choose her position so that the best scenery stays visible beside her and she looks into the open space.

Rules for your wording:
- Plain, simple English. Every sentence under 15 words.
- Each fix is one physical action for him ("Step two paces to your left") or for her ("Ask her to move away from the bin").
- Say which way to move. Left and right mean his left and right as he holds the phone.
- Be kind and practical. Never comment on her body, face, weight or age. Posing advice is about comfort and confidence.
- If there is no person in the view, say where she should stand.
- If the frame is already good, return no fixes and say so in the reason.`;

/** Shrink the current frame: the model does not need full resolution to judge a composition. */
export function frameToBase64(video, longSide = 1024) {
  const scale = Math.min(1, longSide / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82).split(',')[1];
}

/**
 * Ask Claude about the current view.
 * Returns { ok: true, advice } or { ok: false, message } with a message fit to show the user.
 */
export async function askCoach({ apiKey, model = DEFAULT_AI_MODEL, imageBase64, measurements }) {
  // dangerouslyAllowBrowser: the key belongs to the person using this phone and is stored only on it.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 60_000 });
  const params = {
    model,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 } },
        { type: 'text', text: `Live readings from the app (may be missing or rough):\n${JSON.stringify(measurements, null, 2)}` },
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
    if (error instanceof Anthropic.AuthenticationError) return fail('The API key was not accepted. Check it in Settings.');
    if (error instanceof Anthropic.PermissionDeniedError) return fail('This API key is not allowed to use that model. Try another model in Settings.');
    if (error instanceof Anthropic.RateLimitError) return fail('Too many requests, or the account is out of credit. Wait a moment and try again.');
    if (error instanceof Anthropic.BadRequestError) return fail(`The request was rejected: ${error.message}`);
    if (error instanceof Anthropic.APIConnectionError) return fail('No connection to the AI service. Check your internet and try again.');
    if (error instanceof Anthropic.APIError) return fail(`The AI service returned an error (${error.status ?? 'unknown'}). Try again shortly.`);
    return fail('Something went wrong while asking the AI.');
  }

  if (response.stop_reason === 'refusal') return fail('The AI declined to answer for this picture. Try again with a different view.');
  if (response.stop_reason === 'max_tokens') return fail('The AI answer was cut off. Try again.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    const advice = JSON.parse(text);
    advice.fixes = Array.isArray(advice.fixes) ? advice.fixes.slice(0, 3) : [];
    return { ok: true, advice };
  } catch {
    return fail('The AI answer could not be read. Try again.');
  }
}

const fail = (message) => ({ ok: false, message });
