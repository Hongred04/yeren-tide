#!/usr/bin/env node
/* ============================================================
 * 低吸五法 · 历史回测（"弱转强"低吸体系的量化验证）
 *
 * 待验证形态（日线可判定的子集）：
 *   P1 黄金坑低吸   大阳群后砸出圆弧底，坑底缩量
 *   P2 突破回踩低吸 涨停突破平台后回踩至突破前平台顶（压力转支撑）
 *   P3 假阴真阳低吸 连板后放量假阴线（收盘高于昨收的阴线形态）
 *   P5 二波低吸     大涨打开空间后回踩 10/20 日线止跌 + 连续 3 阳
 *   （P4 龙头首阴已在 detectSignals 上线，不重复验证）
 *
 * 同时验证方法论前提：「只低吸有辨识度的题材龙头/中军，不低吸杂毛」
 *   → 每个形态按「20 日内有无涨停」分桶对比。
 *
 * 口径与 tools/validate-shakeout.js 相同：
 *   walk-forward 逐日检测（信号日收盘确认，次日可执行），
 *   同形态 5 根内去重，前瞻收益 1/3/5 日 vs 同股全日基线。
 * 用法：node tools/validate-lowbuy.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const UNIVERSE_FILE = path.join(__dirname, 'shakeout-universe.json');
const CACHE_FILE = path.join(__dirname, '../data/relay-data', 'klines-ths.json');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
const BARS_LMT = 600;
const CONCURRENCY = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function txCode(code) {
  const c = String(code).replace(/\D/g, '').slice(-6);
  return (/^(60|68|51|58|56|50|11|13|9)/.test(c) && !/^920/.test(c)) ? c : c;
}
function limitTh(code) {
  return /^(30|68)/.test(code) ? 0.195 : 0.095;
}

/* ---- 同花顺日线（d.10jqka.com.cn 年度文件，不复权；磁盘缓存避免重拉） ----
   腾讯 fqkline 在频繁请求后会触发反爬封禁（501 挑战页），THS 是备用主源。
   除权日会少算涨停（方向保守），噪声占比 <0.5%。 */
const KLINE_CACHE = fs.existsSync(CACHE_FILE)
  ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) : {};

async function fetchBars(code) {
  const key = String(code);
  if (KLINE_CACHE[key] && KLINE_CACHE[key].length) return KLINE_CACHE[key];
  const rows = [];
  for (const y of ['2025', '2026']) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    const res = await fetch('https://d.10jqka.com.cn/v6/line/hs_' + key + '/01/' + y + '.js',
      { headers: UA, signal: ctl.signal });
    clearTimeout(timer);
    if (!res.ok) continue;
    const txt = await res.text();
    const m = txt.match(/\(([\s\S]*)\)\s*$/);
    if (!m) continue;
    let obj;
    try { obj = JSON.parse(m[1]); } catch (e) { continue; }
    String(obj.data || '').split(';').forEach((line) => {
      const p = line.split(',');
      if (p.length >= 6 && +p[4] > 0) {
        rows.push({ date: p[0], open: +p[1], high: +p[2], low: +p[3], close: +p[4], vol: +p[5] });
      }
    });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  if (rows.length) {
    KLINE_CACHE[key] = rows;
    try { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); } catch (e) {}
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify(KLINE_CACHE)); } catch (e) {}
  }
  return rows;
}

/* ---- 形态判定（全部只依赖 bars[0..i]，便于回测与引擎复用） ---- */

const pct = (a, b) => (b > 0 ? (a / b - 1) * 100 : 0);
function avgVolAt(bars, idx, k) {
  let s = 0;
  for (let i = idx - k + 1; i <= idx; i++) s += bars[i].vol;
  return s / k;
}
function maAt(bars, idx, k) {
  let s = 0;
  for (let i = idx - k + 1; i <= idx; i++) s += bars[i].close;
  return s / k;
}

/** P1 黄金坑：大阳群后圆弧底，坑底缩量企稳 */
function p1GoldenPit(bars, i) {
  if (i < 45) return false;
  const n = i + 1, last = bars[i];
  /* 拉升期：近 15 日 ≥2 根 6% 大阳 */
  let legs = 0, legTop = -Infinity, legVol = 0;
  for (let j = n - 15; j < i; j++) {
    if (j < 1) continue;
    if (pct(bars[j].close, bars[j - 1].close) >= 6) { legs++; }
  }
  if (legs < 2) return false;
  for (let j = n - 15; j <= i; j++) legTop = Math.max(legTop, bars[j].close);
  /* 回撤 6%~15% 形成坑 */
  const dd = 1 - last.close / legTop;
  if (dd < 0.06 || dd > 0.15) return false;
  /* 圆弧底：动能递减（近5日跌幅 < 前5日跌幅），无 -7% 大阴 */
  const d5 = bars[i - 4] ? last.close / bars[i - 4].close - 1 : -1;
  const d10 = bars[i - 9] ? bars[i - 4].close / bars[i - 9].close - 1 : -1;
  if (!(d5 > d10)) return false;
  for (let j = n - 5; j <= i; j++) {
    if (pct(bars[j].close, bars[j - 1].close) < -7) return false;
  }
  /* 坑底缩量：近5日均量 < 15日内最大量 × 0.6 */
  let maxVol = 0;
  for (let j = n - 15; j <= i; j++) maxVol = Math.max(maxVol, bars[j].vol);
  if (!(avgVolAt(bars, i, 5) < maxVol * 0.6)) return false;
  /* 位置：贴近 10 日低点（坑底） */
  let lo10 = Infinity;
  for (let j = n - 10; j <= i; j++) lo10 = Math.min(lo10, bars[j].low);
  if (last.close > lo10 * 1.04) return false;
  return true;
}

