'use strict';
/*
 * 예시 데이터 모드 (DEMO=1 npm start)
 * 키 없이 화면을 확인할 때만 씁니다. 숫자는 무작위로 만든 가짜 값이며 실제 시세가 아닙니다.
 */
const NAMES = {
  '005930': ['삼성전자', 'KOSPI', 'KRW', 70000],
  '000660': ['SK하이닉스', 'KOSPI', 'KRW', 180000],
  '005380': ['현대차', 'KOSPI', 'KRW', 230000],
  '035420': ['NAVER', 'KOSPI', 'KRW', 190000],
  '373220': ['LG에너지솔루션', 'KOSPI', 'KRW', 380000],
  '035720': ['카카오', 'KOSPI', 'KRW', 40000],
  '068270': ['셀트리온', 'KOSPI', 'KRW', 170000],
  '247540': ['에코프로비엠', 'KOSDAQ', 'KRW', 150000],
  AAPL: ['애플', 'NASDAQ', 'USD', 220],
  NVDA: ['엔비디아', 'NASDAQ', 'USD', 130],
  TSLA: ['테슬라', 'NASDAQ', 'USD', 250],
};

// 종목 코드로 시드를 만든 의사 난수 (새로고침해도 모양이 크게 바뀌지 않도록)
function rng(seed) {
  let s = 0;
  for (const ch of seed) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function info(symbol) {
  const n = NAMES[symbol];
  if (n) return { name: n[0], market: n[1], currency: n[2], base: n[3] };
  const us = /[A-Z]/.test(symbol);
  return { name: symbol, market: us ? 'NASDAQ' : 'KOSPI', currency: us ? 'USD' : 'KRW', base: us ? 100 : 50000 };
}

function round(v, currency) { return currency === 'USD' ? Math.round(v * 100) / 100 : Math.round(v / 10) * 10; }

function series(symbol, count, interval) {
  const r = rng(symbol + interval);
  const { base, currency } = info(symbol);
  const out = [];
  let price = base;
  const now = Date.now();
  const step = interval === '1m' ? 60 * 1000 : 24 * 3600 * 1000;
  for (let i = count - 1; i >= 0; i--) {
    const open = price;
    price = price * (1 + (r() - 0.48) * (interval === '1m' ? 0.004 : 0.03));
    const high = Math.max(open, price) * (1 + r() * 0.01);
    const low = Math.min(open, price) * (1 - r() * 0.01);
    out.push({
      timestamp: new Date(now - i * step).toISOString(),
      openPrice: String(round(open, currency)),
      highPrice: String(round(high, currency)),
      lowPrice: String(round(low, currency)),
      closePrice: String(round(price, currency)),
      volume: String(Math.round(r() * 2e7)),
      currency,
    });
  }
  return out.reverse(); // 최신이 0번
}

function quote(symbol) {
  const { name, market, currency, base } = info(symbol);
  const r = Math.random;
  const changeRate = (r() - 0.5) * 0.06;
  const last = round(base * (1 + changeRate), currency);
  const basePrice = base;
  return {
    symbol, name, market, currency,
    lastPrice: last, basePrice,
    change: round(last - basePrice, currency), changeRate: (last - basePrice) / basePrice,
    open: round(base * (1 + (r() - 0.5) * 0.01), currency),
    high: round(Math.max(last, base) * 1.01, currency),
    low: round(Math.min(last, base) * 0.99, currency),
    volume: Math.round(r() * 2e7),
    timestamp: new Date().toISOString(),
  };
}

exports.handle = async function handle(pathname, q, config, helpers) {
  switch (pathname) {
    case '/api/quotes': {
      const s = (q.get('symbols') || '').split(',').filter(Boolean);
      return (s.length ? s : [config.defaultSymbol]).map((x) => quote(x.toUpperCase()));
    }
    case '/api/candles': {
      const interval = q.get('interval') === '1m' ? '1m' : '1d';
      return series((q.get('symbol') || '005930').toUpperCase(), Math.min(400, Number(q.get('count')) || 120), interval);
    }
    case '/api/chart': {
      const tf = helpers.TIMEFRAMES[q.get('tf')] ? q.get('tf') : '1d';
      const spec = helpers.TIMEFRAMES[tf];
      if (q.get('before')) return { currency: null, candles: [], nextBefore: null }; // 예시 모드는 한 페이지만
      const raw = series((q.get('symbol') || '005930').toUpperCase(), spec.size, spec.base);
      return { currency: raw[0].currency, candles: helpers.aggregate(raw, tf), nextBefore: null };
    }
    case '/api/indices':
      return config.indices.map((s) => {
        const base = s === 'KOSPI' ? 2800 : 850;
        const rate = (Math.random() - 0.5) * 0.03;
        return { symbol: s, name: config.indexNames[s] || s, lastPrice: +(base * (1 + rate)).toFixed(2),
          change: +(base * rate).toFixed(2), changeRate: rate, timestamp: new Date().toISOString() };
      });
    case '/api/rankings': {
      const us = q.get('market') === 'US';
      const pool = Object.keys(NAMES).filter((s) => (/[A-Z]/.test(s)) === us);
      const items = pool.map((s, i) => {
        const x = quote(s);
        return { rank: i + 1, symbol: s, name: x.name, currency: x.currency, lastPrice: x.lastPrice,
          changeRate: x.changeRate, tradingVolume: x.volume, tradingAmount: x.volume * x.lastPrice };
      });
      const t = q.get('type');
      if (t === 'TOP_GAINERS') items.sort((a, b) => b.changeRate - a.changeRate);
      else if (t === 'TOP_LOSERS') items.sort((a, b) => a.changeRate - b.changeRate);
      else if (t === 'MARKET_TRADING_VOLUME') items.sort((a, b) => b.tradingVolume - a.tradingVolume);
      else items.sort((a, b) => b.tradingAmount - a.tradingAmount);
      items.forEach((x, i) => { x.rank = i + 1; });
      return { rankedAt: new Date().toISOString(), items };
    }
    case '/api/search': {
      const key = (q.get('q') || '').toLowerCase().replace(/\s/g, '');
      if (!key) return [];
      return Object.keys(NAMES).filter((s) => s.toLowerCase().includes(key) || NAMES[s][0].toLowerCase().includes(key))
        .map((s) => ({ symbol: s, name: NAMES[s][0], market: NAMES[s][1], securityType: 'STOCK' }));
    }
    case '/api/exchange-rate':
      return { baseCurrency: 'USD', quoteCurrency: 'KRW', rate: '1395.5', midRate: '1390', basisPoint: '40',
        rateChangeType: 'UP', validFrom: new Date().toISOString(), validUntil: new Date().toISOString() };
    case '/api/holdings':
      return {
        totalPurchaseAmount: { krw: '6500000', usd: '1800' },
        marketValue: { amount: { krw: '7200000', usd: '2010' }, amountAfterCost: { krw: '7050000', usd: '1990' } },
        profitLoss: { amount: { krw: '700000', usd: '210' }, amountAfterCost: { krw: '550000', usd: '190' }, rate: '0.1077', rateAfterCost: '0.0846' },
        dailyProfitLoss: { amount: { krw: '100000', usd: '-12' }, rate: '0.0141' },
        items: [
          { symbol: '005930', name: '삼성전자', marketCountry: 'KR', currency: 'KRW', quantity: '100', lastPrice: '72000',
            averagePurchasePrice: '65000', marketValue: { purchaseAmount: '6500000', amount: '7200000', amountAfterCost: '7050000' },
            profitLoss: { amount: '700000', amountAfterCost: '550000', rate: '0.1077', rateAfterCost: '0.0846' },
            dailyProfitLoss: { amount: '100000', rate: '0.0141' } },
          { symbol: 'AAPL', name: '애플', marketCountry: 'US', currency: 'USD', quantity: '9', lastPrice: '223.33',
            averagePurchasePrice: '200', marketValue: { purchaseAmount: '1800', amount: '2010', amountAfterCost: '1990' },
            profitLoss: { amount: '210', amountAfterCost: '190', rate: '0.1167', rateAfterCost: '0.1056' },
            dailyProfitLoss: { amount: '-12', rate: '-0.0059' } },
        ],
      };
    default:
      throw new Error('없는 API입니다.');
  }
};
