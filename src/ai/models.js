import { AI_LIMITS } from './limits.js';

// Reusable task profiles; provider details stay outside application workflows.
export const AI_MODELS = Object.freeze({
  clipTitle: Object.freeze({model: 'gpt-5.4', maxOutputTokens: 48, reasoningEffort: 'none',
    maxTotalTokens: AI_LIMITS.titleTokens, targetTotalTokens: AI_LIMITS.titleTargetTokens}),
});
