#!/usr/bin/env node
/* ============================================================
 * 主力洗盘判定 · 历史数据回测
 *
 * 用法：node tools/validate-shakeout.js
 *
 * 做法：
 *   1. 股票池读 tools/shakeout-universe.json
 *      （当日涨停池 + 一篮子跨板块流动性样本，去北交所；无效代码自动跳过）
 *   2. 每只从腾讯 fqkline 拉 600 根前复权日线（东财被墙时腾讯是 App 主源）
 *   3. 逐日 walk-forward：用「截至当天」的 K 线跑 detectShakeout（与 App 同一份代码），
 *      信号间隔 5 根以内去重，记录其后 1/3/5 日收盘收益
 *   4. 与同股全日基线对比，看信号日的平均收益 / 胜率有没有超额（lift）
 *
 * 判定标准（结果解读写在脚本末尾注释）：
 *   信号次日胜率与均收益高于基线 → 信号有信息量；
 *   3/5 日均值显著为正 → 洗盘后确实更大概率高走。
 * 局限：股票池是「涨停池 + 手选流动性样本」，非全市场随机，
 *       统计口径为收盘价收益，不含滑点与手续费。
 * ============================================================ */
'use strict';

const path = require('path');
const fs = require('fs');

/* ---- 加载与 App 完全相同的判定代码 ---- */
global.window = {};
const ROOT = path.join(__dirname, '..');
eval(fs.readFileSync(path.join(ROOT, 'www/js/util.js'), 'utf8'));
eval(fs.readFileSync(path.join(ROOT, 'www/js/engine.js'), 'utf8'));
const E = global.window.YB.engine;
if (!E || !E.detectShakeout) {
  console.error('detectShakeout 未暴露：请确认 engine.js 已导出');
  process.exit(1);
}

const BARS_LMT = 600;
const CONCURRENCY = 3;
const UNIVERSE_FILE = path.join(__dirname, 'shakeout-universe.json');

const QQ_HOSTS = [
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get',
  'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 6 位代码 → 腾讯市场前缀（与 sources.txCode 同口径） */
function txCode(code) {
  const c = String(code).replace(/\D/g, '').slice(-6);
  if (/^(60|68|51|58|56|50|11|13|9)/.test(c) && !/^920/.test(c)) return 'sh' + c;
  if (/^(00|30|12|15|16|18)/.test(c)) return 'sz' + c;
  return 'sz' + c;
}

/** 拉一只票的前复权日线（腾讯双主机容灾） */
async function fetchBars(code) {
  const c = txCode(code);
  for (let h = 0; h < QQ_HOSTS.length; h++) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10000);
      const res = await fetch(QQ_HOSTS[h] + '?param=' + c + ',day,,,' + BARS_LMT +
        ',qfq&_=' + Date.now(), { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: ctl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const raw = await res.json();
      const node = raw && raw.data && raw.data[c];
      if (!node) continue;
      let arr = node['qfqday'] || node['day'] || null;
      if (!Array.isArray(arr)) {
        const k = Object.keys(node).filter((x) => /day$/.test(x))[0];
        if (k) arr = node[k];
      }
      if (!Array.isArray(arr)) continue;
      return arr.map((r) => ({
        date: r[0],
        open: +r[1], close: +r[2], high: +r[3], low: +r[4],
        vol: +r[5]
      })).filter((b) => b.close > 0 && b.vol > 0);
    } catch (e) {
      if (h === QQ_HOSTS.length - 1) throw e;
      await sleep(300);
    }
  }
  return [];
}

/* ---- 统计小件 ---- */
function stats(arr) {
  if (!arr.length) return { n: 0, mean: 0, win: 0, p3: 0, m3: 0, median: 0 };
  const sorted = arr.slice().sort((a, b) => a - b);
  const mean = arr.reduce((s, x) => s + x, 0) / arr.length;
  const win = arr.filter((x) => x > 0).length / arr.length;
  return {
    n: arr.length, mean: mean, win: win,
    p3: arr.filter((x) => x >= 0.03).length / arr.length,
    m3: arr.filter((x) => x <= -0.03).length / arr.length,
    median: sorted[Math.floor(sorted.length / 2)]
  };
}
const pctFmt = (x, d) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d == null ? 2 : d) + '%';
const pctNum = (x) => (x * 100).toFixed(1) + '%';

