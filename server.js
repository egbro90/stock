'use strict';
/*
 * 토스증권 Open API 주식 대시보드 — 로컬 프록시 서버
 *
 * - 브라우저는 이 서버(/api/*)만 호출하고, 이 서버가 .env 의 키로 토스증권 API를 대신 호출합니다.
 * - 보기 전용입니다. 주문·조건주문 API는 호출하지 않습니다.
 * - 외부 패키지 없이 Node 14 이상에서 동작합니다.
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL, URLSearchParams } = require('url');

const ROOT = __dirname;
loadEnv(path.join(ROOT, '.env'));

const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const PORT = Number(process.env.PORT) || config.port || 4300;
const HOST = '127.0.0.1'; // 키를 들고 있는 서버이므로 내 컴퓨터에서만 접속 가능하게 둡니다.
const API_BASE = 'https://openapi.tossinvest.com';
const DEMO = process.env.DEMO === '1';
const demo = DEMO ? require('./demo') : null;

const CLIENT_ID = (process.env.TOSS_CLIENT_ID || '').trim();
const CLIENT_SECRET = (process.env.TOSS_CLIENT_SECRET || '').trim();
const ACCOUNT_SEQ_ENV = (process.env.TOSS_ACCOUNT_SEQ || '').trim();
const configured = Boolean(CLIENT_ID && CLIENT_SECRET);

const SYMBOL_RE = /^[A-Za-z0-9.\-]{1,12}$/;

/* ---------- .env 읽기 (dotenv 없이) ---------- */
function loadEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  text.split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) return;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    process.env[m[1]] = v;
  });
}