/** P2 突破回踩：涨停突破 20 日平台后，回踩至平台顶附近且缩量 */
function p2BreakPullback(bars, i) {
  if (i < 40) return false;
  const n = i + 1, last = bars[i];
  const th = limitTh('');
  /* 突破日：近 8 日内涨停，且收盘 > 前 20 日最高收盘 */
  let brk = -1, platTop = -Infinity;
  for (let j = n - 21; j <= i; j++) {
    if (j < 1) continue;
    if (j <= n - 1 - 0) platTop = Math.max(platTop, bars[j - 1].close);
  }
  platTop = -Infinity;
  for (let j = Math.max(1, n - 28); j <= i - 1; j++) {
    if (j <= i - 1) platTop = Math.max(platTop, bars[j - 1].close);
  }
  for (let j = n - 8; j <= i; j++) {
    if (j < 1) continue;
    const chg = pct(bars[j].close, bars[j - 1].close);
    const prevTop = (() => {
      let t = -Infinity;
      for (let k2 = Math.max(0, j - 20); k2 < j; k2++) t = Math.max(t, bars[k2].close);
      return t;
    })();
    if (chg >= th * 100 - 0.4 && bars[j].close > prevTop) { brk = j; break; }
  }
  if (brk < 0) return false;
  /* 突破后未再创突破日收盘新高（处于回踩段），且距今 ≤ 6 根 */
  const dist = i - brk;
  if (dist < 1 || dist > 6) return false;
  for (let j = brk + 1; j <= i; j++) {
    if (bars[j].close > bars[brk].close * 1.02) return false;
  }
  /* 回踩到位：贴着平台顶 ±3%（压力转支撑） */
  if (!(last.close <= platTop * 1.05 && last.close >= platTop * 0.95)) return false;
  /* 缩量回踩：近3日均量 < 突破日量 × 0.55 */
  if (!(avgVolAt(bars, i, 3) < bars[brk].vol * 0.55)) return false;
  return true;
}

/** P3 假阴真阳：连板后放量假阴线 */
function p3FakeYin(bars, i) {
  if (i < 30) return false;
  const last = bars[i], prev = bars[i - 1];
  const th = limitTh('');
  /* 假阴：收阴形态但收盘高于昨收，放量 */
  const isFakeYin = last.close < last.open && last.close > prev.close &&
    last.vol >= avgVolAt(bars, i - 1, 5) * 1.5;
  if (!isFakeYin) return false;
  /* 近 5 日内出现过连续 2 板（板后板） */
  for (let j = i - 3; j <= i; j++) {
    if (j < 1) continue;
    const up1 = bars[j].close / bars[j - 1].close - 1 >= th;
    const up0 = j >= 2 ? bars[j - 1].close / bars[j - 2].close - 1 >= th : false;
    if (up1 && up0) return true;
  }
  return false;
}

/** P5 二波低吸：大涨打开空间 → 回踩 10/20 日线止跌 → 连续 3 阳 */
function p5SecondWave(bars, i) {
  if (i < 50) return false;
  const n = i + 1;
  /* 30 日涨幅 ≥ 30%（空间打开） */
  const gain = bars[i].close / bars[i - 30].close - 1;
  if (gain < 0.3) return false;
  /* 期间回踩过 MA20 附近（低点 ≤ MA20×1.03）且未深破（收盘始终 ≥ MA20×0.93） */
  let touched = false;
  for (let j = n - 12; j <= i; j++) {
    const m20 = maAt(bars, j, 20);
    if (bars[j].low <= m20 * 1.03) touched = true;
    if (bars[j].close < m20 * 0.93) return false;
  }
  if (!touched) return false;
  /* 连续 3 阳（当日 + 前 2 日），累计温和（< 12%，二波未走完） */
  for (let j = i - 2; j <= i; j++) {
    if (j < 1) return false;
    if (!(bars[j].close > bars[j - 1].close)) return false;
  }
  const run = bars[i].close / bars[i - 3].close - 1;
  if (run >= 0.12) return false;
  return true;
}