/* ---- 主流程 ---- */
(async function main() {
  console.log('== 主力洗盘判定 · 历史回测 ==');
  console.log('股票池：tools/shakeout-universe.json（涨停池 + 跨板块流动性样本）');
  console.log('数据源：腾讯 fqkline，每只 ' + BARS_LMT + ' 根前复权日线');
  console.log('判定代码：www/js/engine.js detectShakeout（与 App 同源）');
  console.log('');

  const stocks = JSON.parse(fs.readFileSync(UNIVERSE_FILE, 'utf8'));
  console.log('股票池 ' + stocks.length + ' 只，开始取K线（并发 ' + CONCURRENCY + '）…');

  const events = [];        // { code,name,date,kind,stars,r1,r3,r5 }
  const base = { r1: [], r3: [], r5: [] };
  let okStocks = 0, failStocks = 0, scannedStocks = 0;
  const queue = stocks.slice();
  const t0 = Date.now();

  async function worker() {
    while (queue.length) {
      const st = queue.shift();
      try {
        const bars = await fetchBars(st.code);
        if (bars.length < 80) { failStocks++; continue; }
        okStocks++;

        let lastSig = -99;
        for (let i = 60; i < bars.length - 1; i++) {
          /* 基线：所有交易日的 1/3/5 日前瞻收益（收盘价口径） */
          if (i + 3 <= bars.length - 1) base.r3.push(bars[i + 3].close / bars[i].close - 1);
          if (i + 5 <= bars.length - 1) base.r5.push(bars[i + 5].close / bars[i].close - 1);
          base.r1.push(bars[i + 1].close / bars[i].close - 1);

          const hit = E.detectShakeout(bars.slice(0, i + 1));
          if (hit && i - lastSig >= 5) {
            lastSig = i;
            const fwd = (k) => (i + k <= bars.length - 1 ? bars[i + k].close / bars[i].close - 1 : null);
            events.push({
              code: st.code, name: st.name, date: bars[i].date,
              kind: hit.metrics.kind, stars: hit.signal.stars,
              legGain: hit.metrics.legGain, drawdown: hit.metrics.drawdown,
              shrink: hit.metrics.shrinkRatio,
              r1: fwd(1), r3: fwd(3), r5: fwd(5)
            });
          }
        }
        scannedStocks++;
        if (scannedStocks % 20 === 0) {
          console.log('  … 已完成 ' + scannedStocks + ' 只，事件 ' + events.length +
            '，耗时 ' + ((Date.now() - t0) / 1000).toFixed(0) + 's');
        }
      } catch (e) {
        failStocks++;
      }
      await sleep(120);   // 对东财客气一点
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  /* ---- 汇总 ---- */
  console.log('');
  console.log('样本完成 ' + okStocks + ' 只（失败 ' + failStocks + '），共扫描 ' +
    scannedStocks + ' 只 × ' + BARS_LMT + ' 日');
  console.log('');

  const r1s = events.map((e) => e.r1).filter((x) => x != null);
  const r3s = events.map((e) => e.r3).filter((x) => x != null);
  const r5s = events.map((e) => e.r5).filter((x) => x != null);
  const s1 = stats(r1s), s3 = stats(r3s), s5 = stats(r5s);
  const b1 = stats(base.r1), b3 = stats(base.r3), b5 = stats(base.r5);

  console.log('【信号事件】 ' + events.length + ' 次（日均 ' +
    (events.length / Math.max(1, okStocks * 5)).toFixed(3) + ' 次/股/年）');
  console.log('');
  console.log('                信号日         vs 基线');
  console.log('  次日胜率      ' + pctNum(s1.win) + '        ' + pctNum(b1.win));
  console.log('  次日均收益    ' + pctFmt(s1.mean) + '      ' + pctFmt(b1.mean));
  console.log('  次日中位数    ' + pctFmt(s1.median) + '      ' + pctFmt(b1.median));
  console.log('  3日均收益     ' + pctFmt(s3.mean) + '      ' + pctFmt(b3.mean) +
    '   (胜率 ' + pctNum(s3.win) + ' vs ' + pctNum(b3.win) + ')');
  console.log('  5日均收益     ' + pctFmt(s5.mean) + '      ' + pctFmt(b5.mean) +
    '   (胜率 ' + pctNum(s5.win) + ' vs ' + pctNum(b5.win) + ')');
  console.log('  3日≥+3%占比   ' + pctNum(s3.p3) + '        ' + pctNum(b3.p3));
  console.log('  3日≤-3%占比   ' + pctNum(s3.m3) + '        ' + pctNum(b3.m3));

  /* 按分型 / 星级拆开看 */
  [['回调洗盘', 'kind', '回调洗盘'], ['横盘震荡', 'kind', '横盘震荡'],
   ['3星', 'stars', 3], ['2星', 'stars', 2]].forEach(([label, key, val]) => {
    const ev = events.filter((e) => e[key] === val);
    const a1 = stats(ev.map((e) => e.r1).filter((x) => x != null));
    const a3 = stats(ev.map((e) => e.r3).filter((x) => x != null));
    if (!a1.n) return;
    console.log('  [' + label + '] n=' + a1.n +
      '  r1 ' + pctFmt(a1.mean) + ' (胜率 ' + pctNum(a1.win) + ')' +
      '  r3 ' + pctFmt(a3.mean) + ' (胜率 ' + pctNum(a3.win) + ')');
  });

  /* 诊断分桶：回撤深度 × 缩量程度，用数据找最优阈值区间 */
  console.log('');
  console.log('【诊断分桶】按回撤深度（回调洗盘，r3 口径）：');
  [[0.02, 0.04], [0.04, 0.06], [0.06, 0.09], [0.09, 0.13]].forEach(([a, b]) => {
    const ev = events.filter((e) => e.kind === '回调洗盘' && e.drawdown >= a && e.drawdown < b);
    const a3 = stats(ev.map((e) => e.r3).filter((x) => x != null));
    if (!a3.n) return;
    console.log('  回撤 ' + pctNum(a) + '~' + pctNum(b) + '  n=' + a3.n +
      '  r3 ' + pctFmt(a3.mean) + ' (胜率 ' + pctNum(a3.win) + ')');
  });
  console.log('按缩量程度（r3 口径）：');
  [[0, 0.3], [0.3, 0.375], [0.375, 0.45]].forEach(([a, b]) => {
    const ev = events.filter((e) => e.shrink >= a && e.shrink < b);
    const a3 = stats(ev.map((e) => e.r3).filter((x) => x != null));
    if (!a3.n) return;
    console.log('  量比 ' + pctNum(a) + '~' + pctNum(b) + '  n=' + a3.n +
      '  r3 ' + pctFmt(a3.mean) + ' (胜率 ' + pctNum(a3.win) + ')');
  });
  console.log('按拉升幅度（r3 口径）：');
  [[0.05, 0.10], [0.10, 0.20], [0.20, 1]].forEach(([a, b]) => {
    const ev = events.filter((e) => e.kind === '回调洗盘' && e.legGain >= a && e.legGain < b);
    const a3 = stats(ev.map((e) => e.r3).filter((x) => x != null));
    if (!a3.n) return;
    console.log('  拉升 ' + pctNum(a) + '~' + pctNum(b) + '  n=' + a3.n +
      '  r3 ' + pctFmt(a3.mean) + ' (胜率 ' + pctNum(a3.win) + ')');
  });

  /* 最差/最好样本，供人工核对是否误判 */
  events.slice().sort((a, b) => a.r1 - b.r1).slice(0, 3).forEach((e) => {
    console.log('  [差例] ' + e.date + ' ' + e.code + ' ' + e.name +
      ' 洗盘后次日 ' + pctFmt(e.r1) + ' 3日 ' + pctFmt(e.r3) +
      '（拉升 ' + pctNum(e.legGain) + ' 回撤 ' + pctNum(e.drawdown) +
      ' 缩量 ' + pctNum(e.shrink) + '）');
  });
  events.slice().sort((a, b) => b.r1 - a.r1).slice(0, 3).forEach((e) => {
    console.log('  [好例] ' + e.date + ' ' + e.code + ' ' + e.name +
      ' 洗盘后次日 ' + pctFmt(e.r1) + ' 3日 ' + pctFmt(e.r3) +
      '（拉升 ' + pctNum(e.legGain) + ' 回撤 ' + pctNum(e.drawdown) +
      ' 缩量 ' + pctNum(e.shrink) + '）');
  });

  /* 结论提示 */
  console.log('');
  const lift1 = s1.mean - b1.mean, lift3 = s3.mean - b3.mean;
  console.log(lift1 > 0 && s1.win > b1.win
    ? '结论：次日收益与胜率均高于基线（lift ' + pctFmt(lift1) + '），信号有正向信息量。'
    : '结论：次日表现未跑赢基线（lift ' + pctFmt(lift1) + '），需收紧或调整阈值。');
  console.log(lift3 > 0
    ? '      3 日口径同样为正（lift ' + pctFmt(lift3) + '），洗盘后的持有窗口成立。'
    : '      3 日口径为负（lift ' + pctFmt(lift3) + '），持有窗口不成立，只看隔日。');
})().catch((e) => {
  console.error('回测失败：', e && e.message);
  process.exit(1);
});
