import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { ResolveError, extractBalanced, getJson, getText, hostOf, toHttps } from './http.js';

const DID = '10000000000000000000000000001501';
const VOD_DID = 'd6122a55e9f2d9ff39d9092800001701';
const RATE_LABELS = {
  0: '原画',
  1: '蓝光',
  2: '高清',
  3: '超清',
  4: '蓝光4M',
  5: '超清',
};

function md5(text) {
  return createHash('md5').update(text, 'utf8').digest('hex');
}

function parseRoomMeta(html) {
  const text = html.replace(/\\"/g, '"');
  const roomId = text.match(/["']?room_id["']?\s*:\s*(\d+)/)?.[1] || text.match(/["']?rid["']?\s*:\s*(\d+)/)?.[1];
  const ownerName = text.match(/["']?owner_name["']?\s*:\s*"([^"]*)"/)?.[1] || '';
  const title = text.match(/["']?room_name["']?\s*:\s*"([^"]*)"/)?.[1] || '';
  const showStatus = text.match(/["']?show_status["']?\s*:\s*(\d+)/)?.[1];
  const upId = text.match(/"up_id"\s*:\s*"([A-Za-z0-9]+)"/)?.[1] || '';
  return { roomId, ownerName, title, showStatus, upId };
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

// 斗鱼的轮播/回放信息：isShowLoopLogo=1 且带 vid 时，说明该房间正在回放录像。
async function loopInfoOf(rid, referer) {
  try {
    const res = await getJson(
      `https://www.douyu.com/wgapi/live/liveweb/getRoomLoopInfo?rid=${encodeURIComponent(rid)}`,
      { headers: { Referer: referer }, timeout: 8000 }
    );
    return res?.data || null;
  } catch {
    return null;
  }
}

function loopingOf(loop) {
  return Boolean(loop && Number(loop.isShowLoopLogo) === 1 && loop.vid);
}

async function getEncryptionKey(rid) {
  const res = await getJson(
    `https://www.douyu.com/wgapi/livenc/liveweb/websec/getEncryption?did=${DID}`,
    { headers: { Referer: `https://www.douyu.com/${rid}` }, timeout: 12000 }
  );
  if (res.error !== 0 || !res.data) {
    throw new ResolveError('斗鱼加密参数获取失败，请稍后重试', 502);
  }
  return res.data;
}

function signStream(key, rid, ts) {
  const plain = Number(key.is_special) === 1 ? '' : String(rid) + String(ts);
  let acc = String(key.rand_str || '');
  const rounds = Math.max(0, Number(key.enc_time) || 0);
  for (let i = 0; i < rounds; i++) acc = md5(acc + key.key);
  return md5(acc + key.key + plain);
}

async function requestPlay(key, rid, rate, referer, cdn = '') {
  const ts = Math.floor(Date.now() / 1000);
  const auth = signStream(key, rid, ts);
  const form = new URLSearchParams({
    enc_data: String(key.enc_data || ''),
    tt: String(ts),
    did: DID,
    auth,
    cdn: String(cdn || ''),
    ver: 'Douyu_new',
    rate: String(rate),
    hevc: '0',
    fa: '0',
    ive: '0',
  });
  return getJson(`https://www.douyu.com/lapi/live/getH5PlayV1/${rid}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: referer,
      Origin: 'https://www.douyu.com',
    },
    body: form.toString(),
    timeout: 12000,
  });
}

function streamUrlOf(data) {
  if (!data?.rtmp_url || !data?.rtmp_live) return '';
  return toHttps(`${data.rtmp_url}/${data.rtmp_live}`);
}

// 斗鱼会按请求来源 IP 下发不同线路（海外出口常落到 ws3a 等跨网节点，直播流呈突发式到达）。
// 这里把官方 cdnsWithName 里的备用线路一并取回，交给浏览器按实测到达质量择优。
function collectLineCdns(baseData, maxExtra = 2) {
  const lines = [];
  const seen = new Set();
  const add = (cdn) => {
    if (typeof cdn !== 'string' || !cdn || cdn.length > 48 || seen.has(cdn)) return;
    seen.add(cdn);
    lines.push(cdn);
  };
  add(baseData?.rtmp_cdn);
  const list = [
    ...(Array.isArray(baseData?.cdnsWithName) ? baseData.cdnsWithName.map((x) => x?.cdn) : []),
    ...(Array.isArray(baseData?.cdns) ? baseData.cdns : []),
  ];
  for (const cdn of list) add(cdn);
  return lines.slice(1, 1 + maxExtra);
}

export async function resolveDouyu(room) {
  const referer = `https://www.douyu.com/${encodeURIComponent(room)}`;
  const html = await getText(referer, { timeout: 15000 });
  const meta = parseRoomMeta(html);
  const rid = meta.roomId || room;
  const anchor = { name: meta.ownerName || '', avatar: '' };
  const title = meta.title || meta.ownerName || '公开直播间';

  const loop = await loopInfoOf(rid, referer);
  const looping = loopingOf(loop);
  const replayCurrent = looping ? String(loop.vid) : '';

  const key = await getEncryptionKey(rid);
  const base = await requestPlay(key, rid, -1, referer);
  if (base.error !== 0 || !base.data?.rtmp_url || !base.data?.rtmp_live) {
    // 轮播回放时直播接口可能不给流，把状态交给前端走回放场次。
    if (looping) {
      return { anchor, title, streams: [], split: null, mode: 'replay', replayCurrent };
    }
    if (base.error === -6 || base.error === 0) throw new ResolveError('该公开直播间当前未开播');
    throw new ResolveError(`斗鱼播放源获取失败（${base.msg || base.error}）`, 502);
  }

  const extraCdns = collectLineCdns(base.data);
  const plans = [{ rate: -1, base: base.data, label: RATE_LABELS[base.data?.rate] || '默认' }];
  const seenRates = new Set([base.data?.rate]);
  for (const item of base.data.multirates || []) {
    const rate = item?.rate;
    if (typeof rate !== 'number' || seenRates.has(rate) || plans.length >= 3) continue;
    seenRates.add(rate);
    plans.push({ rate, base: null, label: RATE_LABELS[rate] || `档位${rate}` });
  }

  // 每条清晰度都向官方列出的备用线路各取一次地址；全部并行，失败不影响主线路。
  await Promise.all(
    plans.map(async (plan) => {
      const requests = [];
      if (plan.base) {
        requests.push(Promise.resolve({ cdn: '', data: plan.base }));
      } else {
        requests.push(
          requestPlay(key, rid, plan.rate, referer)
            .then((res) => ({ cdn: '', data: res?.data }))
            .catch(() => null)
        );
      }
      for (const cdn of extraCdns) {
        requests.push(
          requestPlay(key, rid, plan.rate, referer, cdn)
            .then((res) => ({ cdn, data: res?.data }))
            .catch(() => null)
        );
      }
      plan.results = await Promise.all(requests);
    })
  );

  const streams = [];
  const seenHosts = new Set();
  for (const plan of plans) {
    const urls = [];
    const hosts = new Set();
    let confirmedRate = null;
    for (const result of plan.results || []) {
      const data = result?.data;
      if (!data?.rtmp_url || !data?.rtmp_live) continue;
      if (confirmedRate === null && typeof data.rate === 'number') confirmedRate = data.rate;
      const url = streamUrlOf(data);
      const host = hostOf(url);
      if (!url || !host || hosts.has(host)) continue;
      hosts.add(host);
      urls.push(url);
    }
    if (!urls.length) continue;
    const quality =
      plan.base !== null
        ? RATE_LABELS[confirmedRate ?? base.data?.rate] || '默认'
        : plan.label;
    if (seenHosts.has(hosts.values().next().value + '|' + quality)) continue;
    seenHosts.add(hosts.values().next().value + '|' + quality);
    streams.push({
      type: 'flv',
      url: urls[0],
      urls,
      quality,
      host: hostOf(urls[0]),
    });
  }

  if (!streams.length) throw new ResolveError('斗鱼播放源获取失败，请稍后重试', 502);

  return {
    anchor,
    title,
    streams,
    split: null,
    mode: looping ? 'replay' : 'live',
    replayCurrent,
  };
}

// 这位主播的历史回放场次：https://v.douyu.com/wgapi/vod/center/authorShowVideoList
export async function resolveDouyuReplays(room) {
  const referer = `https://www.douyu.com/${encodeURIComponent(room)}`;
  const html = await getText(referer, { timeout: 15000 });
  const meta = parseRoomMeta(html);
  const rid = meta.roomId || room;
  const loop = await loopInfoOf(rid, referer);
  const looping = loopingOf(loop);

  const replays = [];
  if (meta.upId) {
    try {
      const res = await getJson(
        `https://v.douyu.com/wgapi/vod/center/authorShowVideoList?up_id=${encodeURIComponent(meta.upId)}&page=1&limit=20`,
        { headers: { Referer: 'https://v.douyu.com/' }, timeout: 12000 }
      );
      for (const show of res?.data?.list || []) {
        for (const video of show?.video_list || []) {
          if (!video?.hash_id) continue;
          replays.push({
            id: String(video.hash_id),
            title: String(video.title || show.title || '直播回放'),
            time: video.start_time ? beijingTime(video.start_time) : String(show.time || '').trim(),
            duration: Math.round(Number(video.video_duration) || parseClock(video.video_str_duration) || 0),
            cover: String(video.video_pic || ''),
          });
        }
      }
    } catch {
      // 列表失败时仍返回轮播状态
    }
  }

  if (looping) {
    const vid = String(loop.vid);
    const existing = replays.find((item) => item.id === vid);
    if (existing) existing.current = true;
    else {
      const label = String(loop.titleLogoName || '当前轮播录像').replace(/^录像场次[:：]\s*/, '');
      replays.unshift({ id: vid, title: `${label}（当前轮播）`, time: '', duration: 0, cover: '', current: true });
    }
  }

  for (const item of replays) delete item.current;

  return {
    mode: looping ? 'replay' : meta.showStatus === '1' ? 'live' : 'offline',
    current: looping ? String(loop.vid) : '',
    replays,
    anchor: { name: meta.ownerName || '', avatar: '' },
    title: meta.title || meta.ownerName || '公开直播间',
  };
}

// 单场回放取流：打开 v.douyu.com/show/{hash_id}，从页面数据与签名脚本里算出取流参数，
// 再调用 getStreamUrlWeb 拿到 HLS（m3u8）地址。
export async function resolveDouyuReplay(showId) {
  const id = String(showId || '').trim();
  if (!/^[A-Za-z0-9]{6,32}$/.test(id)) throw new ResolveError('无效的斗鱼回放编号');
  const show = `https://v.douyu.com/show/${id}`;
  const html = await getText(show, { timeout: 15000 });

  const at = html.indexOf('window.$DATA=');
  if (at < 0) throw new ResolveError('斗鱼回放页面解析失败', 502);
  const chunk = extractBalanced(html, at + 'window.$DATA='.length);
  let pageData = null;
  try {
    pageData = vm.runInNewContext(`(${chunk})`, {}, { timeout: 3000 });
  } catch {
    throw new ResolveError('斗鱼回放页面数据异常', 502);
  }
  const room = pageData?.ROOM;
  if (!room?.vid || !room?.point_id) throw new ResolveError('该斗鱼回放已下架或不可播放', 404);

  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const signScript = scripts.find((body) => body.includes('ub98484234'));
  if (!signScript) throw new ResolveError('斗鱼回放取流签名脚本缺失', 502);

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    CryptoJS: { MD5: (text) => md5(String(text)) },
    window: {},
    document: {},
    navigator: {},
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  let sign = '';
  try {
    vm.runInContext(signScript, sandbox, { timeout: 5000 });
    if (typeof sandbox.ub98484234 !== 'function') throw new Error('sign function missing');
    sign = String(sandbox.ub98484234(room.point_id, VOD_DID, Math.floor(Date.now() / 1000)));
  } catch {
    throw new ResolveError('斗鱼回放取流签名失败', 502);
  }

  const res = await getJson('https://v.douyu.com/wgapi/vodnc/front/stream/getStreamUrlWeb', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: show,
      Origin: 'https://v.douyu.com',
    },
    body: `${sign}&vid=${room.vid}`,
    timeout: 12000,
  });
  const thumb = res?.data?.thumb_video || {};
  const streams = [];
  for (const [keyName, label] of [
    ['super', '超清'],
    ['high', '高清'],
    ['normal', '标清'],
  ]) {
    const item = thumb[keyName];
    if (!item?.url) continue;
    streams.push({
      type: 'hls',
      url: item.url,
      quality: label,
      bitrate: Number(item.bit_rate) || 0,
      host: hostOf(item.url),
    });
  }
  if (!streams.length) throw new ResolveError('该斗鱼回放暂无可用播放源', 502);

  return {
    mode: 'replay',
    title: String(room.name || '斗鱼直播回放'),
    duration: Math.round(Number(room.duration) || 0),
    anchor: { name: String(room.author_name || ''), avatar: '' },
    streams,
    split: null,
  };
}
