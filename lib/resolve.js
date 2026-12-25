import { resolveDouyin } from './douyin.js';
import { resolveDouyu, resolveDouyuReplay, resolveDouyuReplays } from './douyu.js';
import { resolveHuya, resolveHuyaReplay, resolveHuyaReplays } from './huya.js';
import { resolveKuaishou } from './kuaishou.js';

const PLATFORMS = {
  douyin: resolveDouyin,
  douyu: resolveDouyu,
  huya: resolveHuya,
  kuaishou: resolveKuaishou,
};

const REPLAY_PLATFORMS = {
  douyu: { list: resolveDouyuReplays, play: resolveDouyuReplay },
  huya: { list: resolveHuyaReplays, play: resolveHuyaReplay },
};

const CACHE_TTL = 12_000;
const cache = new Map();
const replayListCache = new Map();
const replayPlayCache = new Map();
const REPLAY_LIST_TTL = 2 * 60 * 1000;
const REPLAY_PLAY_TTL = 60 * 1000;

export function isPlatform(value) {
  return Object.prototype.hasOwnProperty.call(PLATFORMS, value);
}

export function supportsReplays(platform) {
  return Object.prototype.hasOwnProperty.call(REPLAY_PLATFORMS, platform);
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

// 回放场次列表（虎牙直播录像 / 斗鱼历史回放）
export async function resolveReplays(platform, room, options = {}) {
  const impl = REPLAY_PLATFORMS[platform];
  if (!impl) throw new Error('该平台暂不支持回放');
  const key = `${platform}:${room}`;
  const hit = replayListCache.get(key);
  if (!options.refresh && hit && Date.now() - hit.at < REPLAY_LIST_TTL) return hit.data;
  const data = await impl.list(room);
  if (replayListCache.size > 300) replayListCache.clear();
  replayListCache.set(key, { at: Date.now(), data });
  return data;
}

// 单场回放的播放源
export async function resolveReplay(platform, id) {
  const impl = REPLAY_PLATFORMS[platform];
  if (!impl) throw new Error('该平台暂不支持回放');
  const key = `${platform}:${id}`;
  const hit = replayPlayCache.get(key);
  if (hit && Date.now() - hit.at < REPLAY_PLAY_TTL) return hit.data;
  const data = await impl.play(id);
  if (replayPlayCache.size > 300) replayPlayCache.clear();
  replayPlayCache.set(key, { at: Date.now(), data });
  return data;
}
