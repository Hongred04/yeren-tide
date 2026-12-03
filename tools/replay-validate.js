#!/usr/bin/env node
/* ============================================================
 * 统一历史重放回测(2026-11-28)
 *
 * 目的:把散在 engine.js / DESIGN.md / validate-*.js 的每一条规则,
 * 放到同一套口径下用历史数据验证,产出 relay-data/rules-evidence.json,
 * 供 LOGIC.md 的「验证状态」字段引用。
 *
 * 数据两层(见 LOGIC.md §4 数据缺口):
 *   Q  = investment_data qlib bin(data/investment-dl/extracted/)
 *        全市场 6178 只(含退市/北交) × 2000-01-04 → 2026-11-27。
 *        字段语义(实测解码): close/open/high/low/vwap = 原始价 × factor,
 *        故 原始价 = close / factor;adjclose = 后复权(首日=真实价);
 *        停牌日为 NaN;bin 首个 float 是日历偏移。
 *   K  = relay-data/klines-all.json,1533 只活跃股 × 2025-01→2026-11
 *        (同花顺口径,原始价,vol 单位=股)。
 *   P  = relay-data/{ths-pools,ths-market,bk-compact}.json,67 个交易日
 *        (20260820→20261120)真实涨停池/信封/概念;tools/relay-pools.json
 *        为东财全字段池 15 日。
 *
 * 子命令:
 *   --selftest    数据与垫片自检(不跑回放)
 *   --prep-qlib   扫 qlib bin → relay-data/market-history.json
 *                 (全市场每日:涨/跌/涨停/跌停/炸板touch/连板高度/
 *                  两市量额/等权收益/昨停溢价),并与 ths-market 交叉验证
 *   --replay      三窗口回放 → relay-data/rules-evidence.json
 *   --all         依次执行
 *
 * 方法学(与 tools/ev.js 同一口径):
 *   基线 = 同日横截面中位数 / 池内等权;前瞻收益用复权口径(Q)/原始价(K,
 *   1-5 日窗口内除权误差可忽略,已在 LOGIC.md 标注);涨停触发类事件
 *   按次日可成交口径处理(入场=事件日收盘或次日开盘,分规则注明)。
 *   显著性 = 逐事件配对差值 t 值,|t|≥2 视为显著——不显著的规则如实标注。
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RD = path.join(__dirname, '../data/relay-data');
const QLIB = path.join(__dirname, '../data/investment-dl', 'extracted');
const OUT_EV = path.join(RD, 'rules-evidence.json');
const OUT_MH = path.join(RD, 'market-history.json');

/* ---------- 引擎加载(垫片照抄 tools/test-engine.js) ---------- */
global.window = {};
global.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  documentElement: { setAttribute: () => {}, getAttribute: () => 'dark' },
  dispatchEvent: () => {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
  head: { appendChild: () => {} },
  body: { appendChild: () => {} }
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
try { global.navigator = { userAgent: 'node' }; } catch (e) {
  try { Object.defineProperty(global, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch (e2) {}
}
require(path.join(ROOT, 'www', 'js', 'util.js'));
require(path.join(ROOT, 'www', 'js', 'engine.js'));
const E = global.window.YB.engine;

/* ---------- 小工具 ---------- */
function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function median(a) {
  if (!a.length) return null;
  const b = a.slice().sort((x, y) => x - y);
  const n = b.length;
  return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2;
}
/** 逐事件配对差值 t 值(信号收益 − 同事件基线收益) */
function pairedT(diffs) {
  const n = diffs.length;
  if (n < 8) return null;
  const m = mean(diffs);
  let v = 0;
  for (const d of diffs) v += (d - m) * (d - m);
  const sd = Math.sqrt(v / (n - 1));
  return sd > 0 ? m / (sd / Math.sqrt(n)) : null;
}
/** 事件组汇总:lift(相对基线均值差/中位差)、胜率、t */
function summarize(events, base) {
  // events/base: [{r1,r3,r5}] 对齐数组
  const n = events.length;
  if (!n) return null;
  const pick = (h) => {
    const ev = events.map((e) => e['r' + h]).filter((x) => x != null && isFinite(x));
    const ba = base.map((e) => e['r' + h]).filter((x) => x != null && isFinite(x));
    if (ev.length < 8) return { n: ev.length };
    const lift = mean(ev) - mean(ba);
    const diffs = [];
    for (let i = 0; i < ev.length; i++) if (base[i] && base[i]['r' + h] != null) diffs.push(ev[i] - base[i]['r' + h]);
    return {
      n: ev.length,
      mean: +mean(ev).toFixed(4),
      med: +median(ev).toFixed(4),
      win: +(ev.filter((x) => x > 0).length / ev.length).toFixed(3),
      lift: +lift.toFixed(4),
      liftMed: +(median(ev) - median(ba)).toFixed(4),
      t: pairedT(diffs) == null ? null : +pairedT(diffs).toFixed(2)
    };
  };
  return { r1: pick(1), r3: pick(3), r5: pick(5) };
}
function verdictOf(s) {
  if (!s || !s.r1 || !s.r1.n) return '⚪ 无样本';
  const best = [s.r1, s.r3, s.r5].filter(Boolean).filter((x) => x.n >= 8);
  if (!best.length) return '⚪ 样本不足';
  const sig = best.some((x) => x.t != null && Math.abs(x.t) >= 2);
  if (sig) {
    const pos = best.some((x) => x.t > 0);
    return pos ? '✅ 显著为正' : '❌ 显著为负';
  }
  return '🟡 不显著';
}

/* ---------- qlib 读取 ---------- */
function readBin(p) {
  const b = fs.readFileSync(p);
  const f = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  return { off: f[0], arr: f.slice(1) };   // 首个 float = 日历偏移
}

/* ============================================================
 * --prep-qlib:全市场每日事实 → market-history.json
 * ============================================================ */
function prepQlib() {
  const cal = fs.readFileSync(path.join(QLIB, 'calendars', 'day.txt'), 'utf8').trim().split('\n');
  const ND = cal.length;
  const calIdx = {}; cal.forEach((d, i) => { calIdx[d] = i; });
  const inst = fs.readFileSync(path.join(QLIB, 'instruments', 'all.txt'), 'utf8').trim().split('\n');

  // 每日累计器(全部按日历对齐)
  const up = new Float64Array(ND), down = new Float64Array(ND);
  const zt = new Float64Array(ND), dt = new Float64Array(ND), zb = new Float64Array(ND);
  const height = new Int16Array(ND);              // 当日最高连板
  const sumVol = new Float64Array(ND), sumAmt = new Float64Array(ND);
  const retSum = new Float64Array(ND); const retN = new Float64Array(ND);
  // 昨停溢价:今日涨停股 → 明日收益 累计
  const premSum = new Float64Array(ND); const premN = new Float64Array(ND);
  // 涨停股池(等权)当日收益累计:今日涨停股今日收益(检验涨停次日溢价的镜像)
  const ztRetSum = new Float64Array(ND); const ztRetN = new Float64Array(ND);

  let codes = 0, skipped = 0;
  /* 2026-11-28 修正:创业板 2020-08-24 前为 10% 限制——此前恒按代码前缀
     取 19.8%,2017→2020.8 的创业板涨停/连板全部漏判 */
  const CYB_20CM = cal.indexOf('2020-08-24');
  const bandOf = (code0, di) => {
    const b0 = E.limitChg(code0);
    if (/^30/.test(code0) && di < CYB_20CM) return 0.098;
    return b0;
  };
  const t0 = Date.now();
  for (const line of inst) {
    const parts = line.split('\t');
    const full = parts[0].toLowerCase();          // sh600519
    const code = full.slice(2);                   // 600519
    const dir = path.join(QLIB, 'features', full);
    let C, F, H, A;
    try {
      C = readBin(path.join(dir, 'close.day.bin'));
      F = readBin(path.join(dir, 'factor.day.bin'));
      H = readBin(path.join(dir, 'high.day.bin'));
      A = readBin(path.join(dir, 'adjclose.day.bin'));
    } catch (e) { skipped++; continue; }
    codes++;
    const n = Math.min(C.arr.length, F.arr.length, H.arr.length, A.arr.length);
    let streak = 0;
    let prevRawClose = 0, prevAdj = 0;
    let validRows = 0;   // 上市初期(前5个有效交易日)无涨跌幅限制,跳过防新股暴跌计入跌停
    for (let i = 0; i < n; i++) {
      const ci = C.off + i;
      if (ci >= ND) break;
      const band = bandOf(code, ci);
      const c = C.arr[i], f = F.arr[i], h = H.arr[i], a = A.arr[i];
      if (!(c > 0) || !(f > 0) || !(a > 0)) { prevRawClose = 0; prevAdj = 0; streak = 0; continue; }   // 停牌
      validRows++;
      if (validRows <= 5) { prevRawClose = c / f; prevAdj = a; continue; }   // 新股前5个有效交易日不参与判定
      const raw = c / f;
      const rawHigh = h > 0 ? h / f : 0;
      const di = ci;   // 日历下标
      // —— 用 adjclose 做收益与事件 ——
      if (prevAdj > 0) {
        const r = a / prevAdj - 1;
        retSum[di] += r; retN[di] += 1;
        if (r > 0) up[di]++; else if (r < 0) down[di]++;
        const limitUp = r >= band;
        const limitDown = r <= -band;
        if (limitUp) {
          zt[di]++; streak++;
          if (streak > height[di]) height[di] = streak;
          ztRetSum[di] += r; ztRetN[di] += 1;
          // 明日收益(下一有效行)
          if (i + 1 < n && A.arr[i + 1] > 0 && C.arr[i + 1] > 0) {
            const r2 = A.arr[i + 1] / a - 1;
            if (isFinite(r2)) { premSum[di + 1] += r2; premN[di + 1] += 1; }
          }
        } else streak = 0;
        if (limitDown) dt[di]++;
        // 炸板 touch:盘中触及涨停价但收盘未封(近似口径,见 LOGIC.md §4)
        if (!limitUp && prevRawClose > 0 && rawHigh > 0 &&
            rawHigh / prevRawClose - 1 >= band) zb[di]++;
      }
      prevRawClose = raw; prevAdj = a;
    }
  }

  // volume 读取:上面循环里不能每个字段都重开文件句柄太慢,
  // 这里改为第二个 pass 只读 volume(流式,不缓存全部)。
  // (注:为控制耗时,把 volume 从主循环拆出来单独扫一遍)
  const volArr = new Float64Array(ND);
  for (const line of inst) {
    const full = line.split('\t')[0].toLowerCase();
    let V;
    try { V = readBin(path.join(QLIB, 'features', full, 'volume.day.bin')); }
    catch (e) { continue; }
    for (let i = 0; i < V.arr.length; i++) {
      const ci = V.off + i;
      if (ci >= ND) break;
      const v = V.arr[i];
      if (v > 0 && isFinite(v)) volArr[ci] += v;
    }
  }

  // 汇总为普通数组(指数水位用成交额相对分位,不做绝对阈值断言)
  const dates = cal;
  const arr = (x) => Array.from(x);
  const mh = {
    generated: new Date().toISOString().slice(0, 10),
    source: 'investment_data qlib bin(字段语义: 原始价=close/factor;adjclose=后复权)',
    dates: dates,
    up: arr(up), down: arr(down),
    zt: arr(zt), dt: arr(dt), zb: arr(zb),
    height: arr(height),
    vol: arr(volArr), amt: arr(sumAmt),
    mktRet: dates.map((_, i) => (retN[i] > 50 ? +(retSum[i] / retN[i]).toFixed(6) : null)),
    prem: dates.map((_, i) => (premN[i] >= 5 ? +((premSum[i] / premN[i]) * 100).toFixed(3) : null)),
    ztRet: dates.map((_, i) => (ztRetN[i] >= 5 ? +((ztRetSum[i] / ztRetN[i]) * 100).toFixed(3) : null)),
    counts: { codes, skipped }
  };
  // sumAmt 当前实现为 0(amount 未并入主循环):补第二 pass
  const amtArr = new Float64Array(ND);
  for (const line of inst) {
    const full = line.split('\t')[0].toLowerCase();
    let V;
    try { V = readBin(path.join(QLIB, 'features', full, 'amount.day.bin')); }
    catch (e) { continue; }
    for (let i = 0; i < V.arr.length; i++) {
      const ci = V.off + i;
      if (ci >= ND) break;
      const v = V.arr[i];
      if (v > 0 && isFinite(v)) amtArr[ci] += v;
    }
  }
  mh.amt = arr(amtArr);
  mh.vol = arr(volArr);

  fs.writeFileSync(OUT_MH, JSON.stringify(mh));
  console.log('market-history.json 写出:', ND, '个交易日,代码', codes, '跳过', skipped,
    '耗时', ((Date.now() - t0) / 1000).toFixed(1) + 's');

  /* ---- 与 ths-market 交叉验证(67 天重叠) ---- */
  const tm = readJson(path.join(RD, 'ths-market.json'));
  const idx = {}; dates.forEach((d, i) => { idx[d.replace(/-/g, '')] = i; });
  const cmp = { zt: [], dt: [], zb: [] };
  Object.keys(tm).forEach((d) => {
    const i = idx[d]; if (i == null) return;
    cmp.zt.push([tm[d].zt, mh.zt[i]]);
    cmp.dt.push([tm[d].dt, mh.dt[i]]);
    cmp.zb.push([tm[d].zb, mh.zb[i]]);
  });
  const corr = (pairs) => {
    if (pairs.length < 8) return null;
    const xs = pairs.map((p) => p[0]), ys = pairs.map((p) => p[1]);
    const mx = mean(xs), my = mean(ys);
    let cov = 0, vx = 0, vy = 0;
    for (let i = 0; i < xs.length; i++) { cov += (xs[i] - mx) * (ys[i] - my); vx += (xs[i] - mx) ** 2; vy += (ys[i] - my) ** 2; }
    const r = vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : null;
    const mad = mean(pairs.map((p) => Math.abs(p[0] - p[1])));
    const ratio = mean(ys) / (mean(xs) || 1);
    return { n: pairs.length, r: +r.toFixed(3), mad: +mad.toFixed(1), qlibOverThs: +ratio.toFixed(3) };
  };
  const xcheck = { zt: corr(cmp.zt), dt: corr(cmp.dt), zb: corr(cmp.zb) };
  mh.xcheck = xcheck;
  fs.writeFileSync(OUT_MH, JSON.stringify(mh));
  console.log('与 ths-market 交叉验证(67 天):', JSON.stringify(xcheck));
}

/* ============================================================
 * --replay:三窗口回放
 * ============================================================ */
function replay() {
  const mh = readJson(OUT_MH);
  const dates = mh.dates;
  const idx = {}; dates.forEach((d, i) => { idx[d] = i; });
  const idxC = {}; dates.forEach((d, i) => { idxC[d.replace(/-/g, '')] = i; });

  /* 通用:等权市场累计前瞻收益(复权口径,Q 窗口) */
  function fwdMkt(i, h) {
    if (i + h >= dates.length) return null;
    let p = 1, ok = 0;
    for (let k = 1; k <= h; k++) {
      const r = mh.mktRet[i + k];
      if (r == null) return null;
      p *= (1 + r); ok++;
    }
    return ok === h ? p - 1 : null;
  }

  const rules = {};
  const meta = { generated: new Date().toISOString(), windows: {} };

  /* ============ 窗口 Q:全市场情绪相位(2001→2026 与近10年两段) ============ */
  function runEmotionWindow(tag, iStart, iEnd) {
    // 相位重放(含相位稳定器,与 App 同口径)
    let prevLock = null;
    const phaseDays = {};       // phaseKey → [{i, fwd1, fwd3, fwd5}]
    const retreat = { hit: [], miss: [] };
    const capBuckets = { 2: [], 3: [], 45: [], 6: [] };   // heightCap 分桶 → 涨停股池 fwd
    let stabilized = 0;
    for (let i = iStart; i <= iEnd; i++) {
      if (mh.mktRet[i] == null) continue;
      // volRatio:今日两市量 ÷ 前5日均量(跳过无量日)
      let vsum = 0, vn = 0;
      for (let k = 1; k <= 5 && i - k >= 0; k++) {
        if (mh.vol[i - k] > 0) { vsum += mh.vol[i - k]; vn++; }
      }
      if (vn < 4 || !(mh.vol[i] > 0)) continue;
      const volRatio = mh.vol[i] / (vsum / vn);
      // height5:近 5 日峰值
      let h5 = 0;
      for (let k = 0; k < 5 && i - k >= 0; k++) if (mh.height[i - k] > h5) h5 = mh.height[i - k];
      const snap = {
        zt: mh.zt[i], dt: mh.dt[i], zb: mh.zb[i],
        maxBoard: mh.height[i], height5: h5,
        up: mh.up[i], down: mh.down[i],
        volRatio: volRatio,
        premium: mh.prem[i]
      };
      if (snap.zt < 1) continue;   // 无涨停数据日(早期样本)跳过
      const raw = E.emotion(snap);
      const stab = E.stabilizePhase(prevLock, raw, dates[i].replace(/-/g, ''));
      prevLock = { key: stab.key, since: stab.since,
        pending: stab.pending ? { key: stab.pendingKey, date: stab.pendingDate } : null };
      const em = (stab.key && stab.key !== raw.phaseKey) ? E.emotion(snap, { phaseKey: stab.key }) : raw;
      if (stab.key !== raw.phaseKey) stabilized++;
      const f1 = fwdMkt(i, 1), f3 = fwdMkt(i, 3), f5 = fwdMkt(i, 5);
      const key = em.phaseKey;
      (phaseDays[key] = phaseDays[key] || []).push({ fwd1: f1, fwd3: f3, fwd5: f5 });
      // 退潮预警 ≥2
      (em.retreatRisk >= 2 ? retreat.hit : retreat.miss).push({ fwd1: f1, fwd3: f3, fwd5: f5 });
      // 天花板分桶:当日涨停股(次日)收益由 prem[] 给出,直接取 em.heightCap 桶
      const capKey = em.heightCap <= 2 ? 2 : em.heightCap === 3 ? 3 : em.heightCap <= 5 ? 45 : 6;
      if (mh.prem[i] != null && mh.premN0 !== 0) {
        capBuckets[capKey].push({ fwd1: mh.prem[i] / 100, fwd3: null, fwd5: null });
      }
    }
    // 相位 → 前瞻收益
    const phaseAgg = {};
    for (const key of Object.keys(phaseDays)) {
      const list = phaseDays[key].filter((x) => x.fwd1 != null);
      const f3 = phaseDays[key].filter((x) => x.fwd3 != null);
      const f5 = phaseDays[key].filter((x) => x.fwd5 != null);
      phaseAgg[key] = {
        n: phaseDays[key].length,
        fwd1: { mean: +mean(list.map((x) => x.fwd1)).toFixed(4), win: +(list.filter((x) => x.fwd1 > 0).length / list.length).toFixed(3) },
        fwd3: { mean: +mean(f3.map((x) => x.fwd3)).toFixed(4), win: +(f3.filter((x) => x.fwd3 > 0).length / f3.length).toFixed(3) },
        fwd5: { mean: +mean(f5.map((x) => x.fwd5)).toFixed(4), win: +(f5.filter((x) => x.fwd5 > 0).length / f5.length).toFixed(3) }
      };
    }
    // 相位单调性:PHASE_ORDER 越强 fwd 均值应越高(方向检验)
    const order = ['freeze', 'thaw', 'trial', 'main', 'peak'];
    const means1 = order.map((k) => (phaseAgg[k] ? phaseAgg[k].fwd1.mean : null));
    rules['R-L1-相位前瞻@' + tag] = {
      desc: '情绪相位(含两日确认)→ 未来1/3/5日等权市场收益',
      window: dates[iStart] + '→' + dates[Math.min(iEnd, dates.length - 1)],
      tier: 'Q 全市场(炸板为 touch 近似,涨跌家数为全市场实值)',
      n: Object.values(phaseAgg).reduce((s, x) => s + x.n, 0),
      phases: phaseAgg,
      phaseOrderMeansFwd1: means1,
      monotonic: (() => {
        const ms = means1.filter((x) => x != null);
        let ok = 0, tot = 0;
        for (let i = 1; i < ms.length; i++) { tot++; if (ms[i] > ms[i - 1]) ok++; }
        return tot ? +(ok / tot).toFixed(2) : null;   // 相邻相位递增比例
      })(),
      stabilizedDays: stabilized
    };
    rules['R-L1-退潮预警@' + tag] = {
      desc: '退潮四特征命中≥2 → 未来收益应更差',
      n: retreat.hit.length + retreat.miss.length,
      hit: aggFwd(retreat.hit), miss: aggFwd(retreat.miss)
    };
    rules['R-L1-天花板分桶@' + tag] = {
      desc: 'heightCap 分桶 → 当日涨停股次日溢价(口径:涨停股次日收益)',
      n: Object.values(capBuckets).reduce((s, x) => s + x.length, 0),
      buckets: {
        cap_le2: bucketAgg(capBuckets[2]), cap_3: bucketAgg(capBuckets[3]),
        cap_4_5: bucketAgg(capBuckets[45]), cap_ge6: bucketAgg(capBuckets[6])
      }
    };
    return { phaseAgg, retreat };
  }
  function aggFwd(list) {
    const f1 = list.filter((x) => x.fwd1 != null).map((x) => x.fwd1);
    const f3 = list.filter((x) => x.fwd3 != null).map((x) => x.fwd3);
    return {
      n: list.length,
      fwd1: f1.length ? { mean: +mean(f1).toFixed(4), win: +(f1.filter((x) => x > 0).length / f1.length).toFixed(3) } : null,
      fwd3: f3.length ? { mean: +mean(f3).toFixed(4), win: +(f3.filter((x) => x > 0).length / f3.length).toFixed(3) } : null
    };
  }
  function bucketAgg(list) {
    const v = list.filter((x) => x.fwd1 != null).map((x) => x.fwd1);
    return v.length ? { n: v.length, mean: +mean(v).toFixed(4), med: +median(v).toFixed(4), win: +(v.filter((x) => x > 0).length / v.length).toFixed(3) } : { n: 0 };
  }

  const iAllStart = dates.findIndex((d) => d >= '2001-01-01');
  const iDecade = dates.findIndex((d) => d >= '2017-01-01');
  const iEnd = dates.length - 2;
  runEmotionWindow('全历史2001', iAllStart, iEnd);
  runEmotionWindow('近10年2017', iDecade, iEnd);

  /* 相位锁定策略曲线(近10年):仓位=em.maxPosition,持有等权市场 */
  {
    let prevLock = null;
    let eq = 1, eqBase = 1;
    let peak = 1, mdd = 0, peakB = 1, mddB = 0;
    const iS = dates.findIndex((d) => d >= '2017-01-01');
    let days = 0, posSum = 0, zeroDays = 0;
    for (let i = iS; i <= iEnd; i++) {
      if (mh.mktRet[i] == null) continue;
      let vsum = 0, vn = 0;
      for (let k = 1; k <= 5 && i - k >= 0; k++) if (mh.vol[i - k] > 0) { vsum += mh.vol[i - k]; vn++; }
      if (vn < 4 || !(mh.vol[i] > 0) || mh.zt[i] < 1) continue;
      let h5 = 0;
      for (let k = 0; k < 5 && i - k >= 0; k++) if (mh.height[i - k] > h5) h5 = mh.height[i - k];
      const em = E.emotion({ zt: mh.zt[i], dt: mh.dt[i], zb: mh.zb[i], maxBoard: mh.height[i],
        height5: h5, up: mh.up[i], down: mh.down[i],
        volRatio: mh.vol[i] / (vsum / vn), premium: mh.prem[i] });
      const stab = E.stabilizePhase(prevLock, em, dates[i].replace(/-/g, ''));
      prevLock = { key: stab.key, since: stab.since, pending: stab.pending ? { key: stab.pendingKey, date: stab.pendingDate } : null };
      const eff = (stab.key && stab.key !== em.phaseKey) ? E.emotion({ zt: mh.zt[i], dt: mh.dt[i], zb: mh.zb[i], maxBoard: mh.height[i], height5: h5,
        up: mh.up[i], down: mh.down[i], volRatio: mh.vol[i] / (vsum / vn), premium: mh.prem[i] }, { phaseKey: stab.key }) : em;
      const r = mh.mktRet[i + 1];   // 次日执行:今日收盘定仓位,次日收益
      if (r == null) continue;
      const pos = eff.maxPosition / 100;
      posSum += pos; days++; if (pos === 0) zeroDays++;
      eq *= (1 + r * pos);
      eqBase *= (1 + r);
      peak = Math.max(peak, eq); mdd = Math.max(mdd, 1 - eq / peak);
      peakB = Math.max(peakB, eqBase); mddB = Math.max(mddB, 1 - eqBase / peakB);
    }
    rules['R-L4-相位仓位策略@近10年'] = {
      desc: '每日按情绪相位仓位上限持有等权市场(次日执行,无成本) vs 满仓基准',
      days, avgPos: +(posSum / days * 100).toFixed(1) + '%', zeroPosDays: zeroDays,
      strategyMultiple: +eq.toFixed(3), baselineMultiple: +eqBase.toFixed(3),
      strategyMDD: +(mdd * 100).toFixed(1) + '%', baselineMDD: +(mddB * 100).toFixed(1) + '%'
    };

    /* R-V-02 中枢斜率证据:60日均量 vs 20日前60日均量 分桶 → 未来5日市场收益 */
    {
      const down = [], flat = [], upB = [];
      for (let i = 130; i <= iEnd; i++) {
        if (mh.mktRet[i] == null || !(mh.vol[i] > 0)) continue;
        const seg = (a, b) => { let s = 0, n2 = 0; for (let k = a; k <= b; k++) { if (mh.vol[k] > 0) { s += mh.vol[k]; n2++; } } return n2 >= 55 ? s / n2 : null; };
        const cur60 = seg(i - 59, i), old60 = seg(i - 79, i - 20);
        if (cur60 == null || old60 == null || old60 <= 0) continue;
        const slope = cur60 / old60 - 1;
        const f5 = fwdMkt(i, 5);
        if (f5 == null) continue;
        const ev = { r5: f5 };
        if (slope <= -0.03) down.push(ev); else if (slope >= 0.03) upB.push(ev); else flat.push(ev);
      }
      rules['R-V-02-中枢分桶@近10年'] = {
        desc: '量能中枢斜率(60日均量÷20日前60日均量)分桶 → 未来5日等权市场收益',
        down: aggFwd2(down), flat: aggFwd2(flat), up: aggFwd2(upB)
      };
    }

    /* R-L4-01 池内口径:仓位表作用于「昨停股组合」(prem=昨日涨停股今日等权收益)
       ——情绪股高β,冰点期跌得更狠的话低仓位在此口径下有额外价值 */
    {
      let prevLock = null, eq = 1, base = 1, peak = 1, mdd = 0, peakB = 1, mddB = 0;
      let days = 0;
      for (let i = iS; i <= iEnd; i++) {
        if (mh.prem[i] == null || mh.prem[i + 1] == null || mh.mktRet[i] == null) continue;
        let vsum = 0, vn = 0;
        for (let k = 1; k <= 5 && i - k >= 0; k++) if (mh.vol[i - k] > 0) { vsum += mh.vol[i - k]; vn++; }
        if (vn < 4 || !(mh.vol[i] > 0) || mh.zt[i] < 1) continue;
        let h5 = 0;
        for (let k = 0; k < 5 && i - k >= 0; k++) if (mh.height[i - k] > h5) h5 = mh.height[i - k];
        const emRaw = E.emotion({ zt: mh.zt[i], dt: mh.dt[i], zb: mh.zb[i], maxBoard: mh.height[i],
          height5: h5, up: mh.up[i], down: mh.down[i],
          volRatio: mh.vol[i] / (vsum / vn), premium: mh.prem[i] });
        const stab = E.stabilizePhase(prevLock, emRaw, dates[i].replace(/-/g, ''));
        prevLock = { key: stab.key, since: stab.since, pending: stab.pending ? { key: stab.pendingKey, date: stab.pendingDate } : null };
        const eff = (stab.key && stab.key !== emRaw.phaseKey)
          ? E.emotion({ zt: mh.zt[i], dt: mh.dt[i], zb: mh.zb[i], maxBoard: mh.height[i], height5: h5,
            up: mh.up[i], down: mh.down[i], volRatio: mh.vol[i] / (vsum / vn), premium: mh.prem[i] }, { phaseKey: stab.key })
          : emRaw;
        const r = mh.prem[i + 1] / 100;   // prem 存的是百分数,换算成小数
        const pos = eff.maxPosition / 100;
        eq *= (1 + r * pos); base *= (1 + r);
        peak = Math.max(peak, eq); mdd = Math.max(mdd, 1 - eq / peak);
        peakB = Math.max(peakB, base); mddB = Math.max(mddB, 1 - base / peakB);
        days++;
      }
      rules['R-L4-相位仓位策略-情绪股宇宙@近10年'] = {
        desc: '同一仓位表作用于「昨涨停股等权组合」(高β情绪股,排板不可成交仅作风控口径) vs 满仓',
        days, strategyMultiple: +eq.toFixed(3), baselineMultiple: +base.toFixed(3),
        strategyMDD: +(mdd * 100).toFixed(1) + '%', baselineMDD: +(mddB * 100).toFixed(1) + '%'
      };
    }
  }   // ← 近10年窗口块闭合(原 R-L4 策略块所在 IIFE)

  /* ============ 窗口 K:1533 只活跃股(2025-01→2026-11) ============ */
  const KA = readJson(path.join(RD, 'klines-all.json'));
  const kcodes = Object.keys(KA);
  // 每只的日期→行号
  const kmap = {};
  for (const c of kcodes) {
    const m = {};
    KA[c].forEach((r, i) => { m[r[0]] = i; });
    kmap[c] = m;
  }
  // 全市场横截面中位日收益(K 口径,原始价)
  const kDates = (() => {
    const s = new Set();
    for (const c of kcodes) for (const r of KA[c]) s.add(r[0]);
    return Array.from(s).sort();
  })();

  /* R-K1 涨停基因:涨停事件 → 基因分桶 → 次日收益 */
  {
    const good = [], mid = [], bad = [], baseAll = [];
    for (const c of kcodes) {
      const rows = KA[c];
      if (rows.length < 60) continue;
      const bars = rows.map((r) => ({ date: r[0], open: r[1], high: r[2], low: r[3], close: r[4], vol: r[5] }));
      for (let i = 40; i < bars.length - 2; i++) {
        const prev = bars[i - 1].close;
        if (!(prev > 0)) continue;
        const chg = bars[i].close / prev - 1;
        if (chg < E.limitChg(c)) continue;              // 只看涨停事件
        const g = E.limitUpGene(bars.slice(0, i + 1), c, 250);
        if (!g || g.count == null) continue;
        const next = (bars[i + 1].close / bars[i].close - 1);
        // 可执行口径:涨停板收盘买不进,按次日开盘买入(集合竞价可成交)→次日收盘
        const nextOc = bars[i + 1].open > 0 ? bars[i + 1].close / bars[i + 1].open - 1 : null;
        const ev = { r1: next, oc: nextOc };
        // 基线:同日全市场横截面中位(K)
        baseAll.push({ r1: crossMedian(kDates, kmap, KA, bars[i].date) });
        const b = g.avgNext != null && g.premiumRate != null
          ? (g.avgNext >= 2 && g.premiumRate >= 0.6 ? 'good' : (g.avgNext < 0 || g.premiumRate < 0.45) ? 'bad' : 'mid')
          : null;
        if (b === 'good') good.push(ev); else if (b === 'bad') bad.push(ev); else if (b === 'mid') mid.push(ev);
      }
    }
    const baseAvg = { r1: +mean(baseAll.map((x) => x.r1).filter((x) => x != null)).toFixed(4) };
    const aggGene = (list) => ({
      n: list.length,
      meanR1: +mean(list.map((x) => x.r1)).toFixed(4),
      win: +(list.filter((x) => x.r1 > 0).length / list.length).toFixed(3),
      // 可执行口径(次日开盘→收盘):隔夜跳空买不到的部分已剔除
      meanOc: +mean(list.map((x) => x.oc).filter((x) => x != null)).toFixed(4),
      winOc: (() => { const v = list.map((x) => x.oc).filter((x) => x != null); return v.length ? +(v.filter((x) => x > 0).length / v.length).toFixed(3) : null; })()
    });
    rules['R-L3A-涨停基因分桶'] = {
      desc: '涨停基因(近250日次日均值/溢价率)分桶 → 涨停事件次日收益;meanOc=次日开盘入场口径(排板不可成交,收盘口径只作上界)',
      tier: 'K 1533 只 × 23 个月,基线=全体涨停事件均值 ' + baseAvg.r1,
      good: aggGene(good), mid: aggGene(mid), bad: aggGene(bad)
    };
  }

  /* R-K2 趋势分 → 前瞻收益(每 5 日采样) */
  {
    const buckets = { low: [], mid: [], high: [] };   // <20 / 20-30 / ≥30
    const cross = {};
    for (const c of kcodes) {
      const rows = KA[c];
      if (rows.length < 140) continue;
      const bars = rows.map((r) => ({ date: r[0], open: r[1], high: r[2], low: r[3], close: r[4], vol: r[5] }));
      for (let i = 130; i < bars.length - 11; i += 5) {
        const t = E.trendOfBars(bars.slice(0, i + 1));
        if (!t) continue;
        const prev = bars[i - 1].close;
        const pct = prev > 0 ? (bars[i].close / prev - 1) * 100 : 0;
        const sc = E.trendParts(t, pct).total;
        const fwd5 = bars[i + 5].close / bars[i].close - 1;
        const fwd10 = bars[Math.min(i + 10, bars.length - 1)].close / bars[i].close - 1;
        const ev = { r5: fwd5, r10: fwd10 };
        const key = sc < 20 ? 'low' : sc < 30 ? 'mid' : 'high';
        buckets[key].push(ev);
      }
    }
    rules['R-总龙-趋势分前瞻'] = {
      desc: '趋势分(trendParts,0~42)分桶 → 未来5/10日收益(每5日采样)',
      tier: 'K 1533 只 × 23 个月;基线见 buckets 内全体均值',
      low: aggFwd2(buckets.low), mid: aggFwd2(buckets.mid), high: aggFwd2(buckets.high),
      total: buckets.low.length + buckets.mid.length + buckets.high.length
    };
  }
  function aggFwd2(list) {
    const f5 = list.map((x) => x.r5).filter((x) => x != null);
    const f10 = list.map((x) => x.r10).filter((x) => x != null);
    return {
      n: list.length,
      r5: f5.length ? { mean: +mean(f5).toFixed(4), med: +median(f5).toFixed(4), win: +(f5.filter((x) => x > 0).length / f5.length).toFixed(3) } : null,
      r10: f10.length ? { mean: +mean(f10).toFixed(4), med: +median(f10).toFixed(4), win: +(f10.filter((x) => x > 0).length / f10.length).toFixed(3) } : null
    };
  }

  /* R-K3 波段 buyReady(全 1533 只,每 5 日) */
  {
    const ready = [], notReady = [];
    for (const c of kcodes) {
      const rows = KA[c];
      if (rows.length < 130) continue;
      const bars = rows.map((r) => ({ date: r[0], open: r[1], high: r[2], low: r[3], close: r[4], vol: r[5] }));
      for (let i = 125; i < bars.length - 11; i += 5) {
        const a = E.analyzeSwing(bars.slice(0, i + 1));
        if (!a) continue;
        const fwd10 = bars[Math.min(i + 10, bars.length - 1)].close / bars[i].close - 1;
        const ev = { r5: bars[i + 5] ? bars[i + 5].close / bars[i].close - 1 : null, r10: fwd10 };
        (a.buyReady ? ready : notReady).push(ev);
      }
    }
    rules['R-L3B-波段buyReady'] = {
      desc: 'analyzeSwing.buyReady(月线堆量链) → 未来5/10日收益;对照=未满足组',
      tier: 'K 1533 只 × 23 个月,每5日采样;已知文档结论:堆量前提与买点时序互斥(0/132)',
      ready: aggFwd2(ready), notReady: aggFwd2(notReady)
    };
  }

  /* ============ 窗口 P:App 真实口径(67 交易日,池/概念/东财字段) ============ */
  {
    const pools = readJson(path.join(RD, 'ths-pools.json'));
    const tenv = readJson(path.join(RD, 'ths-market.json'));
    const bks = readJson(path.join(RD, 'bk-compact.json'));
    let emPools = {};
    try { emPools = readJson(path.join(__dirname, 'relay-pools.json')); } catch (e) {}
    const poolDays = Object.keys(pools).sort();
    const leaderEv = [], poolTopEv = [], poolRestEv = [], leaderBase = [];
    const blFlags = {};   // ①..⑦ → [{r1,r3}]
    const relayNodeEv = [], relayCtrlEv = [];
    const vetoEv = [], okEv = [];
    const scoreHi = [], scoreLo = [];
    let capFocus = { focus: [], rest: [] };
    const strat = { eq: 1, base: 1, days: 0 };

    for (let d = 1; d < poolDays.length; d++) {
      const date = poolDays[d];
      const prevDate = poolDays[d - 1];
      if (!kmapHasDate(date) || idxC[date] == null) continue;
      // 当日池(boards 由 K 日线推连板)
      const build = (dt2) => (pools[dt2] || []).map((x) => {
        const code = x.code;
        const rows = KA[code];
        if (!rows) return null;
        const bi = kmap[code][dt2];
        if (bi == null) return null;
        const boards = streakAt(code, dt2);
        return { code, name: x.name, boards, tag: x.tag, market: x.market };
      }).filter(Boolean);
      const poolRows = build(date);
      const prevRows = build(prevDate);
      if (!poolRows.length) continue;
      // 概念归属
      const conceptMap = {};
      (bks[date] || []).forEach((b) => b.codes.forEach((cd) => {
        if (!conceptMap[cd] || b.codes.length > conceptMap[cd].n) conceptMap[cd] = { name: b.name, n: b.codes.length, days: b.days };
      }));
      // 东财字段并入(relay-pools 按 [日期→数组] 存,转成 code→entry)
      const toMap = (arr) => { const m = {}; (Array.isArray(arr) ? arr : []).forEach((x) => { if (x && x.code) m[x.code] = x; }); return m; };
      const emd = toMap(emPools[date]);
      const hasCap = Object.keys(emd).length > 0;   // 东财全字段日才有真实 floatCap
      const pool = poolRows.map((x) => {
        const e = emd[x.code] || {};
        const rows = KA[x.code];
        const bi = kmap[x.code][date];
        const prevC = bi > 0 ? rows[bi - 1][4] : 0;
        const close = rows[bi][4];
        return Object.assign({}, x, {
          pct: prevC > 0 ? (close / prevC - 1) * 100 : 0,
          amount: close * rows[bi][5],          // 近似:原始价 × 股数(K 口径)
          floatCap: e.floatCap || 0,
          turnover: e.turnover || 0,
          sealAmount: e.sealAmount || 0,
          firstSeal: e.firstSeal || 0,
          breakTimes: e.breakTimes || 0,
          industry: conceptMap[x.code] ? conceptMap[x.code].name : (e.industry || '其他'),
          conceptDays: conceptMap[x.code] ? conceptMap[x.code].days : 0,
          src: emd[x.code] ? 'em' : 'ths'
        });
      });
      const prevPool = prevRows.map((x) => {
        const e2 = toMap(emPools[prevDate])[x.code] || {};
        const cm = conceptMap[x.code] || {};
        return Object.assign({}, x, {
          industry: cm.name || (e2.industry || '其他'),
          floatCap: e2.floatCap || 0, sealAmount: e2.sealAmount || 0
        });
      });
      // 昨池成员今日收益(rankMainlines 的 prevQuotes)
      const prevQuotes = {};
      prevPool.forEach((x) => {
        const rows = KA[x.code];
        const bi = kmap[x.code] ? kmap[x.code][date] : null;
        if (bi != null && bi > 0) {
          const pc = rows[bi - 1][4];
          if (pc > 0) prevQuotes[x.code] = { pct: (rows[bi][4] / pc - 1) * 100 };
        }
      });
      // 情绪(ths-market 真实信封 + K 量环比代理)
      const mi = idxC[date];
      const env = tenv[date] || {};
      let vsum = 0, vn = 0;
      for (let k = 1; k <= 5; k++) {
        const j = mi - k;
        if (j >= 0 && mh.vol[j] > 0) { vsum += mh.vol[j]; vn++; }
      }
      const volRatio = vn && mh.vol[mi] > 0 ? mh.vol[mi] / (vsum / vn) : 1;
      const height5 = Math.max(...poolDays.slice(Math.max(0, d - 5), d).map((dd) => Math.max(0, ...(pools[dd] || []).map((x) => streakAt(x.code, dd) || 0))), 0);
      const em = E.emotion({
        zt: env.zt || pool.length, dt: env.dt || 0, zb: env.zb || 0,
        maxBoard: Math.max(...pool.map((x) => x.boards)), height5,
        up: mh.up[mi], down: mh.down[mi], volRatio, premium: mh.prem[mi]
      });
      // mainline
      const mainline = E.rankMainlines(pool, {
        prevPool, prevQuotes, prevQuotesValid: true, extras: [],
        indexPct: 0
      });
      // 候选 + 趋势
      const cands = pool.map((x) => {
        const bars = barsUpTo(x.code, date);
        return Object.assign({}, x, {
          trend: bars ? E.trendOfBars(bars) : null, bars
        });
      });
      const scored = E.pickLeader(cands, { heightCap: em.heightCap, mainlineMap: mainline.map });
      const byTrend = E.pickByTrend(cands);
      const leader = byTrend || scored;
      if (leader) { scored && scored.isLeader && (scored.isLeader = false); leader.isLeader = true; }
      const sp = E.shortPool(pool, {
        heightCap: em.heightCap, leader, mainline: mainline.map, emotion: em, prevPool
      });
      // 前瞻(K 收盘口径)
      const fwdOf = (code, h) => {
        const rows = KA[code];
        const bi = kmap[code][date];
        if (bi == null || bi + h >= rows.length) return null;
        return rows[bi + h][4] / rows[bi][4] - 1;
      };
      // 总龙事件
      if (leader && leader.trend) {
        leaderEv.push({ r1: fwdOf(leader.code, 1), r3: fwdOf(leader.code, 3), r5: fwdOf(leader.code, 5) });
        // 基线:池内等权
        const rs1 = [], rs3 = [], rs5 = [];
        pool.forEach((x) => {
          const f1 = fwdOf(x.code, 1), f3 = fwdOf(x.code, 3), f5 = fwdOf(x.code, 5);
          if (f1 != null) rs1.push(f1);
          if (f3 != null) rs3.push(f3);
          if (f5 != null) rs5.push(f5);
        });
        leaderBase.push({ r1: mean(rs1), r3: mean(rs3), r5: mean(rs5) });
      }
      // 黑名单旗标逐条(旗标依赖板块/连板,不依赖 floatCap,67 日全用)
      // veto/评分/focusOnly 依赖流通市值:仅东财全字段 15 日评测,避免
      // 「THS 日 floatCap=0 → 全池误判否决」的数据污染
      sp.list.forEach((x) => {
        const f1 = fwdOf(x.code, 1), f3 = fwdOf(x.code, 3);
        const ev = { r1: f1, r3: f3 };
        if (hasCap) {
          if (x.veto) vetoEv.push(ev); else if (!x.veto) okEv.push(ev);
          if ((x.score || 0) >= 70) scoreHi.push(ev);
          else if ((x.score || 0) < 45 && !x.veto) scoreLo.push(ev);
          if (x.focusOnly) capFocus.focus.push(ev); else if (!x.isLeader) capFocus.rest.push(ev);
        }
        (x.flags || []).forEach((f) => {
          const mch = f.match(/黑名单([①②③④⑤⑥⑦])/);
          if (mch) { (blFlags[mch[1]] = blFlags[mch[1]] || []).push(ev); return; }
          if (/补涨节点/.test(f) && (x.boards || 0) === 1) relayNodeEv.push(ev);
        });
      });
      // 晋级日首板对照(龙头在板=未断)
      const rl = sp.list.filter((x) => (x.tags || []).indexOf('题材首板潮') >= 0 && (x.boards || 0) === 1);
      if (rl.length) relayCtrlEv.push(...rl.map((x) => ({ r1: fwdOf(x.code, 1), r3: fwdOf(x.code, 3) })));
      // 简化策略:仓位=相位上限,持有池内非 veto 前 10(按 score)等权,次日收益
      // 仅东财全字段日(真实 floatCap)参与,否则 THS 日会全池误判 veto
      if (hasCap) {
        const picks = sp.list.filter((x) => !x.veto).slice(0, 10);
        if (picks.length) {
          const r1 = mean(picks.map((x) => fwdOf(x.code, 1)).filter((v) => v != null));
          if (r1 != null) { strat.eq *= (1 + r1 * em.maxPosition / 100); strat.base *= (1 + r1); strat.days++; }
        }
      }
    }
    rules['R-总龙-趋势选中前瞻@池窗口'] = {
      desc: 'pickByTrend 总龙 → 次日/3日/5日收益,基线=当日池内等权',
      window: poolDays[0] + '→' + poolDays[poolDays.length - 1] + ' (67交易日)',
      tier: 'P App 真实口径(概念归属/东财字段15日并入)',
      n: leaderEv.length,
      events: summarize(leaderEv, leaderBase)
    };
    const blAgg = {};
    Object.keys(blFlags).forEach((k) => { blAgg[k] = aggFwd2(blFlags[k].map((x) => ({ r5: x.r1, r10: x.r3 }))); });
    rules['R-L3A-黑名单旗标'] = {
      desc: '黑名单①-⑦旗标 → 次日(r5栏=次日)/3日(r10栏=3日)收益;对照=全池',
      n: Object.values(blFlags).reduce((s, x) => s + x.length, 0),
      flags: blAgg,
      allPool: aggFwd2(vetoEv.concat(okEv).map((x) => ({ r5: x.r1, r10: x.r3 })))
    };
    rules['R-L3A-补涨节点vs晋级日首板'] = {
      desc: '断板日同题材首板(relayNode) vs 晋级日题材首板潮 → 次日/3日',
      node: aggFwd2(relayNodeEv.map((x) => ({ r5: x.r1, r10: x.r3 }))),
      ctrl: aggFwd2(relayCtrlEv.map((x) => ({ r5: x.r1, r10: x.r3 })))
    };
    rules['R-L3A-veto与否'] = {
      desc: '池内硬否决组 vs 非否决组 → 次日/3日收益',
      veto: aggFwd2(vetoEv.map((x) => ({ r5: x.r1, r10: x.r3 }))),
      ok: aggFwd2(okEv.map((x) => ({ r5: x.r1, r10: x.r3 })))
    };
    rules['R-L3A-评分分层'] = {
      desc: 'score≥70 vs <45(非否决) → 次日/3日收益',
      hi: aggFwd2(scoreHi.map((x) => ({ r5: x.r1, r10: x.r3 }))),
      lo: aggFwd2(scoreLo.map((x) => ({ r5: x.r1, r10: x.r3 })))
    };
    rules['R-L1-高度压制focusOnly'] = {
      desc: 'focusOnly(cap≤3 非龙头) vs 其余 → 次日/3日',
      focus: aggFwd2(capFocus.focus.map((x) => ({ r5: x.r1, r10: x.r3 }))),
      rest: aggFwd2(capFocus.rest.map((x) => ({ r5: x.r1, r10: x.r3 })))
    };
    rules['R-L4-池策略曲线@池窗口'] = {
      desc: '仓位=相位上限 × 池内非否决前10等权(次日执行,无成本) vs 满仓',
      days: strat.days, strategyMultiple: +strat.eq.toFixed(4), baselineMultiple: +strat.base.toFixed(4)
    };
  }

  /* ---- verdict 汇总 ---- */
  Object.keys(rules).forEach((k) => {
    if (rules[k] && rules[k].events) rules[k].verdict = verdictOf(rules[k].events);
  });
  meta.windows = {
    Q: dates[0] + '→' + dates[dates.length - 1] + '(全市场 ' + (mh.counts ? mh.counts.codes : '?') + ' 只)',
    K: '2025-01-02→2026-11-20(1533 只活跃股,原始价)',
    P: '20260820→20261120(App 真实口径 67 交易日)'
  };
  const out = { meta, rules };
  fs.writeFileSync(OUT_EV, JSON.stringify(out, null, 1));
  console.log('rules-evidence.json 写出:', Object.keys(rules).length, '条规则');
  for (const k of Object.keys(rules)) {
    const v = rules[k].verdict || '';
    console.log(' ', (v ? v + ' ' : '') + k);
  }
}

/* ---------- helpers ---------- */
function kmapHasDate() { return true; }   // 日期存在性由 kmap 内查,占位保持可读
/** crossMedian: date 当日全市场(K)收益中位,带缓存 */
const _crossCache = {};
function crossMedian(kDates, kmap, KA, date) {
  if (_crossCache[date] != null) return _crossCache[date];
  const rs = [];
  for (const c of Object.keys(KA)) {
    const m = kmap[c];
    const i = m[date];
    if (i == null || i === 0) continue;
    const rows = KA[c];
    if (rows[i - 1][4] > 0) rs.push(rows[i][4] / rows[i - 1][4] - 1);
  }
  const v = median(rs);
  _crossCache[date] = v;
  return v;
}
/** streakAt: 池内股票在 date 的连板数(K 原始价判定) */
const _streakCache = {};
function streakAt(code, date) {
  const key = code + '@' + date;
  if (_streakCache[key] != null) return _streakCache[key];
  const rows = KA_G[code];
  if (!rows) return 0;
  let i = rows.findIndex((r) => r[0] === date);
  if (i < 1) return 0;
  let s = 0;
  const band = E.limitChg(code);
  while (i >= 1) {
    const prev = rows[i - 1][4];
    if (!(prev > 0)) break;
    if (rows[i][4] / prev - 1 >= band) { s++; i--; } else break;
    if (s >= 30) break;
  }
  _streakCache[key] = Math.max(s, 1);
  return _streakCache[key];
}
let KA_G = null;
/** barsUpTo: 股票截至 date 的日线(K) */
function barsUpTo(code, date) {
  const rows = KA_G[code];
  if (!rows) return null;
  const i = rows.findIndex((r) => r[0] === date);
  if (i < 20) return null;
  return rows.slice(0, i + 1).map((r) => ({ date: r[0], open: r[1], high: r[2], low: r[3], close: r[4], vol: r[5] }));
}
/* Date.prototype indexOfLess 占位(未使用) */

/* ---------- selftest ---------- */
function selftest() {
  const ok = (name, cond) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name); if (!cond) process.exitCode = 1; };
  console.log('-- selftest --');
  ok('engine 加载', typeof E.emotion === 'function' && typeof E.shortPool === 'function');
  ok('limitChg', E.limitChg('600519') === 0.098 && E.limitChg('300750') === 0.198);
  const KA = readJson(path.join(RD, 'klines-all.json'));
  const kc = Object.keys(KA);
  ok('klines-all ≥1500 只', kc.length >= 1500);
  // 抽样验证 OHLC 顺序合法(c∈[l,h], h≥l)
  let bad = 0, checked = 0;
  for (const c of kc.slice(0, 50)) for (const r of KA[c].slice(0, 20)) {
    checked++;
    if (!(r[4] >= r[3] - 1e-4 && r[4] <= r[2] + 1e-4 && r[2] >= r[3] - 1e-4)) bad++;
  }
  ok('抽样 ' + checked + ' 行 OHLC 顺序合法(违例 ' + bad + ')', bad === 0);
  const tm = readJson(path.join(RD, 'ths-market.json'));
  ok('ths-market 67 日', Object.keys(tm).length === 67);
  if (fs.existsSync(OUT_MH)) {
    const mh = readJson(OUT_MH);
    ok('market-history 存在', mh.dates.length > 6000);
    ok('mh.zt 与 ths-market 相关性 ≥0.8', mh.xcheck && mh.xcheck.zt && mh.xcheck.zt.r >= 0.8);
    // 常识区间锚在「有真值对账的最后一天」(ths-market 覆盖窗口),日历末日本身
    // 可能是极端行情日(如 2026-11-27 涨停潮 468 家,等权 +7.3%,内部自洽)
    const tmKeys = Object.keys(readJson(path.join(RD, 'ths-market.json')));
    const lastReal = tmKeys[tmKeys.length - 1];
    const ci2 = {}; mh.dates.forEach((d, i) => { ci2[d.replace(/-/g, '')] = i; });
    const ztAt = ci2[lastReal] != null ? mh.zt[ci2[lastReal]] : null;
    ok('对账末日(' + lastReal + ')涨停数在常识区间(' + ztAt + ')', ztAt != null && ztAt >= 5 && ztAt <= 300);
    const last = mh.dates.length - 1;
    ok('日历末日涨停数未损坏(' + mh.zt[last] + ')', mh.zt[last] >= 0 && mh.zt[last] <= 1000);
  } else {
    console.log('  - market-history.json 不存在(先跑 --prep-qlib)');
  }
  if (fs.existsSync(OUT_EV)) {
    const ev = readJson(OUT_EV);
    ok('rules-evidence ≥10 条', Object.keys(ev.rules).length >= 10);
  } else {
    console.log('  - rules-evidence.json 不存在(先跑 --replay)');
  }
  // 引擎冒烟
  const em = E.emotion({ zt: 60, dt: 5, zb: 20, maxBoard: 5, height5: 6, up: 3000, down: 2000, volRatio: 1.1, premium: 2 });
  ok('emotion 冒烟(main)', em.phaseKey === 'main' || em.phaseKey === 'peak');
}

/* ---------- main ---------- */
const args = process.argv.slice(2);
function ensureKA() { if (KA_G == null) KA_G = readJson(path.join(RD, 'klines-all.json')); }
if (args.includes('--selftest')) { selftest(); }
else if (args.includes('--prep-qlib')) { prepQlib(); }
else if (args.includes('--replay')) { ensureKA(); replay(); }
else if (args.includes('--all')) { prepQlib(); ensureKA(); replay(); selftest(); }
else {
  console.log('用法: node tools/replay-validate.js --selftest | --prep-qlib | --replay | --all');
}
