#!/usr/bin/env node
/* ============================================================
 * 波段选股 · 因子横截面研究
 *
 * 背景：v1.2.2 用 tools/validate-swing.js 证伪了「月线堆量」——
 * 堆量要求连续放量红柱，买点却在堆量结束后的缩量回调日，二者时序互斥；
 * 买点横截面 r10 lift -0.42%。页面因此降级成「观察清单」。
 * 但「波段该选什么」这个问题并没有答案。这个脚本就是来补答案的。
 *
 * 方法学（与 ev.js / validate-swing.js 对齐）：
 *   - 基线 = 同日横截面中位数（剥离市场 β，只看相对同行的超额）
 *   - 收益口径 r5 / r10 / r20（波段持有期）
 *   - 因子按当日横截面排序分 5 组，比较各组平均超额
 *   - 显著性用「每日多空价差」序列的 t 值（不是把每只票当独立样本）
 *
 * 数据：data/relay-data/klines-all.json（1533 只 × 456 根，2025-01 → 2026-11）
 * 局限：该文件是未复权口径，10 日级别的排序研究受影响有限，但跨除权日的
 *       绝对收益会失真；结论只用于「排序」，不用来估算收益率绝对值。
 *
 * 用法：node tools/factor-swing.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '../data/relay-data', 'klines-all.json');
const FWD_H = 10;          // 主口径：持有 10 个交易日
const START = 130;         // 预热（要 250 日位置，但样本 456 根，130 起保样本量）
const NB = 5;              // 分 5 组

const raw = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const codes = Object.keys(raw);

/* 统一日期轴 */
const dateSet = new Set();
codes.forEach((c) => raw[c].forEach((b) => dateSet.add(b[0])));
const dates = Array.from(dateSet).sort();
const T = dates.length, N = codes.length;
const didx = {};
dates.forEach((d, i) => { didx[d] = i; });

console.log('数据：' + T + ' 天（' + dates[0] + ' → ' + dates[T - 1] + '）· ' + N + ' 只');

/* 每只票自己的序列（跳过停牌缺口），算好再写回矩阵 */
const factorDefs = [
  { key: 'mom20', name: '中期动量20' }, { key: 'mom60', name: '中期动量60' },
  { key: 'mom120', name: '中期动量120' }, { key: 'rev5', name: '短期反转5' },
  { key: 'dist20', name: '离20日线' }, { key: 'dist60', name: '离60日线' },
  { key: 'distHigh60', name: '距60日高点' }, { key: 'vol20', name: '20日波动率' },
  { key: 'vr5_20', name: '5日量比' }, { key: 'vr20_60', name: '20日量比' },
  { key: 'pos250', name: '250日位置' }
];
const boolDefs = [
  { key: 'bull', name: '多头排列(收>MA20>MA60)' },
  { key: 'newHigh60', name: '创60日新高' },
  { key: 'aboveMa20', name: '站上20日线' }
];

const M = {};                         // factor → Float64Array(T*N)，NaN 表示无效
factorDefs.forEach((f) => { M[f.key] = new Float64Array(T * N).fill(NaN); });
['volShrink', 'yin', 'nearMa20', 'notHigh', 'ma20m', 'ma60m', 'amt', 'pctToday'].forEach((k) => {
  M[k] = new Float64Array(T * N).fill(NaN);
});
boolDefs.forEach((f) => { M[f.key] = new Float64Array(T * N).fill(NaN); });
const FWD = {};                       // h → 矩阵
[5, 10, 20].forEach((h) => { FWD[h] = new Float64Array(T * N).fill(NaN); });

function mean(a, s, e) { let t = 0, n = 0; for (let i = s; i < e; i++) { if (isFinite(a[i])) { t += a[i]; n++; } } return n ? t / n : NaN; }
function std(a, s, e) {
  const m = mean(a, s, e); if (!isFinite(m)) return NaN;
  let t = 0, n = 0;
  for (let i = s; i < e; i++) { if (isFinite(a[i])) { const d = a[i] - m; t += d * d; n++; } }
  return n > 1 ? Math.sqrt(t / (n - 1)) : NaN;
}

