import { isPlatform, resolveRoom } from './resolve.js';

const PROBE_TIMEOUT_MS = 15_000;
const CONCURRENCY = 4;
const MAX_ROOMS = 30;
const KEY_PATTERN = /^([a-z]+):([A-Za-z0-9_-]{1,80})$/;

const cache = new Map(); // key -> { at, result }
const inFlight = new Map(); // key -> Promise<result>

// Poll policy (China Standard Time, independent of the server timezone):
// 18:00–24:00 → every 10 minutes; 00:00–18:00 → every 60 minutes.
export function statusTtlMs(at = Date.now()) {
  const hour = new Date(at + 8 * 3600 * 1000).getUTCHours();
  return hour >= 18 ? 10 * 60 * 1000 : 60 * 60 * 1000;
}

function isOfflineError(message) {
  return /未开播|未直播|不在直播|没有直播|not live/i.test(message || '');
}

async function probe(platform, room) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ live: null, error: '检测超时' }), PROBE_TIMEOUT_MS);
  });
  const work = (async () => {
    try {
      const data = await resolveRoom(platform, room);
      const streams = Array.isArray(data?.streams) ? data.streams : [];
      const mode = data?.mode || 'live';
      const anchor = data?.anchor?.name || '';
      const title = data?.title || '';
      if (mode === 'replay') return { live: false, replay: true, anchor, title };
      if (mode === 'offline' || !streams.length) return { live: false };
      return { live: true, anchor, title };
    } catch (err) {
      if (isOfflineError(err?.message)) return { live: false };
      return { live: null, error: err?.message || '状态暂时无法判断' };
    }
  })();
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function probeOnce(key, platform, room) {
  let pending = inFlight.get(key);
  if (!pending) {
    pending = probe(platform, room).finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  return pending;
}

async function mapLimit(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

export async function resolveStatuses(rawKeys) {
  const keys = [...new Set((rawKeys || []).map((key) => String(key).trim()).filter(Boolean))].slice(0, MAX_ROOMS);
  const now = Date.now();
  const ttl = statusTtlMs(now);
  const rooms = {};
  const pending = [];

  for (const key of keys) {
    const match = key.match(KEY_PATTERN);
    if (!match || !isPlatform(match[1])) {
      rooms[key] = { live: null, error: '不支持的平台' };
      continue;
    }
    const hit = cache.get(key);
    if (hit && now - hit.at < ttl) {
      rooms[key] = hit.result;
      continue;
    }
    pending.push({ key, platform: match[1], room: match[2] });
  }

  await mapLimit(pending, CONCURRENCY, async ({ key, platform, room }) => {
    const result = await probeOnce(key, platform, room);
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), result });
    rooms[key] = result;
  });

  return {
    at: Date.now(),
    interval: Math.round(ttl / 1000),
    rooms,
  };
}
