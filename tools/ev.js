#!/usr/bin/env node
/* ============================================================
 * 事件研究引擎（ev.js）—— 把"信号有没有用"升级成专家级三问：
 *
 *   ① 剥离市场 β：基线不再是「同股全日均值」（信号日往往是大盘反弹日，
 *      lift 会被 β 污染），而是「同日全市场横截面中位数」——
 *      lift_i = 信号收益 − 同日全体样本的中位收益，逐事件配对。
 *
 *   ② 置信区间：n=74 的 58% 胜率 ±11pp（Wilson 95%），
 *      下界不超过基线的优势一律标注「不显著」，不许宣称。
 *
 *   ③ 现实成交：涨停触发的信号在收盘根本买不进，主口径改用
 *      次日开盘价入场（open-entry）；阴线/回调类信号收盘可买，
 *      两种口径都算，结论以贴近现实的那个为准。
 *
 *   ④ 情绪环境分段：每个事件按当日市场环境（涨停家数分位 × 昨停溢价）
 *      归入 强 / 中性 / 弱 三桶，回答「什么环境下有用」。
 *      环境定义与实盘 E.regimeOf(snapshot) 同一口径。
 *
 * 数据：data/relay-data/klines-all.json（全市场日线）
 *       data/relay-data/ths-pools.json + ths-market.json（池名单+市场信封）
 * 信号：www/js/engine.js 的 detectSignals（与 App 同源），逐日 walk-forward。
 * 用法：node tools/ev.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

/* ---- 加载与 App 同源的信号代码 ---- */
global.window = {};
eval(fs.readFileSync(path.join(__dirname, '..', 'www/js/util.js'), 'utf8'));
eval(fs.readFileSync(path.join(__dirname, '..', 'www/js/engine.js'), 'utf8'));
const E = global.window.YB.engine;

/* ---------------------------------------------------------
 * 数据装载
 * ------------------------------------------------------- */
const DIR = path.join(__dirname, '../data/relay-data');
const KL = JSON.parse(fs.readFileSync(path.join(DIR, 'klines-all.json'), 'utf8'));
const POOLS = JSON.parse(fs.readFileSync(path.join(DIR, 'ths-pools.json'), 'utf8'));
const MKT = JSON.parse(fs.readFileSync(path.join(DIR, 'ths-market.json'), 'utf8'));

const DATES = Object.keys(POOLS).filter((d) => Array.isArray(POOLS[d]) && POOLS[d].length).sort();
const DATES_ALL = Object.keys(MKT).sort();          // 含空池日（跌停数也要）

/* 连板计数（涨停价锚定，除权日不失真）：
   主板 lim = round(prev × 1.10, 2)；创/科 lim = round(prev × 1.20, 2) */
function limitPrice(code, prevClose) {
  const f = /^(30|68)/.test(code) ? 1.20 : 1.10;
  return Math.round(prevClose * f * 100) / 100;
}
function isLimitUp(code, prevClose, close) {
  return close >= limitPrice(code, prevClose) - 0.001;
}

/* 每日市场表：涨停家数（信封）、最高连板（klines 计算）、昨停溢价（klines 计算） */
function buildMarketTable() {
  const rows = {};
  /* 每只票的收盘价/开盘价按日期索引，供溢价与连板计算 */
  const byDateClose = {};     // date → Map(code → close)
  const byDateOpen = {};      // date → Map(code → open)
  const datesK = new Set();
  Object.keys(KL).forEach((code) => {
    KL[code].forEach((r) => {
      (byDateClose[r[0]] = byDateClose[r[0]] || new Map()).set(code, r[4]);
      (byDateOpen[r[0]] = byDateOpen[r[0]] || new Map()).set(code, r[1]);
      datesK.add(r[0]);
    });
  });

  DATES_ALL.forEach((d, i) => {
    const prev = i > 0 ? DATES_ALL[i - 1] : null;
    const m = MKT[d] || {};
    /* 昨停溢价：昨日涨停池成员今日涨幅均值（klines 口径） */
    let prem = null, premN = 0;
    if (prev && Array.isArray(POOLS[prev]) && POOLS[prev].length && byDateClose[d]) {
      const pc = byDateClose[d], po = byDateOpen[d];
      let s = 0, n = 0;
      /* 次日开盘溢价与收盘溢价分开算 */
      let so = 0, sc = 0;
      POOLS[prev].forEach((x) => {
        const cToday = pc.get(x.code), oToday = po ? po.get(x.code) : null;
        const cPrev = (byDateClose[prev] || new Map()).get(x.code);
        if (cToday != null && cPrev > 0) { sc += cToday / cPrev - 1; n++; }
        if (oToday != null && cPrev > 0) so += oToday / cPrev - 1;
      });
      if (n >= 5) { prem = sc / n; premN = n; }
      rows[d] = { zt: m.zt || 0, dt: m.dt || 0, zb: m.zb || 0, histN: m.histN || 0,
        promote: m.promote || null, premium: prem, premiumOpen: n >= 5 ? so / n : null,
        premiumN: n, maxBoard: 0 };
    } else {
      rows[d] = { zt: m.zt || 0, dt: m.dt || 0, zb: m.zb || 0, maxBoard: 0 };
    }
  });

  /* 最高连板：全市场逐票按涨停价锚定数连续板（只对池内日窗口算，控制成本） */
  Object.keys(KL).forEach((code) => {
    const bars = KL[code];
    for (let i = 1; i < bars.length; i++) {
      const d = bars[i][0];
      if (!rows[d]) continue;
      if (isLimitUp(code, bars[i - 1][4], bars[i][4])) {
        let streak = 1, j = i;
        while (j > 0 && isLimitUp(code, bars[j - 1][4], bars[j][4])) { streak++; j--; }
        if (streak > rows[d].maxBoard) rows[d].maxBoard = streak;
      }
    }
  });
  return rows;
}

