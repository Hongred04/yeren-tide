/* 总龙口径验证 · 多持有期（2026-11-26）
 *
 * 上一版只跑 3 日窗口，结论是「趋势最强」显著负超额（t=-5.9）。
 * 但 3 日量的是「接力」，而总龙的叙事是「穿越周期、锁仓拿住」。
 * 口径必须和主张匹配，所以这里把 1/3/5/10/20 日一起跑。
 *
 * 三个策略：
 *   A 趋势最强   ≈ 我们的总龙度（趋势是权重最大的一项）
 *   B 池内等权   = 基准（吸收市场环境）
 *   C 连板最高   = 传统数板口径
 *
 * 已知局限：
 *   · 历史数据缺封单额/首封时间/行业/主线，无法复现完整总龙度，
 *     验证的是"趋势主导"这一核心假设，不是打分公式本身
 *   · 基准含一字板等"买不到"的票，会高估可实现收益（对 A/C 更不利）
 *   · 未剔除停牌、ST、退市
 */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = {};
global.document = {
  querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {},
  documentElement: { setAttribute: () => {}, getAttribute: () => 'dark', style: {} },
  dispatchEvent: () => {}, createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
  head: { appendChild() {} }, body: { appendChild() {} }
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
require(path.resolve(__dirname, '..', 'www/js/util.js'));
require(path.resolve(__dirname, '..', 'www/js/engine.js'));
const E = global.window.YB.engine;

const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/relay-data/klines-all.json'), 'utf8'));
const codes = Object.keys(raw);
const LIMIT = (c) => (/^(30|68)/.test(c) ? 0.198 : 0.098);

const bars = {};
codes.forEach((c) => {
  bars[c] = raw[c].map((b) => ({
    /* klines-all.json 是同花顺口径：[日期, 开, 高, 低, 收, 量]，
       不是腾讯的 [日期, 开, 收, 高, 低]。弄错过一次：把"最高价"当收盘价，
       所有收益都被系统性高估/低估。 */
    date: b[0], open: +b[1], high: +b[2], low: +b[3], close: +b[4], vol: +b[5]
  })).filter((b) => b.close > 0);
});

const dayPool = {};
codes.forEach((c) => {
  const arr = bars[c];
  for (let i = 1; i < arr.length; i++) {
    const chg = arr[i - 1].close > 0 ? arr[i].close / arr[i - 1].close - 1 : 0;
    if (chg < LIMIT(c)) continue;
    (dayPool[arr[i].date] || (dayPool[arr[i].date] = [])).push({ code: c, i: i });
  }
});
const days = Object.keys(dayPool).sort();

const TOP_N = 20;
const trend = (code, i) => E.trendOfBars(bars[code].slice(Math.max(0, i - 129), i + 1));
function boardsAt(code, i) {
  const arr = bars[code];
  let n = 0;
  for (let k = i; k > 0; k--) {
    const chg = arr[k - 1].close > 0 ? arr[k].close / arr[k - 1].close - 1 : 0;
    if (chg >= LIMIT(code)) n++; else break;
  }
  return n || 1;
}
function fwd(code, i, daysAhead) {
  const arr = bars[code];
  if (i + daysAhead >= arr.length || !(arr[i].close > 0)) return null;
  return arr[i + daysAhead].close / arr[i].close - 1;
}

const median = (arr) => {
  const a = arr.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const tstat = (arr) => {
  if (arr.length < 3) return 0;
  const mean = arr.reduce((s, x) => s + x, 0) / arr.length;
  const v = arr.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (arr.length - 1);
  return mean / Math.sqrt(v / arr.length);
};
const pct = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%';

function run(win) {
  let n = 0;
  const exA = [], exC = [];
  let nextA = 0, nextC = 0, nextBase = 0, nextAll = 0, nDay = 0;

  days.forEach((d) => {
    const pool = dayPool[d];
    if (!pool || pool.length < 5) return;
    const usable = pool.filter((p) => fwd(p.code, p.i, win) != null);
    if (usable.length < 5) return;

    const bench = usable.reduce((s, p) => s + fwd(p.code, p.i, win), 0) / usable.length;

    const ranked = usable.slice().sort((a, b) =>
      (bars[b.code][b.i].close * bars[b.code][b.i].vol) -
      (bars[a.code][a.i].close * bars[a.code][a.i].vol)).slice(0, TOP_N);

    let bestTr = null, bestBd = null;
    ranked.forEach((p) => {
      const t = trend(p.code, p.i);
      const tr = t ? t.total : -1;
      if (!bestTr || tr > bestTr.tr) bestTr = { code: p.code, i: p.i, tr: tr };
      const bd = boardsAt(p.code, p.i);
      if (!bestBd || bd > bestBd.bd) bestBd = { code: p.code, i: p.i, bd: bd };
    });
    if (!bestTr || !bestBd) return;

    const ra = fwd(bestTr.code, bestTr.i, win);
    const rc = fwd(bestBd.code, bestBd.i, win);
    if (ra == null || rc == null) return;

    n++;
    exA.push(ra - bench);
    exC.push(rc - bench);

    if (win === 1) {
      nDay++;
      if (ra >= 0.095) nextA++;
      if (rc >= 0.095) nextC++;
      usable.forEach((p) => {
        const r = fwd(p.code, p.i, 1);
        if (r == null) return;
        nextAll++;
        if (r >= 0.095) nextBase++;
      });
    }
  });

  return {
    win, n,
    aMean: exA.reduce((s, x) => s + x, 0) / n,
    aMed: median(exA), aT: tstat(exA), aWin: exA.filter((x) => x > 0).length / n,
    cMean: exC.reduce((s, x) => s + x, 0) / n,
    cMed: median(exC), cT: tstat(exC), cWin: exC.filter((x) => x > 0).length / n,
    nextA: nDay ? nextA / nDay : null, nextC: nDay ? nextC / nDay : null,
    nextBase: nextAll ? nextBase / nextAll : null
  };
}

/* 对照：同一板位（首板）内比。全池比较会被「组成」带偏——
   趋势票平均 1.8 板、池均 1.72 板，看起来差不多，但池里混着多板高弹性票，
   等权基准天然被它们拉高。同板位内比较才是「同样板位下趋势有没有用」。 */
function runWithinFirstBoard(win) {
  const ex = [];
  let n = 0;
  days.forEach((d) => {
    const pool = (dayPool[d] || [])
      .filter(function (x) { return x.i + win < bars[x.code].length; })
      .filter(function (x) { return boardsAt(x.code, x.i) === 1; });
    if (pool.length < 5) return;
    const bench = pool.reduce(function (s, x) { return s + fwd(x.code, x.i, win); }, 0) / pool.length;
    let best = null;
    pool.forEach(function (x) {
      const t = trend(x.code, x.i);
      const tr = t ? t.total : -1;
      if (!best || tr > best.tr) best = { code: x.code, i: x.i, tr: tr };
    });
    if (!best) return;
    const r = fwd(best.code, best.i, win);
    if (r == null) return;
    n++;
    ex.push(r - bench);
  });
  return { win: win, n: n, mean: ex.reduce(function (s, x) { return s + x; }, 0) / n,
    med: median(ex), t: tstat(ex), winRate: ex.filter(function (x) { return x > 0; }).length / n };
}

const rows = [1, 3, 5, 10, 20].map(run);

console.log('样本：' + rows[0].n + ' 个交易日 · ' + (days[0] || '') + ' → ' + (days[days.length - 1] || ''));
console.log('基准：当日涨停池等权（含买不到的一字板，偏乐观）\n');
console.log('持有期   趋势最强超额        连板最高超额        (超额中位 / t 值 / 胜率)');
rows.forEach((r) => {
  console.log(
    String(r.win).padStart(2) + ' 日   ' +
    pct(r.aMean).padStart(8) + ' (t=' + r.aT.toFixed(1) + ' 胜' + Math.round(r.aWin * 100) + '%)' +
    '   ' + pct(r.cMean).padStart(8) + ' (t=' + r.cT.toFixed(1) + ' 胜' + Math.round(r.cWin * 100) + '%)'
  );
});

console.log('\n=== 同板位内比较（只看首板，排除组成偏差） ===');
[1, 3, 5, 10].forEach(function (w) {
  const r = runWithinFirstBoard(w);
  console.log('首板内 · ' + String(w).padStart(2) + ' 日：均值 ' + pct(r.mean) +
    '  中位 ' + pct(r.med) + '  t=' + r.t.toFixed(1) +
    '  胜率 ' + Math.round(r.winRate * 100) + '%  n=' + r.n);
});

const one = rows[0];
console.log('\n次日涨停率：趋势最强 ' + Math.round(one.nextA * 100) + '% · 连板最高 ' +
  Math.round(one.nextC * 100) + '% · 池内平均 ' + Math.round(one.nextBase * 100) + '%');
