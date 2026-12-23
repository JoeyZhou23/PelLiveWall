import {
  ResolveError,
  collectPacePayloads,
  extractBalanced,
  getText,
  hostOf,
  request,
  toHttps,
} from './http.js';

const QUALITY_LABELS = {
  ORIGIN: '原画',
  ORIGION: '原画',
  FULL_HD1: '蓝光',
  HD1: '超清',
  SD2: '高清',
  SD1: '标清',
};

function cleanUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  return toHttps(url.replace(/\\+u0026/g, '&'));
}

function streamsFromStreamUrl(streamUrl) {
  if (!streamUrl || typeof streamUrl !== 'object') return [];
  const streams = [];
  const flv = streamUrl.flv_pull_url || {};
  const hls = streamUrl.hls_pull_url_map || {};
  for (const [quality, raw] of Object.entries(flv)) {
    const url = cleanUrl(raw);
    if (!url.startsWith('https://')) continue;
    streams.push({ type: 'flv', url, quality: QUALITY_LABELS[quality] || quality, host: hostOf(url) });
  }
  for (const [quality, raw] of Object.entries(hls)) {
    const url = cleanUrl(raw);
    if (!url.startsWith('https://')) continue;
    streams.push({ type: 'hls', url, quality: QUALITY_LABELS[quality] || quality, host: hostOf(url) });
  }
  // Prefer FLV entries, then HLS; keep the native order of quality tiers.
  const seen = new Set();
  return streams.filter((s) => {
    const k = `${s.type}:${s.quality}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function parseWebStreamUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const data = JSON.parse(raw);
    const first = data?.data?.[0] || data;
    return first?.stream_url || first?.streamUrl || null;
  } catch {
    return null;
  }
}

function parseFlightObject(chunk) {
  // Douyin's React Flight payloads are sometimes double-escaped inside the HTML string.
  try {
    return JSON.parse(chunk);
  } catch {
    try {
      return JSON.parse(JSON.parse(`"${chunk}"`));
    } catch {
      return null;
    }
  }
}

function roomInfoFromPayloads(payloads) {
  const rooms = [];
  for (const payload of payloads) {
    for (const key of ['roomStore', 'roomsData']) {
      for (const marker of [`"${key}":{`, `\\"${key}\\":{`]) {
        let from = 0;
        while (true) {
          const at = payload.indexOf(marker, from);
          if (at < 0) break;
          const brace = payload.indexOf('{', at);
          const chunk = extractBalanced(payload, brace);
          from = brace + 1;
          if (!chunk) continue;
          const obj = parseFlightObject(chunk);
          if (!obj) continue;
          if ('roomInfo' in obj) {
            if (obj.roomInfo?.room) rooms.push(obj.roomInfo.room);
          } else if (Array.isArray(obj.data)) {
            rooms.push(...obj.data.map((d) => d?.room).filter(Boolean));
          }
        }
      }
    }
  }
  return rooms.filter(Boolean);
}

export async function resolveDouyin(room, options = {}) {
  const url = `https://live.douyin.com/${encodeURIComponent(room)}${options.session ? `?room_id=${encodeURIComponent(options.session)}` : ''}`;
  const html = await getText(url, { timeout: 18000 });
  const payloads = collectPacePayloads(html);
  const rooms = roomInfoFromPayloads(payloads);

  // Pick the entry that actually has a live stream, preferring the one matching our room.
  let found = rooms.find((r) => {
    const rid = String(r.web_rid || r.id_str || '');
    return rid === room && streamsFromStreamUrl(r.stream_url).length;
  });
  if (!found) found = rooms.find((r) => streamsFromStreamUrl(r.stream_url).length);
  if (!found) found = rooms.find((r) => String(r.web_rid || r.id_str || '') === room) || rooms[0];

  if (!found) throw new ResolveError('公开页面暂未提供直播信息', 502);
  const status = Number(found.status);
  let streamUrl = found.stream_url || parseWebStreamUrl(found.web_stream_url);
  let streams = streamsFromStreamUrl(streamUrl);

  // Fallback: Douyin category pages embed live rooms with stream URLs.
  if (!streams.length && status !== 4) {
    try {
      const categoryHtml = await getText('https://live.douyin.com/category/103', { timeout: 12000 });
      const catRooms = roomInfoFromPayloads(collectPacePayloads(categoryHtml));
      const match = catRooms.find((r) => String(r.web_rid || r.id_str) === room);
      if (match) {
        streams = streamsFromStreamUrl(match.stream_url);
        if (streams.length) found = { ...found, ...match };
      }
    } catch {
      // ignore fallback failure
    }
  }

  if (!streams.length) {
    if (status === 4 || found.status_str === '4') throw new ResolveError('该公开直播间当前未开播');
    throw new ResolveError('公开页面未提供播放源');
  }

  const anchor = found.owner || found.anchor || {};
  const avatar = anchor.avatar_thumb?.url_list?.[0] || anchor.avatar_large?.url_list?.[0] || '';
  return {
    anchor: {
      name: String(anchor.nickname || '').trim(),
      avatar: cleanUrl(avatar),
    },
    title: String(found.title || '公开直播间'),
    streams,
    split: null,
  };
}

export async function expandDouyin(code) {
  const res = await request(`https://v.douyin.com/${encodeURIComponent(code)}/`, {
    redirect: 'manual',
    timeout: 12000,
    mobile: true,
  });
  const location = res.headers.get('location') || '';
  if (!location) throw new ResolveError('短链接未返回跳转地址', 502);
  const match =
    location.match(/live\.douyin\.com\/(\d{4,20})/) ||
    location.match(/[?&]web_rid=(\d{4,20})/) ||
    location.match(/share\/live\/(\d{4,20})/) ||
    location.match(/\/(\d{4,20})(?:\?|$)/);
  if (!match) throw new ResolveError('短链接跳转到了不支持的页面，请粘贴直播间主页链接');
  return match[1];
}