codes.forEach((code, j) => {
  const bars = raw[code];
  const n = bars.length;
  const C = bars.map((b) => b[4]), H = bars.map((b) => b[2]), L = bars.map((b) => b[3]), V = bars.map((b) => b[5]);
  const R = new Array(n).fill(NaN);
  for (let i = 1; i < n; i++) if (C[i - 1] > 0) R[i] = C[i] / C[i - 1] - 1;

  for (let k = 0; k < n; k++) {
    const t = didx[bars[k][0]];
    const put = (key, v) => { if (isFinite(v)) M[key][t * N + j] = v; };

    if (k >= 20 && C[k - 20] > 0) put('mom20', C[k] / C[k - 20] - 1);
    if (k >= 60 && C[k - 60] > 0) put('mom60', C[k] / C[k - 60] - 1);
    if (k >= 120 && C[k - 120] > 0) put('mom120', C[k] / C[k - 120] - 1);
    if (k >= 5 && C[k - 5] > 0) put('rev5', C[k] / C[k - 5] - 1);

    if (k >= 19) {
      const m20 = mean(C, k - 19, k + 1);
      if (m20 > 0) { put('dist20', C[k] / m20 - 1); M.aboveMa20[t * N + j] = C[k] > m20 ? 1 : 0; }
      if (k >= 59) {
        const m60 = mean(C, k - 59, k + 1);
        if (m60 > 0) put('dist60', C[k] / m60 - 1);
        if (k >= 19 && isFinite(m20) && isFinite(m60)) M.bull[t * N + j] = (C[k] > m20 && m20 > m60) ? 1 : 0;
      }
      put('vol20', std(R, k - 19, k + 1));
      const v5 = mean(V, k - 4, k + 1), v20 = mean(V, k - 19, k + 1);
      if (v20 > 0) put('vr5_20', v5 / v20);
    }
    if (k >= 59) {
      let hi = -Infinity;
      for (let i = k - 59; i <= k; i++) if (H[i] > hi) hi = H[i];
      let hiPrev = -Infinity;
      for (let i = k - 60; i < k; i++) if (H[i] > hiPrev) hiPrev = H[i];
      if (hi > 0) put('distHigh60', C[k] / hi - 1);
      if (k >= 60) M.newHigh60[t * N + j] = C[k] >= hiPrev ? 1 : 0;
      const v20 = mean(V, k - 19, k + 1), v60 = mean(V, k - 59, k + 1);
      if (v60 > 0) put('vr20_60', v20 / v60);
    }
    if (k >= 249) {
      let lo = Infinity, hi = -Infinity;
      for (let i = k - 249; i <= k; i++) { if (L[i] < lo) lo = L[i]; if (H[i] > hi) hi = H[i]; }
      if (hi > lo) put('pos250', (C[k] - lo) / (hi - lo));
    }
    if (k >= 1 && C[k - 1] > 0) M.pctToday[t * N + j] = C[k] / C[k - 1] - 1;
    M.amt[t * N + j] = C[k] * V[k];
    /* 现有 App 口径要用的几个量（buyReady 的近似实现） */
    if (k >= 19) {
      const v5 = mean(V, k - 4, k + 1);
      if (v5 > 0) M.volShrink[t * N + j] = V[k] / v5;
      M.yin[t * N + j] = C[k] < bars[k][1] ? 1 : 0;      // 收 < 开
      const m20 = mean(C, k - 19, k + 1);
      if (m20 > 0) M.nearMa20[t * N + j] = C[k] > m20 * 0.985 ? 1 : 0;
      M.ma20m[t * N + j] = m20;
      if (k >= 59) {
        const m60 = mean(C, k - 59, k + 1);
        M.ma60m[t * N + j] = m60;
        /* 6 个月涨幅 ≤50% 且离 60 日线不超过 35%（notHigh） */
        const c120 = k >= 120 ? C[k - 120] : C[0];
        const g = c120 > 0 ? C[k] / c120 - 1 : 1;
        M.notHigh[t * N + j] = (g <= 0.5 && m60 > 0 && C[k] / m60 - 1 < 0.35) ? 1 : 0;
      }
    }
    [5, 10, 20].forEach((h) => {
      if (k + h < n && C[k] > 0) FWD[h][t * N + j] = C[k + h] / C[k] - 1;
    });
  }
});

