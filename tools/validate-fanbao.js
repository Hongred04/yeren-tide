#!/usr/bin/env node
/* ============================================================
 * 《龙头首阴·断板反包战法》六筛验证(2026-11-28,二次审计后 v2)
 *
 * 战法口径(视频整理版):
 *   总口诀:断板看承接,反包看竞价。
 *   六筛:①江湖地位 ②良性首阴形态 ③爆量2~3倍 ④收盘不破昨日涨停日最低
 *         ⑤板块仍有涨停撑场 ⑥次日平开/小高开+竞价额≥昨日5%
 *   买点:次日盘中弱转强;放弃:天地板/跌停断板、次日低开低走、板块退潮
 *   止损:跌破断板日最低(开盘30分钟低点拿不到)
 *
 * 事件口径(v2 修正,首版的三个方法学漏洞):
 *   1. 断板日 D 必须**当日未涨停**——首版漏了,继续连板的日子混进样本
 *   2. 涨停带按日期分段:创业板 2020-08-24 前为 10%(首版按代码前缀恒
 *      19.8%,2017→2020.8 的创业板涨停全部漏判)
 *   3. 每桶带**同日横截面超额基线**(ev.js 方法论:事件收益 − 同期市场
 *      等权累计,配对 t)——首版只做组内对照没剔 β
 *   另增:「昨日=全市场最高连板持有者」严口径龙头桶(market-history.height)、
 *   大幅高开(>4%)对照组。
 *
 * 可执行口径:入场=次日开盘;开盘已低于止损线=实战不会买,计 skip;
 * 止损=断板日最低;一字跌停卖不出会使真实结果比模拟更差(偏乐观,注明)。
 * 数据不可代理(诚实边界):竞价成交额5%、盘中均价线/回踩、开盘30分钟低点、
 *   换手率上限(无流通股本历史)。前瞻窗口按有效交易日计(停牌自动顺延)。
 *
 * 用法: node tools/validate-fanbao.js [--full]
 * 输出: relay-data/fanbao-evidence.json + 控制台漏斗表
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

/* ---------- 引擎垫片(照抄 test-engine.js) ---------- */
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
const OUT = path.join(RD, 'fanbao-evidence.json');
const FULL = process.argv.indexOf('--full') >= 0;

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function median(a) { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); const n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; }
function pairedT(diffs) {
  const n = diffs.length;
  if (n < 8) return null;
  const m = mean(diffs);
  let v = 0;
  for (const d of diffs) v += (d - m) * (d - m);
  const sd = Math.sqrt(v / (n - 1));
  return sd > 0 ? m / (sd / Math.sqrt(n)) : null;
}
function readBin(p) {
  const b = fs.readFileSync(p);
  const f = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  return { off: f[0], arr: f.slice(1) };
}

/* ---------- 桶与统计 ---------- */
function newBucket() { return { ev: [] }; }
/* 事件字段:{oc, r1, r3, r5, m1, m3, m5, skip}  mK=同期市场等权累计 */
function aggBucket(bucket) {
  const all = bucket.ev;
  const taken = all.filter((x) => !x.skip);
  const stat = (list) => list.length ? ({
    n: list.length,
    mean: +mean(list).toFixed(4),
    med: +median(list).toFixed(4),
    win: +(list.filter((x) => x > 0).length / list.length).toFixed(3)
  }) : { n: 0, mean: null, med: null, win: null };
  const excess = (evKey, mKey) => {
    const diffs = all.filter((x) => !x.skip && x[evKey] != null && x[mKey] != null)
      .map((x) => x[evKey] - x[mKey]);
    if (diffs.length < 8) return { n: diffs.length, lift: null, t: null, win: null };
    const t = pairedT(diffs);
    return {
      n: diffs.length,
      lift: +mean(diffs).toFixed(4),
      t: t == null ? null : +t.toFixed(2),
      win: +(diffs.filter((x) => x > 0).length / diffs.length).toFixed(3)
    };
  };
  return {
    nTotal: all.length,
    nSkip: all.length - taken.length,
    oc: stat(taken.map((x) => x.oc)),
    stopR1: stat(taken.map((x) => x.r1)),
    stopR3: stat(taken.map((x) => x.r3)),
    stopR5: stat(taken.map((x) => x.r5)),
    lift1: excess('r1', 'm1'), lift3: excess('r3', 'm3'), lift5: excess('r5', 'm5'),
    d0R1: stat(all.map((x) => x.d0r1).filter((x) => x != null)),
    d0R3: stat(all.map((x) => x.d0r3).filter((x) => x != null)),
    d0R5: stat(all.map((x) => x.d0r5).filter((x) => x != null)),
    d0Lift1: excess('d0r1', 'm1'),
    d0Lift3: excess('d0r3', 'm3')
  };
}