/* 环境分桶：与实盘 regimeOf 同一口径（涨停家数分位 × 昨停溢价符号） */
function classify(row, ztP60, ztP40) {
  const prem = row.premium;
  if (row.zt >= ztP60 && (prem == null || prem > 0)) return '强';
  if (row.zt <= ztP40 && (prem != null && prem < 0)) return '弱';
  return '中性';
}

/* ---- 统计小件 ---- */
function stats(arr) {
  const a = arr.filter((x) => x != null && isFinite(x));
  if (!a.length) return { n: 0, mean: 0, win: 0, med: 0, lo: 0, hi: 0, lift: null, liftLo: null };
  const s = a.slice().sort((x, y) => x - y);
  const mean = a.reduce((t, x) => t + x, 0) / a.length;
  const win = a.filter((x) => x > 0).length / a.length;
  /* Wilson 95% 区间 */
  const z = 1.96;
  const denom = 1 + z * z / a.length;
  const center = (win + z * z / (2 * a.length)) / denom;
  const half = z * Math.sqrt(win * (1 - win) / a.length + z * z / (4 * a.length * a.length)) / denom;
  return { n: a.length, mean: mean, win: win, med: s[Math.floor(s.length / 2)],
    lo: center - half, hi: center + half, p10: s[Math.floor(s.length * 0.1)] };
}