/* ---------- 横截面统计 ---------- */
function dayMedian(mat, t, valid) {
  const v = [];
  for (let j = 0; j < N; j++) {
    const x = mat[t * N + j];
    if (valid && isFinite(valid[t * N + j]) && !valid[t * N + j]) continue;
    if (isFinite(x)) v.push(x);
  }
  if (v.length < 30) return NaN;
  v.sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function stats(arr) {
  const v = arr.filter(isFinite);
  if (v.length < 20) return { mean: NaN, t: NaN, n: v.length };
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const s = Math.sqrt(v.reduce((a, b) => a + (b - m) * (b - m), 0) / (v.length - 1));
  return { mean: m, t: s > 0 ? m / s * Math.sqrt(v.length) : NaN, n: v.length };
}

const base = new Float64Array(T).fill(NaN);
for (let t = START; t < T; t++) base[t] = dayMedian(FWD[FWD_H], t);

function quintileSpread(factorMat, h) {
  const y = FWD[h];
  const qSum = Array.from({ length: NB }, () => []);
  const qCnt = Array.from({ length: NB }, () => 0);
  const daily = [];                       // 每日 Q5-Q1
  for (let t = START; t < T; t++) {
    const b = base[t];
    if (!isFinite(b)) continue;
    const idx = [];
    for (let j = 0; j < N; j++) {
      const f = factorMat[t * N + j], r = y[t * N + j];
      if (isFinite(f) && isFinite(r)) idx.push(j);
    }
    if (idx.length < 50) continue;
    const order = idx.slice().sort((a, c) => factorMat[t * N + a] - factorMat[t * N + c]);
    const g = [];
    for (let k = 0; k < NB; k++) {
      const s = Math.floor(k * order.length / NB), e = Math.floor((k + 1) * order.length / NB);
      let sum = 0, cnt = 0;
      for (let p = s; p < e; p++) { const j = order[p]; sum += y[t * N + j] - b; cnt++; }
      if (cnt) { qSum[k].push(sum / cnt); qCnt[k] += cnt; }
      g.push(cnt ? sum / cnt : NaN);
    }
    daily.push(g[4] - g[0]);
  }
  const avg = qSum.map((a) => a.reduce((x, y2) => x + y2, 0) / Math.max(1, a.length) * 100);
  const sp = stats(daily);
  return { avg, t: sp.t, n: Math.round(qCnt[0] / Math.max(1, qSum[0].length)) };
}

function boolSpread(cond, h) {
  const y = FWD[h];
  const hit = [], all = [], diff = [];
  let win = 0, winN = 0;
  for (let t = START; t < T; t++) {
    const b = base[t];
    if (!isFinite(b)) continue;
    let s1 = 0, n1 = 0, s0 = 0, n0 = 0, w = 0;
    for (let j = 0; j < N; j++) {
      const r = y[t * N + j], c = cond[t * N + j];
      if (!isFinite(r) || !isFinite(c)) continue;
      if (c > 0) { s1 += r - b; n1++; if (r > b) w++; } else { s0 += r - b; n0++; }
    }
    if (n1 >= 10 && n0 >= 10) {
      hit.push(s1 / n1); all.push(s0 / n0); diff.push(s1 / n1 - s0 / n0);
      win += w; winN += n1;
    }
  }
  const a = stats(hit), b2 = stats(all), d = stats(diff);
  return { hit: a.mean * 100, rest: b2.mean * 100, t: d.t, days: a.n,
    win: winN ? win / winN : NaN };
}

const pad = (s, n) => String(s).padEnd(n);
const num = (v, w) => (isFinite(v) ? v.toFixed(2) : '  — ').padStart(w || 6);

console.log('\n=== 连续因子：当日横截面分 5 组，r' + FWD_H + ' 超额（%） ===');
console.log(pad('因子', 16) + pad('Q1(低)', 8) + pad('Q2', 7) + pad('Q3', 7) + pad('Q4', 7) +
  pad('Q5(高)', 8) + pad('Q5-Q1', 8) + pad('多空t', 7) + '样本');
const rows = [];
factorDefs.forEach((f) => {
  const r = quintileSpread(M[f.key], FWD_H);
  rows.push({ f, r });
});
rows.sort((a, b) => (b.r.avg[4] - b.r.avg[0]) - (a.r.avg[4] - a.r.avg[0]));
rows.forEach(({ f, r }) => {
  const a = r.avg;
  console.log(pad(f.name, 16) + num(a[0], 8) + num(a[1], 7) + num(a[2], 7) + num(a[3], 7) +
    num(a[4], 8) + num(a[4] - a[0], 8) + num(r.t, 7) + r.n);
});

console.log('\n=== 布尔条件：命中 vs 未命中（r' + FWD_H + ' 超额，%） ===');
console.log(pad('条件', 22) + pad('命中', 8) + pad('未命中', 8) + pad('差', 8) +
  pad('差值t', 8) + pad('命中胜率', 10) + '有效日');
boolDefs.forEach((f) => {
  const r = boolSpread(M[f.key], FWD_H);
  console.log(pad(f.name, 22) + num(r.hit, 8) + num(r.rest, 8) + num(r.hit - r.rest, 8) +
    num(r.t, 8) + num(r.win * 100, 10) + r.days);
});

console.log('\n=== 持有期敏感性（前 3 个因子） ===');
rows.slice(0, 3).forEach(({ f }) => {
  let line = '%-14s'.replace('%-14s', f.name);
  [5, 10, 20].forEach((h) => {
    const r = quintileSpread(M[f.key], h);
    line += '   r' + h + ': ' + (r.avg[4] - r.avg[0]).toFixed(2) + '%(t=' + r.t.toFixed(1) + ')';
  });
  console.log(line);
});

/* ---------- 组合规则 ---------- */
/* 单因子不足以下结论，这里按「新高 + 安静」的方向拼几条规则，
   同时给「前有涨停」这条老条件做对照（App 的波段池一直要求它）。 */
const med20 = new Float64Array(T).fill(NaN);
for (let t = START; t < T; t++) med20[t] = dayMedian(M.vol20, t);
const medVr = new Float64Array(T).fill(NaN);
for (let t = START; t < T; t++) medVr[t] = dayMedian(M.vr5_20, t);
const medAmt = new Float64Array(T).fill(NaN);
for (let t = START; t < T; t++) medAmt[t] = dayMedian(M.amt, t);

/* 涨停基因（近似）：近 20 根里出现过涨幅 ≥9.8% 的日线 */
const hadZT = new Float64Array(T * N).fill(0);
codes.forEach((code, j) => {
  const bars = raw[code];
  const C = bars.map((b) => b[4]);
  const flags = [];
  for (let k = 0; k < bars.length; k++) {
    let hit = 0;
    for (let q = Math.max(1, k - 19); q <= k; q++) {
      if (C[q - 1] > 0 && C[q] / C[q - 1] - 1 >= 0.098) { hit = 1; break; }
    }
    flags.push(hit);
  }
  bars.forEach((b, k) => { hadZT[didx[b[0]] * N + j] = flags[k]; });
});

const rules = [
  { name: '创60日新高', cond: (t, j) => M.newHigh60[t * N + j] > 0 },
  { name: '新高 + 缩量(5日量比<1)', cond: (t, j) => M.newHigh60[t * N + j] > 0 && M.vr5_20[t * N + j] < 1 },
  { name: '新高 + 低波动(低于中位)', cond: (t, j) => M.newHigh60[t * N + j] > 0 && M.vol20[t * N + j] < med20[t] },
  { name: '新高 + 缩量 + 低波动', cond: (t, j) => M.newHigh60[t * N + j] > 0 && M.vr5_20[t * N + j] < 1 && M.vol20[t * N + j] < med20[t] && isFinite(med20[t]) },
  { name: '贴近新高(-2%内) + 缩量', cond: (t, j) => M.distHigh60[t * N + j] > -0.02 && M.vr5_20[t * N + j] < 1 },
  { name: '前有涨停(近20日) + 新高', cond: (t, j) => hadZT[t * N + j] > 0 && M.newHigh60[t * N + j] > 0 },
  { name: '前有涨停(近20日) 单独', cond: (t, j) => hadZT[t * N + j] > 0 },
  { name: '多头排列', cond: (t, j) => M.bull[t * N + j] > 0 },
  /* ↓ App 现有 buyReady 的近似：缩量阴线 + 前有涨停 + 20日线不破 + 未高位 */
  { name: '现有买点(缩量阴线+涨停+贴20线)', cond: (t, j) =>
      M.volShrink[t * N + j] <= 0.75 && M.yin[t * N + j] > 0 && hadZT[t * N + j] > 0 &&
      M.nearMa20[t * N + j] > 0 && M.notHigh[t * N + j] > 0 },
  { name: '缩量阴线(去掉涨停与高位)', cond: (t, j) =>
      M.volShrink[t * N + j] <= 0.75 && M.yin[t * N + j] > 0 },
  { name: '缩量阴线 + 贴近新高', cond: (t, j) =>
      M.volShrink[t * N + j] <= 0.75 && M.yin[t * N + j] > 0 && M.distHigh60[t * N + j] > -0.02 },
  /* 可执行性检验：剔除当日涨停（买不到）与流动性后 1/2（成交额过小） */
  { name: '贴近新高+缩量（剔当日涨停）', cond: (t, j) =>
      M.distHigh60[t * N + j] > -0.02 && M.vr5_20[t * N + j] < 1 && M.pctToday[t * N + j] < 0.095 },
  { name: '贴近新高+缩量（成交额>中位）', cond: (t, j) =>
      M.distHigh60[t * N + j] > -0.02 && M.vr5_20[t * N + j] < 1 && M.amt[t * N + j] > medAmt[t] },
  { name: '贴近新高+缩量（两条都加）', cond: (t, j) =>
      M.distHigh60[t * N + j] > -0.02 && M.vr5_20[t * N + j] < 1 &&
      M.pctToday[t * N + j] < 0.095 && M.amt[t * N + j] > medAmt[t] }
];

function ruleStats(rule, h, from, to) {
  const y = FWD[h];
  const hit = [], rest = [], diff = [];
  let win = 0, winN = 0, perDay = 0, days = 0;
  for (let t = (from == null ? START : from); t < (to == null ? T : to); t++) {
    const b = base[t];
    if (!isFinite(b)) continue;
    let s1 = 0, n1 = 0, s0 = 0, n0 = 0, w = 0;
    for (let j = 0; j < N; j++) {
      const r = y[t * N + j];
      if (!isFinite(r)) continue;
      let c = 0;
      try { c = rule.cond(t, j) ? 1 : 0; } catch (e) { c = 0; }
      if (c) { s1 += r - b; n1++; if (r > b) w++; } else { s0 += r - b; n0++; }
    }
    if (n1 >= 5 && n0 >= 20) {
      hit.push(s1 / n1); rest.push(s0 / n0); diff.push(s1 / n1 - s0 / n0);
      win += w; winN += n1; perDay += n1; days++;
    }
  }
  const a = stats(hit), b2 = stats(rest), d = stats(diff);
  return {
    hit: a.mean * 100, rest: b2.mean * 100, t: d.t, days: days,
    perDay: days ? perDay / days : 0, win: winN ? win / winN : NaN
  };
}

console.log('\n=== 组合规则（r' + FWD_H + ' 超额，%） ===');
console.log(pad('规则', 26) + pad('命中超额', 10) + pad('其余', 8) + pad('差', 8) +
  pad('差值t', 8) + pad('胜率', 8) + pad('日均只数', 10) + '有效日');
const ruleRows = [];
rules.forEach((r) => {
  const st = ruleStats(r, FWD_H);
  ruleRows.push({ r, st });
  console.log(pad(r.name, 26) + num(st.hit, 10) + num(st.rest, 8) + num(st.hit - st.rest, 8) +
    num(st.t, 8) + num(st.win * 100, 8) + num(st.perDay, 10) + st.days);
});

console.log('\n=== 持有期与分半（理论最强 / 可执行版本） ===');
const best = ruleRows.slice().sort((a, b) => b.st.hit - a.st.hit)[0];
const exec = ruleRows.filter((x) => x.r.name.indexOf('两条都加') >= 0)[0] || best;
[best, exec].forEach((pick) => {
  const r = pick.r;
  console.log('— ' + r.name);
  [5, 10, 20].forEach((h) => {
    const a = ruleStats(r, h);
    console.log('   r' + h + '  命中 ' + num(a.hit, 6) + '%  差 ' + num(a.hit - a.rest, 6) +
      '%  t=' + num(a.t, 5) + '  胜率 ' + num(a.win * 100, 6) + '%');
  });
  const mid2 = START + Math.floor((T - START) / 2);
  const x1 = ruleStats(r, FWD_H, START, mid2), x2 = ruleStats(r, FWD_H, mid2, T);
  console.log('   前半 ' + num(x1.hit, 6) + '% (t=' + num(x1.t, 4) + ')  后半 ' +
    num(x2.hit, 6) + '% (t=' + num(x2.t, 4) + ')  ' +
    ((x1.hit > x1.rest && x2.hit > x2.rest) ? '两段都跑赢 ✓' : '有一段失效 ✗'));
});
const bestUnused = null;

/* 月度稳定性：最怕「收益全靠某一个月」 */
console.log('\n=== 月度稳定性（最强规则，按 r' + FWD_H + ' 超额） ===');
const byMonth = {};
for (let t = START; t < T; t++) {
  const b = base[t];
  if (!isFinite(b)) continue;
  const ym = dates[t].slice(0, 6);
  let s1 = 0, n1 = 0;
  for (let j = 0; j < N; j++) {
    const r = FWD[FWD_H][t * N + j];
    if (!isFinite(r)) continue;
    if (best.r.cond(t, j)) { s1 += r - b; n1++; }
  }
  if (n1 >= 5) {
    const o = byMonth[ym] || (byMonth[ym] = { sum: 0, n: 0 });
    o.sum += s1 / n1; o.n++;
  }
}
Object.keys(byMonth).sort().forEach((ym) => {
  const o = byMonth[ym];
  console.log('  ' + ym + '  ' + num(o.sum / o.n * 100, 6) + '%   (' + o.n + ' 个交易日)');
});

/* 稳健性：把样本切成两半，看多空价差是否同向 */
console.log('\n=== 分半稳健性（前半段 / 后半段，Q5-Q1%） ===');
const mid = START + Math.floor((T - START) / 2);
function halfSpread(factorMat, from, to) {
  const y = FWD[FWD_H];
  const daily = [];
  for (let t = from; t < to; t++) {
    const b = base[t];
    if (!isFinite(b)) continue;
    const idx = [];
    for (let j = 0; j < N; j++) {
      const fv = factorMat[t * N + j], r = y[t * N + j];
      if (isFinite(fv) && isFinite(r)) idx.push(j);
    }
    if (idx.length < 50) continue;
    const order = idx.slice().sort((a, c) => factorMat[t * N + a] - factorMat[t * N + c]);
    const q = (k) => {
      const s = Math.floor(k * order.length / NB), e = Math.floor((k + 1) * order.length / NB);
      let sum = 0, cnt = 0;
      for (let p = s; p < e; p++) { sum += y[t * N + order[p]] - b; cnt++; }
      return cnt ? sum / cnt : NaN;
    };
    daily.push(q(4) - q(0));
  }
  const st = stats(daily);
  return { v: st.mean * 100, t: st.t };
}
rows.slice(0, 6).forEach(({ f }) => {
  const h1 = halfSpread(M[f.key], START, mid), h2 = halfSpread(M[f.key], mid, T);
  console.log(pad(f.name, 16) + '前半 ' + num(h1.v, 6) + '%(t=' + num(h1.t, 5) + ')   后半 ' +
    num(h2.v, 6) + '%(t=' + num(h2.t, 5) + ')   ' +
    ((h1.v > 0 && h2.v > 0) ? '同向 ✓' : '不稳定'));
});
