// List prices in US dollars per million tokens, from the two companies' own price pages. Checked on the date below.
// OpenAI: developers.openai.com/api/docs/pricing, help.openai.com "Codex rate card". Anthropic: platform.claude.com pricing.
export const CHECKED = '2026-12-25';
export const CREDITS_PER_DOLLAR = 25; // OpenAI's rate card: every model costs 25 credits where the API costs $1

// [name starts with, input, cached input, output, cache write for 5 minutes, cache write for 1 hour]
const T = [
  ['claude-fable-5-2', 8, .2, 40, 10, 16], ['claude-mythos-5-2', 8, .2, 40, 10, 16],
  ['claude-fable-5-1', 10, .25, 50, 12.5, 20], ['claude-mythos-5-1', 10, .25, 50, 12.5, 20],
  ['claude-fable-5', 10, 1, 50, 12.5, 20], ['claude-mythos-5', 10, 1, 50, 12.5, 20],
  ['claude-opus-5-6', 4, .2, 20, 5, 8], ['claude-opus-5-5', 4, .2, 20, 5, 8], ['claude-opus-5', 5, .5, 25, 6.25, 10],
  ['claude-opus-4-8', 5, .5, 25, 6.25, 10], ['claude-opus-4-7', 5, .5, 25, 6.25, 10], ['claude-opus-4-6', 5, .5, 25, 6.25, 10], ['claude-opus-4-5', 5, .5, 25, 6.25, 10],
  ['claude-sonnet-5-6', 2, .1, 10, 2.5, 4], ['claude-sonnet-5-5', 2, .1, 10, 2.5, 4], ['claude-sonnet-5', 2, .2, 10, 2.5, 4],
  ['claude-sonnet-4-6', 3, .3, 15, 3.75, 6], ['claude-sonnet-4-5', 3, .3, 15, 3.75, 6],
  ['claude-haiku-5-5', .1, .01, .5, .125, .2], ['claude-haiku-4-5', 1, .1, 5, 1.25, 2],
  ['gpt-6.3-astra', 8, .4, 40, 10], ['gpt-6.2-astra', 8, .4, 40, 10], ['gpt-6-astra', 10, 1, 50],
  ['gpt-6.2-sol', 2, .1, 10, 2.5], ['gpt-6.1-sol', 2, .1, 10, 2.5], ['gpt-6-sol', 2, .2, 10],
  ['gpt-6.1-terra', 1, .05, 5, 1.25], ['gpt-6-luna', .1, .01, .5, .125],
  ['gpt-5.6-sol', 5, .5, 30], ['gpt-5.6-terra', 2, .2, 12], ['gpt-5.6-luna', .2, .02, 1.2], ['gpt-5.5', 5, .5, 30],
  ['gpt-5.3-codex', 1.75, .175, 14], ['gpt-5.2', 1.75, .175, 14],
];
// A name counts only as itself or with a date or a size in brackets behind it, so a new model never gets an old price.
export const priceOf = (model) => { const m = String(model || '').toLowerCase(); return T.find(([n]) => m.startsWith(n) && /^(-\d{8}.*|-\d{4}-\d\d-\d\d.*|\[.*|-latest|-work|)$/.test(m.slice(n.length))) || null; };

// Which price step one request falls in.
export function stepOf(model, input, fast) {
  const long = /^claude-haiku-5-5/.test(model) ? input > 100000 : /^gpt-/.test(model) && input > 272000;
  return (long ? '+long' : '') + (fast ? '+fast' : '');
}

/** t: {in, read, w5, w1, out, web}. Returns {usd, credits}, or null when the price isn't known. */
export function cost(engine, key, t) {
  const [model, ...steps] = key.split('+'), p = priceOf(model); if (!p) return null;
  const [, i, r, o, w5 = i, w1 = w5] = p, gpt = engine === 'codex', long = steps.includes('long'), fast = steps.includes('fast') ? 2 : 1;
  const a = !long ? 1 : gpt ? 2 : 5, b = !long ? 1 : gpt ? 1.5 : 5;
  const usd = ((t.in * i + t.read * r + t.w5 * w5 + t.w1 * w1) * a + t.out * o * b) * fast / 1e6 + (t.web || 0) * .01;
  // On the plan, ChatGPT charges nothing extra for long requests or for storing the cache.
  return { usd, credits: gpt ? ((t.in + t.w5 + t.w1) * i + t.read * r + t.out * o) * fast / 1e6 * CREDITS_PER_DOLLAR : null };
}
