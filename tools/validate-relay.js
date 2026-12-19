#!/usr/bin/env node
/* ============================================================
 * 补涨龙接力 · 历史盘面回测
 *
 * 验证的视频口径（"弱转强"补涨龙接力链）：
 *   ① 标准补涨节点：龙头断板当天（或次日），同题材首板主动拉板
 *      → 应有更好的次日溢价（对照：龙头晋级日的同题材首板 = 百洋式跟风）
 *   ② 高度预期：补涨龙高度 ≈ 龙头高度 × 60%~80%
 *   ③ 身位差：跟风首板与龙2身位差过大时更像掩护
 *
 * 数据：
 *   - tools/relay-pools.json   东财 11/02-11/20 涨停池（连板数/行业/首封时间，
 *                              由浏览器页面上下文拉取，见 CHANGELOG）
 *   - 腾讯 fqkline             个股日线 → 前瞻收益
 * 局限（如实陈述）：东财池历史只留约一个月，可评估窗口 14 个交易日；
 *   r1 全窗可算、r3 约三分之二窗口、r5 更短。样本量小，结论看方向不看精度。
 * 用法：node tools/validate-relay.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const POOLS = JSON.parse(fs.readFileSync(path.join(__dirname, 'relay-pools.json'), 'utf8'));
const DATES = Object.keys(POOLS).filter((d) => Array.isArray(POOLS[d]) && POOLS[d].length).sort();
const UA = { 'User-Agent': 'Mozilla/5.0' };

/* ---- 腾讯日线（带内存缓存） ---- */
const barCache = new Map();
async function fetchBars(code) {
  if (barCache.has(code)) return barCache.get(code);
  const c = (/^(60|68|51|58|56|50|11|13|9)/.test(code) && !/^920/.test(code)) ? 'sh' + code : 'sz' + code;
  let bars = [];
  for (const host of ['https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get',
    'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get']) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10000);
      const res = await fetch(host + '?param=' + c + ',day,,,120,qfq', { headers: UA, signal: ctl.signal });
      clearTimeout(timer);
      const raw = await res.json();
      const node = raw && raw.data && raw.data[c];
      const arr = node && (node.qfqday || node.day);
      if (Array.isArray(arr)) {
        bars = arr.map((r) => ({ date: r[0], open: +r[1], close: +r[2], high: +r[3], low: +r[4], vol: +r[5] }))
          .filter((b) => b.close > 0);
        break;
      }
    } catch (e) { /* 换主机 */ }
  }
  barCache.set(code, bars);
  return bars;
}

async function poolRun(tasks, n) {
  const queue = tasks.slice();
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) {
      const t = queue.shift();
      await t();
      await new Promise((r) => setTimeout(r, 100));
    }
  }));
}

