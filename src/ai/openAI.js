import { AppError } from '../utils/AppError.js';
import { sharedTokenBudget } from './tokenBudget.js';

// Responses API wrapper, following the modular interface in the supplied OpenAI.mjs.
// https://developers.openai.com/api/reference/resources/responses/methods/create
export class OpenAIClient {
  constructor({apiKey = process.env.OPENAI_API_KEY, fetchImpl = fetch, budget = sharedTokenBudget} = {}) {
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.budget = budget;
  }
  check() {
    if (!this.apiKey?.trim()) throw new AppError('Add OPENAI_API_KEY to .env and restart, or turn AI titles off.', 503, 'OPENAI_KEY_MISSING');
  }
  async countInput(input, {instructions, model, reasoningEffort, signal}) {
    const response = await this.fetch('https://api.openai.com/v1/responses/input_tokens', {
      method: 'POST', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(20000)]),
      headers: {'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`},
      body: JSON.stringify({model, instructions, input, ...(reasoningEffort ? {reasoning: {effort: reasoningEffort}} : {})}),
    });
    if (!response.ok) throw new AppError('Cannot verify the AI token count. Check API key/model access and retry.', 503, 'AI_TOKEN_COUNT_FAILED');
    const data = await response.json();
    if (!Number.isSafeInteger(data.input_tokens) || data.input_tokens < 0) throw new AppError('Invalid AI token count. Generation was blocked.', 503, 'AI_TOKEN_COUNT_FAILED');
    return data.input_tokens;
  }
  async ask(prompt, {instructions, model, maxOutputTokens = 48, reasoningEffort, maxTotalTokens, targetTotalTokens, shortenInput, signal} = {}) {
    this.check();
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw new AppError('Invalid AI output limit.', 400, 'AI_TOKEN_LIMIT');
    const countOptions = {instructions, model, reasoningEffort, signal};
    let input = prompt;
    let inputTokens = await this.countInput(input, countOptions);
    for (let attempt = 0; attempt < 6 && shortenInput && inputTokens + maxOutputTokens > (targetTotalTokens ?? maxTotalTokens); attempt++) {
      const shorter = shortenInput(input);
      if (shorter === input || !shorter) break;
      input = shorter;
      inputTokens = await this.countInput(input, countOptions);
    }
    const reservedTokens = inputTokens + maxOutputTokens;
    if (maxTotalTokens !== undefined && reservedTokens > maxTotalTokens) throw new AppError('AI request exceeds its token limit. Shorten the context.', 400, 'AI_TOKEN_LIMIT');
    signal?.throwIfAborted();
    const reservation = await this.budget.reserve(reservedTokens);
    let response;
    try {
      response = await this.fetch('https://api.openai.com/v1/responses', {
        method: 'POST', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(20000)]),
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`},
        body: JSON.stringify({model, instructions, input, max_output_tokens: maxOutputTokens, store: false,
          ...(reasoningEffort ? {reasoning: {effort: reasoningEffort}} : {})}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new AppError('AI title request timed out or could not connect. Retry.', 502, 'OPENAI_CONNECTION_FAILED');
    }
    if (!response.ok) throw new AppError(response.status === 401 ? 'Check OPENAI_API_KEY in .env, then restart.' : 'AI title request failed. Check API quota/model access and retry.', 502, 'OPENAI_REQUEST_FAILED');
    const data = await response.json();
    // usage.output_tokens includes reasoning; total also includes cached input tokens.
    const usage = data.usage?.total_tokens;
    await this.budget.settle(reservation, Number.isSafeInteger(usage) && usage >= inputTokens ? usage : undefined);
    if (data.status !== 'completed') throw new AppError('AI title response was incomplete. Retry.', 502, 'OPENAI_INCOMPLETE');
    return (data.output || []).filter(item => item.type === 'message').flatMap(item => item.content || [])
      .filter(item => item.type === 'output_text').map(item => item.text).join('').trim();
  }
}
