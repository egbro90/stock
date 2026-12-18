(function () {
  'use strict';

  var LS_KEY = 'stock-dashboard:selected';
  var state = {
    status: null,
    selected: null,
    period: '3M',
    rankType: null,
    rankMarket: 'KR',
    quotes: {},
    timer: null,
  };
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- 공통 ---------- */
  function api(path) {
    if (state.status && !state.status.configured) {
      // 키가 없으면 서버를 부르지 않고 안내만 표시
      var ne = new Error('토스증권 Open API 키를 .env에 넣어 주세요.');
      ne.code = 'not-configured';
      return Promise.reject(ne);
    }
    return fetch(path, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (j) {
        if (j && j.error) { var e = new Error(j.error.message); e.code = j.error.code; throw e; }
        return j.result;
      });
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v, digits) {
    if (v == null || isNaN(v)) return '-';
    return Number(v).toLocaleString('ko-KR', { minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 });
  }
  function price(v, cur) { return cur === 'USD' ? '$' + num(v, 2) : num(v) + (cur === 'KRW' ? '원' : ''); }
  function dirClass(v) { return v > 0 ? 'up' : v < 0 ? 'down' : 'flat'; }
  function sign(v) { return v > 0 ? '+' : ''; }
  function pct(r) { return r == null || isNaN(r) ? '-' : sign(r) + (r * 100).toFixed(2) + '%'; }
  function arrow(v) { return v > 0 ? '▲' : v < 0 ? '▼' : ''; }
  function bigKRW(v) {
    if (v == null || isNaN(v)) return '-';
    if (v >= 1e12) return (v / 1e12).toFixed(1) + '조';
    if (v >= 1e8) return Math.round(v / 1e8).toLocaleString('ko-KR') + '억';
    if (v >= 1e4) return Math.round(v / 1e4).toLocaleString('ko-KR') + '만';
    return num(v);
  }
  function bigCount(v) {
    if (v == null || isNaN(v)) return '-';
    if (v >= 1e8) return (v / 1e8).toFixed(1) + '억';
    if (v >= 1e4) return Math.round(v / 1e4).toLocaleString('ko-KR') + '만';
    return num(v);
  }
  function timeText(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function errRow(tbody, cols, err) {
    tbody.innerHTML = '<tr><td class="empty ' + (err.code === 'not-configured' ? '' : 'err') + '" colspan="' + cols + '">' +
      esc(err.code === 'not-configured' ? '키를 넣으면 표시됩니다.' : err.message) + '</td></tr>';
  }

  /* ---------- 선택 종목 시세 ---------- */
  function loadQuote() {
    var sym = state.selected;
    if (!sym) return Promise.resolve();
    return api('/api/quotes?symbols=' + encodeURIComponent(sym))
      .then(function (rows) {
        rows.forEach(function (q) { state.quotes[q.symbol] = q; });
        if (sym === state.selected) renderQuote();
      })
      .catch(function (e) {
        if (sym !== state.selected) return;
        $('chartQuote').innerHTML = '<span class="muted">' + esc(e.code === 'not-configured' ? '키를 넣으면 시세가 표시됩니다.' : e.message) + '</span>';
      });
  }

  /* ---------- 차트 ---------- */
  var PERIODS = {
    '1D': { interval: '1m', count: 400 },
    '1M': { interval: '1d', count: 22 },
    '3M': { interval: '1d', count: 66 },
    '6M': { interval: '1d', count: 130 },
    '1Y': { interval: '1d', count: 250 },
  };

  function renderQuote() {
    var q = state.quotes[state.selected];
    $('chartTitle').textContent = q ? q.name + ' (' + q.symbol + ')' : (state.selected || '-');
    if (!q) { $('chartQuote').innerHTML = ''; $('chartStats').innerHTML = ''; return; }
    var c = dirClass(q.change);
    $('chartQuote').innerHTML = '<span class="quote__price">' + price(q.lastPrice, q.currency) + '</span>' +
      '<span class="' + c + '">' + arrow(q.change) + ' ' + (q.change == null ? '-' : num(Math.abs(q.change), q.currency === 'USD' ? 2 : 0)) + ' (' + pct(q.changeRate) + ')</span>' +
      '<span class="muted">' + esc(q.market || '') + ' · ' + timeText(q.timestamp) + '</span>';
    var d = q.currency === 'USD' ? 2 : 0;
    $('chartStats').innerHTML = [
      ['시가', num(q.open, d)], ['고가', num(q.high, d)], ['저가', num(q.low, d)], ['전일 종가', num(q.basePrice, d)],
    ].map(function (x) { return '<div><dt>' + x[0] + '</dt><dd>' + x[1] + '</dd></div>'; }).join('');
  }

  function loadChart() {
    var sym = state.selected;
    var box = $('chart');
    if (!sym) { box.innerHTML = '<div class="msg">위 검색창에서 종목을 찾아 주세요.</div>'; return; }
    var p = PERIODS[state.period];
    api('/api/candles?symbol=' + encodeURIComponent(sym) + '&interval=' + p.interval + '&count=' + p.count)
      .then(function (candles) {
        if (sym !== state.selected) return;
        if (p.interval === '1m' && candles.length) {
          // 1일: 가장 최근 거래일의 분봉만
          var day = candles[0].timestamp.slice(0, 10);
          candles = candles.filter(function (c) { return c.timestamp.slice(0, 10) === day; });
        }
        drawChart(box, candles.slice().reverse(), p.interval);
      })
      .catch(function (e) {
        box.innerHTML = '<div class="msg">' + esc(e.code === 'not-configured' ? '키를 넣으면 차트가 표시됩니다.' : e.message) + '</div>';
      });
  }

  function drawChart(box, candles, interval) {
    if (!candles.length) { box.innerHTML = '<div class="msg">차트 데이터가 없습니다.</div>'; return; }
    var W = box.clientWidth || 600, H = box.clientHeight || 300;
    var pad = { l: 8, r: 64, t: 12, b: 26 };
    var closes = candles.map(function (c) { return Number(c.closePrice); });
    var min = Math.min.apply(null, closes), max = Math.max.apply(null, closes);
    if (min === max) { min -= 1; max += 1; }
    var span = max - min; min -= span * 0.06; max += span * 0.06;
    var x = function (i) { return pad.l + (candles.length === 1 ? 0.5 : i / (candles.length - 1)) * (W - pad.l - pad.r); };
    var y = function (v) { return pad.t + (1 - (v - min) / (max - min)) * (H - pad.t - pad.b); };
    var up = closes[closes.length - 1] >= closes[0];
    var color = getComputedStyle(document.documentElement).getPropertyValue(up ? '--up' : '--down').trim();
    var usd = candles[0].currency === 'USD';

    var line = closes.map(function (v, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); }).join(' ');
    var area = line + ' L' + x(closes.length - 1).toFixed(1) + ' ' + (H - pad.b) + ' L' + x(0).toFixed(1) + ' ' + (H - pad.b) + ' Z';

    var ticks = [];
    for (var k = 0; k <= 4; k++) ticks.push(min + (max - min) * k / 4);
    var grid = ticks.map(function (v) {
      return '<line x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/>' +
        '<text class="axis" x="' + (W - pad.r + 6) + '" y="' + (y(v) + 4).toFixed(1) + '">' + num(v, usd ? 2 : 0) + '</text>';
    }).join('');

    var labels = '';
    var n = Math.min(5, candles.length);
    for (var j = 0; j < n; j++) {
      var idx = Math.round(j * (candles.length - 1) / Math.max(1, n - 1));
      var d = new Date(candles[idx].timestamp);
      var txt = interval === '1m'
        ? d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
        : candles[idx].timestamp.slice(5, 10).replace('-', '.');
      var anchor = j === 0 ? 'start' : j === n - 1 ? 'end' : 'middle';
      labels += '<text class="axis" text-anchor="' + anchor + '" x="' + x(idx).toFixed(1) + '" y="' + (H - 6) + '">' + txt + '</text>';
    }

    box.innerHTML =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="가격 차트">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + color + '" stop-opacity=".22"/><stop offset="1" stop-color="' + color + '" stop-opacity="0"/></linearGradient></defs>' +
      '<g class="grid">' + grid + '</g>' + labels +
      '<path d="' + area + '" fill="url(#g)"/>' +
      '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linejoin="round"/>' +
      '<line id="cx" y1="' + pad.t + '" y2="' + (H - pad.b) + '" stroke="currentColor" stroke-opacity=".25" visibility="hidden"/>' +
      '<circle id="cd" r="4" fill="' + color + '" stroke="white" stroke-width="2" visibility="hidden"/>' +
      '</svg><div class="tip" id="tip" hidden></div>';

    var svg = box.querySelector('svg'), cx = box.querySelector('#cx'), cd = box.querySelector('#cd'), tip = box.querySelector('#tip');
    svg.addEventListener('mousemove', function (ev) {
      var rect = svg.getBoundingClientRect();
      var mx = (ev.clientX - rect.left) * (W / rect.width);
      var i = Math.round((mx - pad.l) / (W - pad.l - pad.r) * (candles.length - 1));
      i = Math.max(0, Math.min(candles.length - 1, i));
      var c = candles[i];
      cx.setAttribute('x1', x(i)); cx.setAttribute('x2', x(i)); cx.setAttribute('visibility', 'visible');
      cd.setAttribute('cx', x(i)); cd.setAttribute('cy', y(closes[i])); cd.setAttribute('visibility', 'visible');
      var when = interval === '1m'
        ? new Date(c.timestamp).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
        : c.timestamp.slice(0, 10).replace(/-/g, '.');
      tip.innerHTML = esc(when) + ' · <b>' + num(closes[i], usd ? 2 : 0) + '</b>';
      tip.hidden = false;
      tip.style.left = (x(i) / W * rect.width) + 'px';
      tip.style.top = (y(closes[i]) / H * rect.height) + 'px';
    });
    svg.addEventListener('mouseleave', function () {
      cx.setAttribute('visibility', 'hidden'); cd.setAttribute('visibility', 'hidden'); tip.hidden = true;
    });
  }

  /* ---------- 지수·환율 ---------- */
  function loadIndices() {
    return api('/api/indices').then(function (list) {
      $('indices').innerHTML = list.map(function (q) {
        var c = dirClass(q.change);
        return '<div class="tile"><div class="tile__label">' + esc(q.name) + '</div>' +
          '<div class="tile__value">' + num(q.lastPrice, 2) + '</div>' +
          '<div class="tile__sub ' + c + '">' + arrow(q.change) + ' ' + (q.change == null ? '-' : num(Math.abs(q.change), 2)) + ' (' + pct(q.changeRate) + ')</div></div>';
      }).join('');
    }).catch(function (e) {
      $('indices').innerHTML = '<div class="tile"><div class="tile__label">지수</div><div class="tile__sub muted">' +
        esc(e.code === 'not-configured' ? '키를 넣으면 표시됩니다.' : e.message) + '</div></div>';
    });
  }
  function loadFx() {
    return api('/api/exchange-rate').then(function (r) {
      var c = r.rateChangeType === 'UP' ? 'up' : r.rateChangeType === 'DOWN' ? 'down' : 'flat';
      $('fx').innerHTML = '<div class="tile__label">원/달러 환율</div>' +
        '<div class="tile__value">' + num(Number(r.midRate), 2) + '원</div>' +
        '<div class="tile__sub"><span class="' + c + '">' + ({ UP: '▲ 상승', DOWN: '▼ 하락', EQUAL: '보합' }[r.rateChangeType] || '') + '</span>' +
        ' <span class="muted">매매기준율 · 살 때 ' + num(Number(r.rate), 2) + '</span></div>';
    }).catch(function (e) {
      $('fx').innerHTML = '<div class="tile__label">원/달러 환율</div><div class="tile__sub muted">' +
        esc(e.code === 'not-configured' ? '키를 넣으면 표시됩니다.' : e.message) + '</div>';
    });
  }

  /* ---------- 랭킹 ---------- */
  function loadRank() {
    var tbody = $('rankTable').tBodies[0];
    return api('/api/rankings?type=' + state.rankType + '&market=' + state.rankMarket + '&count=10')
      .then(function (r) {
        if (!r.items.length) { tbody.innerHTML = '<tr><td class="empty" colspan="5">집계된 데이터가 없습니다.</td></tr>'; }
        else {
          tbody.innerHTML = r.items.map(function (x) {
            return '<tr tabindex="0" data-s="' + esc(x.symbol) + '" title="눌러서 차트 보기">' +
              '<td class="muted">' + x.rank + '</td>' +
              '<td><span class="name">' + esc(x.name) + '</span><span class="code">' + esc(x.symbol) + '</span></td>' +
              '<td class="num">' + price(x.lastPrice, x.currency) + '</td>' +
              '<td class="num ' + dirClass(x.changeRate) + '">' + pct(x.changeRate) + '</td>' +
              '<td class="num hide-sm">' + (x.currency === 'USD' ? '$' + bigCount(x.tradingAmount) : bigKRW(x.tradingAmount)) + '</td></tr>';
          }).join('');
        }
        $('rankedAt').textContent = (r.rankedAt ? timeText(r.rankedAt) + ' 기준. ' : '') + '행을 누르면 위 차트에서 볼 수 있습니다.';
      })
      .catch(function (e) { errRow(tbody, 5, e); $('rankedAt').textContent = ''; });
  }

  /* ---------- 보유자산 ---------- */
  function money(p) {
    if (!p) return '-';
    var parts = [num(Number(p.krw)) + '원'];
    if (p.usd != null) parts.push((Number(p.usd) < 0 ? '-$' : '$') + num(Math.abs(Number(p.usd)), 2));
    return parts.join(' · ');
  }
  function loadHold() {
    var tbody = $('holdTable').tBodies[0];
    return api('/api/holdings').then(function (h) {
      var pl = Number(h.profitLoss.rate), dpl = Number(h.dailyProfitLoss.rate);
      $('holdSummary').innerHTML =
        '<div><div class="l">평가금액</div><div class="v">' + money(h.marketValue.amount) + '</div><div class="s muted">원금 ' + money(h.totalPurchaseAmount) + '</div></div>' +
        '<div><div class="l">총 손익</div><div class="v ' + dirClass(pl) + '">' + pct(pl) + '</div><div class="s muted">' + money(h.profitLoss.amount) + '</div></div>' +
        '<div><div class="l">오늘 손익</div><div class="v ' + dirClass(dpl) + '">' + pct(dpl) + '</div><div class="s muted">' + money(h.dailyProfitLoss.amount) + '</div></div>';
      if (!h.items.length) { tbody.innerHTML = '<tr><td class="empty" colspan="4">보유 종목이 없습니다.</td></tr>'; return; }
      tbody.innerHTML = h.items.map(function (it) {
        var r = Number(it.profitLoss.rate);
        var d = it.currency === 'USD' ? 2 : 0;
        return '<tr tabindex="0" data-s="' + esc(it.symbol) + '" title="눌러서 차트 보기"><td><span class="name">' + esc(it.name) + '</span><span class="code">' + esc(it.symbol) + '</span>' +
          '<br><small class="muted">평균 ' + price(Number(it.averagePurchasePrice), it.currency) + '</small></td>' +
          '<td class="num">' + Number(it.quantity).toLocaleString('ko-KR', { maximumFractionDigits: 6 }) + '</td>' +
          '<td class="num">' + price(Number(it.marketValue.amount), it.currency) + '</td>' +
          '<td class="num ' + dirClass(r) + '">' + sign(Number(it.profitLoss.amount)) + num(Number(it.profitLoss.amount), d) + '<br><small>' + pct(r) + '</small></td></tr>';
      }).join('');
    }).catch(function (e) {
      $('holdSummary').innerHTML = '';
      errRow(tbody, 4, e);
    });
  }

  /* ---------- 새로고침 ---------- */
  function refreshAll(withChart) {
    var jobs = [loadQuote(), loadIndices(), loadFx(), loadRank(), loadHold()];
    if (withChart) loadChart();
    return Promise.all(jobs).then(function () {
      $('updatedAt').textContent = new Date().toLocaleTimeString('ko-KR') + ' 갱신';
    });
  }
  function schedule() {
    clearInterval(state.timer);
    if (state.status.configured) {
      state.timer = setInterval(function () {
        if (document.hidden) return;
        refreshAll(state.period === '1D');
      }, Math.max(5, state.status.refreshSeconds || 10) * 1000);
    }
  }

  /* ---------- 이벤트 ---------- */
  function select(sym, scroll) {
    sym = (sym || '').trim().toUpperCase();
    if (!/^[A-Z0-9.\-]{1,12}$/.test(sym)) return;
    state.selected = sym;
    try { localStorage.setItem(LS_KEY, sym); } catch (e) { /* 무시 */ }
    renderQuote();
    loadQuote();
    loadChart();
    if (scroll) $('chartCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function bind() {
    /* 종목 검색 자동완성 */
    var input = $('searchInput'), listEl = $('searchList');
    var results = [], active = -1, searchTimer = null, searchSeq = 0;
    var MARKET_KO = { KOSPI: '코스피', KOSDAQ: '코스닥', NASDAQ: '나스닥', NYSE: '뉴욕', AMEX: '아멕스' };

    function closeList() {
      listEl.hidden = true; listEl.innerHTML = ''; results = []; active = -1;
      input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
    }
    function highlight(name, q) {
      var i = name.toLowerCase().indexOf(q.toLowerCase());
      if (!q || i < 0) return esc(name);
      return esc(name.slice(0, i)) + '<mark>' + esc(name.slice(i, i + q.length)) + '</mark>' + esc(name.slice(i + q.length));
    }
    function renderResults(q) {
      if (!results.length) {
        listEl.innerHTML = '<li class="none" role="option" aria-disabled="true">검색 결과가 없습니다.</li>';
      } else {
        listEl.innerHTML = results.map(function (r, i) {
          var current = r.symbol === state.selected;
          return '<li role="option" id="opt' + i + '" data-i="' + i + '" aria-selected="' + (i === active) + '">' +
            '<span class="nm">' + highlight(r.name, q) + '</span>' +
            '<span class="sym">' + esc(r.symbol) + '</span>' +
            '<span class="mk">' + esc(MARKET_KO[r.market] || r.market) + '</span>' +
            (current ? '<span class="added">보는 중</span>' : '') + '</li>';
        }).join('');
      }
      listEl.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      if (active >= 0) input.setAttribute('aria-activedescendant', 'opt' + active);
      else input.removeAttribute('aria-activedescendant');
    }
    function runSearch() {
      var q = input.value.trim();
      var seq = ++searchSeq;
      if (!q) { closeList(); return; }
      api('/api/search?q=' + encodeURIComponent(q)).then(function (list) {
        if (seq !== searchSeq) return; // 늦게 온 이전 검색 결과는 버림
        results = list; active = list.length ? 0 : -1;
        renderResults(q);
      }).catch(function (e) {
        if (seq !== searchSeq) return;
        listEl.innerHTML = '<li class="none" role="option" aria-disabled="true">' + esc(e.message) + '</li>';
        listEl.hidden = false;
      });
    }
    function pick(i) {
      var r = results[i];
      if (!r) return;
      input.value = '';
      closeList();
      input.blur();
      select(r.symbol, true);
    }
    input.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 180);
    });
    input.addEventListener('keydown', function (ev) {
      if (listEl.hidden || !results.length) { if (ev.key === 'Escape') closeList(); return; }
      if (ev.key === 'ArrowDown') { ev.preventDefault(); active = (active + 1) % results.length; renderResults(input.value.trim()); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); active = (active - 1 + results.length) % results.length; renderResults(input.value.trim()); }
      else if (ev.key === 'Escape') { closeList(); }
      var el = listEl.querySelector('[aria-selected="true"]');
      if (el) el.scrollIntoView({ block: 'nearest' });
    });
    listEl.addEventListener('mousedown', function (ev) {
      var li = ev.target.closest('li[data-i]');
      if (li) { ev.preventDefault(); pick(Number(li.dataset.i)); }
    });
    input.addEventListener('blur', function () { setTimeout(closeList, 100); });

    $('searchForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      clearTimeout(searchTimer);
      if (!listEl.hidden && results.length) { pick(active >= 0 ? active : 0); return; }
      var q = input.value.trim();
      if (!q) return;
      // 목록이 아직 안 떴으면 검색해서 첫 결과를 보여 주고, 없으면 코드로 바로 조회
      api('/api/search?q=' + encodeURIComponent(q) + '&limit=1').then(function (list) {
        if (list.length) { input.value = ''; closeList(); select(list[0].symbol, true); }
        else if (/^[A-Za-z0-9.\-]{1,12}$/.test(q)) { input.value = ''; closeList(); select(q, true); }
        else { results = []; renderResults(q); }
      }).catch(function (e) { alert(e.message); });
    });
    $('periods').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-p]');
      if (!b) return;
      state.period = b.dataset.p;
      Array.prototype.forEach.call(this.children, function (x) { x.setAttribute('aria-selected', String(x === b)); });
      loadChart();
    });

    $('rankTypes').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-t]');
      if (!b) return;
      state.rankType = b.dataset.t;
      Array.prototype.forEach.call(this.children, function (x) { x.setAttribute('aria-selected', String(x === b)); });
      loadRank();
    });
    $('rankMarket').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-m]');
      if (!b) return;
      state.rankMarket = b.dataset.m;
      Array.prototype.forEach.call(this.children, function (x) { x.setAttribute('aria-selected', String(x === b)); });
      loadRank();
    });
    $('detailOpen').addEventListener('click', function () {
      var q = state.quotes[state.selected] || {};
      window.StockDetail.open({ symbol: state.selected, name: q.name, currency: q.currency });
    });

    // 랭킹·보유자산 행을 누르면 위 차트에 그 종목 표시
    ['rankTable', 'holdTable'].forEach(function (id) {
      $(id).addEventListener('click', function (ev) {
        var tr = ev.target.closest('tr[data-s]');
        if (tr) select(tr.dataset.s, true);
      });
      $(id).addEventListener('keydown', function (ev) {
        var tr = ev.target.closest('tr[data-s]');
        if (tr && ev.key === 'Enter') select(tr.dataset.s, true);
      });
    });

    var rt;
    window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(loadChart, 200); });
  }

  /* ---------- 시작 ---------- */
  api('/api/status').then(function (s) {
    state.status = s;
    $('setup').hidden = !!s.configured;
    $('demoBadge').hidden = !s.demo;
    state.rankType = s.rankingTypes[0].type;
    $('rankTypes').innerHTML = s.rankingTypes.map(function (t, i) {
      return '<button type="button" data-t="' + esc(t.type) + '" aria-selected="' + (i === 0) + '">' + esc(t.label) + '</button>';
    }).join('');
    var saved = null;
    try { saved = localStorage.getItem(LS_KEY); } catch (e) { /* 무시 */ }
    state.selected = saved || s.defaultSymbol || '005930';
    bind();
    renderQuote();
    refreshAll(true);
    schedule();
  }).catch(function () {
    document.querySelector('.wrap').insertAdjacentHTML('afterbegin',
      '<section class="setup"><h2>서버에 연결할 수 없습니다</h2><p>터미널에서 <code>npm start</code>로 서버를 실행한 뒤 http://localhost:4300 으로 접속해 주세요.</p></section>');
  });
})();
