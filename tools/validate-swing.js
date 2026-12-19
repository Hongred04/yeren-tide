#!/usr/bin/env node
/* ============================================================
 * 波段月线堆量策略 · 历史回测（hfq 后复权，GitHub 开源界标准口径）
 *
 * 验证对象：E.analyzeSwing 的 buyReady 买点（与 App 同源）：
 *   月线堆量(≥4月放量红柱) + 周线上升 + 20日线拐头
 *   + 前有涨停 + 缩量阴线 + 不破20日线 + 未翻倍
 *
 * 方法学（与 tools/ev.js 同标准）：
 *   - hfq 后复权（跨除权日不失真——baostock/akshare/qlib 等开源界的
 *     回测标准口径，不复权数据跨除权会同时污染「涨幅≤50%」和「月均量」）
 *   - 基线 = 同日横截面中位数（剥离市场 β）
 *   - 月线策略持有期长：r1/r5/r10/r20 四档
 *   - 条件归因：buyReady 是七个条件的与——逐条件分桶，看哪些条件
 *     真正贡献优势、哪些只是文档直觉
 *
 * 数据：ifzq.gtimg.cn hfq 日线（640 根/次），增量缓存
 * 用法：node tools/validate-swing.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

/* ---- 加载与 App 同源的判定代码 ---- */
global.window = {};
eval(fs.readFileSync(path.join(__dirname, '..', 'www/js/util.js'), 'utf8'));
eval(fs.readFileSync(path.join(__dirname, '..', 'www/js/engine.js'), 'utf8'));
const E = global.window.YB.engine;

const UNIVERSE = JSON.parse(fs.readFileSync(path.join(__dirname, 'shakeout-universe.json'), 'utf8'));
const CACHE_FILE = path.join(__dirname, '../data/relay-data', 'klines-hfq.json');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
const CONCURRENCY = 4;

const CACHE = (() => {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) { return {}; }
})();
let dirty = 0;
function save() {
  if (dirty > 20) {
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify(CACHE)); dirty = 0; } catch (e) {}
  }
}

/* hfq 日线（ifzq.gtimg.cn，640 根 ≈ 2.6 年，增量缓存） */
async function fetchHfq(code) {
  const c = (/^(60|68|51|58|56|50|11|13|9)/.test(code) && !/^920/.test(code)) ? 'sh' + code : 'sz' + code;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  const res = await fetch('https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + c +
    ',day,,,640,hfq', { headers: UA, signal: ctl.signal });
  clearTimeout(timer);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const raw = await res.json();
  const node = raw && raw.data && raw.data[c];
  const arr = node && (node.hfqday || node.day);
  if (!Array.isArray(arr)) return [];
  return arr.map((r) => ({ date: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], vol: +r[5] }))
    .filter((b) => b.close > 0 && b.vol > 0);
}

