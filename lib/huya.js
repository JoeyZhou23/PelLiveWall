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

  // Prefer the lowest line index (primary CDN), then deduplicate by stream name (quality tier).
  const minLine = Math.min(...list.map((x) => Number(x.iLineIndex ?? 0)));
  const candidates = list.filter((x) => Number(x.iLineIndex ?? 0) === minLine);
  const streams = [];
  const seen = new Set();

  candidates.forEach((item, index) => {
    const label = qualityLabel(item, index);
    const flv = buildUrl(item.sFlvUrl, item.sStreamName, item.sFlvUrlSuffix, item.sFlvAntiCode);
    if (flv && !seen.has(flv)) {
      seen.add(flv);
      streams.push({ type: 'flv', url: flv, quality: label, host: hostOf(flv) });
    }
    const hls = buildUrl(item.sHlsUrl, item.sStreamName, item.sHlsUrlSuffix, item.sHlsAntiCode);
    if (hls && !seen.has(hls)) {
      seen.add(hls);
      streams.push({ type: 'hls', url: hls, quality: label, host: hostOf(hls) });
    }
  });

  if (!streams.length) throw new ResolveError('公开页面未提供播放源');

  return {
    anchor: { name: String(info.nick || '').trim(), avatar: info.avatar180 || '' },
    title: String(info.roomName || info.nick || '公开直播间'),
    streams,
    split: null,
  };
}
