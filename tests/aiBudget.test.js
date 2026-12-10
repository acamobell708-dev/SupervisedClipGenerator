import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, unlink, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { TokenBudget } from '../src/ai/tokenBudget.js';
import { OpenAIClient } from '../src/ai/openAI.js';
import { ClipTitleService } from '../src/services/clipTitleService.js';
import { AI_MODELS } from '../src/ai/models.js';

async function ledger(t, limit = 100) {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-budget-'));
  t.after(async () => {for (const name of await readdir(directory)) await unlink(path.join(directory, name)); await rmdir(directory);});
  let date = new Date('2026-12-10T23:59:00Z');
  const options = {filePath: path.join(directory, 'usage.json'), limit, now: () => date};
  return {budget: new TokenBudget(options), options, setDate: value => {date = new Date(value);}};
}

test('shared daily budget persists actual and reserved tokens, blocks overspending and resets at UTC midnight', async t => {
  const {budget, options, setDate} = await ledger(t);
  const reservation = await budget.reserve(70);
  await assert.rejects(new TokenBudget(options).reserve(31), {code: 'AI_DAILY_LIMIT'});
  await budget.settle(reservation, 20);
  const uncertain = await new TokenBudget(options).reserve(80);
  await budget.settle(uncertain, undefined); // Timeout/missing usage must not refund.
  await assert.rejects(budget.reserve(1), {code: 'AI_DAILY_LIMIT'});
  setDate('2026-12-11T00:00:00Z');
  const next = await budget.reserve(100);
  await assert.rejects(budget.reserve(1), {code: 'AI_DAILY_LIMIT'});
  // Late completion from yesterday cannot refund today's allowance.
  await budget.settle(uncertain, 10);
  await assert.rejects(budget.reserve(1), {code: 'AI_DAILY_LIMIT'});
  assert.equal(next.day, '2026-12-11');
});

test('concurrent clients cannot both spend the same remaining daily tokens', async t => {
  const {budget, options} = await ledger(t);
  const results = await Promise.allSettled([budget.reserve(60), new TokenBudget(options).reserve(60)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'AI_DAILY_LIMIT');
});

test('corrupt ledgers and conflicting process locks block generation rather than reset the allowance', async t => {
  const {budget, options} = await ledger(t);
  await writeFile(options.filePath, '{bad');
  await assert.rejects(budget.reserve(10), {code: 'AI_BUDGET_INVALID'});
  await writeFile(options.filePath, JSON.stringify({version: 1, days: {'2026-12-10': {used: -10, reservations: {}}}}));
  await assert.rejects(budget.reserve(10), {code: 'AI_BUDGET_INVALID'});
  await writeFile(`${options.filePath}.lock`, 'other process');
  await assert.rejects(budget.reserve(10), {code: 'AI_BUDGET_LOCKED'});
});

test('title context is counted and compacted toward 350 total tokens; one generation is reused', async t => {
  const {budget, options} = await ledger(t, 2000);
  let generations = 0, counts = 0, actualUsage;
  const ai = new OpenAIClient({apiKey: 'test', budget, fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'gpt-5.4');
    const inputTokens = 90 + Buffer.byteLength(body.input, 'utf8');
    if (url.endsWith('/input_tokens')) {counts++; return Response.json({input_tokens: inputTokens});}
    generations++;
    assert.equal(body.reasoning.effort, 'none');
    assert.ok(body.input.includes('Video: '));
    assert.ok(body.input.includes('Comment: '));
    assert.ok(inputTokens + body.max_output_tokens <= 350);
    actualUsage = inputTokens + 6;
    return Response.json({status: 'completed', usage: {total_tokens: actualUsage},
      output: [{type: 'message', content: [{type: 'output_text', text: 'An Unexpected Twist'}]}]});
  }});
  const service = new ClipTitleService({ai});
  const input = {videoId: 'M7lc1UVf-VE', startSeconds: 0, endSeconds: 25, videoTitle: 'Original video', comment: 'Surprising context '.repeat(100)};
  assert.equal(await service.generate(input), 'An Unexpected Twist');
  await service.generate(input);
  assert.equal(generations, 1);
  assert.ok(counts > 1);
  const saved = JSON.parse(await readFile(options.filePath, 'utf8')).days['2026-12-10'];
  assert.equal(saved.used, actualUsage);
  assert.deepEqual(saved.reservations, {});
});

test('hard per-title and daily caps block the generation request before any spend', async t => {
  const {budget} = await ledger(t, 10);
  let generations = 0;
  const ai = new OpenAIClient({apiKey: 'test', budget, fetchImpl: async url => {
    if (url.endsWith('/input_tokens')) return Response.json({input_tokens: 500});
    generations++; return Response.json({});
  }});
  await assert.rejects(ai.ask('context', AI_MODELS.clipTitle), {code: 'AI_TOKEN_LIMIT'});
  ai.fetch = async url => {
    if (url.endsWith('/input_tokens')) return Response.json({input_tokens: 20});
    generations++; return Response.json({});
  };
  await assert.rejects(ai.ask('context', AI_MODELS.clipTitle), {code: 'AI_DAILY_LIMIT'});
  assert.equal(generations, 0);
});

test('ambiguous provider failure retains its reservation across restart', async t => {
  const {budget, options} = await ledger(t, 100);
  const ai = new OpenAIClient({apiKey: 'test', budget, fetchImpl: async url => {
    if (url.endsWith('/input_tokens')) return Response.json({input_tokens: 30});
    throw new Error('Connection lost after sending');
  }});
  await assert.rejects(ai.ask('context', {model: 'gpt-5.4', maxOutputTokens: 48}), {code: 'OPENAI_CONNECTION_FAILED'});
  await assert.rejects(new TokenBudget(options).reserve(23), {code: 'AI_DAILY_LIMIT'});
});