/* ---- 主分析 ---- */
(async function main() {
  console.log('== 补涨龙接力回测 ==');
  console.log('窗口：' + DATES[0] + ' → ' + DATES[DATES.length - 1] + '（' + DATES.length + ' 个交易日）');
  console.log('');

  /* 1) 逐日构建板块视图：板块 → 当日池成员（含板数/首封） */
  const daySector = {};
  DATES.forEach((d) => {
    const bySec = {};
    POOLS[d].forEach((x) => {
      const k = x.industry || '其他';
      (bySec[k] = bySec[k] || []).push(x);
    });
    Object.keys(bySec).forEach((k) => bySec[k].sort((a, b) => (b.boards - a.boards) || ((b.sealAmount || 0) - (a.sealAmount || 0))));
    daySector[d] = bySec;
  });

  /* 2) 事件分类：每个首板票按「其板块前日龙头今日的状态」分三类 */
  const events = [];
  for (let i = 1; i < DATES.length; i++) {
    const d = DATES[i], prev = DATES[i - 1];
    const todayIdx = new Set(POOLS[d].map((x) => x.code));
    // 前日各板块龙头（最高板，并列时取封单大者）
    const prevLeaders = {};
    Object.keys(daySector[prev]).forEach((k) => {
      const arr = daySector[prev][k];
      if (arr[0] && arr[0].boards >= 2) prevLeaders[k] = arr[0];   // 只有 ≥2 板的算龙头
    });
    // 今日各板块龙头是否晋级
    DATES.forEach(() => {});
    Object.keys(prevLeaders).forEach((k) => {
      const L = prevLeaders[k];
      const inToday = todayIdx.has(L.code);
      const todayArr = (daySector[d][k] || []);
      const stillLeader = inToday && todayArr.some((x) => x.code === L.code && x.boards === L.boards + 1);
      prevLeaders[k] = { ...L, brokeToday: !stillLeader, stillLeader: stillLeader };
    });

    Object.keys(daySector[d]).forEach((k) => {
      const L = prevLeaders[k];
      (daySector[d][k] || []).forEach((x) => {
        if (x.boards !== 1) return;
        let kind;
        if (L && L.brokeToday) kind = '断板日同题材首板';      // 海王式：标准补涨节点
        else if (L && L.stillLeader) kind = '晋级日同题材首板'; // 百洋式：龙头还在板上
        else kind = '无高位龙首板';                             // 板块前日无 ≥2 板龙头
        events.push({
          date: d, code: x.code, name: x.name, sector: k,
          kind: kind,
          leaderH: L ? L.boards : 0,
          gap: L ? L.boards - 1 : 0,                            // 身位差
          firstSeal: x.firstSeal || 0
        });
      });
    });
  }

  /* 3) 前瞻收益（腾讯日线） */
  const uniq = Array.from(new Set(events.map((e) => e.code)));
  console.log('首板事件 ' + events.length + ' 个，涉及 ' + uniq.length + ' 只，取日线算前瞻收益…');
  await poolRun(uniq.map((code) => async () => {
    const bars = await fetchBars(code);
    if (!bars.length) return;
    const idx = new Map(bars.map((b, i) => [b.date, i]));
    events.forEach((e) => {
      /* 池日期是 YYYYMMDD，腾讯日线是 YYYY-MM-DD */
      const key = e.date.slice(0, 4) + '-' + e.date.slice(4, 6) + '-' + e.date.slice(6, 8);
      const i = idx.get(key);
      if (i == null || i + 1 >= bars.length) { e.r1 = null; return; }
      e.r1 = bars[i + 1].close / bars[i].close - 1;
      e.r3 = i + 3 < bars.length ? bars[i + 3].close / bars[i].close - 1 : null;
      e.r5 = i + 5 < bars.length ? bars[i + 5].close / bars[i].close - 1 : null;
    });
  }), 3);

  /* 4) 统计 */
  const stats = (arr) => {
    const a = arr.filter((x) => x != null);
    if (!a.length) return { n: 0, mean: 0, win: 0 };
    return {
      n: a.length,
      mean: a.reduce((s, x) => s + x, 0) / a.length,
      win: a.filter((x) => x > 0).length / a.length
    };
  };
  const fmt = (s) => s.n ? ('n=' + s.n + '  r1 ' + (s.mean >= 0 ? '+' : '') + (s.mean * 100).toFixed(2) +
    '% (胜率 ' + (s.win * 100).toFixed(1) + '%)') : 'n=0';
  const quant = (arr, q) => {
    const a = arr.filter((x) => x != null).sort((x, y) => x - y);
    if (!a.length) return null;
    return a[Math.min(a.length - 1, Math.floor(q * a.length))];
  };
  const dist = (ev) => {
    const r1s = ev.map((e) => e.r1).sort((a, b) => a - b).filter((x) => x != null);
    const r3s = ev.map((e) => e.r3).sort((a, b) => a - b).filter((x) => x != null);
    const f = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(1) + '%';
    return '  分布 r1 [P10 ' + f(quant(r1s, 0.1)) + ' / 中位 ' + f(quant(r1s, 0.5)) + ' / P90 ' + f(quant(r1s, 0.9)) + ']' +
      '  r3 [P10 ' + f(quant(r3s, 0.1)) + ' / 中位 ' + f(quant(r3s, 0.5)) + ' / P90 ' + f(quant(r3s, 0.9)) + ']';
  };

  console.log('');
  const kinds = ['断板日同题材首板', '晋级日同题材首板', '无高位龙首板'];
  kinds.forEach((k) => {
    const ev = events.filter((e) => e.kind === k);
    console.log('【' + k + '】');
    console.log('  次日 ' + fmt(stats(ev.map((e) => e.r1))));
    console.log('  3日 ' + fmt(stats(ev.map((e) => e.r3))));
    console.log(dist(ev));
    /* 首板时间维度：早板（≤103500）vs 尾盘板 —— 视频里「主动拉板 vs 被动跟风」 */
    const early = ev.filter((e) => e.firstSeal > 0 && e.firstSeal <= 103500);
    const late = ev.filter((e) => e.firstSeal > 103500);
    console.log('  早板 ' + fmt(stats(early.map((e) => e.r1))) + '   尾盘板 ' + fmt(stats(late.map((e) => e.r1))));
    console.log('');
  });

  /* 断板日组的龙头高度分布：当前窗口市场高度决定可观测的周期规模 */
  const brk = events.filter((e) => e.kind === '断板日同题材首板');
  if (brk.length) {
    const byH = {};
    brk.forEach((e) => { byH[e.leaderH] = (byH[e.leaderH] || 0) + 1; });
    console.log('【断板日事件的龙头高度分布】 ' +
      Object.keys(byH).sort().map((h) => 'H=' + h + '板:' + byH[h] + '个').join('  '));
    console.log('');
  }

  /* 5) 高度预期带（60%~80%）：断板日同题材首板 → 其后最高板数 / 龙头高度 */
  const relayEvents = events.filter((e) => e.kind === '断板日同题材首板' && e.leaderH >= 3);
  if (relayEvents.length) {
    console.log('【补涨高度验证】龙头高度 H × 60%~80% 口径（窗口内可观测的补涨票最高板数）：');
    const seen = new Set();
    const ratios = [];
    for (const e of relayEvents) {
      const key = e.sector + '|' + e.date;
      if (seen.has(key)) continue;
      seen.add(key);
      const bars = barCache.get(e.code) || [];
      const idx = new Map(bars.map((b, i) => [b.date, i]));
      const i0 = idx.get(e.date);
      if (i0 == null) continue;
      /* 从首板日起，顺着日线数这只票在其后的最高连板高度（直至窗口末日） */
      let maxBoards = 1, streak = 1;
      for (let i = i0 + 1; i < bars.length; i++) {
        const chg = bars[i].close / bars[i - 1].close - 1;
        const th = e.code.length === 6 && /^(30|68)/.test(e.code) ? 0.195 : 0.095;
        if (chg >= th) { streak++; maxBoards = Math.max(maxBoards, streak); }
        else streak = 0;
      }
      const ratio = maxBoards / e.leaderH;
      ratios.push({ sector: e.sector, date: e.date, leaderH: e.leaderH, relay: maxBoards, ratio: ratio });
    }
    ratios.sort((a, b) => b.ratio - a.ratio);
    ratios.forEach((r) => {
      console.log('  ' + r.date + ' ' + r.sector + '：龙头 ' + r.leaderH + ' 板，补涨最高 ' + r.relay +
        ' 板（' + (r.ratio * 100).toFixed(0) + '%）' +
        (r.ratio >= 0.6 && r.ratio <= 0.85 ? ' ✓在60%~85%带' : ''));
    });
    const inBand = ratios.filter((r) => r.ratio >= 0.6 && r.ratio <= 0.85).length;
    console.log('  落在 60%~85% 高度带的比例：' + inBand + '/' + ratios.length);
  }

  /* 6) 身位差与次日溢价 */
  const gapped = events.filter((e) => e.kind !== '无高位龙首板' && e.leaderH >= 4);
  if (gapped.length) {
    console.log('');
    console.log('【身位差与次日溢价】（龙头 ≥4 板时的同题材首板）');
    const near = gapped.filter((e) => e.gap <= 3), far = gapped.filter((e) => e.gap >= 4);
    console.log('  身位差 ≤3 ' + fmt(stats(near.map((e) => e.r1))));
    console.log('  身位差 ≥4 ' + fmt(stats(far.map((e) => e.r1))) + '  ← 视频里百洋式掩护位');
  }
})().catch((e) => { console.error('回测失败：', e && e.message); process.exit(1); });
