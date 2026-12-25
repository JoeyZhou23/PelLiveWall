import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { ResolveError, UA, request } from './lib/http.js';
import { isPlatform, resolveReplay, resolveReplays, resolveRoom, supportsReplays } from './lib/resolve.js';
import { resolveStatuses } from './lib/status.js';
import { expandDouyin } from './lib/douyin.js';
import { expandKuaishou } from './lib/kuaishou.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

const STREAM_HOST_SUFFIXES = [
  'douyincdn.com', 'bytescm.com', 'bytetos.com',
  'douyucdn.cn', 'douyucdn2.cn', 'edgesrv.com', 'douyu.com',
  'huya.com', 'msstatic.com',
  'kuaishou.com', 'kwaicdn.com', 'ksyuncdn.com', 'kuaishoucdn.com',
];

const REFERERS = {
  douyin: 'https://live.douyin.com/',
  douyu: 'https://www.douyu.com/',
  huya: 'https://www.huya.com/',
  kuaishou: 'https://live.kuaishou.com/',
};

// 回放内容来自独立的点播站点：斗鱼回放要带 v.douyu.com 的来源页。
function refererFor(platform, hostname) {
  const host = String(hostname || '').toLowerCase();
  if (platform === 'douyu' && (host.endsWith('douyucdn2.cn') || host.endsWith('v.douyu.com'))) return 'https://v.douyu.com/';
  if (platform === 'huya' && (host.endsWith('videoal.cdn.huya.com') || host.includes('videotx'))) return 'https://v.huya.com/';
  return REFERERS[platform] || 'https://www.huya.com/';
}

const faultLog = [];
const inFlight = new Map();
const MAX_INFLIGHT_PER_IP = 20;

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new ResolveError('请求体过大', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isTrustedStreamHost(hostname) {
  const host = hostname.toLowerCase();
  return STREAM_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      // HTML/JS/CSS/JSON change with every deploy, so browsers must revalidate
      // them; otherwise a new index.html paired with a cached app.js hides new UI.
      'Cache-Control': ['.html', '.js', '.css', '.json'].includes(ext)
        ? 'no-cache'
        : 'public, max-age=86400',
    };
    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
}

// 虎牙直播 FLV 在部分出口线路上由上游按 3~7 秒切片下发（每次连接只给一段就 EOF），
// 且重复请求同一地址会返回「滑动窗口」内的重叠片段（时间戳从同一起点开始）。
// 代理层按 FLV tag 边界对齐去重后续接，输出时间戳严格递增的连续 FLV，
// 播放器不再每隔几秒就「连接中断」。
const STITCH_MAX_MS = 4 * 60 * 1000;
const STITCH_MAX_ROUNDS = 240;
const FLV_HEADER_BYTES = 13;

function waitDrainOrClose(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);
  });
}

async function writeToClient(res, chunk) {
  if (res.destroyed || res.writableEnded) return false;
  if (!res.write(chunk)) await waitDrainOrClose(res);
  return !res.destroyed && !res.writableEnded;
}

function parseFlvTags(buf) {
  const tags = [];
  let pos = FLV_HEADER_BYTES;
  while (pos + 15 <= buf.length) {
    const type = buf[pos];
    const size = buf.readUIntBE(pos + 1, 3);
    const ts = buf.readUIntBE(pos + 4, 3) | (buf[pos + 7] << 24);
    const end = pos + 11 + size;
    if (end + 4 > buf.length || buf.readUInt32BE(end) !== 11 + size) break;
    const key = `${ts}|${type}|${size}|${buf.subarray(pos + 11, Math.min(pos + 19, end)).toString('hex')}`;
    tags.push({ raw: buf.subarray(pos, end + 4), ts, key });
    pos = end + 4;
  }
  return tags;
}

