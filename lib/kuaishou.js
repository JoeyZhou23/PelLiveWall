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
    out.push({ type, url, quality: String(quality || '默认'), host: hostOf(url) });
  };

  // 2026 Kuaishou room page: playUrls is an object with h264 / hevc codec nodes,
  // each containing adaptationSet[].representation[] descriptors.
  const visitDescriptors = (node, codecLabel) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) visitDescriptors(item, codecLabel);
      return;
    }
    if (typeof node !== 'object') return;
    if (Array.isArray(node.representation)) {
      for (const r of node.representation) {
        const url = r?.url || r?.playUrl;
        if (!url) continue;
        const type = /m3u8|hls/i.test(url) ? 'hls' : 'flv';
        const quality = r?.name || r?.shortName || r?.qualityType || codecLabel || '默认';
        push(url, type, quality);
      }
      return;
    }
    if (Array.isArray(node.adaptationSet)) visitDescriptors(node.adaptationSet, codecLabel);
  };

  const playUrl = detail?.liveStreamPlayUrl || detail?.playUrl || detail?.streamUrl || {};
  const container = playUrl.playUrls || playUrl.playUrlList || playUrl.streams || playUrl;

  if (container && typeof container === 'object') {
    // Prefer H.264, fall back to H.265
    if (container.h264 || container.avc) visitDescriptors(container.h264 || container.avc, 'H.264');
    if (container.hevc || container.h265) visitDescriptors(container.hevc || container.h265, 'H.265·');

    // Legacy shapes: array of stream descriptors or flat playUrl fields
    const items = Array.isArray(container) ? container : (container.playUrls || container.playUrlList || container.streams || []);
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (Array.isArray(item.representation) || Array.isArray(item.adaptationSet)) {
        visitDescriptors(item);
        continue;
      }
      const url = item.url || item.playUrl || item.flvUrl || item.hlsUrl;
      const type = /m3u8|hls/i.test(url || '') || String(item.type || '').toLowerCase() === 'hls' ? 'hls' : 'flv';
      push(url, type, item.quality || item.qualityName || item.name || '默认');
    }
    if (!Array.isArray(items)) {
      push(playUrl.hlsUrl || detail?.hlsUrl, 'hls', '默认');
      push(playUrl.flvUrl || detail?.flvUrl, 'flv', '默认');
    }
  }
  return out;
}

function kuaishouHeaders(extra = {}) {
  const cookie = process.env.KUAISHOU_COOKIE;
  return {
    Referer: 'https://live.kuaishou.com/',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    ...(cookie ? { Cookie: cookie } : {}),
    ...extra,
  };
}

function checkRiskControl(html) {
  if (/请求过快|访问频繁|安全校验|滑动验证|请稍后重试/.test(html)) {
    throw new ResolveError('快手触发了访问频率限制，请稍后再试；如频繁出现，可在 Render 环境变量中配置 KUAISHOU_COOKIE');
  }
}

export async function resolveKuaishou(room) {
  const html = await getText(`https://live.kuaishou.com/u/${encodeURIComponent(room)}`, {
    timeout: 15000,
    headers: kuaishouHeaders(),
  });
  checkRiskControl(html);

  const state = parseInitialState(html);
  const detail = state?.live?.liveDetail || state?.live?.roomInfo || state?.live?.authorLiveList?.[0];
  if (!detail) {
    throw new ResolveError('快手公开页面暂不可访问或解析规则已变化，请稍后重试');
  }
  const streams = collectStreams(detail);
  if (!streams.length) {
    if (detail.liveStatus === 0 || detail.status === 0 || detail.isLiving === false || detail.isLive === false) {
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