/* ---- 基线与统计 ---- */
function stats(arr) {
  const a = arr.filter((x) => x != null);
  if (!a.length) return { n: 0, mean: 0, win: 0, med: 0 };
  const s = a.slice().sort((x, y) => x - y);
  return {
    n: a.length,
    mean: a.reduce((t, x) => t + x, 0) / a.length,
    win: a.filter((x) => x > 0).length / a.length,
    med: s[Math.floor(s.length / 2)]
  };
}
const f2 = (x) => (x == null ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%');
const fw = (s) => s.n ? ('n=' + s.n + '  r1 ' + f2(s.mean) + ' (胜率 ' + (s.win * 100).toFixed(1) +
  '%, 中位 ' + f2(s.med) + ')') : 'n=0';

/* ---- 主流程 ---- */
(async function main() {
  console.log('== 低吸五法回测 ==');
  const universe = JSON.parse(fs.readFileSync(UNIVERSE_FILE, 'utf8'));
  console.log('股票池 ' + universe.length + ' 只 × ' + BARS_LMT + ' 根日线，walk-forward…');

  const patterns = [
    { key: 'P1黄金坑', fn: p1GoldenPit },
    { key: 'P2突破回踩', fn: p2BreakPullback },
    { key: 'P3假阴真阳', fn: p3FakeYin },
    { key: 'P5二波低吸', fn: p5SecondWave }
  ];
  const events = patterns.map((p) => ({ key: p.key, list: [] }));
  const base = { r1: [], r3: [], r5: [] };
  const queue = universe.slice();
  let done = 0;

  async function worker() {
    while (queue.length) {
      const st = queue.shift();
      try {
        const bars = await fetchBars(st.code);
        if (bars.length >= 80) {
          const n = bars.length;
          /* 20 日内有无涨停（辨识度前提） */
          const lim20 = [];
          for (let i = 0; i < n; i++) {
            const th = limitTh(st.code);
            let has = false;
            for (let j = Math.max(1, i - 19); j <= i; j++) {
              if (bars[j].close / bars[j - 1].close - 1 >= th) { has = true; break; }
            }
            lim20.push(has);
          }
          for (let i = 60; i < n - 1; i++) {
            base.r1.push(bars[i + 1].close / bars[i].close - 1);
            if (i + 3 < n) base.r3.push(bars[i + 3].close / bars[i].close - 1);
            if (i + 5 < n) base.r5.push(bars[i + 5].close / bars[i].close - 1);
            patterns.forEach((p, pi) => {
              const evs = events[pi].list;
              const lastSig = evs.length && evs[evs.length - 1].code === st.code ? evs[evs.length - 1] : null;
              if (lastSig && i - lastSig.i < 5) return;
              if (p.fn(bars, i)) {
                evs.push({
                  code: st.code, name: st.name, i: i, date: bars[i].date,
                  lim: lim20[i],
                  r1: bars[i + 1].close / bars[i].close - 1,
                  r3: i + 3 < n ? bars[i + 3].close / bars[i].close - 1 : null,
                  r5: i + 5 < n ? bars[i + 5].close / bars[i].close - 1 : null
                });
              }
            });
          }
        }
      } catch (e) { /* 跳过失败样本 */ }
      done++;
      if (done % 20 === 0) console.log('  … ' + done + '/' + universe.length);
      await sleep(120);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const b1 = stats(base.r1), b3 = stats(base.r3), b5 = stats(base.r5);
  console.log('');
  console.log('全日基线：r1 ' + f2(b1.mean) + ' (胜率 ' + (b1.win * 100).toFixed(1) + '%)  r3 ' +
    f2(b3.mean) + ' (' + (b3.win * 100).toFixed(1) + '%)  r5 ' + f2(b5.mean) + ' (' + (b5.win * 100).toFixed(1) + '%)');
  console.log('');

  events.forEach((p) => {
    const all = p.list;
    console.log('【' + p.key + '】 总计 ' + all.length + ' 次');
    console.log('  全部   ' + fw(stats(all.map((e) => e.r1))) + '   r3 ' + f2(stats(all.map((e) => e.r3)).mean) +
      ' (' + (stats(all.map((e) => e.r3)).win * 100).toFixed(1) + '%)');
    const id = all.filter((e) => e.lim), od = all.filter((e) => !e.lim);
    console.log('  有涨停前提（辨识度票）  ' + fw(stats(id.map((e) => e.r1))) +
      '   r3 ' + f2(stats(id.map((e) => e.r3)).mean) + ' (' + (stats(id.map((e) => e.r3)).win * 100).toFixed(1) + '%)');
    console.log('  无涨停前提（非辨识度）  ' + fw(stats(od.map((e) => e.r1))) +
      '   r3 ' + f2(stats(od.map((e) => e.r3)).mean) + ' (' + (stats(od.map((e) => e.r3)).win * 100).toFixed(1) + '%)');
    console.log('');
  });
})().catch((e) => { console.error('回测失败：', e && e.message); process.exit(1); });
