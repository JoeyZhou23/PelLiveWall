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

async function requestPlay(key, rid, rate, referer) {
  const ts = Math.floor(Date.now() / 1000);
  const auth = signStream(key, rid, ts);
  const form = new URLSearchParams({
    enc_data: String(key.enc_data || ''),
    tt: String(ts),
    did: DID,
    auth,
    cdn: '',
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

  const streams = [];
  const seen = new Set();
  const add = (data, quality) => {
    if (!data?.rtmp_url || !data?.rtmp_live) return;
    const url = toHttps(`${data.rtmp_url}/${data.rtmp_live}`);
    if (seen.has(url)) return;
    seen.add(url);
    streams.push({ type: 'flv', url, quality, host: hostOf(url) });
  };

  add(base.data, RATE_LABELS[base.data?.rate] || '默认');
  const rates = (base.data.multirates || []).map((r) => r.rate).filter((r) => r !== base.data.rate).slice(0, 2);
  for (const rate of rates) {
    try {
      const extra = await requestPlay(key, rid, rate, referer);
      if (extra.error === 0 && extra.data) add(extra.data, RATE_LABELS[rate] || `档位${rate}`);
    } catch {
      // Optional extra qualities must not fail the whole room.
    }
  }

  return {
    anchor: { name: meta.ownerName || '', avatar: '' },
    title: meta.title || meta.ownerName || '公开直播间',
    streams,
    split: null,
  };
}
