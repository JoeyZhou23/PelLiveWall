import { createHash } from 'node:crypto';
import { ResolveError, getJson, getText, hostOf, toHttps } from './http.js';

const DID = '10000000000000000000000000001501';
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
  return { roomId, ownerName, title, showStatus };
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
  const key = await getEncryptionKey(rid);
  const base = await requestPlay(key, rid, -1, referer);
  if (base.error !== 0 || !base.data?.rtmp_url || !base.data?.rtmp_live) {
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
    anchor: { name: meta.ownerName || '', avatar: '' },
    title: meta.title || meta.ownerName || '公开直播间',
    streams,
    split: null,
  };
}
