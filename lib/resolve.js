import { resolveDouyin } from './douyin.js';
import { resolveDouyu } from './douyu.js';
import { resolveHuya } from './huya.js';
import { resolveKuaishou } from './kuaishou.js';

const PLATFORMS = {
  douyin: resolveDouyin,
  douyu: resolveDouyu,
  huya: resolveHuya,
  kuaishou: resolveKuaishou,
};

const CACHE_TTL = 12_000;
const cache = new Map();

export function isPlatform(value) {
  return Object.prototype.hasOwnProperty.call(PLATFORMS, value);
}

export async function resolveRoom(platform, room, options = {}) {
  const fn = PLATFORMS[platform];
  if (!fn) throw new Error('不支持的平台');
  const key = `${platform}:${room}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (!options.refresh && hit && now - hit.at < CACHE_TTL) return hit.data;
  const data = await fn(room, options);
  if (cache.size > 300) cache.clear();
  cache.set(key, { at: now, data });
  return data;
}
