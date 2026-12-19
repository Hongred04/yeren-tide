/* 旧版价格涨幅分桶研究，仅保留作历史描述。
 * 未扣基准指数、未处理公告重算、非现行监管异动回测，结果不能验证alertRoom。
 * 当前生产算法与机械边界见reports/异动与板块整改.md。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/relay-data/klines-all.json'), 'utf8'));
const codes = Object.keys(raw);

const isGem = (c) => /^(30|68)/.test(c);
const LIMIT = (c) => (isGem(c) ? 0.198 : 0.098);

const B3 = [
  { name: '<10%', lo: -99, hi: 0.10 },
  { name: '10~15%', lo: 0.10, hi: 0.15 },
  { name: '15~20%', lo: 0.15, hi: 0.20 },
  { name: '20~30%', lo: 0.20, hi: 0.30 },
  { name: '30%+', lo: 0.30, hi: 99 }
];
const B10 = [
  { name: '<30%', lo: -99, hi: 0.30 },
  { name: '30~60%', lo: 0.30, hi: 0.60 },
  { name: '60~100%', lo: 0.60, hi: 1.00 },
  { name: '100%+', lo: 1.00, hi: 99 }
];

const stats = {};
B3.forEach((b) => { stats['3_' + b.name] = { n: 0, next: 0, re5: 0 }; });
B10.forEach((b) => { stats['10_' + b.name] = { n: 0, next: 0, re5: 0 }; });

let total = 0;
codes.forEach((code) => {
  const bars = raw[code];
  const n = bars.length;
  const C = bars.map((b) => b[4]);
  const lim = LIMIT(code);

  for (let t = 3; t < n - 6; t++) {
    const chg = C[t - 1] > 0 ? C[t] / C[t - 1] - 1 : 0;
    if (chg < lim) continue;                      // 只统计涨停日
    total++;
    const dev3 = C[t - 3] > 0 ? C[t] / C[t - 3] - 1 : 0;
    const gain10 = t >= 10 && C[t - 10] > 0 ? C[t] / C[t - 10] - 1 : null;

    /* 次日是否仍涨停 */
    const nxt = C[t] > 0 && C[t + 1] / C[t] - 1 >= lim ? 1 : 0;
    /* 未来 5 日内是否再次涨停 */
    let re5 = 0;
    for (let q = 1; q <= 5; q++) {
      if (C[t + q - 1] > 0 && C[t + q] / C[t + q - 1] - 1 >= lim) { re5 = 1; break; }
    }

    const b3 = B3.find((b) => dev3 >= b.lo && dev3 < b.hi);
    if (b3) {
      const s = stats['3_' + b3.name];
      s.n++; s.next += nxt; s.re5 += re5;
    }
    if (gain10 != null) {
      const b10 = B10.find((b) => gain10 >= b.lo && gain10 < b.hi);
      if (b10) {
        const s = stats['10_' + b10.name];
        s.n++; s.next += nxt; s.re5 += re5;
      }
    }
  }
});

console.log('涨停日样本：' + total + ' 个（1533 只 × 456 根，2025-01→2026-11）\n');
console.log('=== 按「3 日累计涨幅」（旧价格代理，非监管偏离） ===');
console.log('分组'.padEnd(10) + '样本'.padStart(8) + '次日连板'.padStart(11) + '5日内再涨停'.padStart(13));
B3.forEach((b) => {
  const s = stats['3_' + b.name];
  if (!s.n) return;
  console.log(b.name.padEnd(10) + String(s.n).padStart(8) +
    (s.next / s.n * 100).toFixed(1).padStart(10) + '%' +
    (s.re5 / s.n * 100).toFixed(1).padStart(12) + '%');
});

console.log('\n=== 按「10 日累计涨幅」（旧价格代理，非严重异动认定） ===');
console.log('分组'.padEnd(10) + '样本'.padStart(8) + '次日连板'.padStart(11) + '5日内再涨停'.padStart(13));
B10.forEach((b) => {
  const s = stats['10_' + b.name];
  if (!s.n) return;
  console.log(b.name.padEnd(10) + String(s.n).padStart(8) +
    (s.next / s.n * 100).toFixed(1).padStart(10) + '%' +
    (s.re5 / s.n * 100).toFixed(1).padStart(12) + '%');
});
