#!/usr/bin/env node
/* ============================================================
 * 「标签越多，活得越久？」——用数据检验这条江湖经验
 *
 * 江湖说法：一只票身上贴的题材越多（家电 + 机器人 + 羊字辈），
 * 每次分歧都有不同资金回来接，所以能活得更久。
 *
 * 可量化的近似：一只涨停股当天被多少个概念板块收录（同花顺 block_top，
 * 每天 20 个热门概念），以及它所属概念的连续上榜天数（days）。
 *
 * 存活口径（三个，避免只看一个结论）：
 *   ① 次日连板率      —— 直接续板
 *   ② 5 日内再涨停率  —— 断板后能不能反包（「多条命」的正面定义）
 *   ③ 5 日超额        —— 相对当日全市场横截面中位数
 *
 * 数据：
 *   data/relay-data/ths-pools.json    每日涨停名单（67 天）
 *   data/relay-data/bk-compact.json   每日概念成分（同日 20 个概念，已瘦身）
 *   data/relay-data/klines-all.json   日线（算超额）
 *
 * 用法：node tools/concept-survival.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const RD = path.join(__dirname, '../data/relay-data');
const pools = JSON.parse(fs.readFileSync(path.join(RD, 'ths-pools.json'), 'utf8'));
const bk = JSON.parse(fs.readFileSync(path.join(RD, 'bk-compact.json'), 'utf8'));
const klines = JSON.parse(fs.readFileSync(path.join(RD, 'klines-all.json'), 'utf8'));

const dates = Object.keys(pools).sort();

/* 每日：code → 概念数 / 概念最长连续天数 */
const cnt = {}, days = {}, poolByDate = {};
dates.forEach((d) => {
  const blocks = bk[d] || [];
  const c = {}, dd = {};
  blocks.forEach((b) => (b.codes || []).forEach((code) => {
    c[code] = (c[code] || 0) + 1;
    dd[code] = Math.max(dd[code] || 0, b.days || 1);
  }));
  cnt[d] = c; days[d] = dd;
  const m = {};
  (pools[d] || []).forEach((x) => { m[x.code] = 1; });
  poolByDate[d] = m;
});

/* 收盘价 + 每日横截面中位数 */
const close = {};
const allDates = new Set();
Object.keys(klines).forEach((c) => {
  close[c] = {};
  klines[c].forEach((b) => {
    const d = b[0].replace(/-/g, '');
    close[c][d] = b[4];
    allDates.add(d);
  });
});
const dateList = Array.from(allDates).sort();
const med = {};
dateList.forEach((d, i) => {
  if (i + 5 >= dateList.length) return;
  const d5 = dateList[i + 5];
  const rs = [];
  Object.keys(close).forEach((c) => {
    const a = close[c][d], b = close[c][d5];
    if (a > 0 && b > 0) rs.push(b / a - 1);
  });
  if (!rs.length) return;
  rs.sort((x, y) => x - y);
  const m = rs.length >> 1;
  med[d] = rs.length % 2 ? rs[m] : (rs[m - 1] + rs[m]) / 2;
});

function run(label, bucketOf, buckets) {
  const st = {};
  buckets.forEach((b) => { st[b.name] = { n: 0, surv: 0, re5: 0, r5: [] }; });
  dates.forEach((d, i) => {
    if (i + 1 >= dates.length) return;
    const nextSet = poolByDate[dates[i + 1]] || {};
    const idx = dateList.indexOf(d), idx5 = idx + 5;
    (pools[d] || []).forEach((s) => {
      const b = bucketOf(s.code, d);
      if (!b) return;
      const o = st[b.name];
      o.n++;
      if (nextSet[s.code]) o.surv++;
      let again = false;
      for (let q = 1; q <= 5; q++) {
        const dq = dates[i + q];
        if (dq && poolByDate[dq] && poolByDate[dq][s.code]) { again = true; break; }
      }
      if (again) o.re5++;
      if (idx5 < dateList.length) {
        const c0 = close[s.code] && close[s.code][d];
        const c5 = close[s.code] && close[s.code][dateList[idx5]];
        if (c0 > 0 && c5 > 0 && isFinite(med[d])) o.r5.push((c5 / c0 - 1 - med[d]) * 100);
      }
    });
  });
  console.log('\n=== ' + label + ' ===');
  console.log('分组'.padEnd(10) + '样本'.padStart(7) + '次日连板'.padStart(10) +
    '5日内再涨停'.padStart(13) + '5日超额'.padStart(10));
  buckets.forEach((b) => {
    const o = st[b.name];
    if (!o.n) return;
    const avg = o.r5.length ? o.r5.reduce((a, x) => a + x, 0) / o.r5.length : NaN;
    console.log(b.name.padEnd(10) + String(o.n).padStart(7) +
      (o.surv / o.n * 100).toFixed(1).padStart(9) + '%' +
      (o.re5 / o.n * 100).toFixed(1).padStart(11) + '%' +
      (isFinite(avg) ? avg.toFixed(2) : '—').padStart(9) + '%');
  });
}

const NB = [
  { name: '0 个', lo: 0, hi: 0 }, { name: '1 个', lo: 1, hi: 1 },
  { name: '2-3 个', lo: 2, hi: 3 }, { name: '4-5 个', lo: 4, hi: 5 },
  { name: '6-8 个', lo: 6, hi: 8 }, { name: '9+ 个', lo: 9, hi: 99 }
];
run('按「概念数」（一只票被几个热门概念收录）',
  (code, d) => NB.find((b) => (cnt[d][code] || 0) >= b.lo && (cnt[d][code] || 0) <= b.hi), NB);

const DB = [
  { name: '1 天', lo: 0, hi: 1 }, { name: '2 天', lo: 2, hi: 2 },
  { name: '3-4 天', lo: 3, hi: 4 }, { name: '5 天+', lo: 5, hi: 999 }
];
run('按「所属题材连续上榜天数」',
  (code, d) => DB.find((b) => (days[d][code] || 0) >= b.lo && (days[d][code] || 0) <= b.hi), DB);

console.log('\n口径说明：概念数来自同花顺每天 20 个热门概念的成分表；');
console.log('「家电 / 羊字辈」这类不在热门概念库里，无法量化，本脚本不覆盖。');
