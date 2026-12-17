import { randomUUID } from 'node:crypto';
import { AppError } from '../utils/AppError.js';

export class PreparedClipStore {
  constructor({ttlMs = 300000, limit = 8, logger = () => {}} = {}) {
    Object.assign(this, {ttlMs, limit, logger});
    this.entries = new Map();
  }
  async cleanup(entry) {
    if (entry.active || entry.cleaned) return;
    entry.cleaned = true;
    try {await entry.clip.cleanup();}
    catch {this.logger({event: 'prepared_clip_cleanup_failed'});}
  }
  async retire(token) {
    const entry = this.entries.get(token);
    if (!entry) return;
    this.entries.delete(token);
    clearTimeout(entry.timer);
    entry.retired = true;
    await this.cleanup(entry);
  }
  async add(clip) {
    while (this.entries.size >= this.limit) {
      const available = [...this.entries].find(([, entry]) => !entry.active);
      if (!available) throw new AppError('Prepared downloads are busy. Please retry shortly.', 429, 'DOWNLOAD_BUSY');
      await this.retire(available[0]);
    }
    const token = randomUUID();
    const entry = {clip, active: 0, retired: false, cleaned: false, expires: Date.now() + this.ttlMs};
    this.entries.set(token, entry);
    entry.timer = setTimeout(() => {void this.retire(token);}, this.ttlMs);
    entry.timer.unref?.();
    return token;
  }
  acquire(token) {
    const entry = this.entries.get(token);
    if (!entry || entry.expires <= Date.now()) throw new AppError('This prepared download expired. Prepare the clip again.', 410, 'PREPARED_CLIP_EXPIRED');
    entry.active++;
    let released = false;
    return {clip: entry.clip, release: async () => {
      if (released) return;
      released = true;
      entry.active--;
      if (entry.retired) await this.cleanup(entry);
    }};
  }
  async close() {await Promise.all([...this.entries.keys()].map(token => this.retire(token)));}
}
