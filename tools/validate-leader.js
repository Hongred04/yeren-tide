/* 总龙口径验证（2026-11-26）
 *
 * 问题：总龙度里最重的一项是趋势（42 分），"趋势最强的那只"到底有没有超额？
 * 这个问题以前没法回答——线上只留最后一份快照，历史一条没存。
 *
 * 现在用本地全市场日线（1533 只 × 456 天）做同口径回放：
 *   策略 A：趋势分最高的那只（≈ 总龙的主体逻辑）
 *   策略 B：当日涨停池等权（基准，市场环境被它吸收）
 *   策略 C：连板最高的那只（传统"数板"口径，用来看趋势口径是否真的更好）
 * 结果：3 个交易日后的收益减去池内等权，看超额是否稳定为正。
 *
 * 已知局限（必须写在结论里）：
 *   · 历史数据没有封单额、首封时间、行业与主线，所以无法复现完整的总龙度
 *     （主动性 6 + 板块 6 + 主线 4 缺席），这里验证的是"趋势主导"这一核心假设
 *   · 涨停判定用收盘涨幅 ≥9.8% / ≥19.8%，与线上"东财涨停池"口径略有差异
 *   · 未剔除停牌、ST、退市，样本里含少量脏数据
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

/* 统一成引擎认识的 bar 结构；raw 行是 [date, open, close, high, low, vol] */
const bars = {};
codes.forEach((c) => {
  bars[c] = raw[c].map((b) => ({
    /* klines-all.json 是同花顺口径：[日期, 开, 高, 低, 收, 量]，
       不是腾讯的 [日期, 开, 收, 高, 低]。弄错过一次：把"最高价"当收盘价，
       所有收益都被系统性高估/低估。 */
    date: b[0], open: +b[1], high: +b[2], low: +b[3], close: +b[4], vol: +b[5]
  })).filter((b) => b.close > 0);
});

/* 以日期为索引，快速找到每天有哪些票涨停 */
const dateIdx = {};
codes.forEach((c) => {
  const arr = bars[c];
  for (let i = 1; i < arr.length; i++) {
    const chg = arr[i - 1].close > 0 ? arr[i].close / arr[i - 1].close - 1 : 0;
    if (chg < LIMIT(c)) continue;
    const d = arr[i].date;
    (dateIdx[d] || (dateIdx[d] = [])).push({ code: c, i: i });
  }
});
const days = Object.keys(dateIdx).sort();

const WINDOWS = [1, 3, 5, 10, 20];   // 不同持有期：接力看 1-3 日，穿越周期看 10-20 日
const DAYS_AHEAD = 3;                // 兼容旧输出用
const TOP_N = 20;          // 每天只对成交额前 20 只算趋势（控制计算量）

function trendAt(code, i) {
  const from = Math.max(0, i - 129);
  return E.trendOfBars(bars[code].slice(from, i + 1));
}

/* 连续涨停天数（含当天） */
function boardsAt(code, i) {
  const arr = bars[code];
  let n = 0;
  for (let k = i; k > 0; k--) {
    const chg = arr[k - 1].close > 0 ? arr[k].close / arr[k - 1].close - 1 : 0;
    if (chg >= LIMIT(code)) n++; else break;
  }
  return n || 1;
}

function fwd(code, i, days) {
  const arr = bars[code];
  if (i + days >= arr.length) return null;
  if (!(arr[i].close > 0)) return null;
  return arr[i + days].close / arr[i].close - 1;
}

let n = 0, sumA = 0, sumC = 0, winA = 0, winC = 0;
let nextA = 0, nextC = 0, nextBase = 0, nextAll = 0, nNext = 0;
const exListA = [], exListC = [];
let seed = 20261126;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const byYear = {};

