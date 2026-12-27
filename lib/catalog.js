// The tested models. Sizes come from Lemonade when it answers; the numbers here are the fallback.
// Speeds: Ryzen AI Max+ 395, 128 GB, short prompts, one request at a time.
const timeouts = {
  timeoutMs: 7200000,
  streamIdleTimeoutMs: 1800000, // the first message also loads the model, which can take minutes
  retryPolicy: { mode: 'normal', maxRetries: 1, retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TRANSPORT'] },
  compat: { supportsReasoningEffort: true },
}

export const CATALOG = [
  {
    key: 'flash-next',
    lemonade: 'Qwen3.8-Flash-Next-Halogen',
    name: 'Qwen3.8 Flash-Next',
    summary: 'The more accurate of the two. Best for coding and long tasks.',
    downloadGB: 120.3,
    memoryGB: 96,
    tokensPerSecond: 77,
    vision: true,
    contextWindow: 262144,
    provider: {
      ...timeouts,
      reasoning: 'medium', // without a level dsh turns thinking off: 12 of 30 coding tasks solved, against 25 with medium
      model: { maxTokens: 32768, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', medium: 'medium', xhigh: 'xhigh' } },
    },
  },
  {
    key: 'qwen4-35b',
    lemonade: 'Qwen4-35B-A3B-Halogen',
    name: 'Qwen4 35B',
    summary: 'The fast one. Good for questions, summaries and small edits.',
    downloadGB: 40.3,
    memoryGB: 48,
    tokensPerSecond: 127,
    vision: true,
    contextWindow: 262144,
    provider: {
      ...timeouts,
      reasoning: 'medium', // without a level dsh turns thinking off: 12 of 30 coding tasks solved, against 18 with it
      model: { maxTokens: 32768, input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low', medium: 'high', xhigh: 'xhigh' } }, // its template rejects "medium"
    },
  },
]
