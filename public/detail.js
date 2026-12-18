/*
 * 상세 차트 (TradingView Lightweight Charts™)
 * 캔들·거래량·이동평균·일목균형표·윌리엄스 프랙탈, 확대/이동, 왼쪽 끝으로 가면 과거 데이터 추가 로드, 10초마다 최신 봉 갱신
 */
(function () {
  'use strict';

  var LW = window.LightweightCharts;
  var $ = function (id) { return document.getElementById(id); };
  var MA_DEFS = [
    { n: 5, color: '#f2a93b' },
    { n: 20, color: '#e0479e' },
    { n: 60, color: '#22b573' },
    { n: 120, color: '#8b5cf6' },
  ];
  var IND = window.StockIndicators;
  var ICHI_DEFS = [
    { key: 'conv', label: '전환선', color: '#06b6d4' },
    { key: 'base', label: '기준선', color: '#b45309' },
    { key: 'spanA', label: '선행1', color: '#16a34a' },
    { key: 'spanB', label: '선행2', color: '#dc2626' },
    { key: 'lag', label: '후행', color: '#9ca3af' },
  ];
  var LS_MA = 'stock-dashboard:ma';
  var LS_IND = 'stock-dashboard:ind';
  var LS_TF = 'stock-dashboard:tf';

  var st = {
    symbol: null, name: '', currency: 'KRW',
    tf: localStorage.getItem(LS_TF) || '1d',
    data: [], nextBefore: null, loading: false, loadingMore: false, seq: 0,
    maOn: loadMa(),
    ind: loadInd(),
    chart: null, candle: null, volume: null, ma: {}, ichi: {}, cloud: null, markers: null, ichiAt: null, timer: null,
  };

  function loadInd() {
    try { var v = JSON.parse(localStorage.getItem(LS_IND)); if (v && typeof v === 'object') return v; } catch (e) { /* 무시 */ }
    return { ichimoku: false, fractal: false };
  }

  function loadMa() {
    try { var v = JSON.parse(localStorage.getItem(LS_MA)); if (v && typeof v === 'object') return v; } catch (e) { /* 무시 */ }
    return { 5: true, 20: true, 60: true, 120: false };
  }
  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(v) {
    if (v == null || isNaN(v)) return '-';
    var d = st.currency === 'USD' ? 2 : 0;
    return Number(v).toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtVol(v) {
    if (v == null || isNaN(v)) return '-';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '억';
    if (v >= 1e4) return Math.round(v / 1e4).toLocaleString('ko-KR') + '만';
    return Number(v).toLocaleString('ko-KR');
  }
  function timeLabel(t) {
    if (typeof t === 'number') return new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '.');
    if (st.tf === '1mo') return t.slice(0, 7).replace('-', '.');
    return t.replace(/-/g, '.') + (st.tf === '1w' ? ' 주' : '');
  }
  function api(path) {
    return fetch(path).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) throw new Error(j.error.message);
      return j.result;
    });
  }

  /* ---------- 차트 만들기 ---------- */
  function build() {
    if (st.chart) return;
    var up = css('--up'), down = css('--down');
    st.chart = LW.createChart($('detailChart'), {
      autoSize: true,
      layout: {
        background: { type: 'solid', color: css('--card') },
        textColor: css('--muted'),
        fontFamily: getComputedStyle(document.body).fontFamily,
        attributionLogo: true, // TradingView 표기 (라이선스 요구 사항)
      },
      grid: { vertLines: { color: css('--line') }, horzLines: { color: css('--line') } },
      rightPriceScale: { borderColor: css('--line') },
      timeScale: { borderColor: css('--line'), rightOffset: 6, barSpacing: 8 },
      crosshair: { mode: LW.CrosshairMode.Normal },
      localization: { locale: 'ko-KR', dateFormat: 'yyyy.MM.dd', priceFormatter: fmt },
    });
    st.candle = st.chart.addSeries(LW.CandlestickSeries, {
      upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down,
    });
    st.candle.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.26 } });
    st.volume = st.chart.addSeries(LW.HistogramSeries, {
      priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false,
    });
    st.volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    MA_DEFS.forEach(function (m) {
      st.ma[m.n] = st.chart.addSeries(LW.LineSeries, {
        color: m.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false,
        crosshairMarkerVisible: false, visible: !!st.maOn[m.n],
      });
    });
    ICHI_DEFS.forEach(function (d) {
      st.ichi[d.key] = st.chart.addSeries(LW.LineSeries, {
        color: d.color, lineWidth: d.key === 'spanA' || d.key === 'spanB' ? 1 : 1.5,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      });
    });
    st.cloud = new IND.CloudPrimitive({ up: 'rgba(22, 163, 74, 0.16)', down: 'rgba(220, 38, 38, 0.14)' });
    st.ichi.spanA.attachPrimitive(st.cloud);
    st.markers = LW.createSeriesMarkers(st.candle, []);
    st.chart.subscribeCrosshairMove(function (p) {
      var bar = p && p.time != null ? p.seriesData.get(st.candle) : null;
      renderLegend(bar ? indexOfTime(p.time) : st.data.length - 1);
    });
    st.chart.timeScale().subscribeVisibleLogicalRangeChange(function (range) {
      if (range && range.from < 15) loadMore();
    });
  }

  function applyPriceFormat() {
    var usd = st.currency === 'USD';
    st.candle.applyOptions({ priceFormat: { type: 'price', precision: usd ? 2 : 0, minMove: usd ? 0.01 : 1 } });
    MA_DEFS.forEach(function (m) {
      st.ma[m.n].applyOptions({ priceFormat: { type: 'price', precision: usd ? 2 : 0, minMove: usd ? 0.01 : 1 } });
    });
    ICHI_DEFS.forEach(function (d) {
      st.ichi[d.key].applyOptions({ priceFormat: { type: 'price', precision: usd ? 2 : 0, minMove: usd ? 0.01 : 1 } });
    });
    st.chart.applyOptions({ timeScale: { timeVisible: /m$/.test(st.tf), secondsVisible: false } });
  }

  /* ---------- 데이터 ---------- */
  function volBar(c, i, arr) {
    var prev = i > 0 ? arr[i - 1].close : c.open;
    var color = c.close >= prev ? css('--up') : css('--down');
    return { time: c.time, value: c.volume, color: color + '80' };
  }
  function maData(n) {
    var out = [], sum = 0, d = st.data;
    for (var i = 0; i < d.length; i++) {
      sum += d[i].close;
      if (i >= n) sum -= d[i - n].close;
      if (i >= n - 1) out.push({ time: d[i].time, value: sum / n });
    }
    return out;
  }
  /* 일목균형표·프랙탈 (데이터가 바뀔 때마다 다시 계산) */
  function renderIndicators() {
    if (st.ind.ichimoku && st.data.length) {
      var r = IND.ichimoku(st.data, IND.futureTimes(st.data[st.data.length - 1].time, st.tf, 26));
      ICHI_DEFS.forEach(function (d) { st.ichi[d.key].setData(r[d.key]); });
      st.cloud.setData(r.cloud, true);
      st.ichiAt = r.at;
    } else {
      ICHI_DEFS.forEach(function (d) { st.ichi[d.key].setData([]); });
      st.cloud.setData([], false);
      st.ichiAt = null;
    }
    if (st.ind.fractal && st.data.length) {
      var f = IND.fractals(st.data, 2);
      var marks = f.ups.map(function (i) {
        return { time: st.data[i].time, position: 'aboveBar', shape: 'arrowUp', color: css('--up'), size: 1 };
      }).concat(f.downs.map(function (i) {
        return { time: st.data[i].time, position: 'belowBar', shape: 'arrowDown', color: css('--down'), size: 1 };
      }));
      marks.sort(function (a, b) { return a.time < b.time ? -1 : a.time > b.time ? 1 : 0; });
      st.markers.setMarkers(marks);
    } else {
      st.markers.setMarkers([]);
    }
  }

  function render(keepRange, shift) {
    var range = keepRange ? st.chart.timeScale().getVisibleLogicalRange() : null;
    st.candle.setData(st.data.map(function (c) { return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }; }));
    st.volume.setData(st.data.map(volBar));
    MA_DEFS.forEach(function (m) { st.ma[m.n].setData(maData(m.n)); });
    renderIndicators();
    if (range) st.chart.timeScale().setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
    renderLegend(st.data.length - 1);
  }
  function indexOfTime(t) {
    for (var i = st.data.length - 1; i >= 0; i--) if (st.data[i].time === t) return i;
    return st.data.length - 1;
  }
  function ichiLegend(i) {
    if (!st.ichiAt) return '';
    return ICHI_DEFS.filter(function (d) { return d.key !== 'lag'; }).map(function (d) {
      var v = st.ichiAt[d.key][i];
      return v == null ? '' : '<span style="color:' + d.color + '">' + d.label + ' ' + fmt(v) + '</span>';
    }).join('');
  }

  function renderLegend(i) {
    var c = st.data[i];
    if (!c) { $('detailLegend').innerHTML = ''; return; }
    var prev = i > 0 ? st.data[i - 1].close : c.open;
    var ch = prev ? (c.close - prev) / prev : 0;
    var cls = ch > 0 ? 'up' : ch < 0 ? 'down' : 'flat';
    var mas = MA_DEFS.filter(function (m) { return st.maOn[m.n] && i >= m.n - 1; }).map(function (m) {
      var s = 0;
      for (var k = i - m.n + 1; k <= i; k++) s += st.data[k].close;
      return '<span style="color:' + m.color + '">MA' + m.n + ' ' + fmt(s / m.n) + '</span>';
    }).join('');
    $('detailLegend').innerHTML =
      '<span class="muted">' + esc(timeLabel(c.time)) + '</span>' +
      '<span>시 <b>' + fmt(c.open) + '</b></span><span>고 <b class="up">' + fmt(c.high) + '</b></span>' +
      '<span>저 <b class="down">' + fmt(c.low) + '</b></span><span>종 <b class="' + cls + '">' + fmt(c.close) +
      ' (' + (ch > 0 ? '+' : '') + (ch * 100).toFixed(2) + '%)</b></span>' +
      '<span>거래량 <b>' + fmtVol(c.volume) + '</b></span>' + mas + ichiLegend(i);
  }

  function url(before) {
    return '/api/chart?symbol=' + encodeURIComponent(st.symbol) + '&tf=' + st.tf + (before ? '&before=' + encodeURIComponent(before) : '');
  }
  function setMsg(text) {
    var m = $('detailMsg');
    m.textContent = text || '';
    m.hidden = !text;
  }

  function loadFirst() {
    var seq = ++st.seq;
    st.loading = true;
    setMsg('불러오는 중…');
    api(url()).then(function (r) {
      if (seq !== st.seq) return;
      st.currency = r.currency || st.currency;
      st.data = r.candles;
      st.nextBefore = r.nextBefore;
      applyPriceFormat();
      render(false, 0);
      // 처음에는 최근 120개 정도만 보이게, 그보다 적으면 화면에 꽉 차게
      var n = st.data.length;
      if (n > 120) st.chart.timeScale().setVisibleLogicalRange({ from: n - 120, to: n + 5 });
      else st.chart.timeScale().fitContent();
      setMsg(n ? '' : '차트 데이터가 없습니다.');
    }).catch(function (e) {
      if (seq === st.seq) setMsg(e.message);
    }).then(function () { if (seq === st.seq) st.loading = false; });
  }

  function loadMore() {
    if (st.loading || st.loadingMore || !st.nextBefore || !st.data.length) return;
    var seq = st.seq;
    st.loadingMore = true;
    api(url(st.nextBefore)).then(function (r) {
      if (seq !== st.seq || !r.candles.length) { st.nextBefore = seq === st.seq ? r.nextBefore : st.nextBefore; return; }
      var older = r.candles;
      var first = st.data[0], last = older[older.length - 1];
      // 페이지 경계에서 같은 묶음(예: 같은 주)이 나뉘었으면 합치기
      if (last.time === first.time) {
        first.open = last.open;
        first.high = Math.max(first.high, last.high);
        first.low = Math.min(first.low, last.low);
        first.volume += last.volume;
        older = older.slice(0, -1);
      }
      st.data = older.concat(st.data);
      st.nextBefore = r.nextBefore;
      render(true, older.length);
    }).catch(function () { /* 다음 스크롤 때 다시 시도 */ })
      .then(function () { st.loadingMore = false; });
  }

  // 최신 페이지를 다시 받아 마지막 봉들만 갱신
  function refreshTail() {
    if (st.loading || !st.data.length || document.hidden) return;
    var seq = st.seq;
    api(url()).then(function (r) {
      if (seq !== st.seq || !r.candles.length) return;
      var fresh = r.candles;
      var lastTime = st.data[st.data.length - 1].time;
      var tail = fresh.filter(function (c) { return c.time >= lastTime; });
      if (!tail.length) return;
      var keep = st.data.filter(function (c) { return c.time < lastTime; });
      st.data = keep.concat(tail);
      var base = keep.length;
      tail.forEach(function (c, k) {
        var i = base + k;
        st.candle.update({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close });
        st.volume.update(volBar(c, i, st.data));
      });
      MA_DEFS.forEach(function (m) {
        var d = maData(m.n);
        d.slice(-tail.length).forEach(function (p) { st.ma[m.n].update(p); });
      });
      renderIndicators();
      renderLegend(st.data.length - 1);
      refreshQuote();
    }).catch(function () { /* 다음 주기에 다시 시도 */ });
  }

  function refreshQuote() {
    api('/api/quotes?symbols=' + encodeURIComponent(st.symbol)).then(function (rows) {
      var q = rows[0];
      if (!q || q.symbol !== st.symbol) return;
      var cls = q.change > 0 ? 'up' : q.change < 0 ? 'down' : 'flat';
      var arrow = q.change > 0 ? '▲' : q.change < 0 ? '▼' : '';
      var rate = q.changeRate == null ? '-' : (q.changeRate > 0 ? '+' : '') + (q.changeRate * 100).toFixed(2) + '%';
      $('detailQuote').innerHTML = '<span class="quote__price">' + fmt(q.lastPrice) + (q.currency === 'USD' ? ' USD' : '원') + '</span>' +
        '<span class="' + cls + '">' + arrow + ' ' + (q.change == null ? '-' : fmt(Math.abs(q.change))) + ' (' + rate + ')</span>' +
        '<span class="muted">' + esc(q.market || '') + '</span>';
    }).catch(function () { /* 무시 */ });
  }

  /* ---------- 열기·닫기 ---------- */
  function syncTabs() {
    Array.prototype.forEach.call($('tfTabs').querySelectorAll('button[data-tf]'), function (b) {
      b.setAttribute('aria-selected', String(b.dataset.tf === st.tf));
    });
  }

  function open(opts) {
    st.symbol = opts.symbol;
    st.name = opts.name || opts.symbol;
    st.currency = opts.currency || 'KRW';
    st.data = [];
    $('detailTitle').textContent = st.name + ' (' + st.symbol + ')';
    $('detailQuote').innerHTML = '';
    var dlg = $('detail');
    if (!dlg.open) dlg.showModal();
    build();
    syncTabs();
    loadFirst();
    refreshQuote();
    clearInterval(st.timer);
    st.timer = setInterval(refreshTail, 10000);
  }

  function bind() {
    $('detailClose').addEventListener('click', function () { $('detail').close(); });
    $('detail').addEventListener('close', function () { clearInterval(st.timer); st.seq++; });
    $('tfTabs').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-tf]');
      if (!b || b.dataset.tf === st.tf) return;
      st.tf = b.dataset.tf;
      localStorage.setItem(LS_TF, st.tf);
      syncTabs();
      loadFirst();
    });
    $('maToggles').innerHTML = MA_DEFS.map(function (m) {
      return '<label class="ma-chip" style="--c:' + m.color + '"><input type="checkbox" data-n="' + m.n + '"' + (st.maOn[m.n] ? ' checked' : '') + '> ' + m.n + '</label>';
    }).join('') +
      '<span class="ind-sep" aria-hidden="true"></span>' +
      '<label class="ind-chip" style="--c:#16a34a" title="전환선 9 · 기준선 26 · 선행스팬 52 · 이동 26"><input type="checkbox" data-ind="ichimoku"' + (st.ind.ichimoku ? ' checked' : '') + '> 일목균형표</label>' +
      '<label class="ind-chip" style="--c:' + css('--up') + '" title="좌우 2봉 기준. 마지막 2봉은 확정 전이라 표시하지 않습니다"><input type="checkbox" data-ind="fractal"' + (st.ind.fractal ? ' checked' : '') + '> 윌리엄스 프랙탈</label>';
    $('maToggles').addEventListener('change', function (ev) {
      var key = ev.target.dataset.ind;
      if (key) {
        st.ind[key] = ev.target.checked;
        localStorage.setItem(LS_IND, JSON.stringify(st.ind));
        if (st.chart) { renderIndicators(); renderLegend(st.data.length - 1); }
        return;
      }
      var n = ev.target.dataset.n;
      if (!n) return;
      st.maOn[n] = ev.target.checked;
      localStorage.setItem(LS_MA, JSON.stringify(st.maOn));
      if (st.ma[n]) st.ma[n].applyOptions({ visible: ev.target.checked });
      renderLegend(st.data.length - 1);
    });
  }

  if (!LW) { window.StockDetail = { open: function () { alert('차트 라이브러리를 불러오지 못했습니다.'); } }; return; }
  bind();
  window.StockDetail = { open: open };
})();
