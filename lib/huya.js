import { ResolveError, extractBalanced, getText, hostOf, toHttps } from './http.js';

function parseStreamConfig(html) {
  const at = html.indexOf('stream: {');
  if (at < 0) return null;
  const brace = html.indexOf('{', at);
  const chunk = extractBalanced(html, brace);
  if (!chunk) return null;
  try {
    return JSON.parse(chunk);
  } catch {
    return null;
  }
}

function buildUrl(base, streamName, suffix, antiCode) {
  if (!base || !streamName || !suffix || !antiCode) return '';
  const cleanBase = toHttps(base).replace(/\/$/, '');
  const cleanAnti = String(antiCode).replace(/\\u0026/g, '&');
  return `${cleanBase}/${streamName}.${suffix}?${cleanAnti}`;
}

// 虎牙播放地址的 wsTime 是十六进制 Unix 秒，当前页面下发 token 仅约 5 分钟有效。
// 把过期时间交给前端，便于在失效前主动刷新解析，而不是等断流后再报错。
function tokenExpiresAt(item) {
  const anti = String(item?.sFlvAntiCode || item?.sHlsAntiCode || '').replace(/\\u0026/g, '&');
  const match = anti.match(/(?:^|&)wsTime=([0-9a-fA-F]+)/);
  if (!match) return 0;
  const seconds = parseInt(match[1], 16);
  return Number.isFinite(seconds) && seconds > 1700000000 ? seconds * 1000 : 0;
}

function qualityLabel(item, index) {
  const name = String(item.sStreamName || '');
  if (/origin|8m|4k|uhd/i.test(name)) return '原画';
  if (/hd|蓝光|超清/i.test(name)) return '超清';
  if (/sd|标清/i.test(name)) return '标清';
  const bitrate = Number(item.iBitrate || 0);
  if (bitrate >= 4000) return '原画';
  if (bitrate >= 2000) return '超清';
  if (bitrate >= 1000) return '高清';
  return index === 0 ? '默认' : `档位${index + 1}`;
}

export async function resolveHuya(room) {
  const html = await getText(`https://www.huya.com/${encodeURIComponent(room)}`, { timeout: 15000 });
  const config = parseStreamConfig(html);
  const entry = config?.data?.[0];
  if (!entry) throw new ResolveError('公开页面暂未提供直播信息', 502);

  const info = entry.gameLiveInfo || {};
  const list = entry.gameStreamInfoList || [];
  if (!list.length) throw new ResolveError('该公开直播间当前未开播');

  // 同一条流在官方配置里会按 CDN 线路重复出现（AL/TX/HS 等，iLineIndex 不同）。
  // 之前只保留最小 iLineIndex 的一条，单线路抖动或不可达时整路都播不了；
  // 现在按流名分组，把各条线路地址收进 urls，由浏览器按实测质量择优并在失败时切换。
  const groups = new Map();
  for (const item of list) {
    const name = String(item?.sStreamName || '').trim();
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }

  const streams = [];
  const usedLabels = new Set();
  let groupIndex = 0;
  for (const [name, items] of groups) {
    items.sort((a, b) => Number(a.iLineIndex ?? 0) - Number(b.iLineIndex ?? 0));
    const first = items[0];
    let label = qualityLabel(first, groupIndex);
    if (usedLabels.has(label)) label = `${label}${groupIndex + 1}`;
    usedLabels.add(label);
    const expiresAt = tokenExpiresAt(first);

    const flvUrls = [];
    const flvHosts = new Set();
    for (const item of items) {
      const url = buildUrl(item.sFlvUrl, name, item.sFlvUrlSuffix, item.sFlvAntiCode);
      const host = hostOf(url);
      if (!url || !host || flvHosts.has(host)) continue;
      flvHosts.add(host);
      flvUrls.push(url);
    }
    if (flvUrls.length) {
      const flv = { type: 'flv', url: flvUrls[0], urls: flvUrls, quality: label, host: hostOf(flvUrls[0]) };
      if (expiresAt) flv.expiresAt = expiresAt;
      streams.push(flv);
    }

    const hlsUrls = [];
    const hlsHosts = new Set();
    for (const item of items) {
      const url = buildUrl(item.sHlsUrl, name, item.sHlsUrlSuffix, item.sHlsAntiCode);
      const host = hostOf(url);
      if (!url || !host || hlsHosts.has(host)) continue;
      hlsHosts.add(host);
      hlsUrls.push(url);
    }
    if (hlsUrls.length) {
      const hls = { type: 'hls', url: hlsUrls[0], quality: label, host: hostOf(hlsUrls[0]) };
      if (expiresAt) hls.expiresAt = expiresAt;
      streams.push(hls);
    }
    groupIndex += 1;
  }

  if (!streams.length) throw new ResolveError('公开页面未提供播放源');

  return {
    anchor: { name: String(info.nick || '').trim(), avatar: info.avatar180 || '' },
    title: String(info.roomName || info.nick || '公开直播间'),
    streams,
    split: null,
  };
}
