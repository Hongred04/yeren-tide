#!/usr/bin/env node
/* ============================================================
 * 四方向复盘 · 假设回测（"弱转强" 2026-11-20 复盘的量化验证）
 *
 * H1 老龙超跌反抽（玄学遣散费）：
 *    老龙基因（近120日内有2连板段）+ 20日跌幅 ≤ -18% + 当日大阳 ≥7%
 *    + 趋势仍空头（收盘 < MA20）
 *    验证「只做一天不隔夜」：r1 应为正、r3/r5 显著衰减或转负。
 *
 * H2 低位新钱（科技筑底式首板）：
 *    涨停日按 250 日分位分桶（<0.3 / 0.3~0.6 / >0.6）对比次日与 3 日溢价，
 *    用数据定「低位」的分界（现有信号用 0.6）。
 *
 * 数据：data/relay-data/klines-ths.json（112 只 × ~490 根，不复权，噪声 <0.5%）
 * 口径：walk-forward，同型信号 5 根去重，收盘价前瞻收益。
 * 用法：node tools/validate-directions.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const KL = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/relay-data', 'klines-ths.json'), 'utf8'));

function stats(arr) {
  const a = arr.filter((x) => x != null);
  if (!a.length) return { n: 0, mean: 0, win: 0, med: 0, p10: 0, p90: 0 };
  const s = a.slice().sort((x, y) => x - y);
  return {
    n: a.length,
    mean: a.reduce((t, x) => t + x, 0) / a.length,
    win: a.filter((x) => x > 0).length / a.length,
    med: s[Math.floor(s.length / 2)],
    p10: s[Math.floor(s.length * 0.1)],
    p90: s[Math.floor(s.length * 0.9)]
  };
}
const f2 = (x) => (x == null ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%');
const fmtRow = (label, ev) => {
  const s = stats(ev.map((e) => e.r1));
  const s3 = stats(ev.map((e) => e.r3));
  const s5 = stats(ev.map((e) => e.r5));
  return '  ' + label.padEnd(12, '　') + 'n=' + String(s.n).padEnd(4, ' ') +
    ' r1 ' + f2(s.mean) + ' (' + (s.win * 100).toFixed(1) + '%, 中位 ' + f2(s.med) + ')' +
    '   r3 ' + f2(s3.mean) + ' (' + (s3.win * 100).toFixed(1) + '%)' +
    '   r5 ' + f2(s5.mean) + ' (' + (s5.win * 100).toFixed(1) + '%)';
};

const limitTh = (code) => /^(30|68)/.test(code) ? 0.195 : 0.095;

(async function main() {
  /* ---- H1 老龙反抽 ---- */
  const h1 = [];
  /* ---- H2 涨停分位分桶 ---- */
  const buckets = { low: [], mid: [], high: [] };
  let stockN = 0;

  Object.keys(KL).forEach((code) => {
    const bars = KL[code];
    if (!bars || bars.length < 120) return;
    stockN++;
    const th = limitTh(code);
    let lastSig = -99;

    for (let i = 60; i < bars.length - 1; i++) {
      const chg = bars[i].close / bars[i - 1].close - 1;
      const lim = chg >= th - 0.004;

      /* ---- H2：涨停日的 250 日分位 ---- */
      if (lim && i - lastSig >= 5) {
        lastSig = i;
        const win = bars.slice(Math.max(0, i - 249), i + 1);
        const lo = Math.min.apply(null, win.map((b) => b.low));
        const hi = Math.max.apply(null, win.map((b) => b.high));
        const pos = hi > lo ? (bars[i].close - lo) / (hi - lo) : 0.5;
        const fwd = (k) => (i + k < bars.length ? bars[i + k].close / bars[i].close - 1 : null);
        const ev = { code, date: bars[i].date, r1: fwd(1), r3: fwd(3), r5: fwd(5) };
        if (pos < 0.3) buckets.low.push(ev);
        else if (pos < 0.6) buckets.mid.push(ev);
        else buckets.high.push(ev);
      }
    }
  });

  /* H1 独立遍历（避免与 H2 的去重互相干扰） */
  const h1Last = new Map();
  Object.keys(KL).forEach((code) => {
    const bars = KL[code];
    if (!bars || bars.length < 120) return;
    const n = bars.length;
    for (let i = 60; i < n - 1; i++) {
      const ls = h1Last.get(code);
      if (ls != null && i - ls < 5) continue;
      const chg = bars[i].close / bars[i - 1].close - 1;
      if (chg < 0.07) continue;                       // 当日大阳 ≥7%
      /* 老龙基因：近 120 日内出现过连续 2 板段 */
      let wasDragon = false;
      for (let j = Math.max(2, i - 119); j <= i; j++) {
        const t2 = limitTh(code);
        if (bars[j].close / bars[j - 1].close - 1 >= t2 &&
            bars[j - 1].close / bars[j - 2].close - 1 >= t2) { wasDragon = true; break; }
      }
      if (!wasDragon) continue;
      /* 超跌：20 日跌幅 ≤ -18% */
      if (i < 20) continue;
      const d20 = bars[i].close / bars[i - 20].close - 1;
      if (d20 > -0.18) continue;
      /* 趋势仍空头：收盘在 MA20 下方 */
      const m20 = bars.slice(i - 19, i + 1).reduce((s, b) => s + b.close, 0) / 20;
      if (bars[i].close >= m20) continue;

      h1Last.set(code, i);
      const fwd = (k) => (i + k < n ? bars[i + k].close / bars[i].close - 1 : null);
      h1.push({ code, date: bars[i].date, chg: chg, d20: d20,
        r1: fwd(1), r3: fwd(3), r5: fwd(5) });
    }
  });

  console.log('== 四方向复盘假设回测 ==（股票池 ' + stockN + ' 只 × 全历史）');
  console.log('');
  console.log('【H1 老龙超跌反抽（遣散费）】信号 = 老龙基因 + 20日跌≥18% + 当日大阳≥7% + 收盘<MA20');
  console.log(fmtRow('全部', h1, 'r1'));
  const big = h1.filter((e) => e.chg >= 0.095 - 0.004);
  console.log('  其中涨停日：');
  console.log(fmtRow('涨停反抽', big, 'r1'));
  console.log('  按跌幅分桶：');
  [[-1, -0.3], [-0.3, -0.22], [-0.22, -0.18]].forEach(([a, b]) => {
    const ev = h1.filter((e) => e.d20 > a && e.d20 <= b);
    if (ev.length) console.log(fmtRow('跌 ' + Math.round(a * -100) + '~' + Math.round(b * -100) + '%', ev, 'r1'));
  });
  console.log('  → 「只做一天不隔夜」是否成立：看 r1 与 r3 的差。');

  console.log('');
  console.log('【H2 涨停日按 250 日分位分桶】（低位=新钱试探，高位=存量接力）');
  ['low', 'mid', 'high'].forEach((k) => {
    const label = k === 'low' ? '分位<30%' : k === 'mid' ? '30%~60%' : '>60%';
    console.log(fmtRow(label, buckets[k], 'r1'));
  });
})().catch((e) => { console.error('失败：', e && e.stack); process.exit(1); });
