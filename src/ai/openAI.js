import { AppError } from '../utils/AppError.js';

// Responses API wrapper, following the modular interface in the supplied OpenAI.mjs.
// https://developers.openai.com/api/reference/resources/responses/methods/create
export class OpenAIClient {
  constructor({apiKey = process.env.OPENAI_API_KEY, fetchImpl = fetch} = {}) {
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
  }
  check() {
    if (!this.apiKey?.trim()) throw new AppError('Add OPENAI_API_KEY to .env and restart, or turn AI titles off.', 503, 'OPENAI_KEY_MISSING');
  }
  async ask(prompt, {instructions, model, maxOutputTokens = 48, reasoningEffort, signal} = {}) {
    this.check();
    let response;
    try {
      response = await this.fetch('https://api.openai.com/v1/responses', {
        method: 'POST', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(20000)]),
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}`},
        body: JSON.stringify({model, instructions, input: prompt, max_output_tokens: maxOutputTokens, store: false,
          ...(reasoningEffort ? {reasoning: {effort: reasoningEffort}} : {})}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new AppError('AI title request timed out or could not connect. Retry.', 502, 'OPENAI_CONNECTION_FAILED');
    }
    if (!response.ok) throw new AppError(response.status === 401 ? 'Check OPENAI_API_KEY in .env, then restart.' : 'AI title request failed. Check API quota/model access and retry.', 502, 'OPENAI_REQUEST_FAILED');
    const data = await response.json();
    if (data.status !== 'completed') throw new AppError('AI title response was incomplete. Retry.', 502, 'OPENAI_INCOMPLETE');
    return (data.output || []).filter(item => item.type === 'message').flatMap(item => item.content || [])
      .filter(item => item.type === 'output_text').map(item => item.text).join('').trim();
  }
}