days.forEach((d) => {
  const pool = dateIdx[d];
  if (!pool || pool.length < 5) return;
  /* 只保留有 3 日后数据的样本 */
  const usable = pool.filter((p) => fwd(p.code, p.i, DAYS_AHEAD) != null);
  if (usable.length < 5) return;

  const bench = usable.reduce((s, p) => s + fwd(p.code, p.i, DAYS_AHEAD), 0) / usable.length;

  /* 成交额 ≈ 收盘价 × 量（量单位手） */
  const ranked = usable.slice().sort((a, b) =>
    (bars[b.code][b.i].close * bars[b.code][b.i].vol) -
    (bars[a.code][a.i].close * bars[a.code][a.i].vol)).slice(0, TOP_N);

  let bestTr = null, bestBoards = null;
  ranked.forEach((p) => {
    const t = trendAt(p.code, p.i);
    const tr = t ? t.total : -1;
    if (!bestTr || tr > bestTr.tr) bestTr = { code: p.code, i: p.i, tr: tr };
    const bd = boardsAt(p.code, p.i);
    if (!bestBoards || bd > bestBoards.boards) bestBoards = { code: p.code, i: p.i, boards: bd };
  });
  if (!bestTr || !bestBoards) return;

  const ra = fwd(bestTr.code, bestTr.i, DAYS_AHEAD);
  const rc = fwd(bestBoards.code, bestBoards.i, DAYS_AHEAD);
  if (ra == null || rc == null) return;

  n++;
  const exA = ra - bench;
  const exC = rc - bench;
  exListA.push(exA); exListC.push(exC);
  sumA += exA; sumC += exC;
  if (exA > 0) winA++;
  if (exC > 0) winC++;

  const y = d.slice(0, 4);
  const b = byYear[y] || (byYear[y] = { n: 0, a: 0, c: 0, wa: 0 });
  b.n++; b.a += exA; b.c += exC; if (exA > 0) b.wa++;

  /* 次日是否仍涨停（硬口径） */
  const nb = fwd(bestTr.code, bestTr.i, 1);
  const nc = fwd(bestBoards.code, bestBoards.i, 1);
  if (nb != null && nc != null) {
    nNext++;
    if (nb >= 0.095) nextA++;
    if (nc >= 0.095) nextC++;
    usable.forEach((p2) => {
      const r2 = fwd(p2.code, p2.i, 1);
      if (r2 == null) return;
      nextAll++;
      if (r2 >= 0.095) nextBase++;
    });
  }
});

const pct = (x) => (x * 100).toFixed(2) + '%';
console.log('样本：' + n + ' 个交易日（' + (days[0] || '') + ' → ' + (days[days.length - 1] || '') + '）');
console.log('窗口：' + DAYS_AHEAD + ' 个交易日 · 基准：当日涨停池等权\n');

console.log('=== 相对基准的超额（3 日） ===');
console.log('趋势最强（总龙主体）  ' + pct(sumA / n) + '   胜率 ' + (winA / n * 100).toFixed(1) + '%');
console.log('连板最高（数板口径）  ' + pct(sumC / n) + '   胜率 ' + (winC / n * 100).toFixed(1) + '%');

if (nNext) {
  console.log('\n=== 次日仍涨停的比例（硬口径） ===');
  console.log('趋势最强  ' + (nextA / nNext * 100).toFixed(1) + '%');
  console.log('连板最高  ' + (nextC / nNext * 100).toFixed(1) + '%');
  console.log('池内平均  ' + (nextBase / Math.max(1, nextAll) * 100).toFixed(1) + '%（票级口径，' + nextAll + ' 个样本）');
}

function median(arr) {
  const a = arr.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function tstat(arr) {
  const mean = arr.reduce((s, x) => s + x, 0) / arr.length;
  const v = arr.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (arr.length - 1);
  return mean / Math.sqrt(v / arr.length);
}
console.log('\n=== 稳健性 ===');
console.log('趋势最强  中位超额 ' + pct(median(exListA)) + '  t=' + tstat(exListA).toFixed(2));
console.log('连板最高  中位超额 ' + pct(median(exListC)) + '  t=' + tstat(exListC).toFixed(2));

console.log('\n=== 分年 ===');
Object.keys(byYear).sort().forEach((y) => {
  const b = byYear[y];
  console.log(y + '  n=' + String(b.n).padStart(3) +
    '  趋势超额 ' + pct(b.a / b.n) +
    '  数板超额 ' + pct(b.c / b.n) +
    '  趋势胜率 ' + (b.wa / b.n * 100).toFixed(0) + '%');
});
