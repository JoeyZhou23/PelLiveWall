// Shared HTTP helpers built on Node's native fetch (zero third-party deps).

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export class ResolveError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ResolveError';
    this.status = status;
  }
}

export async function request(url, opts = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeout = 15000,
    redirect = 'follow',
    mobile = false,
  } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        'User-Agent': mobile ? MOBILE_UA : UA,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...headers,
      },
      body,
      redirect,
      signal: controller.signal,
    });
    return res;
  } catch (err) {
    if (err?.name === 'AbortError') throw new ResolveError('请求超时', 504);
    throw new ResolveError(`请求失败：${err?.message || '网络异常'}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

export async function getText(url, opts = {}) {
  const res = await request(url, opts);
  if (!res.ok) throw new ResolveError(`公开页面返回 HTTP ${res.status}`, 502);
  return res.text();
}

export async function getJson(url, opts = {}) {
  const res = await request(url, {
    ...opts,
    headers: { Accept: 'application/json', ...(opts.headers || {}) },
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ResolveError(`接口返回格式异常（HTTP ${res.status}）`, 502);
  }
  if (!res.ok) throw new ResolveError(data?.msg || data?.error || `接口返回 HTTP ${res.status}`, 502);
  return data;
}

// Extract a balanced {...} or [...] substring starting at `start`, respecting JS strings and escapes.
export function extractBalanced(source, start, open = '{', close = '}') {
  if (source[start] !== open) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

export function toHttps(url) {
  return typeof url === 'string' ? url.replace(/^http:\/\//i, 'https://') : url;
}

export function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

// Collect React Flight / SSR string payloads used by Douyin's live pages.
export function collectPacePayloads(html) {
  const payloads = [];
  const marker = 'self.__pace_f.push([';
  let from = 0;
  while (true) {
    const at = html.indexOf(marker, from);
    if (at < 0) break;
    const q = html.indexOf('"', at + marker.length);
    if (q < 0) break;
    // Parse the quoted JS string literal with JSON.parse (it is valid JSON string syntax).
    let i = q + 1;
    let escaped = false;
    let end = -1;
    for (; i < html.length; i++) {
      const c = html[i];
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') {
        end = i;
        break;
      }
    }
    if (end < 0) break;
    try {
      payloads.push(JSON.parse(html.slice(q, end + 1)));
    } catch {
      // ignore malformed chunk
    }
    from = end + 1;
  }
  return payloads;
}
