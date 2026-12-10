import { open, readFile, writeFile, mkdir, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '../utils/AppError.js';
import { AI_LIMITS } from './limits.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const queues = new Map();
const integer = value => Number.isSafeInteger(value) && value >= 0;

// A durable shared ledger, separate from disposable transcript/model caches.
export class TokenBudget {
  constructor({filePath = path.join(root, '.local/ai-usage.json'), limit = AI_LIMITS.dailyTokens, now = () => new Date()} = {}) {
    if (!integer(limit) || limit < 1) throw new Error('AI daily limit must be a positive integer.');
    this.filePath = path.resolve(filePath);
    this.limit = Math.min(limit, AI_LIMITS.dailyTokens);
    this.now = now;
  }
  async transaction(action) {
    const previous = queues.get(this.filePath) || Promise.resolve();
    const job = previous.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filePath), {recursive: true});
      const lockPath = `${this.filePath}.lock`;
      let lock;
      try {lock = await open(lockPath, 'wx');}
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        // Never race another writer or silently reset an unreadable ledger.
        throw new AppError('AI budget is locked by another process. Retry; if the app crashed, stop all instances before removing .local/ai-usage.json.lock.', 503, 'AI_BUDGET_LOCKED');
      }
      const temporary = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        let ledger = {version: 1, days: {}};
        try {ledger = JSON.parse(await readFile(this.filePath, 'utf8'));}
        catch (error) {if (error.code !== 'ENOENT') throw new AppError('AI usage ledger is unreadable. Requests are blocked to protect the daily limit.', 503, 'AI_BUDGET_INVALID');}
        if (ledger.version !== 1 || !ledger.days || typeof ledger.days !== 'object' || Array.isArray(ledger.days) ||
            Object.entries(ledger.days).some(([day, entry]) => !/^\d{4}-\d{2}-\d{2}$/.test(day) || !integer(entry?.used) ||
              !entry.reservations || typeof entry.reservations !== 'object' || Array.isArray(entry.reservations) || Object.values(entry.reservations).some(value => !integer(value)))) {
          throw new AppError('AI usage ledger is invalid. Requests are blocked to protect the daily limit.', 503, 'AI_BUDGET_INVALID');
        }
        const result = action(ledger);
        await writeFile(temporary, JSON.stringify(ledger), 'utf8');
        await rename(temporary, this.filePath);
        return result;
      } finally {
        try {await unlink(temporary).catch(error => {if (error.code !== 'ENOENT') throw error;});}
        finally {await lock.close(); await unlink(lockPath);}
      }
    });
    queues.set(this.filePath, job);
    try {return await job;} finally {if (queues.get(this.filePath) === job) queues.delete(this.filePath);}
  }
  async reserve(tokens) {
    if (!integer(tokens) || tokens < 1) throw new AppError('Invalid AI token reservation.', 400, 'AI_TOKEN_LIMIT');
    return this.transaction(ledger => {
      const day = this.now().toISOString().slice(0, 10);
      const entry = ledger.days[day] ||= {used: 0, reservations: {}};
      const committed = entry.used + Object.values(entry.reservations).reduce((sum, value) => sum + value, 0);
      if (committed + tokens > this.limit) throw new AppError('Daily AI limit reached (200,000 tokens). Try after 00:00 UTC.', 429, 'AI_DAILY_LIMIT');
      const id = randomUUID();
      entry.reservations[id] = tokens;
      return {day, id, tokens};
    });
  }
  async settle(reservation, usage) {
    // Missing/uncertain usage retains the entire reservation, including after restart.
    if (!integer(usage)) return;
    await this.transaction(ledger => {
      const entry = ledger.days[reservation.day];
      const reserved = entry?.reservations[reservation.id];
      if (reserved === undefined) return;
      entry.used += Math.max(0, usage);
      delete entry.reservations[reservation.id];
    });
  }
}

export const sharedTokenBudget = new TokenBudget();
