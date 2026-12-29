// The tested models. Sizes come from Lemonade when it answers; the numbers here are the fallback.
// Speeds: Ryzen AI Max+ 395, 128 GB, short prompts, one request at a time.
export const timeouts = {
  timeoutMs: 7200000,
  streamIdleTimeoutMs: 1800000, // the first message also loads the model, which can take minutes
  retryPolicy: { mode: 'normal', maxRetries: 1, retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TRANSPORT'] },
  compat: { supportsReasoningEffort: true },
}

export const CATALOG = [
  {
    key: 'flash-next',
    lemonade: 'Qwen3.8-Flash-Next-Halogen',
    plain: 'qwen3.8-flash-next', // its name among the popular models, which leave it out
    name: 'Qwen3.8 Flash-Next',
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
    plain: 'qwen4-35b-a3b',
    name: 'Qwen4 35B',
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