/* 止损模拟:entry=open(T),stop=断板日最低(复权)。r.o/r.l/r.c 为复权字段。 */
function simWithStop(entry, stop, rows, t, horizon) {
  for (let k = 0; k < horizon; k++) {
    const r = rows[t + k];
    if (!r || !(r.l > 0)) return null;
    if (r.l <= stop) {
      const exit = Math.min(r.o > 0 ? r.o : stop, stop);
      return exit / entry - 1;
    }
    if (k === horizon - 1) return r.c / entry - 1;
  }
  return null;
}
/* 市场等权累计:mktRet[di+1 .. di+h] */
function mktCum(mh, di, h) {
  let p = 1;
  for (let k = 1; k <= h; k++) {
    const r = mh.mktRet[di + k];
    if (r == null) return null;
    p *= (1 + r);
  }
  return p - 1;
}

/* ---------- 主流程 ---------- */
function main() {
  const mh = readJson(path.join(RD, 'market-history.json'));
  const dates = mh.dates;
  const inst = fs.readFileSync(path.join(QLIB, 'instruments', 'all.txt'), 'utf8').trim().split('\n');
  const t0 = Date.now();

  const startYmd = FULL ? '2001-01-01' : '2017-01-01';
  const startIdx = dates.findIndex((d) => d >= startYmd);
  const CYB_20CM = dates.indexOf('2020-08-24');   // 创业板改 20% 的交易日
  const ztWin = [];
  for (let i = startIdx; i < dates.length; i++) if (mh.zt[i] > 0) ztWin.push(mh.zt[i]);
  ztWin.sort((a, b) => a - b);
  const ztP60 = ztWin[Math.floor(ztWin.length * 0.6)];
  const ztP40 = ztWin[Math.floor(ztWin.length * 0.4)];

  const B = {
    all: newBucket(), form: newBucket(), vol: newBucket(), hold: newBucket(),
    gap: newBucket(), gapStrict: newBucket(),
    abandoned: newBucket(), noVol: newBucket(), noHold: newBucket(),
    badGap: newBucket(), hiGap: newBucket(),           // v2:大幅高开对照(>4%)
    lmax: newBucket(), lmaxForm: newBucket()           // v2:昨日=全市场最高板
  };
  const streakBuckets = { s2: newBucket(), s3: newBucket(), s4: newBucket() };
  const volBuckets = { v15: newBucket(), v23: newBucket(), v35: newBucket(), v5: newBucket() };
  const regime = { strong: newBucket(), neutral: newBucket(), weak: newBucket() };
  let nCodes = 0;

  for (const line of inst) {
    const full = line.split('\t')[0].toLowerCase();
    const code = full.slice(2);
    const dir = path.join(QLIB, 'features', full);
    let C, F, O, H, L, V, A;
    try {
      C = readBin(path.join(dir, 'close.day.bin'));
      F = readBin(path.join(dir, 'factor.day.bin'));
      O = readBin(path.join(dir, 'open.day.bin'));
      H = readBin(path.join(dir, 'high.day.bin'));
      L = readBin(path.join(dir, 'low.day.bin'));
      V = readBin(path.join(dir, 'volume.day.bin'));
      A = readBin(path.join(dir, 'adjclose.day.bin'));
    } catch (e) { continue; }
    nCodes++;
    const isCYB = /^30/.test(code);
    const bandBase = isCYB ? 0.198 : E.limitChg(code);
    const bandOf = (di) => (isCYB && di < CYB_20CM) ? 0.098 : bandBase;
    const n = Math.min(C.arr.length, F.arr.length, O.arr.length, H.arr.length, L.arr.length, V.arr.length, A.arr.length);
    const rows = [];
    let valid = 0, streak = 0, prevAc = 0;
    for (let i = 0; i < n; i++) {
      const c = C.arr[i], f = F.arr[i], o = O.arr[i], h = H.arr[i], l = L.arr[i], v = V.arr[i], a = A.arr[i];
      if (!(c > 0) || !(f > 0) || !(a > 0)) { streak = 0; prevAc = 0; valid = 0; continue; }
      valid++;
      const inv = 1 / f;
      const di = C.off + i;
      const isLimit = prevAc > 0 && (a / prevAc - 1) >= bandOf(di);
      const prevStreak = streak;
      streak = (valid > 5 && isLimit) ? streak + 1 : 0;
      rows.push({ d: di, o: o * inv, h: h * inv, l: l * inv, c: c * inv, vol: v,
        ao: o > 0 ? o * inv : NaN, al: l > 0 ? l * inv : NaN, ac: a, streak: prevStreak });
      prevAc = a;
    }
    for (let j = 6; j < rows.length - 1; j++) {
      const D = rows[j], P = rows[j - 1];
      if (D.streak < 2) continue;                       // ①连板≥2(宽口径)
      if (!(P.ac > 0) || !(P.al > 0) || !(D.ac > 0) || !(D.ao > 0) || !(D.al > 0)) continue;
      const di = D.d;
      if (di < startIdx || di + 5 >= dates.length) continue;
      const band = bandOf(di);
      /* v2.1 修正:分类一律用原始价(hfq/raw 混用曾让形态/承接/缺口全部失真);
         涨停判定保留除权口径(adj 比率 = 交易所除权基准口径) */
      const pctAdj = P.ac > 0 ? D.ac / P.ac - 1 : 0;
      if (pctAdj >= band) continue;                     // 当日仍涨停=未断板,跳过
      const prevClose = P.c;
      const pct = D.c / prevClose - 1;
      let v5 = 0, vn = 0;
      for (let k = 1; k <= 5 && j - k >= 0; k++) { if (rows[j - k].vol > 0) { v5 += rows[j - k].vol; vn++; } }
      const vavg = vn ? v5 / vn : 0;
      const vr = vavg > 0 ? D.vol / vavg : 0;
      const limitDown = pct <= -band;
      const tiandiban = (D.h / prevClose - 1) >= band && pct <= -band;
      const touchedLimit = (D.h / prevClose - 1) >= band - 0.005;
      const yin = D.c < D.ao;
      const gaoKai = D.ao > prevClose;
      const formOK = !limitDown && !tiandiban && yin && (gaoKai || touchedLimit);
      const T = rows[j + 1];
      if (!T || !(T.ao > 0) || !(T.ac > 0)) continue;
      const fwd = [];
      let okFwd = true;
      for (let k = 1; k <= 5; k++) {
        const r = rows[j + k];
        if (!r || !(r.ac > 0) || !(r.ao > 0) || !(r.l > 0)) { okFwd = k >= 4; break; }
        fwd.push(r);
      }
      if (!okFwd || fwd.length < 4) continue;
      const entry = T.ao;
      const stopD = D.l;
      const skip = !(entry > stopD);
      const isLmax = mh.height[di - 1] === D.streak;    // v2:昨日=全市场最高连板持有者
      const mk = () => ({
        skip,
        oc: T.ac / entry - 1,
        r1: skip ? null : simWithStop(entry, stopD, fwd, 0, 1),
        r3: skip ? null : simWithStop(entry, stopD, fwd, 0, 3),
        r5: skip ? null : simWithStop(entry, stopD, fwd, 0, 5),
        m1: mktCum(mh, di, 1), m3: mktCum(mh, di, 3), m5: mktCum(mh, di, 5)
      });
      const e0 = mk();
      e0.d0r1 = simWithStop(D.c, stopD, fwd, 0, 1);   // 断板日原始收盘入场
      e0.d0r3 = simWithStop(D.c, stopD, fwd, 0, 3);
      e0.d0r5 = simWithStop(D.c, stopD, fwd, 0, 5);
      B.all.ev.push(e0);
      if (isLmax) B.lmax.ev.push(e0);
      if (limitDown || tiandiban) B.abandoned.ev.push(e0);
      if (!formOK) continue;
      B.form.ev.push(mk());
      const b = vr >= 5 ? volBuckets.v5 : vr >= 3 ? volBuckets.v35 : vr >= 2 ? volBuckets.v23 : vr >= 1.5 ? volBuckets.v15 : null;
      if (b) b.ev.push(mk()); else B.noVol.ev.push(mk());
      if (vr < 1.5) continue;
      if (vr < 2) continue;
      B.vol.ev.push(mk());
      if (D.c < P.l) { B.noHold.ev.push(mk()); continue; }   // 承接:原始收盘 ≥ 昨日原始最低
      B.hold.ev.push(mk());
      const gap = T.ao / D.c - 1;
      if (gap < -0.02) B.badGap.ev.push(mk());
      const e4 = mk();
      if (gap >= -0.02 && gap <= 0.04) B.gap.ev.push(e4);
      if (gap >= -0.01 && gap <= 0.03) B.gapStrict.ev.push(e4);
      if (gap > 0.04) B.hiGap.ev.push(e4);
      if (isLmax && gap >= -0.02 && gap <= 0.04) B.lmaxForm.ev.push(e4);
      const sb = D.streak >= 4 ? streakBuckets.s4 : D.streak === 3 ? streakBuckets.s3 : streakBuckets.s2;
      sb.ev.push(e4);
      const zt = mh.zt[di], prem = mh.prem[di];
      const rb = (zt >= ztP60 && prem != null && prem > 0) ? regime.strong
        : (zt <= ztP40 && prem != null && prem < 0) ? regime.weak : regime.neutral;
      rb.ev.push(e4);
    }
  }

  /* ---------- 汇总 ---------- */
  const out = {
    generated: new Date().toISOString().slice(0, 10),
    audit: 'v2(二次审计):断板日排除当日涨停、创业板分段带宽、横截面超额基线、市场最高板桶、高开对照',
    window: dates[startIdx] + ' → ' + dates[dates.length - 1],
    universe: 'investment_data 全市场 ' + nCodes + ' 只(含退市,新股前5个有效日跳过)',
    regimeBounds: { ztP60, ztP40 },
    entry: '次日开盘;skip=开盘已低于止损线(实战不买);止损=断板日最低',
    liftNote: 'lift=事件收益−同期市场等权累计(close-to-close 近似,与 ev.js 同口径)',
    funnel: {
      E0_all: aggBucket(B.all),
      E1_form: aggBucket(B.form),
      E2_vol2x: aggBucket(B.vol),
      E3_hold: aggBucket(B.hold),
      E4_gap: aggBucket(B.gap),
      E4_gapStrict: aggBucket(B.gapStrict)
    },
    controls: {
      abandoned_天地板跌停: aggBucket(B.abandoned),
      noVol_lt15x: aggBucket(B.noVol),
      noHold_破昨日最低: aggBucket(B.noHold),
      badGap_大幅低开: aggBucket(B.badGap),
      hiGap_大幅高开: aggBucket(B.hiGap)
    },
    leader: {
      lmax_昨日市场最高板: aggBucket(B.lmax),
      lmaxForm_最高板完整链: aggBucket(B.lmaxForm)
    },
    byStreak: { s2: aggBucket(streakBuckets.s2), s3: aggBucket(streakBuckets.s3), s4plus: aggBucket(streakBuckets.s4) },
    byVolRatio_形态承接后: { v15_2: aggBucket(volBuckets.v15), v2_3: aggBucket(volBuckets.v23), v3_5: aggBucket(volBuckets.v35), v5plus: aggBucket(volBuckets.v5) },
    byRegime: { strong: aggBucket(regime.strong), neutral: aggBucket(regime.neutral), weak: aggBucket(regime.weak) }
  };

  /* 板块撑场(筛⑤):仅 relay-data 概念窗口,方向性 */
  try {
    const pools = readJson(path.join(RD, 'ths-pools.json'));
    const bks = readJson(path.join(RD, 'bk-compact.json'));
    const KA = readJson(path.join(RD, 'klines-all.json'));
    const poolDays = Object.keys(pools).sort();
    const streakAt = (code, date) => {
      const rows = KA[code]; if (!rows) return 0;
      let i = rows.findIndex((r) => r[0] === date);
      if (i < 1) return 0;
      let s = 0;
      const bd = E.limitChg(code);
      while (i >= 1) { const pc = rows[i - 1][4]; if (pc > 0 && rows[i][4] / pc - 1 >= bd) { s++; i--; } else break; }
      return s;
    };
    const withStage = [], noStage = [];
    for (let d = 1; d < poolDays.length; d++) {
      const date = poolDays[d], prev = poolDays[d - 1];
      const members = {};
      (pools[prev] || []).forEach((x) => { members[x.code] = true; });
      const conceptOf = {};
      (bks[prev] || []).forEach((bk) => bk.codes.forEach((cd) => { conceptOf[cd] = bk.name; }));
      (bks[date] || []).forEach((bk) => bk.codes.forEach((cd) => { if (!conceptOf[cd]) conceptOf[cd] = bk.name; }));
      Object.keys(members).forEach((cd) => {
        if (pools[date] && pools[date].some((x) => x.code === cd)) return;
        const st = streakAt(cd, prev);
        if (st < 2) return;
        const rows = KA[cd]; if (!rows) return;
        const bi = rows.findIndex((r) => r[0] === date);
        if (bi < 0 || bi + 4 >= rows.length) return;
        const entry = rows[bi + 1][1];
        if (!(entry > 0)) return;
        const concept = conceptOf[cd];
        if (!concept) return;
        const mates = (pools[date] || []).filter((x) => x.code !== cd && conceptOf[x.code] === concept).length;
        ((mates >= 1 ? withStage : noStage)).push({
          r1: rows[bi + 1][4] / entry - 1,
          r3: rows[bi + 3][4] / entry - 1
        });
      });
    }
      const aggP = (list) => ({
      n: list.length,
      r1: list.length ? { n: list.length, mean: +mean(list.map((x) => x.r1)).toFixed(4), med: +median(list.map((x) => x.r1)).toFixed(4), win: +(list.filter((x) => x.r1 > 0).length / list.length).toFixed(3) } : null,
      r3: list.length ? { n: list.length, mean: +mean(list.map((x) => x.r3)).toFixed(4), med: +median(list.map((x) => x.r3)).toFixed(4), win: +(list.filter((x) => x.r3 > 0).length / list.length).toFixed(3) } : null
    });
    out.boardStage_61日概念窗口 = {
      note: '方向性检验:断板日同概念仍有涨停(撑场) vs 没有;未滤形态/量能,样本少',
      withStage: aggP(withStage), noStage: aggP(noStage)
    };
  } catch (e) {
    out.boardStage_61日概念窗口 = { error: String(e && e.message) };
  }

  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));

  /* ---------- 控制台 ---------- */
  const fmt = (s) => s && s.n ? ('n=' + s.n + ' 均' + (s.mean * 100).toFixed(2) + '% 中位' + (s.med * 100).toFixed(2) + '% 胜率' + Math.round(s.win * 100) + '%') : 'n=0';
  const fmtL = (x) => (x && x.lift != null) ? ('lift=' + (x.lift * 100).toFixed(2) + '% t=' + x.t + ' n=' + x.n) : '—';
  console.log('窗口 ' + out.window + ' | regime zt 分位 P60=' + ztP60 + ' P40=' + ztP40);
  const F = out.funnel;
  console.log('\n【漏斗:入场=次日开盘,止损=断板日最低;skip 不计交易】');
  console.log('E0 全部龙头断板(连板≥2)  总' + F.E0_all.nTotal + ' 跳' + F.E0_all.nSkip);
  console.log('  ', fmt(F.E0_all.stopR1), '| r3', fmt(F.E0_all.stopR3), '| 超额', fmtL(F.E0_all.lift1));
  console.log('E1 +良性首阴形态          ', fmt(F.E1_form.stopR1), '| r3', fmt(F.E1_form.stopR3), '| 超额', fmtL(F.E1_form.lift1));
  console.log('E2 +爆量≥2×               ', fmt(F.E2_vol2x.stopR1), '| r3', fmt(F.E2_vol2x.stopR3), '| 超额', fmtL(F.E2_vol2x.lift1));
  console.log('E3 +不破昨日涨停日最低    ', fmt(F.E3_hold.stopR1), '| r3', fmt(F.E3_hold.stopR3), '| 超额', fmtL(F.E3_hold.lift1));
  console.log('E4 +缺口-2%~+4%(完整链)  ', fmt(F.E4_gap.stopR1), '| r3', fmt(F.E4_gap.stopR3), '| 超额r1', fmtL(F.E4_gap.lift1), 'r3', fmtL(F.E4_gap.lift3));
  console.log('\n【同一事件集:断板日收盘入场(可执行,阴线买得到) vs 次日开盘入场】');
  console.log('断板日收盘买 r1', fmt(F.E0_all.d0R1), '| r3', fmt(F.E0_all.d0R3), '| r5', fmt(F.E0_all.d0R5));
  console.log('次日开盘买  r1 ', fmt(F.E0_all.stopR1), '| r3', fmt(F.E0_all.stopR3), '| r5', fmt(F.E0_all.stopR5));
  console.log('\n【龙头严口径(昨日=全市场最高连板持有者)】');
  console.log('断板全体', fmt(out.leader.lmax_昨日市场最高板.stopR1), '| r3', fmt(out.leader.lmax_昨日市场最高板.stopR3), '| 超额', fmtL(out.leader.lmax_昨日市场最高板.lift1));
  console.log('完整链  ', fmt(out.leader.lmaxForm_最高板完整链.stopR1), '| r3', fmt(out.leader.lmaxForm_最高板完整链.stopR3), '| 超额', fmtL(out.leader.lmaxForm_最高板完整链.lift1));
  console.log('\n【对照组】');
  const C2 = out.controls;
  console.log('放弃①天地板/跌停断板      ', fmt(C2.abandoned_天地板跌停.stopR1), '| 超额', fmtL(C2.abandoned_天地板跌停.lift1));
  console.log('形态过但量<1.5×           ', fmt(C2.noVol_lt15x.stopR1), '| 超额', fmtL(C2.noVol_lt15x.lift1));
  console.log('形态量过但破昨日最低      ', fmt(C2.noHold_破昨日最低.stopR1), '| 超额', fmtL(C2.noHold_破昨日最低.lift1));
  console.log('完整链前但大幅低开(<-2%)  ', fmt(C2.badGap_大幅低开.stopR1), '| 超额', fmtL(C2.badGap_大幅低开.lift1));
  console.log('完整链前但大幅高开(>4%)   ', fmt(C2.hiGap_大幅高开.stopR1), '| 超额', fmtL(C2.hiGap_大幅高开.lift1));
  console.log('\n【完整链分桶】');
  console.log('连板 2/3/≥4:', fmt(out.byStreak.s2.stopR1), '/', fmt(out.byStreak.s3.stopR1), '/', fmt(out.byStreak.s4plus.stopR1));
  console.log('量比 1.5-2/2-3/3-5/≥5:', fmt(out.byVolRatio_形态承接后.v15_2.stopR1), '/', fmt(out.byVolRatio_形态承接后.v2_3.stopR1), '/', fmt(out.byVolRatio_形态承接后.v3_5.stopR1), '/', fmt(out.byVolRatio_形态承接后.v5plus.stopR1));
  console.log('环境 强/中/弱:', fmt(out.byRegime.strong.stopR1), '/', fmt(out.byRegime.neutral.stopR1), '/', fmt(out.byRegime.weak.stopR1));
  if (out.boardStage_61日概念窗口 && out.boardStage_61日概念窗口.withStage) {
    const bs = out.boardStage_61日概念窗口;
    console.log('\n【筛⑤ 板块撑场(61日概念窗口,方向性)】');
    console.log('有撑场:', fmt(bs.withStage.r1), '| r3', fmt(bs.withStage.r3));
    console.log('无撑场:', fmt(bs.noStage.r1), '| r3', fmt(bs.noStage.r3));
  }
  console.log('\nfanbao-evidence.json 写出,耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
}

main();
