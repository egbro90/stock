/*
 * 상세 차트 보조지표 계산
 * - 일목균형표 (전환선 9, 기준선 26, 선행스팬 52, 선행·후행 이동 26)
 * - 윌리엄스 프랙탈 (좌우 2봉)
 * - 일목 구름(선행스팬1·2 사이)을 칠하는 Lightweight Charts 시리즈 프리미티브
 */
(function () {
  'use strict';

  function midRange(data, end, len) {
    var hi = -Infinity, lo = Infinity;
    for (var k = end - len + 1; k <= end; k++) {
      if (data[k].high > hi) hi = data[k].high;
      if (data[k].low < lo) lo = data[k].low;
    }
    return (hi + lo) / 2;
  }

  /*
   * data: 오래된 순서의 봉 [{time, open, high, low, close}]
   * future: 마지막 봉 다음에 올 시간 26개 (선행스팬을 미래로 그리기 위함)
   * 반환: 각 선의 [{time, value}] 배열과, 봉 인덱스로 바로 찾을 수 있는 값 배열
   */
  function ichimoku(data, future, p) {
    p = p || { conv: 9, base: 26, spanB: 52, shift: 26 };
    var n = data.length;
    var times = data.map(function (c) { return c.time; }).concat(future.slice(0, p.shift));
    var conv = new Array(n), base = new Array(n), spanA = new Array(times.length), spanB = new Array(times.length), lag = new Array(n);
    for (var i = 0; i < n; i++) {
      if (i >= p.conv - 1) conv[i] = midRange(data, i, p.conv);
      if (i >= p.base - 1) base[i] = midRange(data, i, p.base);
      var j = i + p.shift - 1; // 오늘 값을 26봉 앞(오늘 포함)에 그림
      if (j < times.length) {
        if (conv[i] != null && base[i] != null) spanA[j] = (conv[i] + base[i]) / 2;
        if (i >= p.spanB - 1) spanB[j] = midRange(data, i, p.spanB);
      }
      if (i - p.shift + 1 >= 0) lag[i - p.shift + 1] = data[i].close; // 종가를 26봉 뒤(오늘 포함)에 그림
    }
    function toLine(arr) {
      var out = [];
      for (var k = 0; k < arr.length; k++) if (arr[k] != null) out.push({ time: times[k], value: arr[k] });
      return out;
    }
    var cloud = [];
    for (var m = 0; m < times.length; m++) {
      if (spanA[m] != null && spanB[m] != null) cloud.push({ time: times[m], a: spanA[m], b: spanB[m] });
    }
    return {
      conv: toLine(conv), base: toLine(base), spanA: toLine(spanA), spanB: toLine(spanB), lag: toLine(lag),
      cloud: cloud,
      at: { conv: conv, base: base, spanA: spanA, spanB: spanB, lag: lag },
    };
  }

  /* 윌리엄스 프랙탈: 가운데 봉의 고가(저가)가 좌우 n봉보다 높으면(낮으면) 표시. 마지막 n봉은 아직 확정 전이라 제외 */
  function fractals(data, n) {
    n = n || 2;
    var ups = [], downs = [];
    for (var i = n; i < data.length - n; i++) {
      var h = data[i].high, l = data[i].low, isUp = true, isDown = true;
      for (var k = 1; k <= n; k++) {
        if (!(h > data[i - k].high && h > data[i + k].high)) isUp = false;
        if (!(l < data[i - k].low && l < data[i + k].low)) isDown = false;
        if (!isUp && !isDown) break;
      }
      if (isUp) ups.push(i);
      if (isDown) downs.push(i);
    }
    return { ups: ups, downs: downs };
  }

  /* 미래 시간 만들기: 분봉은 분 단위로, 일봉은 평일만, 주·월봉은 한 주·한 달씩 */
  function futureTimes(last, tf, count) {
    var out = [];
    if (typeof last === 'number') {
      var step = (parseInt(tf, 10) || 1) * 60;
      for (var i = 1; i <= count; i++) out.push(last + step * i);
      return out;
    }
    var d = new Date(last + 'T00:00:00Z');
    while (out.length < count) {
      if (tf === '1mo') { d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(1); }
      else if (tf === '1w') d.setUTCDate(d.getUTCDate() + 7);
      else {
        d.setUTCDate(d.getUTCDate() + 1);
        var wd = d.getUTCDay();
        if (wd === 0 || wd === 6) continue;
      }
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }

  /* 일목 구름: 선행스팬1이 위면 양운(상승색), 아래면 음운(하락색). 교차 구간은 교차점에서 나눠 칠함 */
  function CloudPrimitive(colors) {
    this._colors = colors;
    this._points = [];
    this._chart = null;
    this._series = null;
    this._request = null;
    var self = this;
    this._view = {
      zOrder: function () { return 'bottom'; },
      renderer: function () {
        return { draw: function (target) { self._draw(target); } };
      },
    };
  }
  CloudPrimitive.prototype.attached = function (p) { this._chart = p.chart; this._series = p.series; this._request = p.requestUpdate; };
  CloudPrimitive.prototype.detached = function () { this._chart = null; this._series = null; this._request = null; };
  CloudPrimitive.prototype.paneViews = function () { return [this._view]; };
  CloudPrimitive.prototype.updateAllViews = function () {};
  CloudPrimitive.prototype.setData = function (points, visible) {
    this._points = visible ? points : [];
    if (this._request) this._request();
  };
  CloudPrimitive.prototype._draw = function (target) {
    var pts = this._points, chart = this._chart, series = this._series, colors = this._colors;
    if (!pts.length || !chart || !series) return;
    var ts = chart.timeScale();
    var xy = [];
    for (var i = 0; i < pts.length; i++) {
      var x = ts.timeToCoordinate(pts[i].time);
      var ya = series.priceToCoordinate(pts[i].a);
      var yb = series.priceToCoordinate(pts[i].b);
      xy.push(x == null || ya == null || yb == null ? null : { x: x, ya: ya, yb: yb, up: pts[i].a >= pts[i].b });
    }
    target.useMediaCoordinateSpace(function (scope) {
      var ctx = scope.context;
      function quad(x1, a1, b1, x2, a2, b2, color) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x1, a1); ctx.lineTo(x2, a2); ctx.lineTo(x2, b2); ctx.lineTo(x1, b1);
        ctx.closePath();
        ctx.fill();
      }
      for (var k = 0; k + 1 < xy.length; k++) {
        var p = xy[k], q = xy[k + 1];
        if (!p || !q) continue;
        var d1 = p.yb - p.ya, d2 = q.yb - q.ya; // 화면 좌표 차이 (부호가 바뀌면 교차)
        if ((d1 >= 0) === (d2 >= 0) || d1 === d2) {
          quad(p.x, p.ya, p.yb, q.x, q.ya, q.yb, p.up ? colors.up : colors.down);
        } else {
          var t = d1 / (d1 - d2);
          var cx = p.x + (q.x - p.x) * t, cy = p.ya + (q.ya - p.ya) * t;
          quad(p.x, p.ya, p.yb, cx, cy, cy, p.up ? colors.up : colors.down);
          quad(cx, cy, cy, q.x, q.ya, q.yb, q.up ? colors.up : colors.down);
        }
      }
    });
  };

  window.StockIndicators = { ichimoku: ichimoku, fractals: fractals, futureTimes: futureTimes, CloudPrimitive: CloudPrimitive };
})();