/* ---------- 오류 ---------- */
class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/* ---------- HTTPS 요청 ---------- */
function request(method, urlStr, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request({
      method,
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: Object.assign({ Accept: 'application/json' }, headers,
        body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
      timeout: 10000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { /* JSON 아님 */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('요청 시간이 초과되었습니다.')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 토큰: 클라이언트당 1개만 유효하므로 하나를 캐시해 재사용 ---------- */
let token = null; // { value, expiresAt }
let tokenPromise = null;

async function getToken(force) {
  if (!force && token && Date.now() < token.expiresAt - 60 * 1000) return token.value;
  if (tokenPromise) return tokenPromise; // 동시에 여러 번 발급하지 않도록 묶기
  tokenPromise = (async () => {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    }).toString();
    const res = await request('POST', API_BASE + '/oauth2/token', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (res.status !== 200 || !res.json || !res.json.access_token) {
      const err = (res.json && res.json.error) || 'token-failed';
      const msg = {
        invalid_client: '클라이언트 ID 또는 시크릿이 올바르지 않습니다. .env 값을 확인해 주세요.',
        access_denied: '허용되지 않은 IP입니다. 토스증권 Open API 설정에서 이 컴퓨터의 IP를 허용 목록에 추가해 주세요.',
      }[err] || ('토큰 발급에 실패했습니다 (' + res.status + ').');
      throw new ApiError(res.status === 403 ? 403 : 502, err, msg);
    }
    token = {
      value: res.json.access_token,
      expiresAt: Date.now() + (Number(res.json.expires_in) || 3600) * 1000,
    };
    return token.value;
  })();
  try { return await tokenPromise; } finally { tokenPromise = null; }
}

/* ---------- 토스증권 API 호출 (토큰 갱신·429 재시도 포함) ---------- */
async function toss(pathname, params, extraHeaders) {
  const qs = params ? '?' + new URLSearchParams(params).toString() : '';
  let refreshed = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const t = await getToken(false);
    const res = await request('GET', API_BASE + pathname + qs, {
      headers: Object.assign({ Authorization: 'Bearer ' + t }, extraHeaders || {}),
    });
    if (res.status === 200 && res.json) return res.json.result;

    const e = (res.json && res.json.error) || {};
    const code = typeof e === 'string' ? e : e.code;
    if (res.status === 401 && !refreshed &&
        ['invalid-token', 'expired-token', 'token-revoked'].includes(code)) {
      refreshed = true;
      token = null;
      continue;
    }
    if (res.status === 429 && attempt < 3) {
      const retryAfter = Number(res.headers['retry-after']) || Math.pow(2, attempt);
      await sleep(Math.min(retryAfter, 5) * 1000 + Math.random() * 300);
      continue;
    }
    const msg = (e && e.message) || ('토스증권 API 오류 (' + res.status + ')');
    throw new ApiError(res.status >= 500 ? 502 : res.status, code || 'upstream-error',
      code === 'ip-not-allowed'
        ? '허용되지 않은 IP입니다. 토스증권 Open API 설정에서 이 컴퓨터의 IP를 허용 목록에 추가해 주세요.'
        : msg);
  }
  throw new ApiError(429, 'rate-limit-exceeded', '요청이 많아 잠시 뒤 다시 시도해 주세요.');
}

/* ---------- 간단한 메모리 캐시 ---------- */
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (hit && hit.pending) return hit.pending;
  const pending = fn();
  cache.set(key, { pending, expires: 0 });
  try {
    const value = await pending;
    cache.set(key, { value, expires: Date.now() + ttlMs });
    return value;
  } catch (err) {
    cache.delete(key);
    throw err;
  }
}

/* ---------- 데이터 조립 ---------- */
const kstDate = (d) => new Date(new Date(d).getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);

// 종목명 등 기본 정보 (1시간 캐시)
async function stockInfos(symbols) {
  const missing = symbols.filter((s) => !cache.has('info:' + s) || cache.get('info:' + s).expires < Date.now());
  if (missing.length) {
    const list = await toss('/api/v1/stocks', { symbols: missing.join(',') });
    (list || []).forEach((s) => cache.set('info:' + s.symbol, { value: s, expires: Date.now() + 3600 * 1000 }));
  }
  const out = {};
  symbols.forEach((s) => { const h = cache.get('info:' + s); if (h) out[s] = h.value; });
  return out;
}

// 일봉에서 전일 종가(기준가)와 당일 고가·저가·거래량 구하기
function baseFromCandles(candles, lastTimestamp) {
  if (!candles || !candles.length) return {};
  const today = kstDate(lastTimestamp || Date.now());
  const first = candles[0];
  const isToday = today && first.timestamp.slice(0, 10) === today;
  const prev = isToday ? candles[1] : candles[0];
  return {
    basePrice: prev ? prev.closePrice : null,
    open: isToday ? first.openPrice : null,
    high: isToday ? first.highPrice : null,
    low: isToday ? first.lowPrice : null,
    volume: isToday ? first.volume : null,
  };
}

async function getCandles(symbol, interval, count) {
  const out = [];
  let before;
  while (out.length < count) {
    const params = { symbol, interval, count: Math.min(200, count - out.length) };
    if (before) params.before = before;
    const page = await toss('/api/v1/candles', params);
    out.push(...(page.candles || []));
    if (!page.nextBefore || !(page.candles || []).length) break;
    before = page.nextBefore;
  }
  return out;
}

async function watchlist(symbols) {
  const [infos, prices] = await Promise.all([
    stockInfos(symbols),
    cached('prices:' + symbols.join(','), 3000, () => toss('/api/v1/prices', { symbols: symbols.join(',') })),
  ]);
  const priceMap = {};
  (prices || []).forEach((p) => { priceMap[p.symbol] = p; });
  const days = await Promise.all(symbols.map((s) =>
    cached('daily2:' + s, 60 * 1000, () => getCandles(s, '1d', 2)).catch(() => [])));
  return symbols.map((s, i) => {
    const p = priceMap[s] || {};
    const info = infos[s] || {};
    const extra = baseFromCandles(days[i], p.timestamp);
    const last = p.lastPrice != null ? Number(p.lastPrice) : null;
    const base = extra.basePrice != null ? Number(extra.basePrice) : null;
    return {
      symbol: s,
      name: info.name || s,
      market: info.market || null,
      currency: p.currency || info.currency || null,
      lastPrice: last,
      basePrice: base,
      change: last != null && base ? last - base : null,
      changeRate: last != null && base ? (last - base) / base : null,
      open: extra.open != null ? Number(extra.open) : null,
      high: extra.high != null ? Number(extra.high) : null,
      low: extra.low != null ? Number(extra.low) : null,
      volume: extra.volume != null ? Number(extra.volume) : null,
      timestamp: p.timestamp || null,
    };
  });
}

async function indices(symbols) {
  const prices = await cached('ind:' + symbols.join(','), 5000,
    () => toss('/api/v1/market-indicators/prices', { symbols: symbols.join(',') }));
  const map = {};
  (prices || []).forEach((p) => { map[p.symbol] = p; });
  const days = await Promise.all(symbols.map((s) =>
    cached('inddaily:' + s, 60 * 1000, () =>
      toss('/api/v1/market-indicators/' + encodeURIComponent(s) + '/candles', { interval: '1d', count: 2 })
        .then((r) => r.candles || [])).catch(() => [])));
  return symbols.map((s, i) => {
    const p = map[s] || {};
    const c = days[i];
    const today = kstDate(p.timestamp || Date.now());
    const isToday = c[0] && today && c[0].timestamp.slice(0, 10) === today;
    const prev = isToday ? c[1] : c[0];
    const last = p.lastPrice != null ? Number(p.lastPrice) : null;
    const base = prev ? Number(prev.closePrice) : null;
    return {
      symbol: s,
      name: (config.indexNames && config.indexNames[s]) || s,
      lastPrice: last,
      change: last != null && base ? last - base : null,
      changeRate: last != null && base ? (last - base) / base : null,
      timestamp: p.timestamp || null,
    };
  });
}

// 상승률·하락률은 realtime 을 지원하지 않으므로 1d. 나머지는 config.rankingDuration(기본 1d)
function q_duration(type) {
  if (type === 'TOP_GAINERS' || type === 'TOP_LOSERS') return '1d';
  return config.rankingDuration || '1d';
}

async function rankings(type, marketCountry, count) {
  const duration = q_duration(type);
  const r = await cached(['rank', type, marketCountry, count].join(':'), 10 * 1000,
    () => toss('/api/v1/rankings', { type, marketCountry, duration, count }));
  const list = r.rankings || [];
  const infos = list.length ? await stockInfos(list.map((x) => x.symbol)).catch(() => ({})) : {};
  return {
    rankedAt: r.rankedAt,
    items: list.map((x) => ({
      rank: x.rank,
      symbol: x.symbol,
      name: (infos[x.symbol] && infos[x.symbol].name) || x.symbol,
      currency: x.currency,
      lastPrice: Number(x.price.lastPrice),
      basePrice: Number(x.price.basePrice),
      changeRate: x.price.changeRate != null ? Number(x.price.changeRate) : null,
      tradingVolume: Number(x.tradingVolume),
      tradingAmount: Number(x.tradingAmount),
    })),
  };
}

async function accountSeq() {
  if (ACCOUNT_SEQ_ENV) return ACCOUNT_SEQ_ENV;
  const list = await cached('accounts', 10 * 60 * 1000, () => toss('/api/v1/accounts'));
  const acc = (list || []).find((a) => a.accountType === 'BROKERAGE') || (list || [])[0];
  if (!acc) throw new ApiError(404, 'account-not-found', '조회할 수 있는 종합매매 계좌가 없습니다.');
  return String(acc.accountSeq);
}

async function holdings() {
  const seq = await accountSeq();
  return cached('holdings', 5000, () => toss('/api/v1/holdings', null, { 'X-Tossinvest-Account': seq }));
}

/* ---------- 라우터 ---------- */
function parseSymbols(q, fallback) {
  const raw = (q || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const list = raw.length ? raw : fallback;
  const uniq = Array.from(new Set(list)).slice(0, 30);
  if (!uniq.every((s) => SYMBOL_RE.test(s))) throw new ApiError(400, 'invalid-symbol', '종목 코드 형식이 올바르지 않습니다.');
  return uniq;
}

const routes = {
  '/api/status': async () => ({
    configured: configured || DEMO,
    demo: DEMO,
    hasAccountSeq: Boolean(ACCOUNT_SEQ_ENV),
    refreshSeconds: config.refreshSeconds,
    watchlist: config.watchlist,
    rankingTypes: config.rankingTypes,
  }),
  '/api/watchlist': (q) => watchlist(parseSymbols(q.get('symbols'), config.watchlist)),
  '/api/candles': (q) => {
    const symbol = parseSymbols(q.get('symbol'), [])[0];
    if (!symbol) throw new ApiError(400, 'invalid-request', 'symbol 값이 필요합니다.');
    const interval = q.get('interval') === '1m' ? '1m' : '1d';
    const count = Math.max(1, Math.min(400, Number(q.get('count')) || 120));
    const ttl = interval === '1m' ? 20 * 1000 : 5 * 60 * 1000;
    return cached(['candles', symbol, interval, count].join(':'), ttl, () => getCandles(symbol, interval, count));
  },
  '/api/indices': () => indices(config.indices),
  '/api/rankings': (q) => {
    const type = q.get('type') || 'MARKET_TRADING_AMOUNT';
    if (!/^[A-Z_]+$/.test(type)) throw new ApiError(400, 'invalid-request', '랭킹 종류가 올바르지 않습니다.');
    const market = q.get('market') === 'US' ? 'US' : 'KR';
    const count = Math.max(1, Math.min(50, Number(q.get('count')) || 10));
    return rankings(type, market, count);
  },
  '/api/exchange-rate': () => cached('fx', 30 * 1000,
    () => toss('/api/v1/exchange-rate', { baseCurrency: 'USD', quoteCurrency: 'KRW' })),
  '/api/holdings': () => holdings(),
};

/* ---------- 정적 파일 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};
const PUBLIC = path.join(ROOT, 'public');

function serveStatic(pathname, res) {
  const rel = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('찾을 수 없습니다.'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (!u.pathname.startsWith('/api/')) return serveStatic(u.pathname, res);
  if (req.method !== 'GET') return sendJson(res, 405, { error: { code: 'method-not-allowed', message: '조회(GET)만 지원합니다.' } });

  const handler = routes[u.pathname];
  if (!handler) return sendJson(res, 404, { error: { code: 'not-found', message: '없는 API입니다.' } });

  try {
    if (u.pathname !== '/api/status' && !configured && !DEMO) {
      throw new ApiError(503, 'not-configured', '토스증권 Open API 키를 .env에 넣어 주세요.');
    }
    const result = DEMO && u.pathname !== '/api/status'
      ? await demo.handle(u.pathname, u.searchParams, config)
      : await handler(u.searchParams);
    sendJson(res, 200, { result });
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 502;
    const code = err instanceof ApiError ? err.code : 'server-error';
    if (!(err instanceof ApiError)) console.error('[오류]', u.pathname, err.message);
    sendJson(res, status, { error: { code, message: err.message || '알 수 없는 오류가 발생했습니다.' } });
  }
});

server.listen(PORT, HOST, () => {
  console.log('주식 대시보드: http://localhost:' + PORT);
  if (DEMO) console.log('※ 예시 데이터 모드(DEMO=1)입니다. 실제 시세가 아닙니다.');
  else if (!configured) console.log('※ 토스증권 Open API 키가 없습니다. .env.example 을 .env 로 복사해 키를 넣어 주세요.');
});
