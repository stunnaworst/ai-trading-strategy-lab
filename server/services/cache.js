// =============================================================================
//  cache.js — Simple two-tier cache (in-memory + on-disk JSON) for fetched
//  market data. Prevents hammering free data sources and makes repeat loads
//  instant. TTL-based expiry.
// =============================================================================
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { CACHE_DIR, config } from '../config.js';

const mem = new Map(); // key -> { ts, value }

function keyToFile(key) {
  const hash = crypto.createHash('sha1').update(key).digest('hex');
  return path.join(CACHE_DIR, `${hash}.json`);
}

/** Read from cache if fresh, else null. */
export async function cacheGet(key) {
  const now = Date.now();
  const m = mem.get(key);
  if (m && now - m.ts < config.cacheTtlMs) return m.value;

  try {
    const file = keyToFile(key);
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (now - parsed.ts < config.cacheTtlMs) {
      mem.set(key, { ts: parsed.ts, value: parsed.value });
      return parsed.value;
    }
  } catch {
    // cache miss — fine
  }
  return null;
}

/** Write to both tiers. */
export async function cacheSet(key, value) {
  const ts = Date.now();
  mem.set(key, { ts, value });
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(keyToFile(key), JSON.stringify({ ts, value }), 'utf8');
  } catch {
    // disk cache is best-effort; in-memory still works
  }
}
