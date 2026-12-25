import vm from 'node:vm';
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

// 直播页上的 TT_ROOM_DATA / TT_PROFILE_INFO 是标准 JSON，直接截取即可。
function parseJsonAfterMarker(html, marker) {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const brace = html.indexOf('{', at);
  if (brace < 0) return null;
  const chunk = extractBalanced(html, brace);
  if (!chunk) return null;
  try {
    return JSON.parse(chunk);
  } catch {
    return null;
  }
}

// 视频站页面里的 `var videoData = {...}` / `var videoDefinitions = {...}` 含
// TarsStream 序列化字段（带 _proto 函数），用沙箱执行取对象。
function parseVarObject(html, marker) {
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const brace = html.indexOf('{', at);
  if (brace < 0) return null;
  const chunk = extractBalanced(html, brace);
  if (!chunk) return null;
  try {
    return vm.runInNewContext(`(${chunk})`, {}, { timeout: 3000 });
  } catch {
    return null;
  }
}

// 虎牙视频个人页的列表数据在 `window.HNF_GLOBAL_INIT = {...}` 里（含函数字段）。
export function parseHuyaInit(html) {
  const at = html.indexOf('window.HNF_GLOBAL_INIT');
  if (at < 0) return null;
  const start = html.indexOf('=', at);
  if (start < 0) return null;
  const end = html.indexOf('</script>', start);
  if (end < 0) return null;
  const raw = html.slice(start + 1, end).trim().replace(/;$/, '');
  const sandbox = {
    window: {},
    TarsStream: { Map: function () {}, String: {}, List: function () {} },
    HUYAVIDEO: {},
    console: { log() {}, warn() {}, error() {} },
  };
  vm.createContext(sandbox);
  try {
    vm.runInContext(`window.HNF_GLOBAL_INIT=${raw}`, sandbox, { timeout: 3000 });
  } catch {
    return null;
  }
  return sandbox.window.HNF_GLOBAL_INIT || null;
}

function buildUrl(base, streamName, suffix, antiCode) {
  if (!base || !streamName || !suffix || !antiCode) return '';
  const cleanBase = toHttps(base).replace(/\/$/, '');
  const cleanAnti = String(antiCode).replace(/\\u0026/g, '&');
  return `${cleanBase}/${streamName}.${suffix}?${cleanAnti}`;
}