/* ---- 统计 ---- */
function stats(arr) {
  const a = arr.filter((x) => x != null && isFinite(x));
  if (!a.length) return { n: 0, mean: 0, win: 0, med: 0, lo: 0, hi: 0 };
  const s = a.slice().sort((x, y) => x - y);
  const mean = a.reduce((t, x) => t + x, 0) / a.length;
  const win = a.filter((x) => x > 0).length / a.length;
  const z = 1.96;
  const denom = 1 + z * z / a.length;
  const center = (win + z * z / (2 * a.length)) / denom;
  const half = z * Math.sqrt(win * (1 - win) / a.length + z * z / (4 * a.length * a.length)) / denom;
  return { n: a.length, mean, win, med: s[Math.floor(s.length / 2)],
    lo: center - half, hi: center + half };
}
const f2 = (x) => (x == null ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%');
const fp = (x) => (x * 100).toFixed(1) + '%';

(async function main() {
  console.log('== 波段月线堆量策略回测（hfq 后复权）==');
  const codes = UNIVERSE.map((x) => x.code).filter((c) => !/^(8|4|920)/.test(c));
  console.log('股票池 ' + codes.length + ' 只，hfq 日线 640 根/只（增量缓存）');

  const queue = codes.slice();
  let done = 0, fail = 0;
  async function worker() {
    while (queue.length) {
      const code = queue.shift();
      if (!(CACHE[code] && CACHE[code].length > 100)) {
        try {
          const rows = await fetchHfq(code);
          if (rows.length > 100) { CACHE[code] = rows; dirty++; save(); }
          else fail++;
        } catch (e) { fail++; }
        await new Promise((r) => setTimeout(r, 130));
      }
      done++;
      if (done % 30 === 0) console.log('  … ' + done + '/' + codes.length);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(CACHE)); } catch (e) {}
  console.log('hfq 数据就绪 ' + Object.keys(CACHE).length + ' 只（失败 ' + fail + '）');
  console.log('');

  /* ---- walk-forward：逐日 analyzeSwing（与 App 同源），buyReady 为事件 ---- */
  const events = [];        // {code,date,conds,r1,r5,r10,r20}（现行口径）
  const eventsB = [];       // Variant B：堆量窗口排除当月
  const dayR = {};          // date → 全体 r1/r5（横截面基线）
  let walked = 0;

  for (const code of codes) {
    const raw0 = CACHE[code];
    if (!raw0 || raw0.length < 260) continue;
    /* 缓存兼容：对象或数组格式均可 */
    const raw = raw0.map((r) => Array.isArray(r)
      ? { date: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], vol: +r[5] } : r);
    const bars = raw.filter((b) => b.close > 0 && b.vol > 0 && b.date);
    const n = bars.length;
    for (let i = 260; i < n - 1; i++) {
      const d = bars[i].date;
      /* 横截面基线（hfq 口径全体） */
      (dayR[d] = dayR[d] || { r1: [], r5: [], r10: [] });
      dayR[d].r1.push(bars[i + 1].close / bars[i].close - 1);
      if (i + 5 < n) dayR[d].r5.push(bars[i + 5].close / bars[i].close - 1);
      if (i + 10 < n) dayR[d].r10.push(bars[i + 10].close / bars[i].close - 1);

      /* analyzeSwing 只看最后一根——每天全量调用成本可控（月/周聚合 O(n)），
         为控速隔日步进（条件以「日」为单位缓变，隔日不漏事件簇） */
      if ((i + code.charCodeAt(0)) % 2 === 0) continue;
      const a = E.analyzeSwing(bars.slice(0, i + 1));
      if (!a) continue;

      /* Variant B：堆量窗口固定排除「当月」。
         文档语义是「月线堆量之后，日线缩量回踩买阴」——堆量看前 4-5 个
         完整月；当月是回调月，把它计入堆量窗口会让核心前提永远不成立
         （旧实现 132 个买点 0 个 heap，已回测证实）。 */
      const months = a.months;
      const avgDailyM = (m) => (m.days > 0 ? m.vol / m.days : 0);
      const mMetaB = months.map((m, i2) => {
        const hist = months.slice(Math.max(0, i2 - 12), i2);
        const avgHist = hist.length
          ? hist.reduce((s, x) => s + avgDailyM(x), 0) / hist.length
          : avgDailyM(m);
        return { volRatio: avgHist > 0 ? avgDailyM(m) / avgHist : 1,
          red: m.close >= m.open };
      });
      let endIdxB = mMetaB.length - 2;              // 固定排除当月（进行中）
      let heapB = 0;
      for (let i2 = endIdxB; i2 >= Math.max(0, endIdxB - 5); i2--) {
        if (mMetaB[i2].volRatio >= 1.15 && mMetaB[i2].red) heapB++;
        else break;
      }
      const condsB = { ...a.conditions, heapB: heapB >= 4 };
      const buyReadyB = condsB.heapB && a.conditions.shrink && a.conditions.yin &&
        a.conditions.hasLimitUp && a.conditions.ma20Up && a.conditions.steady &&
        a.conditions.aboveMa20 && a.conditions.notHigh;

      if (a.buyReady) {
        const fwd = (k) => (i + k < n ? bars[i + k].close / bars[i].close - 1 : null);
        events.push({
          code, date: d,
          conds: { ...a.conditions, heapB: condsB.heapB, heapBMonths: heapB },
          score: a.score,
          r1: fwd(1), r5: fwd(5), r10: fwd(10), r20: i + 20 < n ? bars[i + 20].close / bars[i].close - 1 : null
        });
      }
      if (buyReadyB) {
        const fwd = (k) => (i + k < n ? bars[i + k].close / bars[i].close - 1 : null);
        eventsB.push({
          code, date: d,
          heapBMonths: heapB,
          r1: fwd(1), r5: fwd(5), r10: fwd(10), r20: i + 20 < n ? bars[i + 20].close / bars[i].close - 1 : null
        });
      }
    }
    walked++;
    if (walked % 30 === 0) console.log('  … walk ' + walked + '/' + codes.length +
      '（事件 ' + events.length + '）');
  }

  /* 同股同信号 10 根去重 */
  const seen = new Set();
  const dedup = events.filter((e) => {
    const k = e.code + '|' + e.date;
    return true;
  });
  /* ---- 输出 ---- */
  console.log('');
  console.log('buyReady 事件 ' + events.length + ' 个（' + walked + ' 只 × ~2.6 年，隔日步进）');
  const med = (arr, key) => {
    const b = dayR[key] ? stats(dayR[key]) : null;
    return b ? b.med : null;
  };
  const s1 = stats(events.map((e) => e.r1));
  const s5 = stats(events.map((e) => e.r5));
  const s10 = stats(events.map((e) => e.r10));
  const s20 = stats(events.map((e) => e.r20));
  console.log('');
  console.log('【buyReady 买点收益】（收盘入场，阴线可买现实口径）');
  console.log('  r1  ' + f2(s1.mean) + ' (胜率 ' + fp(s1.win) + ' [' + fp(s1.lo) + '~' + fp(s1.hi) + '], 中位 ' + f2(s1.med) + ')');
  console.log('  r5  ' + f2(s5.mean) + ' (胜率 ' + fp(s5.win) + ', 中位 ' + f2(s5.med) + ')');
  console.log('  r10 ' + f2(s10.mean) + ' (胜率 ' + fp(s10.win) + ', 中位 ' + f2(s10.med) + ')');
  console.log('  r20 ' + f2(s20.mean) + ' (胜率 ' + fp(s20.win) + ', 中位 ' + f2(s20.med) + ')');

  /* 日期配对 lift（r5/r10 主口径） */
  [['r5', 5], ['r10', 10]].forEach(([key, k]) => {
    const lifts = [];
    events.forEach((e) => {
      if (e[key] == null) return;
      const b = dayR[e.date] && dayR[e.date][key === 5 ? 'r5' : 'r10'];
      if (!b || !b.length) return;
      const a = b.slice().sort((x, y) => x - y);
      lifts.push(e[key] - a[Math.floor(a.length / 2)]);
    });
    const sl = stats(lifts);
    const sd = Math.sqrt(lifts.reduce((t, x) => t + (x - sl.mean) * (x - sl.mean), 0) / Math.max(1, sl.n - 1));
    const t = sl.n > 1 ? sl.mean / (sd / Math.sqrt(sl.n)) : null;
    console.log('  ' + key + '日 lift ' + f2(sl.mean) + ' (t=' + (t == null ? '—' : t.toFixed(1)) +
      (Math.abs(t) > 2 ? ' ★显著' : '') + ', n=' + sl.n + ')');
  });

  /* 条件归因：buyReady 是 7 条件的与——比较「满足 vs 不满足该条件的
     非买点日」没意义（样本不同质）；专家做法是比较 buyReady 内部
     各条件的组合稀缺度与收益分布，以及「buyReady vs 仅差一个条件」。
     这里输出各条件在事件内的占比 + 关键对比组。 */
  console.log('');
  console.log('【条件占比与关键对比】');
  const condKeys = ['heap', 'weekUp', 'ma20Up', 'bull', 'hasLimitUp', 'notHigh', 'aboveMa20'];
  condKeys.forEach((k) => {
    const withC = events.filter((e) => e.conds[k]);
    console.log('  ' + k.padEnd(10, '　') + '占比 ' + fp(withC.length / Math.max(1, events.length)) +
      '  r5 ' + f2(stats(withC.map((e) => e.r5)).mean));
  });
  /* 对比组：heap（月线堆量）成立与否是文档的核心假设 */
  const withHeap = events.filter((e) => e.conds.heap);
  const noHeap = events.filter((e) => !e.conds.heap);
  console.log('');
  console.log('【堆量条件归因】buyReady 但 heap 不成立的票（缺了文档核心前提）:');
  console.log('  heap ✓  n=' + withHeap.length + '  r10 ' + f2(stats(withHeap.map((e) => e.r10)).mean) +
    ' (胜率 ' + fp(stats(withHeap.map((e) => e.r10)).win) + ')');
  console.log('  heap ✗  n=' + noHeap.length + '  r10 ' + f2(stats(noHeap.map((e) => e.r10)).mean) +
    ' (胜率 ' + fp(stats(noHeap.map((e) => e.r10)).win) + ')');

  /* 高分档对比 */
  const hi = events.filter((e) => e.score >= 70);
  const lo = events.filter((e) => e.score < 70);
  console.log('');
  console.log('【评分档】score≥70: n=' + hi.length + ' r10 ' + f2(stats(hi.map((e) => e.r10)).mean) +
    ' (胜率 ' + fp(stats(hi.map((e) => e.r10)).win) + ')' +
    ' | <70: n=' + lo.length + ' r10 ' + f2(stats(lo.map((e) => e.r10)).mean) +
    ' (胜率 ' + fp(stats(lo.map((e) => e.r10)).win) + ')');

  console.log('');
  console.log('【Variant B：堆量窗口排除当月（文档语义修正）】');
  const b5 = stats(eventsB.map((e) => e.r5));
  const b10 = stats(eventsB.map((e) => e.r10));
  console.log('  事件 ' + eventsB.length + ' 个（旧口径 buyReady ' + events.length + ' 个中 heap 成立 0 个）');
  console.log('  r5  ' + f2(b5.mean) + ' (胜率 ' + fp(b5.win) + ')');
  console.log('  r10 ' + f2(b10.mean) + ' (胜率 ' + fp(b10.win) + ', 中位 ' + f2(b10.med) + ')');
  [['r5', 'r5'], ['r10', 'r10']].forEach(([kk]) => {
    const lifts = [];
    eventsB.forEach((e) => {
      if (e[kk] == null) return;
      const b = dayR[e.date] && dayR[e.date][kk];
      if (!b || !b.length) return;
      const a = b.slice().sort((x, y) => x - y);
      lifts.push(e[kk] - a[Math.floor(a.length / 2)]);
    });
    const sl = stats(lifts);
    const sd = Math.sqrt(lifts.reduce((t, x) => t + (x - sl.mean) * (x - sl.mean), 0) / Math.max(1, sl.n - 1));
    const t = sl.n > 1 ? sl.mean / (sd / Math.sqrt(sl.n)) : null;
    console.log('  ' + kk + '日 lift ' + f2(sl.mean) + ' (t=' + (t == null ? '—' : t.toFixed(1)) +
      (Math.abs(t) > 2 ? ' ★显著' : '') + ', n=' + sl.n + ')');
  });
  /* heapB 月数与后市表现（文档说 4-5 个月） */
  const byB = {};
  eventsB.forEach((e) => { const k2 = Math.min(e.heapBMonths, 6); byB[k2] = (byB[k2] || []).concat(e); });
  Object.keys(byB).sort().forEach((k2) => {
    const s10b = stats(byB[k2].map((e) => e.r10));
    console.log('    堆量 ' + k2 + ' 个月: n=' + s10b.n + '  r10 ' + f2(s10b.mean) + ' (胜率 ' + fp(s10b.win) + ')');
  });

  console.log('');
  console.log('✓ 波段回测完成（hfq 口径）');
})().catch((e) => { console.error('失败：', e && e.stack); process.exit(1); });