const f2 = (x) => (x == null ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%');
const fp = (x) => (x * 100).toFixed(1) + '%';

/* ---------------------------------------------------------
 * 主流程：逐日 walk-forward 全市场跑 detectSignals，按信号类型归集事件
 * ------------------------------------------------------- */
(async function main() {
  console.log('== 事件研究（专家口径）==');
  console.log('样本：全市场 ' + Object.keys(KL).length + ' 只 × ~490 日；基线=同日横截面中位数');
  console.log('');

  const MT = buildMarketTable();
  const evalDates = DATES.filter((d) => MT[d] && MT[d].premium != null);
  /* 涨停家数分位（60/40 分位定环境边界） */
  const ztSorted = evalDates.map((d) => MT[d].zt).sort((a, b) => a - b);
  const ztP60 = ztSorted[Math.floor(ztSorted.length * 0.6)];
  const ztP40 = ztSorted[Math.floor(ztSorted.length * 0.4)];
  console.log('环境边界：涨停家数 60 分位=' + ztP60 + ' / 40 分位=' + ztP40 +
    '（窗口 ' + evalDates[0] + ' → ' + evalDates[evalDates.length - 1] + '）');
  console.log('');

  /* 事件收集器：type → 事件数组 */
  const STUDIED = ['分歧转一致', '低位放量涨停', '缩量回踩阴线', '龙头首阴',
    '主力洗盘', '突破回踩', '二波低吸', '老龙反抽'];
  const events = {};
  STUDIED.forEach((t) => { events[t] = []; });
  const lastSig = {};         // code|type → 最后信号日索引

  /* 日期配对基线的原料：每日全市场 r1/r3（收盘口径，全体股票） */
  const dayR = {};            // date → { r1: [...], r3: [...] }
  const codes = Object.keys(KL);
  const t0 = Date.now();
  let done = 0;

  for (const code of codes) {
    const raw = KL[code];
    if (!raw || raw.length < 130) continue;
    /* 预转对象（检测器口径），每天再切片 */
    const bars = raw.map((r) => ({ date: r[0], open: r[1], high: r[2], low: r[3], close: r[4], vol: r[5] }));
    const n = bars.length;
    for (let i = 60; i < n - 1; i++) {
      const d = bars[i].date;
      const rb = MT[d];
      if (!rb) continue;
      /* 每日横截面基线（全体股票，收盘口径） */
      (dayR[d] = dayR[d] || { r1: [], r3: [] });
      dayR[d].r1.push(bars[i + 1].close / bars[i].close - 1);
      if (i + 3 < n) dayR[d].r3.push(bars[i + 3].close / bars[i].close - 1);

      /* 与 App 同源的信号检测（10 个信号一次全跑） */
      const seg = bars.slice(0, i + 1);
      const sigs = E.detectSignals(seg, { code: code });
      sigs.forEach((s) => {
        if (STUDIED.indexOf(s.type) < 0) return;
        const k = code + '|' + s.type;
        if (lastSig[k] != null && i - lastSig[k] < 5) return;
        lastSig[k] = i;
        /* 入场口径：涨停触发类用次日开盘（现实：收盘封死买不进），
           非涨停触发类用当日收盘 */
        const limitEntry = isLimitUp(code, bars[i - 1].close, bars[i].close);
        const entry = limitEntry ? bars[i + 1].open : bars[i].close;
        if (!(entry > 0)) return;
        const fwd = (k2) => (i + k2 < n ? bars[i + k2].close / entry - 1 : null);
        events[s.type].push({
          code, date: d, regime: classify(rb, ztP60, ztP40),
          limitEntry: limitEntry,
          r1: fwd(1), r3: fwd(3), r5: i + 5 < n ? bars[i + 5].close / entry - 1 : null
        });
      });
    }
    done++;
    if (done % 150 === 0) {
      console.log('  … ' + done + '/' + codes.length + '（' +
        ((Date.now() - t0) / 1000).toFixed(0) + 's）');
    }
  }

  /* ---- 证据表输出 ---- */
  console.log('');
  console.log('【证据表】信号 × 双入场口径（涨停触发类主看 open 入场）');
  console.log('lift = 信号 r1 − 同日全市场中位 r1（逐事件配对，已剥离市场 β）');
  console.log('');

  const evidence = {};
  STUDIED.forEach((type) => {
    const ev = events[type];
    if (!ev.length) { evidence[type] = null; return; }
    /* open 入场：涨停触发类；close 入场：其余 */
    const limitN = ev.filter((e) => e.limitEntry).length;
    const primary = limitN > ev.length / 2 ? 'open' : 'close';
    const pick = (e) => (primary === 'open' ? (e.limitEntry ? e.r1 : null) : e.r1);
    const r1s = ev.map((e) => pick(e)).filter((x) => x != null);
    const r3s = ev.map((e) => e.r3).filter((x) => x != null);
    const s1 = stats(r1s), s3 = stats(r3s);
    /* 日期配对 lift */
    const lifts = [];
    ev.forEach((e) => {
      const rb = dayR[e.date];
      if (!rb || !rb.r1.length) return;
      const med = (() => { const a = rb.r1.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; })();
      const r = primary === 'open' ? (e.limitEntry ? e.r1 : null) : e.r1;
      if (r != null) lifts.push(r - med);
    });
    const sl = stats(lifts);
    const se = sl.n > 1 ? Math.sqrt(sl.mean === 0 ? 1 : 0) : 0;
    /* lift 的标准误（样本均值的标准差/√n） */
    const sd = Math.sqrt(lifts.reduce((t, x) => t + (x - sl.mean) * (x - sl.mean), 0) / Math.max(1, sl.n - 1));
    const seL = sl.n > 1 ? sd / Math.sqrt(sl.n) : null;
    const tStat = seL ? sl.mean / seL : null;

    /* 分环境 */
    const regimes = {};
    ['强', '中性', '弱'].forEach((rg) => {
      const sub = ev.filter((e) => e.regime === rg);
      const rs = stats(sub.map((e) => pick(e)).filter((x) => x != null));
      if (rs.n) regimes[rg] = { n: rs.n, win: rs.win, med: rs.med };
    });

    evidence[type] = { entry: primary, n: ev.length, s1: s1, s3: s3,
      lift: sl.mean, liftSe: seL, t: tStat, regimes: regimes };

    console.log('【' + type + '】 入场=' + (primary === 'open' ? '次日开盘' : '当日收盘') +
      '  n=' + ev.length + '（涨停触发 ' + limitN + '）');
    console.log('  r1 ' + f2(s1.mean) + ' (胜率 ' + fp(s1.win) + ' [' + fp(s1.lo) + '~' + fp(s1.hi) +
      '], 中位 ' + f2(s1.med) + ')');
    console.log('  r3 ' + f2(s3.mean) + ' (胜率 ' + fp(s3.win) + ')');
    console.log('  lift ' + (sl.mean != null ? f2(sl.mean) : '—') +
      (seL ? ' ±' + f2(seL) + ' (t=' + tStat.toFixed(1) + (Math.abs(tStat) > 2 ? ' ★显著' : '') + ')' : ''));
    Object.keys(regimes).forEach((rg) => {
      console.log('    环境' + rg + '：n=' + regimes[rg].n + '  胜率 ' + fp(regimes[rg].win) +
        '  中位 ' + f2(regimes[rg].med));
    });
    console.log('');
  });

  /* 证据表落盘：引擎接入用 */
  fs.writeFileSync(path.join(DIR, 'signal-evidence.json'), JSON.stringify({
    generated: new Date().toISOString().slice(0, 10),
    window: [evalDates[0], evalDates[evalDates.length - 1]],
    regimeBounds: { ztP60: ztP60, ztP40: ztP40 },
    evidence: evidence
  }, null, 2), 'utf8');
  console.log('✓ 证据表已写 data/relay-data/signal-evidence.json');
})().catch((e) => { console.error('失败：', e && e.stack); process.exit(1); });