// 虎牙直播 FLV 走同源代理：上游可能按几秒一段切片下发，代理层负责无缝续接。
function proxyStreamUrl(url) {
  return `/proxy/stream?url=${encodeURIComponent(url)}&platform=huya`;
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

function replayQuality(item) {
  const key = `${item?.sDefName || ''} ${item?.sDefinition || ''}`;
  if (/1080|4k|yuanhua|origin|蓝光/i.test(key)) return '超清';
  if (/720|1300|高清|hd/i.test(key)) return '高清';
  if (/480|540|360|350|标清|sd/i.test(key)) return '标清';
  return String(item?.sDefName || '').trim() || '回放';
}

function beijingTime(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date((n + 8 * 3600) * 1000);
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function parseClock(text) {
  const parts = String(text || '').trim().split(':').map((part) => Number(part));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

// 判断直播间当前是直播中、回放中还是未开播：
// - 虎牙「重播」间的标题/公告会带【重播】【回放】等字样（TT_ROOM_DATA.isReplay 也可能为 true）；
// - 房间处于非 ON 状态但仍有流配置，同样视为录像/回放。
function roomFlags(html, config) {
  const roomData = parseJsonAfterMarker(html, 'TT_ROOM_DATA =') || {};
  const profile = parseJsonAfterMarker(html, 'TT_PROFILE_INFO =') || {};
  const info = config?.data?.[0]?.gameLiveInfo || {};
  const list = config?.data?.[0]?.gameStreamInfoList || [];
  const intro = `${roomData.introduction || ''} ${info.roomName || ''} ${roomData.roomName || ''}`;
  const replayMark = roomData.isReplay === true || /【?\s*(重播|回放|录像)/.test(intro);
  const state = String(roomData.state || '');
  let mode = 'live';
  if (!list.length) mode = 'offline';
  else if (replayMark || (state && state !== 'ON')) mode = 'replay';
  return {
    info,
    replayMark,
    mode,
    uid: String(profile.lp || roomData.id || profile.uid || ''),
  };
}

export async function resolveHuya(room) {
  const html = await getText(`https://www.huya.com/${encodeURIComponent(room)}`, { timeout: 15000 });
  const config = parseStreamConfig(html);
  const entry = config?.data?.[0];
  if (!entry) throw new ResolveError('公开页面暂未提供直播信息', 502);

  const flags = roomFlags(html, config);
  const info = flags.info;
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
      const proxiedUrls = flvUrls.map(proxyStreamUrl);
      const flv = { type: 'flv', url: proxiedUrls[0], urls: proxiedUrls, quality: label, host: hostOf(flvUrls[0]) };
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
    mode: flags.mode,
    replayCurrent: '',
    uid: flags.uid,
  };
}

// 直播录像列表：https://www.huya.com/video/u/{uid}?tabName=live&pageIndex=1
// 页面由服务端渲染，列表数据在 window.HNF_GLOBAL_INIT.userPageLiveRecordVideoRsp 中。
export async function resolveHuyaReplays(room) {
  const html = await getText(`https://www.huya.com/${encodeURIComponent(room)}`, { timeout: 15000 });
  const config = parseStreamConfig(html);
  const flags = roomFlags(html, config);
  const replays = [];
  if (flags.uid) {
    try {
      const listHtml = await getText(
        `https://www.huya.com/video/u/${encodeURIComponent(flags.uid)}?tabName=live&pageIndex=1`,
        { timeout: 15000 }
      );
      const data = parseHuyaInit(listHtml);
      const items = data?.userPageLiveRecordVideoRsp?.videoDataList?.value || [];
      for (const item of items) {
        const video = item?.videoData;
        if (!video || !video.vid) continue;
        replays.push({
          id: String(video.vid),
          title: String(video.videoTitle || '直播录像'),
          time: beijingTime(video.uploadStartTime || video.publishTime),
          duration: Math.round(Number(video.rawDuration) || parseClock(video.duration) || 0),
          cover: String(video.covers?.cover || ''),
        });
      }
    } catch {
      // 录像列表失败不影响直播状态判断
    }
  }
  return {
    mode: flags.mode,
    current: '',
    replays,
    anchor: { name: String(flags.info.nick || '').trim(), avatar: flags.info.avatar180 || '' },
    title: String(flags.info.roomName || flags.info.nick || '公开直播间'),
  };
}

// 单场回放：https://www.huya.com/video/play/{vid}.html
// 页面内 `var videoData` + `var videoDefinitions` 给出各清晰度的 m3u8（仅 http，需经本站代理）。
export async function resolveHuyaReplay(vid) {
  const id = String(vid || '').trim();
  if (!/^\d{4,20}$/.test(id)) throw new ResolveError('无效的虎牙回放编号');
  const html = await getText(`https://www.huya.com/video/play/${id}.html`, { timeout: 15000 });
  const videoData = parseVarObject(html, 'var videoData =');
  const definitions = parseVarObject(html, 'var videoDefinitions =');
  const list = Array.isArray(definitions?.value) ? definitions.value : [];
  const streams = [];
  const seen = new Set();
  for (const item of list) {
    const rawUrl = String(item?.sM3u8 || item?.sUrl || '').trim();
    if (!rawUrl) continue;
    const quality = replayQuality(item);
    if (seen.has(quality)) continue;
    seen.add(quality);
    streams.push({ type: 'hls', url: rawUrl, quality, host: hostOf(rawUrl) });
  }
  if (!streams.length) throw new ResolveError('该虎牙回放暂无可用播放源', 502);
  return {
    mode: 'replay',
    title: String(videoData?.videoTitle || '虎牙直播录像'),
    duration: Math.round(Number(videoData?.rawDuration) || parseClock(videoData?.duration) || 0),
    anchor: {
      name: String(videoData?.userInfo?.userNick || ''),
      avatar: String(videoData?.userInfo?.avatar || ''),
    },
    streams,
    split: null,
  };
}
