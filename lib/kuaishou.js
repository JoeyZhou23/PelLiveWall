import { ResolveError, extractBalanced, getText, hostOf, request, toHttps } from './http.js';

function parseInitialState(html) {
  for (const marker of ['window.__INITIAL_STATE__ =', 'window.__INITIAL_STATE__=', 'window.__APOLLO_STATE__ =']) {
    const at = html.indexOf(marker);
    if (at < 0) continue;
    const brace = html.indexOf('{', at + marker.length);
    if (brace < 0) continue;
    const chunk = extractBalanced(html, brace);
    if (!chunk) continue;
    try {
      return JSON.parse(chunk);
    } catch {
      // try next marker
    }
  }
  return null;
}

function collectStreams(detail) {
  const out = [];
  const seen = new Set();
  const push = (raw, type, quality) => {
    if (typeof raw !== 'string' || !raw) return;
    const url = toHttps(raw.replace(/\\u0026/g, '&').replace(/&amp;/g, '&'));
    if (!url.startsWith('https://')) return;
    const key = `${type}:${url}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ type, url, quality, host: hostOf(url) });
  };

  const playUrl = detail?.liveStreamPlayUrl || detail?.playUrl || detail?.streamUrl || {};
  const items = playUrl.playUrls || playUrl.playUrlList || playUrl.streams || [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const type = /m3u8|hls/i.test(item.url || '') || String(item.type || '').toLowerCase() === 'hls' ? 'hls' : 'flv';
    push(item.url || item.playUrl, type, item.quality || item.qualityName || item.name || '默认');
  }
  if (Array.isArray(playUrl)) {
    for (const item of playUrl) {
      if (!item) continue;
      const type = /m3u8|hls/i.test(item.url || '') ? 'hls' : 'flv';
      push(item.url, type, item.quality || '默认');
    }
  }
  push(playUrl.hlsUrl || detail?.hlsUrl, 'hls', '默认');
  push(playUrl.flvUrl || detail?.flvUrl, 'flv', '默认');
  return out;
}

export async function resolveKuaishou(room) {
  const html = await getText(`https://live.kuaishou.com/u/${encodeURIComponent(room)}`, {
    timeout: 15000,
    headers: { Referer: 'https://live.kuaishou.com/' },
  });
  const state = parseInitialState(html);
  const detail = state?.live?.liveDetail || state?.live?.roomInfo || state?.live?.authorLiveList?.[0];
  if (!detail) {
    throw new ResolveError('快手公开页面暂不可访问或解析规则已变化，请稍后重试');
  }
  const streams = collectStreams(detail);
  if (!streams.length) {
    if (detail.liveStatus === 0 || detail.status === 0 || detail.isLive === false) {
      throw new ResolveError('该公开直播间当前未开播');
    }
    throw new ResolveError('快手公开页面未提供播放源');
  }
  return {
    anchor: {
      name: String(detail.user?.name || detail.authorName || '').trim(),
      avatar: toHttps(detail.user?.headball || detail.user?.avatar || ''),
    },
    title: String(detail.caption || detail.title || detail.user?.name || '公开直播间'),
    streams,
    split: null,
  };
}

export async function expandKuaishou(code) {
  const res = await request(`https://v.kuaishou.com/${encodeURIComponent(code)}`, {
    redirect: 'manual',
    timeout: 12000,
    mobile: true,
  });
  const location = res.headers.get('location') || '';
  const match = location.match(/live\.kuaishou\.com\/u\/([A-Za-z0-9_-]{1,80})/);
  if (!match) throw new ResolveError('快手短链接未返回有效直播间，请粘贴直播间主页链接');
  return match[1];
}
