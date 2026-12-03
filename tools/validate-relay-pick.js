/* 接力首选：候选口径回测（2026-11-26）
 *
 * 背景：总龙验证显示「趋势最强」在全池口径下是显著负超额（次日涨停率 18% vs 池均 37%）。
 * 说明「总龙=身份」和「今天能打哪只」是两件事。
 * 这里回答第二件事：当日涨停池里，按什么规则选出来的那只，次日最容易继续涨停。
 *
 * 评价口径：
 *   · 主口径：次日涨停率（硬，可买到的意义最大）
 *   · 辅口径：次日收益相对池内等权的超额（t 值与胜率）
 * 候选规则（只用日线可得的字段，避免用到线上才有的封单/首封）：
 *   R1 板数最高（同板数取成交额最大）        —— 传统数板
 *   R2 板数 2~3 中成交额最大                 —— 中位接力
 *   R3 板数最高且成交额 ≤ 池内中位数         —— 小票优先
 *   R4 板数最高且今日非一字（可买入性）      —— 排除买不到的一字板
 *   R5 首板中成交额最大                      —— 首板龙头
 *   R6 板数最高且成交额 ≥ 前 5 日均额 1.5 倍 —— 放量
 *
 * 局限：没有封单额、首封时间、流通市值、行业，所以无法复现线上六维打分；
 * 这里筛的是「哪一类票值得接力」，具体权重等线上账本攒够样本再定。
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

function boardsAt(code, i) {
  const arr = bars[code];
  let n = 0;
  for (let k = i; k > 0; k--) {
    const chg = arr[k - 1].close > 0 ? arr[k].close / arr[k - 1].close - 1 : 0;
    if (chg >= LIMIT(code)) n++; else break;
  }
  return n || 1;
}
const amountAt = (code, i) => bars[code][i].close * bars[code][i].vol;
function volRatio5(code, i) {
  const a = bars[code];
  if (i < 6) return null;
  let s = 0;
  for (let k = i - 5; k < i; k++) s += a[k].open ? a[k].close * a[k].vol : 0;
  const avg = s / 5;
  return avg > 0 ? amountAt(code, i) / avg : null;
}
const isOneWord = (code, i) => {
  const b = bars[code][i];
  return b.open === b.high && b.high === b.low && b.low === b.close;
};
function fwd(code, i, d) {
  const a = bars[code];
  if (i + d >= a.length || !(a[i].close > 0)) return null;
  return a[i + d].close / a[i].close - 1;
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
/** Wilson 95% 区间：小样本比例不能只看点估计 */
function wilson(k, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n;
  const den = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / den;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den;
  return [Math.max(0, c - half), Math.min(1, c + half)];
}

const RULES = [
  { key: 'R1', name: '板数最高（同板取额最大）', pick: (p) => topBy(p, (x) => boardsAt(x.code, x.i) * 1e12 + amountAt(x.code, x.i)) },
  { key: 'R2', name: '2~3 板中额最大', pick: (p) => topBy(p.filter((x) => { const b = boardsAt(x.code, x.i); return b >= 2 && b <= 3; }), (x) => amountAt(x.code, x.i)) },
  { key: 'R3', name: '板数最高且额≤池内中位', pick: (p) => { const med = median(p.map((x) => amountAt(x.code, x.i))); return topBy(p.filter((x) => amountAt(x.code, x.i) <= med), (x) => boardsAt(x.code, x.i) * 1e12 + amountAt(x.code, x.i)); } },
  { key: 'R4', name: '板数最高且非一字', pick: (p) => topBy(p.filter((x) => !isOneWord(x.code, x.i)), (x) => boardsAt(x.code, x.i) * 1e12 + amountAt(x.code, x.i)) },
  { key: 'R5', name: '首板中额最大', pick: (p) => topBy(p.filter((x) => boardsAt(x.code, x.i) === 1), (x) => amountAt(x.code, x.i)) },
  { key: 'R6', name: '板数最高且放量≥1.5', pick: (p) => topBy(p.filter((x) => { const v = volRatio5(x.code, x.i); return v == null || v >= 1.5; }), (x) => boardsAt(x.code, x.i) * 1e12 + amountAt(x.code, x.i)) }
];

function topBy(arr, score) {
  if (!arr.length) return null;
  let best = null, bestS = -Infinity;
  arr.forEach((x) => { const s = score(x); if (s > bestS) { bestS = s; best = x; } });
  return best;
}

const stats = {};
RULES.forEach((r) => { stats[r.key] = { n: 0, hit: 0, ex: [], ex3: [] }; });
const base = { n: 0, hit: 0 };

days.forEach((d) => {
  const pool = dayPool[d] || [];
  const usable = pool.filter((x) => fwd(x.code, x.i, 1) != null);
  if (usable.length < 5) return;

  usable.forEach((x) => {
    const r = fwd(x.code, x.i, 1);
    base.n++;
    if (r >= 0.095) base.hit++;
  });

  const bench = usable.reduce((s, x) => s + fwd(x.code, x.i, 1), 0) / usable.length;
  const bench3 = (function () {
    const arr = usable.filter((x) => fwd(x.code, x.i, 3) != null);
    if (!arr.length) return null;
    return arr.reduce((s, x) => s + fwd(x.code, x.i, 3), 0) / arr.length;
  })();

  RULES.forEach((rule) => {
    let pick = null;
    try { pick = rule.pick(usable); } catch (e) { pick = null; }
    if (!pick) return;
    const r1 = fwd(pick.code, pick.i, 1);
    if (r1 == null) return;
    const st = stats[rule.key];
    st.n++;
    if (r1 >= 0.095) st.hit++;
    st.ex.push(r1 - bench);
    const r3 = fwd(pick.code, pick.i, 3);
    if (r3 != null && bench3 != null) st.ex3.push(r3 - bench3);
  });
});

const pc = (x) => (x * 100).toFixed(1) + '%';
console.log('样本：' + days[0] + ' → ' + days[days.length - 1] + '，池内等权次日涨停率基准 ' +
  pc(base.hit / base.n) + '（' + base.n + ' 票日）\n');
console.log('规则                              n    次日涨停率（95%区间）        次日超额      3日超额');
RULES.forEach((r) => {
  const st = stats[r.key];
  if (!st.n) return;
  const [lo, hi] = wilson(st.hit, st.n);
  const rate = st.hit / st.n;
  console.log(
    r.name.padEnd(30) + String(st.n).padStart(5) +
    '   ' + pc(rate).padStart(6) + ' (' + pc(lo) + '~' + pc(hi) + ')' +
    '   ' + (st.ex.reduce((s, x) => s + x, 0) / st.ex.length * 100).toFixed(2).padStart(6) + '%' +
    ' (t=' + tstat(st.ex).toFixed(1) + ')' +
    '   ' + (st.ex3.length ? (st.ex3.reduce((s, x) => s + x, 0) / st.ex3.length * 100).toFixed(2) + '%' : '—')
  );
});
