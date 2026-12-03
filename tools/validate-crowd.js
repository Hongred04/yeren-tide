#!/usr/bin/env node
/* ============================================================
 * 《11.27 复盘|长安大道龙哥》假说验证(2026-11-28)
 *
 * 复盘提出的可检验假说:
 *   H1 跷跷板/「没得选」:抱团核心龙头的涨跌不取决于自己,取决于大盘人气——
 *      人气/流动性打开 → 抱团票被抽血往下;人气转差(没得选)→ 资金拼回它身上往上。
 *      ⇒ 预测:龙头收益与大盘收益/人气在抱团期呈**负相关**(同一因果)。
 *   H2 伴生绑定:龙头跳水当天,伴生跟跳,"不是独立行情"。
 *      ⇒ 预测:高位股群的内部共振(伴生|龙头 条件概率、互相关)显著高于它们与市场的关系。
 *   H3 七板破局/新周期:1~3 板混沌、4~6 酝酿、7 板破局——高度创新高(≥6/7)后
 *      新周期开启(市场转强)、老抱团被放弃(旧龙头走弱)。
 *
 * 代理口径:
 *   抱团核心 = 昨日全市场最高连板持有者(并列按成交额代理取大);
 *   伴生     = 昨日连板数第二的持有者;
 *   抱团股群 = 昨日连板 ≥3 的全体(等权);
 *   人气     = 涨停家数三分位(弱/中/强)+ 情绪相位(E.emotion, mh 快照重建);
 *   破局     = 当日最高连板创近 20 日新高且 ≥6(另测 ≥7 严格版)。
 * 收益=后复权口径;涨停带按日期分段(创业板 2020-08-24 前 10%)。
 *
 * 用法: node tools/validate-crowd.js [--full]
 * 输出: relay-data/crowd-evidence.json + 控制台摘要
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = {};
global.document = {
  querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {},
  documentElement: { setAttribute: () => {}, getAttribute: () => 'dark' },
  dispatchEvent: () => {}, createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
  head: { appendChild: () => {} }, body: { appendChild: () => {} }
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
try { global.navigator = { userAgent: 'node' }; } catch (e) {
  try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e2) {}
}
require(path.join(__dirname, '..', 'www', 'js', 'util.js'));
require(path.join(__dirname, '..', 'www', 'js', 'engine.js'));
const E = global.window.YB.engine;

const RD = path.join(__dirname, '../data/relay-data');
const QLIB = path.join(__dirname, '../data/investment-dl', 'extracted');
const OUT = path.join(RD, 'crowd-evidence.json');
const FULL = process.argv.indexOf('--full') >= 0;

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function median(a) { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); const n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; }
function corr(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 10) return null;
  const mx = mean(xs), my = mean(ys);
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; cov += dx * dy; vx += dx * dx; vy += dy * dy; }
  return (vx > 0 && vy > 0) ? cov / Math.sqrt(vx * vy) : null;
}
function readBin(p) {
  const b = fs.readFileSync(p);
  const f = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  return { off: f[0], arr: f.slice(1) };
}
function pairedTLocal(diffs) {
  const n = diffs.length;
  if (n < 8) return null;
  const m = mean(diffs);
  let v = 0;
  for (const d of diffs) v += (d - m) * (d - m);
  const sd = Math.sqrt(v / (n - 1));
  return sd > 0 ? m / (sd / Math.sqrt(n)) : null;
}
function stat(list) {
  if (!list.length) return { n: 0, mean: null, med: null, win: null };
  return { n: list.length, mean: +mean(list).toFixed(4), med: +median(list).toFixed(4),
    win: +(list.filter((x) => x > 0).length / list.length).toFixed(3) };
}

function main() {
  const mh = readJson(path.join(RD, 'market-history.json'));
  const dates = mh.dates;
  const ND = dates.length;
  const inst = fs.readFileSync(path.join(QLIB, 'instruments', 'all.txt'), 'utf8').trim().split('\n');
  const t0 = Date.now();
  const startIdx = dates.findIndex((d) => d >= (FULL ? '2001-01-01' : '2017-01-01'));
  const CYB_20CM = dates.indexOf('2020-08-24');

  /* 人气三分位(窗口内 zt) */
  const ztWin = [];
  for (let i = startIdx; i < ND; i++) if (mh.zt[i] > 0) ztWin.push(mh.zt[i]);
  ztWin.sort((a, b) => a - b);
  const ztP33 = ztWin[Math.floor(ztWin.length * 0.33)];
  const ztP67 = ztWin[Math.floor(ztWin.length * 0.67)];

  /* 情绪相位(mh 快照重建,与 replay-validate 同一构造) */
  const phaseByDay = new Array(ND).fill(null);
  {
    let prevLock = null;
    for (let i = startIdx; i < ND; i++) {
      if (mh.mktRet[i] == null || mh.zt[i] < 1) continue;
      let vsum = 0, vn = 0;
      for (let k = 1; k <= 5 && i - k >= 0; k++) if (mh.vol[i - k] > 0) { vsum += mh.vol[i - k]; vn++; }
      if (vn < 4 || !(mh.vol[i] > 0)) continue;
      let h5 = 0;
      for (let k = 0; k < 5 && i - k >= 0; k++) if (mh.height[i - k] > h5) h5 = mh.height[i - k];
      const raw = E.emotion({ zt: mh.zt[i], dt: mh.dt[i], zb: mh.zb[i], maxBoard: mh.height[i],
        height5: h5, up: mh.up[i], down: mh.down[i],
        volRatio: mh.vol[i] / (vsum / vn), premium: mh.prem[i] });
      const stab = E.stabilizePhase(prevLock, raw, dates[i].replace(/-/g, ''));
      prevLock = { key: stab.key, since: stab.since,
        pending: stab.pending ? { key: stab.pendingKey, date: stab.pendingDate } : null };
      phaseByDay[i] = (stab.key && stab.key !== raw.phaseKey) ? stab.key : raw.phaseKey;
    }
  }

  /* ---- pass 1:逐日龙头/伴生/抱团股群 ---- */
  const leaderByDay = {}, compByDay = {}, crowdByDay = {};
  const coreCands = {};
  const leaderAmt = {};
  const interesting = {};   // 曾担任龙头/伴生的代码 → pass2 收集其收益序列
  for (const line of inst) {
    const full = line.split('\t')[0].toLowerCase();
    const code = full.slice(2);
    const dir = path.join(QLIB, 'features', full);
    let C, F, V, A;
    try {
      C = readBin(path.join(dir, 'close.day.bin'));
      F = readBin(path.join(dir, 'factor.day.bin'));
      V = readBin(path.join(dir, 'volume.day.bin'));
      A = readBin(path.join(dir, 'adjclose.day.bin'));
    } catch (e) { continue; }
    const n = Math.min(C.arr.length, F.arr.length, V.arr.length, A.arr.length);
    let streak = 0, prevAc = 0, valid = 0;
    for (let i = 0; i < n; i++) {
      const c = C.arr[i], f = F.arr[i], v = V.arr[i], a = A.arr[i];
      if (!(c > 0) || !(f > 0) || !(a > 0)) { streak = 0; prevAc = 0; valid = 0; continue; }
      valid++;
      const di = C.off + i;
      if (di < startIdx || di >= ND) { prevAc = a; continue; }
      const band = (/^30/.test(code) && di < CYB_20CM) ? 0.098 : E.limitChg(code);
      const isLimit = prevAc > 0 && (a / prevAc - 1) >= band;
      streak = (valid > 5 && isLimit) ? streak + 1 : 0;
      if (streak >= 2) {
        const amt = (c / f) * v;   // 成交额代理(排序用)
        (crowdByDay[di] = crowdByDay[di] || { list: [], set: new Set() });
        const rec = { code, streak, amt };
        crowdByDay[di].list.push(rec);
        if (streak >= 3) crowdByDay[di].set.add(code);
      }
      /* v2:趋势人气核心候选——视频的「抱团核心」是九阳式趋势人气股(长趋势+贴高位+巨量),
         不是最高连板持有者(11-24 起那是克来)。代理:收盘贴 60 日高(≥0.85×)且
         60 日涨幅 ≥40%,成交额代理最大者当选。 */
      if (valid > 60) {
        let mx = 0;
        for (let k = 1; k <= 60 && i - k >= 0; k++) { const q = A.arr[i - k]; if (q > mx) mx = q; }
        const c60 = A.arr[i - 60];
        if (mx > 0 && c60 > 0 && a >= 0.85 * mx && a / c60 - 1 >= 0.4) {
          (coreCands[di] = coreCands[di] || []).push({ code, amt: (c / f) * v });
        }
      }
      prevAc = a;
    }
  }
  for (const d of Object.keys(crowdByDay)) {
    const di = +d;
    const list = crowdByDay[di].list.sort((a, b) => (b.streak - a.streak) || (b.amt - a.amt));
    leaderByDay[di] = list[0].code;
    leaderAmt[di] = list[0].streak;
    if (list[1]) compByDay[di] = list[1].code;
    interesting[list[0].code] = 1;
    if (list[1]) interesting[list[1].code] = 1;
  }
  const coreByDay = {}, coreBand = {};
  for (const d of Object.keys(coreCands)) {
    const di = +d;
    const best = coreCands[di].sort((a, b) => b.amt - a.amt)[0];
    coreByDay[di] = best.code;
    interesting[best.code] = 1;
  }

  /* ---- pass 2:收集龙头/伴生/抱团股群的逐日收益 ---- */
  const retOf = {};   // code → Map(di → ret)
  for (const line of inst) {
    const full = line.split('\t')[0].toLowerCase();
    const code = full.slice(2);
    if (!interesting[code]) continue;
    const dir = path.join(QLIB, 'features', full);
    let A;
    try { A = readBin(path.join(dir, 'adjclose.day.bin')); } catch (e) { continue; }
    const m = new Map();
    let prev = 0;
    for (let i = 0; i < A.arr.length; i++) {
      const a = A.arr[i];
      const di = A.off + i;
      if (!(a > 0)) { prev = 0; continue; }
      if (prev > 0 && di >= startIdx && di < ND) m.set(di, a / prev - 1);
      prev = a;
    }
    retOf[code] = m;
  }
  /* 口径修正(首版 off-by-one):按 di 收盘选出的持有者当天必然涨停(收益恒 +10%)。
     正确的两个方向:
       sameDay[di] = holder(di−1) 在 di 的收益 —— 指数长阳日抱团票跳水(同日抽血)
       fwd[di]     = holder(di)   在 di+1 的收益 —— 今日人气 → 明日龙头(前瞻) */
  const leadSame = new Array(ND).fill(null), leadFwd = new Array(ND).fill(null);
  const compSame = new Array(ND).fill(null);
  const crowdSame = new Array(ND).fill(null);
  let crowdSum = new Float64Array(ND), crowdN = new Float64Array(ND);
  for (let di = startIdx; di < ND; di++) {
    const Lprev = leaderByDay[di - 1];
    if (Lprev && retOf[Lprev] && retOf[Lprev].has(di)) leadSame[di] = retOf[Lprev].get(di);
    const L = leaderByDay[di];
    if (L && retOf[L] && retOf[L].has(di + 1)) leadFwd[di] = retOf[L].get(di + 1);
    const Cprev = compByDay[di - 1];
    if (Cprev && retOf[Cprev] && retOf[Cprev].has(di)) compSame[di] = retOf[Cprev].get(di);
    const setPrev = crowdByDay[di - 1] && crowdByDay[di - 1].set;
    if (setPrev) {
      let s = 0, n2 = 0;
      setPrev.forEach((code) => { const r = retOf[code] && retOf[code].get(di); if (r != null) { s += r; n2++; } });
      if (n2 >= 3) { crowdSum[di] = s / n2; crowdN[di] = n2; }
    }
  }
  for (let di = startIdx; di < ND; di++) {
    if (crowdN[di] >= 3) crowdSame[di] = crowdSum[di];
  }
  /* v2:趋势人气核心的两个方向收益 */
  const coreSame = new Array(ND).fill(null), coreFwd = new Array(ND).fill(null);
  for (let di = startIdx; di < ND; di++) {
    const P0 = coreByDay[di - 1];
    if (P0 && retOf[P0] && retOf[P0].has(di)) coreSame[di] = retOf[P0].get(di);
    const P1 = coreByDay[di];
    if (P1 && retOf[P1] && retOf[P1].has(di + 1)) coreFwd[di] = retOf[P1].get(di + 1);
  }

  /* ---- 假说检验 ---- */
  const by = (list, pick) => {
    const buckets = {};
    list.forEach((x) => { const k = pick(x); if (k == null) return; (buckets[k] = buckets[k] || []).push(x.v); });
    const out = {};
    Object.keys(buckets).forEach((k) => { out[k] = stat(buckets[k]); });
    return out;
  };

  // H1 同日:昨日选出的龙头,今天的收益(指数长阳日应被抽血)
  const sameDay = [];
  const crowdDay = [];
  const coreDay = [];
  for (let di = startIdx + 1; di < ND; di++) {
    if (leadSame[di] == null || mh.mktRet[di] == null) continue;
    sameDay.push({ di, v: leadSame[di], m: mh.mktRet[di],
      zt: mh.zt[di], phase: phaseByDay[di] });
    if (crowdSame[di] != null) crowdDay.push({ v: crowdSame[di], m: mh.mktRet[di], zt: mh.zt[di] });
    if (coreSame[di] != null) coreDay.push({ di, v: coreSame[di], m: mh.mktRet[di], zt: mh.zt[di], phase: phaseByDay[di] });
  }
  /* 配对超额:t 值(桶内逐日配对) */
  const paired = (arr) => {
    const d = arr.map((x) => x.v - x.m).filter((x) => x != null);
    if (d.length < 8) return { n: d.length, lift: null, t: null };
    const t = pairedTLocal(d);
    return { n: d.length, lift: +mean(d).toFixed(4), t: t == null ? null : +t.toFixed(2) };
  };
  /* P(继续板):桶内 v ≥ 9.5%(主板口径近似,核心多为大盘主板) */
  const pBoard = (arr) => {
    const vs = arr.map((x) => x.v);
    return vs.length ? +(vs.filter((x) => x >= 0.095).length / vs.length).toFixed(3) : null;
  };
  const ztTercile = (zt) => zt <= ztP33 ? '人气弱P33' : zt >= ztP67 ? '人气强P67' : '人气中';
  const phaseGroup = (ph) => (ph === 'freeze' || ph === 'thaw' || ph === 'trial') ? 'G_WEAK'
    : (ph === 'main' || ph === 'peak') ? 'G_OPEN' : null;
  const mktExtreme = (m) => m >= 0.02 ? 'DY_UP' : m <= -0.02 ? 'DY_DN' : 'DY_OK';

  // H1 前瞻:今日人气 → 明日龙头
  const fwdDay = [];
  const fwdCoreDay = [];
  for (let di = startIdx + 1; di < ND - 1; di++) {
    if (leadFwd[di] == null || mh.zt[di] < 1) continue;
    fwdDay.push({ v: leadFwd[di], k1: ztTercile(mh.zt[di]), k2: phaseGroup(phaseByDay[di]) });
    if (coreFwd[di] != null && mh.zt[di] >= 1) fwdCoreDay.push({ v: coreFwd[di], m: mh.mktRet[di + 1], k2: phaseGroup(phaseByDay[di]) });
  }

  // H2 伴生:条件概率 + 互相关 + 11-27 特征桶(龙头跌∧大盘涨)
  const cond1127 = [];
  const cond = { leadDown: [], leadUp: [], leadFlat: [] };
  const leadSeries = [], compSeries = [], compVsMkt = [];
  for (let di = startIdx + 1; di < ND; di++) {
    if (compSame[di] == null) continue;
    const lr = leadSame[di];
    if (lr != null) {
      if (lr <= -0.03) cond.leadDown.push(compSame[di]);
      else if (lr >= 0.03) cond.leadUp.push(compSame[di]);
      /* 11-27 签名:大盘涨而龙头大跌 —— 视频的「伴生跟着跳」最严格检验 */
      if (lr <= -0.03 && mh.mktRet[di] >= 0.01) cond1127.push(compSame[di]);
      if (mh.mktRet[di] != null) { leadSeries.push(lr); compSeries.push(compSame[di]); compVsMkt.push(mh.mktRet[di]); }
    }
  }
  /* 抱团股群同日收益 vs 大盘:跷跷板的群体版 */
  const crowdVsMkt = [];
  for (let di = startIdx + 1; di < ND; di++) {
    if (crowdSame[di] != null && mh.mktRet[di] != null) crowdVsMkt.push({ c: crowdSame[di], m: mh.mktRet[di], zt: mh.zt[di] });
  }

  // H3 破局:height 创 20 日新高且 ≥6 → 市场前瞻 + 旧龙头前瞻
  const pojue = [], pojue7 = [], noPojue = [];
  const swapPojue = [], samePojue = [];   // 王位更替 vs 高度自续
  for (let di = startIdx + 25; di < ND - 6; di++) {
    const h = mh.height[di];
    let hh = 0;
    for (let k = 1; k <= 20; k++) if (mh.height[di - k] > hh) hh = mh.height[di - k];
    const isNew = h > hh;
    const fwdM = (h2) => { let p = 1; for (let k = 1; k <= h2; k++) { const r = mh.mktRet[di + k]; if (r == null) return null; p *= (1 + r); } return p - 1; };
    // 旧龙头(破局前一日持有者)未来 3 日
    const oldCode = leaderByDay[di - 1];
    let oldF = null;
    if (oldCode && retOf[oldCode]) {
      const m = retOf[oldCode];
      let p = 1, ok = true;
      for (let k = 1; k <= 3; k++) { const r = m.get(di + k); if (r == null) { ok = false; break; } p *= (1 + r); }
      if (ok) oldF = p - 1;
    }
    if (isNew && h >= 6) {
      const row = { f1: fwdM(1), f3: fwdM(3), f5: fwdM(5), old: oldF };
      pojue.push(row);
      if (h >= 7) pojue7.push({ f1: row.f1, f3: row.f3, old: oldF });
      /* 关键切分:王位更替(di 日最高板持有者 ≠ 旧王) vs 高度自续(旧王自己创新高) */
      if (oldCode && leaderByDay[di] && leaderByDay[di] !== oldCode) swapPojue.push(row);
      else samePojue.push(row);
    } else {
      noPojue.push({ f1: fwdM(1), f3: fwdM(3), old: oldF });
    }
  }
  /* H3d:破局日之后,情绪面(涨停家数/昨停溢价)是否转强 —— 「新周期开启」的正确操作化 */
  const pojueSent = { f: [], b: [] };
  {
    const isPojue = {};
    for (let di = startIdx + 25; di < ND - 6; di++) {
      const h = mh.height[di];
      let hh = 0;
      for (let k = 1; k <= 20; k++) if (mh.height[di - k] > hh) hh = mh.height[di - k];
      if (h > hh && h >= 6) isPojue[di] = 1;
    }
    for (let di = startIdx + 25; di < ND - 4; di++) {
      let zt3 = 0, n3 = 0, prem3 = 0, pn = 0;
      for (let k = 1; k <= 3; k++) {
        if (mh.zt[di + k] > 0) { zt3 += mh.zt[di + k]; n3++; }
        if (mh.prem[di + k] != null) { prem3 += mh.prem[di + k]; pn++; }
      }
      if (!n3) continue;
      const rec = { zt3: zt3 / n3, prem3: pn ? prem3 / pn : null };
      (isPojue[di] ? pojueSent.f : pojueSent.b).push(rec);
    }
  }
  const sentAgg = (list) => ({
    n: list.length,
    zt3: list.length ? +mean(list.map((x) => x.zt3)).toFixed(1) : null,
    prem3: list.length && list.filter((x) => x.prem3 != null).length ? +mean(list.filter((x) => x.prem3 != null).map((x) => x.prem3)).toFixed(2) : null
  });
  const statObj = (list) => list.map((x) => x == null ? null : x);
  const aggFwd = (list) => ({
    f1: stat(list.map((x) => x.f1).filter((x) => x != null)),
    f3: stat(list.map((x) => x.f3).filter((x) => x != null)),
    f5: list.length && list[0].f5 !== undefined ? stat(list.map((x) => x.f5).filter((x) => x != null)) : undefined,
    old3: stat(list.map((x) => x.old).filter((x) => x != null))
  });

  const out = {
    generated: new Date().toISOString().slice(0, 10),
    window: dates[startIdx] + ' → ' + dates[ND - 1],
    regimeBounds: { ztP33, ztP67 },
    phaseNote: '相位=E.emotion(mh 快照)+两日稳定器,与 replay-validate 同构造',
    H1_seesaw: {
      desc: '龙头(昨日最高连板持有者)当日收益,按人气/相位/大盘极端日分桶;跷跷板假说预测:人气打开/长阳日 → 龙头走弱',
      sameDay_byZt: by(sameDay, (x) => ztTercile(x.zt)),
      sameDay_byPhase: by(sameDay, (x) => phaseGroup(x.phase)),
      sameDay_byMktExtreme: by(sameDay, (x) => mktExtreme(x.m)),
      corr_leader_mkt: +((corr(leadSeries, compVsMkt) || 0)).toFixed(3),
      leader_excess_byMktExtreme: {
        changyang: paired(sameDay.filter((x) => mktExtreme(x.m) === 'DY_UP')),
        changyin: paired(sameDay.filter((x) => mktExtreme(x.m) === 'DY_DN')),
        normal: paired(sameDay.filter((x) => mktExtreme(x.m) === 'DY_OK'))
      },
      leader_pBoard: {
        changyang: pBoard(sameDay.filter((x) => mktExtreme(x.m) === 'DY_UP')),
        changyin: pBoard(sameDay.filter((x) => mktExtreme(x.m) === 'DY_DN'))
      },
      H1c_core: {
        desc: '趋势人气核心(贴60日高+60日涨幅≥40%+巨量)的同日/前瞻收益——九阳式「抱团核心被抽血」的正确检验',
        sameDay_byZt: by(coreDay, (x) => ztTercile(x.zt)),
        sameDay_byPhase: by(coreDay, (x) => phaseGroup(x.phase)),
        sameDay_excess: {
          changyang: paired(coreDay.filter((x) => mktExtreme(x.m) === 'DY_UP')),
          changyin: paired(coreDay.filter((x) => mktExtreme(x.m) === 'DY_DN')),
          meideixuan: paired(coreDay.filter((x) => phaseGroup(x.phase) === 'G_WEAK')),
          renqi: paired(coreDay.filter((x) => phaseGroup(x.phase) === 'G_OPEN'))
        },
        fwd_byPhase: by(fwdCoreDay, (x) => x.k2)
      },
      crowd_byMktExtreme: by(crowdDay, (x) => mktExtreme(x.m)),
      crowd_byZt: by(crowdDay, (x) => ztTercile(x.zt)),
      crowd_vs_mkt_corr: +(corr(crowdVsMkt.map((x) => x.c), crowdVsMkt.map((x) => x.m)) || 0).toFixed(3),
      fwd_leader_byZt: by(fwdDay, (x) => x.k1),
      fwd_leader_byPhase: by(fwdDay, (x) => x.k2)
    },
    H2_companion: {
      desc: '伴生(昨日连板第二持有者)当日收益,按龙头涨跌条件分桶;绑定假说预测:龙头跌 → 伴生跟跌',
      cond_leadDown_le3: stat(cond.leadDown),
      cond_leadUp_ge3: stat(cond.leadUp),
      cond_1127qm: stat(cond1127),
      corr_comp_leader: +((corr(leadSeries, compSeries) || 0)).toFixed(3),
      corr_comp_mkt: +((corr(compSeries, compVsMkt) || 0)).toFixed(3),
      note: 'corr 样本=伴生有报价且龙头有收益的交易日'
    },
    H3_pojue: {
      desc: '最高连板创 20 日新高(≥6 板=破局候选) → 市场前瞻(新周期?)与旧龙头 3 日(被放弃?);区分王位更替/高度自续',
      pojue_ge6: aggFwd(pojue),
      pojue_ge7: aggFwd(pojue7),
      swapHolder_王位更替: aggFwd(swapPojue),
      sameHolder_高度自续: aggFwd(samePojue),
      baseline_all_other: aggFwd(noPojue),
      sentiment_pojue3: sentAgg(pojueSent.f),
      sentiment_base: sentAgg(pojueSent.b),
      note: 'old3=破局前一日龙头未来3日;sentiment=破局后3日平均涨停家数/昨停溢价(新周期=情绪面转强的正确操作化)'
    }
  };

  /* ---- 11-27 盘面事实核对(视频具体陈述) ---- */
  function rawSeries(code) {
    const full = (/^(6|5|9)/.test(code) ? 'sh' : 'sz') + code;
    let C, F;
    try {
      C = readBin(path.join(QLIB, 'features', full, 'close.day.bin'));
      F = readBin(path.join(QLIB, 'features', full, 'factor.day.bin'));
    } catch (e) { return null; }
    const cal = dates;
    const get = (d) => {
      const di = cal.indexOf(d);
      if (di < 0) return null;
      const i = di - C.off;
      if (i < 0 || i >= C.arr.length) return null;
      const c = C.arr[i], f = F.arr[i];
      return (c > 0 && f > 0) ? c / f : null;
    };
    return get;
  }
  const facts = [];
  const claims = [
    { code: '002242', name: '九阳股份', d1: '2026-11-27', d0: '2026-11-26', claim: '收 42.15 (+0.60%),四连板后跳空跳水' },
    { code: '000530', name: '冰山冷热', d1: '2026-11-27', d0: '2026-11-26', claim: '收 10.66 (−5.66%)' },
    { code: '603960', name: '克来机电', d1: '2026-11-27', d0: '2026-11-26', claim: '六板 +10.02%,收 22.51' },
    { code: '002771', name: '真视通', d1: '2026-11-27', d0: '2026-11-26', claim: '+7.65%' },
    { code: '002579', name: '中京电子', d1: '2026-11-27', d0: '2026-11-26', claim: '+9.72%' }
  ];
  claims.forEach((c0) => {
    const g = rawSeries(c0.code);
    if (!g) { facts.push({ ...c0, ok: false, why: 'qlib 无该代码' }); return; }
    const p1 = g(c0.d1), p0 = g(c0.d0);
    if (!(p1 > 0) || !(p0 > 0)) { facts.push({ ...c0, ok: false, why: '当日无数据(停牌/缺行)' }); return; }
    const pct = (p1 / p0 - 1) * 100;
    facts.push({ ...c0, close: +p1.toFixed(2), pct: +pct.toFixed(2) });
  });
  // 连板数核对(截至 11-27)
  const streakOn = (code, d) => {
    const full = (/^(6|5|9)/.test(code) ? 'sh' : 'sz') + code;
    let C, F, A;
    try {
      C = readBin(path.join(QLIB, 'features', full, 'close.day.bin'));
      F = readBin(path.join(QLIB, 'features', full, 'factor.day.bin'));
      A = readBin(path.join(QLIB, 'features', full, 'adjclose.day.bin'));
    } catch (e) { return null; }
    const di = dates.indexOf(d);
    const i = di - C.off;
    if (i < 1 || i >= C.arr.length) return null;
    let s = 0;
    const band = E.limitChg(code);
    for (let k = i; k >= 1; k--) {
      const a = A.arr[k], pa = A.arr[k - 1];
      if (!(a > 0) || !(pa > 0)) break;
      if (a / pa - 1 >= band) s++; else break;
    }
    return s;
  };
  out.facts_1127 = {
    claims: facts,
    streaks: {
      九阳_002242_截至1127: streakOn('002242', '2026-11-27'),
      克来_603960_截至1127: streakOn('603960', '2026-11-27'),
      克来_截至1126: streakOn('603960', '2026-11-26')
    },
    market_1127: { zt: mh.zt[ND - 1], mktRet: mh.mktRet[ND - 1], up: mh.up[ND - 1], down: mh.down[ND - 1],
      note: '视频称「380 多家上涨」疑为口误/转写误差:当日全市场上涨 5387 家、涨停 468 家' }
  };

  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));

  /* ---------- 控制台 ---------- */
  const fmt = (s) => s && s.n ? ('n=' + s.n + ' 均' + (s.mean * 100).toFixed(2) + '% 中位' + (s.med * 100).toFixed(2) + '% 胜率' + Math.round(s.win * 100) + '%') : 'n=0';
  console.log('窗口 ' + out.window + ' | zt 三分位 P33=' + ztP33 + ' P67=' + ztP67);
  console.log('\n【H1 跷跷板:龙头当日收益分桶】');
  const H1 = out.H1_seesaw;
  Object.keys(H1.sameDay_byZt).forEach((k) => console.log('  ' + k + ':', fmt(H1.sameDay_byZt[k])));
  Object.keys(H1.sameDay_byPhase).forEach((k) => console.log('  ' + k + ':', fmt(H1.sameDay_byPhase[k])));
  Object.keys(H1.sameDay_byMktExtreme).forEach((k) => console.log('  ' + k + ':', fmt(H1.sameDay_byMktExtreme[k])));
  console.log('  corr(龙头,大盘) =', H1.corr_leader_mkt, '| corr(抱团股群,大盘) =', H1.crowd_vs_mkt_corr, '| 龙头配对超额 长阳', JSON.stringify(H1.leader_excess_byMktExtreme.changyang), '长阴', JSON.stringify(H1.leader_excess_byMktExtreme.changyin), '| P(继续板) 长阳', H1.leader_pBoard.changyang, '长阴', H1.leader_pBoard.changyin);
  console.log('  【H1c 趋势人气核心】同日 byZt:', JSON.stringify(H1.H1c_core.sameDay_byZt));
  console.log('    同日超额:', JSON.stringify(H1.H1c_core.sameDay_excess));
  console.log('    前瞻 byPhase:', JSON.stringify(H1.H1c_core.fwd_byPhase));
  console.log('  抱团股群(连板≥3)同日收益 by 大盘极端日:');
  Object.keys(H1.crowd_byMktExtreme).forEach((k) => console.log('    ' + k + ':', fmt(H1.crowd_byMktExtreme[k])));
  console.log('  前瞻:今日人气 → 明日龙头');
  Object.keys(H1.fwd_leader_byZt).forEach((k) => console.log('    ' + k + ':', fmt(H1.fwd_leader_byZt[k])));
  Object.keys(H1.fwd_leader_byPhase).forEach((k) => console.log('    ' + k + ':', fmt(H1.fwd_leader_byPhase[k])));
  console.log('\n【H2 伴生绑定】');
  console.log('  龙头跌≥3% 时伴生:', fmt(out.H2_companion.cond_leadDown_le3));
  console.log('  龙头涨≥3% 时伴生:', fmt(out.H2_companion.cond_leadUp_ge3));
  console.log('  11-27签名(龙头跌≥3%∧大盘涨≥1%)时伴生:', fmt(out.H2_companion.cond_1127qm));
  console.log('  corr(伴生,龙头) =', out.H2_companion.corr_comp_leader, '| corr(伴生,大盘) =', out.H2_companion.corr_comp_mkt);
  console.log('\n【H3 破局(高度创20日新高)】');
  console.log('  ≥6 板破局日 → 市场 f1', fmt(out.H3_pojue.pojue_ge6.f1), '| f3', fmt(out.H3_pojue.pojue_ge6.f3), '| f5', fmt(out.H3_pojue.pojue_ge6.f5));
  console.log('    旧龙头 3 日:', fmt(out.H3_pojue.pojue_ge6.old3), '(对照非破局日旧龙头', fmt(out.H3_pojue.baseline_all_other.old3) + ')');
  console.log('  ≥7 板严格版 → 市场 f1', fmt(out.H3_pojue.pojue_ge7.f1), '| f3', fmt(out.H3_pojue.pojue_ge7.f3));
  console.log('  破局后3日情绪面: 涨停', out.H3_pojue.sentiment_pojue3.zt3, '家 溢价', out.H3_pojue.sentiment_pojue3.prem3, '% | 对照: 涨停', out.H3_pojue.sentiment_base.zt3, '家 溢价', out.H3_pojue.sentiment_base.prem3, '%');
  console.log('  王位更替(新王≠旧王) → 旧龙头 3 日:', fmt(out.H3_pojue.swapHolder_王位更替.old3));
  console.log('  高度自续(旧王创新高) → 旧龙头 3 日:', fmt(out.H3_pojue.sameHolder_高度自续.old3));
  console.log('\n【11-27 盘面核对】');
  out.facts_1127.claims.forEach((f) => console.log('  ' + f.name + ' ' + (f.code) + ':', f.pct != null ? ('收 ' + f.close + ' (' + (f.pct >= 0 ? '+' : '') + f.pct.toFixed(2) + '%)') : f.why, '| 视频称:', f.claim));
  console.log('  连板: 九阳', out.facts_1127.streaks.九阳_002242_截至1127, '| 克来', out.facts_1127.streaks.克来_603960_截至1127, '(1126:', out.facts_1127.streaks.克来_截至1126 + ')');
  console.log('\ncrowd-evidence.json 写出,耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
}

main();