// 返回本轮是否向客户端写入了新数据，供主循环决定是否需要短暂等待。
async function pipeStitchedRound(upstream, res, stitchState) {
  if (!upstream.body) return false;
  const chunks = [];
  const reader = Readable.fromWeb(upstream.body);
  for await (const raw of reader) {
    if (res.destroyed || res.writableEnded) {
      reader.destroy();
      return false;
    }
    chunks.push(Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
  }
  reader.destroy();
  const buf = Buffer.concat(chunks);
  if (buf.length < FLV_HEADER_BYTES + 15 || buf.subarray(0, 4).toString('latin1') !== 'FLV\x01') {
    return (await writeToClient(res, buf)) && buf.length > 0;
  }
  const tags = parseFlvTags(buf);
  if (!tags.length) return false;
  let out;
  if (!stitchState.started) {
    out = [buf.subarray(0, FLV_HEADER_BYTES), ...tags.map((t) => t.raw)];
  } else {
    const at = tags.findIndex((t) => t.key === stitchState.lastKey);
    let start = at >= 0 ? at + 1 : (tags[tags.length - 1].ts > stitchState.lastTs ? 0 : -1);
    if (start < 0 || start >= tags.length) return false;
    out = tags.slice(start).map((t) => t.raw);
  }
  const last = tags[tags.length - 1];
  if (!(await writeToClient(res, Buffer.concat(out)))) return false;
  stitchState.started = true;
  stitchState.lastKey = last.key;
  stitchState.lastTs = last.ts;
  return true;
}

async function pipeUpstream(upstream, res) {
  if (!upstream.body) return;
  const reader = Readable.fromWeb(upstream.body);
  await new Promise((resolve) => {
    const done = () => { reader.destroy(); resolve(); };
    reader.on('error', done);
    reader.on('end', done);
    res.on('close', done);
    reader.pipe(res);
  });
}

async function handleProxy(req, res, url) {
  const target = url.searchParams.get('url');
  const platform = url.searchParams.get('platform') || '';
  let parsed;
  try {
    parsed = new URL(target || '');
  } catch {
    return sendJson(res, 400, { error: '无效的流地址' });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return sendJson(res, 400, { error: '不支持的流协议' });
  }
  if (!isTrustedStreamHost(parsed.hostname)) {
    return sendJson(res, 403, { error: '不允许代理该域名' });
  }
  const headers = {
    'User-Agent': UA,
    Referer: refererFor(platform, parsed.hostname),
    Accept: '*/*',
  };
  const range = req.headers.range;
  if (range) headers.Range = range;
  const stitch = platform === 'huya' && !range && /\.flv(?:$|\?)/i.test(parsed.pathname);
  const startedAt = Date.now();
  const stitchState = { started: false, lastKey: '', lastTs: -1 };
  let round = 0;
  try {
    while (!res.destroyed && !res.writableEnded) {
      const upstream = await request(parsed.href, { headers, timeout: 30000 });
      if (!upstream.ok && upstream.status !== 206) {
        if (!res.headersSent) sendJson(res, 502, { error: `上游返回 HTTP ${upstream.status}` });
        else res.end();
        return;
      }
      if (!res.headersSent) {
        const outHeaders = {
          'Content-Type': upstream.headers.get('content-type') || 'video/x-flv',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
          'Accept-Ranges': 'bytes',
        };
        if (!stitch) {
          for (const h of ['content-length', 'content-range', 'content-encoding']) {
            const v = upstream.headers.get(h);
            if (v) outHeaders[h] = v;
          }
        }
        res.writeHead(upstream.status, outHeaders);
        if (req.method === 'HEAD' || !upstream.body) {
          res.end();
          return;
        }
      }
      if (stitch) {
        const wrote = await pipeStitchedRound(upstream, res, stitchState);
        if (res.destroyed || res.writableEnded) break;
        round += 1;
        if (round >= STITCH_MAX_ROUNDS || Date.now() - startedAt >= STITCH_MAX_MS) break;
        if (!wrote && round >= 3) await new Promise((r) => setTimeout(r, 250));
      } else {
        pipeUpstream(upstream, res);
        break;
      }
    }
    if (!res.writableEnded) res.end();
  } catch (err) {
    if (!res.headersSent) sendJson(res, 502, { error: err.message || '流代理失败' });
    else if (!res.writableEnded) res.end();
  }
}

// 回放 HLS 清单代理：回放源多为 http 明文且不允许跨域，统一由本站取清单，
// 并把分片地址重写为同源的 /proxy/stream，浏览器侧 hls.js 即可正常拉取。
async function handleHlsProxy(req, res, url) {
  const target = url.searchParams.get('url');
  const platform = url.searchParams.get('platform') || '';
  let parsed;
  try {
    parsed = new URL(target || '');
  } catch {
    return sendJson(res, 400, { error: '无效的回放清单地址' });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return sendJson(res, 400, { error: '不支持的流协议' });
  }
  if (!isTrustedStreamHost(parsed.hostname)) {
    return sendJson(res, 403, { error: '不允许代理该域名' });
  }
  try {
    const upstream = await request(parsed.href, {
      headers: {
        'User-Agent': UA,
        Referer: refererFor(platform, parsed.hostname),
        Accept: '*/*',
      },
      timeout: 20000,
    });
    if (!upstream.ok) return sendJson(res, 502, { error: `回放清单返回 HTTP ${upstream.status}` });
    const text = await upstream.text();
    if (!text.trimStart().startsWith('#EXTM3U')) return sendJson(res, 502, { error: '回放清单格式异常' });
    const rewrite = (uri) => {
      let absolute;
      try {
        absolute = new URL(uri, parsed).href;
      } catch {
        return uri;
      }
      // 嵌套清单（多码率 master playlist）继续走 /proxy/hls 重写，分片走 /proxy/stream 透传。
      const endpoint = /\.m3u8(?:$|\?)/i.test(absolute) ? '/proxy/hls' : '/proxy/stream';
      return `${endpoint}?url=${encodeURIComponent(absolute)}&platform=${encodeURIComponent(platform)}`;
    };
    const rewritten = text
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${rewrite(uri)}"`);
        return rewrite(trimmed);
      })
      .join('\n');
    res.writeHead(200, {
      'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(req.method === 'HEAD' ? '' : rewritten);
  } catch (err) {
    if (!res.headersSent) sendJson(res, 502, { error: err.message || '回放清单代理失败' });
    else res.end();
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Range',
    });
    res.end();
    return;
  }

  try {
    if (pathname === '/health') {
      return sendJson(res, 200, { ok: true, uptime: Math.floor(process.uptime()), faults: faultLog.length });
    }

    if (pathname === '/api/resolve') {
      const platform = url.searchParams.get('platform') || '';
      const room = url.searchParams.get('room') || '';
      const session = url.searchParams.get('session') || '';
      const refresh = url.searchParams.get('refresh') === '1';
      if (!isPlatform(platform)) return sendJson(res, 400, { error: '不支持的平台' });
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(room)) return sendJson(res, 400, { error: '无效的房间号' });

      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
      const active = inFlight.get(ip) || 0;
      if (active >= MAX_INFLIGHT_PER_IP) {
        return sendJson(res, 429, { error: '请求过于频繁，请稍后重试' });
      }
      inFlight.set(ip, active + 1);
      try {
        const data = await resolveRoom(platform, room, { session, refresh });
        return sendJson(res, 200, data);
      } finally {
        inFlight.set(ip, Math.max(0, (inFlight.get(ip) || 1) - 1));
      }
    }

    if (pathname === '/api/replays') {
      const platform = url.searchParams.get('platform') || '';
      const room = url.searchParams.get('room') || '';
      const refresh = url.searchParams.get('refresh') === '1';
      if (!supportsReplays(platform)) return sendJson(res, 400, { error: '该平台暂不支持回放' });
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(room)) return sendJson(res, 400, { error: '无效的房间号' });
      const data = await resolveReplays(platform, room, { refresh });
      return sendJson(res, 200, data);
    }

    if (pathname === '/api/replay') {
      const platform = url.searchParams.get('platform') || '';
      const id = url.searchParams.get('id') || '';
      if (!supportsReplays(platform)) return sendJson(res, 400, { error: '该平台暂不支持回放' });
      if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) return sendJson(res, 400, { error: '无效的回放编号' });
      const data = await resolveReplay(platform, id);
      return sendJson(res, 200, data);
    }

    if (pathname === '/proxy/hls') {
      return handleHlsProxy(req, res, url);
    }

    if (pathname === '/api/live-status') {
      const raw = url.searchParams.get('rooms') || '';
      const keys = raw.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 30);
      if (!keys.length) return sendJson(res, 400, { error: '缺少房间列表' });
      const data = await resolveStatuses(keys);
      return sendJson(res, 200, data);
    }

    if (pathname === '/api/expand-douyin' || pathname === '/api/expand-kuaishou') {
      const code = url.searchParams.get('code') || '';
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(code)) return sendJson(res, 400, { error: '无效的短链接' });
      const room = pathname.endsWith('douyin') ? await expandDouyin(code) : await expandKuaishou(code);
      return sendJson(res, 200, { room });
    }

    if (pathname === '/api/client-error' && req.method === 'POST') {
      try {
        const raw = await readBody(req);
        const data = JSON.parse(raw);
        faultLog.push({ at: new Date().toISOString(), ...data });
        if (faultLog.length > 200) faultLog.shift();
      } catch {
        // ignore malformed fault reports
      }
      return sendJson(res, 204, {});
    }

    if (pathname === '/proxy/stream') {
      return handleProxy(req, res, url);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    const status = err instanceof ResolveError ? err.status : 502;
    const message = err?.message || '解析服务暂时不可用';
    if (status >= 500) console.error('[error]', pathname, message);
    sendJson(res, status, { error: message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`PEL监控室已启动: http://localhost:${PORT}`);
});
