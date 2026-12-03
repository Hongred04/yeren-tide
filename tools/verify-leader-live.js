#!/usr/bin/env node
/* 端到端验证：用真实行情数据跑真实的 loadMarket，断言总龙 = 九阳股份。
 *
 * 网络层全部换成 curl 桩（行为与真机一致：能通的源给真数据，
 * 被墙的源给失败——如腾讯 K 线 WAF）。这是「不再让你来回装包验证」
 * 的关键：逻辑对不对，在这里先证完。
 */
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

const UA = 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36';
function curl(url, opts) {
  const args = ['-s', '-m', '30', '-H', 'User-Agent: ' + UA];
  if (opts && opts.referer) args.push('-H', 'Referer: ' + opts.referer);
  args.push(url);
  return execFileSync('curl', args, { maxBuffer: 64e6 }).toString('latin1');
}
function stripCb(text) {
  /* GBK 误读可能伪造括号，直接取首个 {/[ 到末个 }/] 之间的 JSON 本体 */
  const candidates = [];
  ['{', '['].forEach((o) => { const i = text.indexOf(o); if (i >= 0) candidates.push([i, o]); });
  if (!candidates.length) return text;
  candidates.sort((a, b) => a[0] - b[0]);
  const openCh = candidates[0][1];
  const closeCh = openCh === '{' ? '}' : ']';
  const j = text.lastIndexOf(closeCh);
  return (j > candidates[0][0]) ? text.slice(candidates[0][0], j + 1) : text;
}

/* ---------- DOM 垫片 ---------- */
const fakeEl = () => ({
  style: {}, dataset: {}, children: [],
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, removeChild() {}, setAttribute() {}, addEventListener() {},
  parentNode: null
});
global.window = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
global.document = {
  readyState: 'complete',
  querySelector: () => fakeEl(), querySelectorAll: () => [], getElementById: () => fakeEl(),
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  documentElement: { setAttribute() {}, getAttribute: () => 'dark', style: {} },
  createElement: () => fakeEl(), head: fakeEl(), body: fakeEl()
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
try { Object.defineProperty(global, 'navigator', { value: { userAgent: UA }, configurable: true }); }
catch (e) { /* Node 22 的 navigator 只读时忽略 */ }
global.getComputedStyle = () => ({ getPropertyValue: () => '' });

/* ---------- 网络：全部换成 curl 真数据 ---------- */
const web = path.resolve(__dirname, '..', 'www', 'js');
require(path.join(web, 'util.js'));
require(path.join(web, 'net.js'));
require(path.join(web, 'engine.js'));
const YB = global.window.YB;
const N = YB.net;

// 腾讯行情/分时（GBK）：_var 赋值或 hq_str_ 变量
N.vars = function (url, names, opts) {
  const text = Buffer.from(curl(url), 'binary').toString('utf8');
  const out = {};
  (names || []).forEach((n) => {
    const i = text.indexOf(n);
    if (i < 0) return;
    const eq = text.indexOf('=', i);
    const semi = text.indexOf(';\n', eq) >= 0 ? text.indexOf(';\n', eq) : text.length;
    out[n] = text.slice(eq + 1, semi).trim();
  });
  return Promise.resolve(out);
};
// 东财 JSONP / 任意 cb 接口
N.jsonp = function (url) {
  const u = url.indexOf('cb=') >= 0 ? url : url + (url.indexOf('?') >= 0 ? '&' : '?') + 'cb=cbx';
  let text;
  try { text = Buffer.from(curl(u), 'binary').toString('utf8'); }
  catch (e) { console.error('  [jsonp ERR]', String(url).slice(0, 70), e.message); return Promise.reject(e); }
  if (/<!DOCTYPE|waf\.tencent/.test(text)) {
    console.error('  [jsonp WAF]', String(url).slice(0, 70));
    return Promise.reject(new Error('waf'));
  }
  try { const j = JSON.parse(stripCb(text)); console.error('  [jsonp ok]', String(url).slice(0, 70)); return Promise.resolve(j); }
  catch (e) {
    console.error('  [jsonp parse]', String(url).slice(0, 70), e.message,
      '| head:', stripCb(text).slice(0, 60), '| tail:', stripCb(text).slice(-60));
    return Promise.reject(new Error('json'));
  }
};
// 同花顺 K 线（固定函数名回调）
N.capture = function (url, fnName) {
  const text = Buffer.from(curl(url), 'binary').toString('utf8');
  const m = text.match(new RegExp(fnName + '\\(([\\s\\S]*)\\)\\s*$'));
  if (!m) return Promise.reject(new Error('ths: no callback'));
  try { return Promise.resolve(JSON.parse(m[1])); }
  catch (e) { return Promise.reject(new Error('ths json')); }
};
// 通用 fetch（同花顺 dataapi）
global.fetch = function (url) {
  const text = Buffer.from(curl(String(url)), 'binary').toString('utf8');
  return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(text) });
};

/* ---------- 加载应用 ---------- */
require(path.join(web, 'engine.js'));
require(path.join(web, 'sources.js'));
require(path.join(web, 'portfolio.js'));
require(path.join(web, 'ui.js'));
require(path.join(web, 'ledger.js'));
require(path.join(web, 'klines-bundle-1.js'));   // 本地快照（分片 1/3）
require(path.join(web, 'klines-bundle-2.js'));
require(path.join(web, 'klines-bundle-3.js'));
require(path.join(web, 'app.js'));
/* 观察 pickByTrend 收到的候选：九阳有没有进来、带没带趋势 */
/* 观察 pickCompanion：每个候选的判定细节与过滤淘汰 */
const origPickCompanion = YB.app.pickCompanion;
YB.app.pickCompanion = async function (cands, leader) {
  const out = await origPickCompanion.call(YB.app, cands, leader);
  try {
    console.log('  [pickCompanion] leader=', leader.name, 'score=', leader.leaderScore,
      'boards=', leader.boards, 'days=', leader.trend && leader.trend.days,
      'bars=', leader.bars ? leader.bars.length : 'null');
    const c0 = cands.filter((c) => c !== leader && c.trend);
    c0.forEach((c) => {
      const pass75 = c.leaderScore >= leader.leaderScore * 0.75;
      const trOk = c.leaderParts && c.leaderParts.tr >= 20;
      if (c.code === '000530' || c.code === '002242' || pass75) {
        console.log('    cand ' + c.code + ' ' + c.name +
          ' score=' + c.leaderScore +
          ' (75%线=' + (leader.leaderScore * 0.75).toFixed(0) + ')' +
          ' tr=' + (c.leaderParts ? c.leaderParts.tr.toFixed(1) : 'null') +
          ' boards=' + c.boards +
          ' days=' + (c.trend ? c.trend.days : '-') +
          ' ' + (pass75 && trOk ? '【进入评审】' : '【过滤淘汰】'));
      }
    });
    console.log('  [pickCompanion] 判定 →', out ? (out.kind + ' ' + out.name + ' ' + out.why) : 'null');
  } catch (e) { console.log('  [pickCompanion 观察器异常]', e.message); }
  return out;
};
const origPickByTrend = YB.engine.pickByTrend;
YB.engine.pickByTrend = function (cands) {
  const list = cands || [];
  const nine = list.find((c) => c.code === '002242');
  const withTrend = list.filter((c) => c.trend).length;
  console.log('  [pickByTrend] 候选 ' + list.length + ' · 有趋势 ' + withTrend +
    ' · 九阳在圈=' + !!nine + ' · 九阳有趋势=' + !!(nine && nine.trend) +
    ' · 九阳bars=' + (nine && nine.bars ? nine.bars.length : 'null'));
  return origPickByTrend.call(YB.engine, cands);
};
YB.ui.toast = function (msg) { console.error('  [toast]', msg); };
process.on('unhandledRejection', (e) => console.error('  [unhandledRejection]', e && e.message));
const S = YB.src, U = YB.util;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
};

(async () => {
  console.log('端到端验证（真实数据 × 真实代码路径）');
  console.log('bundle 截止：' + (global.window.KLINES_BUNDLE_AT || '无'));
  console.log('  [自检] bundle 002242 =', (() => {
    const b = YB.src.bundleBars('002242');
    return b ? b.length + ' 根（末根 ' + b[b.length - 1].date + '）' : 'null';
  })());
  console.log('  [自检] bundle 600825 =', (() => {
    const b = YB.src.bundleBars('600825');
    return b ? b.length + ' 根' : 'null';
  })());

  /* 诊断 recentZtCodes：昨天/前天的池子缓存是否落盘 */
  const p26 = YB.util.store.get('pool.getTopicZTPool.2026-11-26', null);
  const p25 = YB.util.store.get('pool.getTopicZTPool.2026-11-25', null);
  console.log('  [诊断] 11-26 池缓存=', p26 ? p26.length + ' 条（首条字段=' + Object.keys(p26[0] || {}).join(',') + '）' : '无');
  console.log('  [诊断] 11-25 池缓存=', p25 ? p25.length + ' 条' : '无');
  const rlist = YB.src.recentZtCodes(5);
  const byAmt = rlist.slice().sort((a, b) => (b.amount || 0) - (a.amount || 0)).slice(0, 15);
  console.log('  [诊断] recentZtCodes →', rlist.length, '只；按成交额前 15：');
  byAmt.forEach((x, i) => console.log('    #' + (i + 1) + ' ' + x.code + ' ' + x.name +
    ' ' + ((x.amount || 0) / 1e8).toFixed(1) + '亿 最近涨停日=' + x.lastDate));

  /* boot 自己会触发一次 loadMarket（异步）：先等它完成（最多 90 秒），
     再强制完整重算一轮。并发调用会被 st.loading 短路成空返回。 */
  for (let i = 0; i < 180; i++) {
    const s0 = YB.app.st;
    if (!s0.loading && s0.market && s0.market.leader) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  try {
    await YB.app.loadMarket(true);
  } catch (e) {
    console.error('  [loadMarket 异常]', e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e);
  }

  const st = YB.app.st;
  const m = st.market;
  console.log('  [诊断] ztPool=', st.ztPool && st.ztPool.length,
    ' short=', st.short && st.short.list && st.short.list.length,
    ' degraded=', m && m.degraded,
    ' leader=', m && m.leader && (m.leader.code + ' ' + m.leader.name + ' score=' + m.leader.leaderScore),
    ' weakBasis=', m && m.leader && m.leader.weakBasis);
  const L = m && m.leader;
  ok('loadMarket 完成且有总龙', !!L, !L && 'leader 为空');
  ok('总龙 = 九阳股份（002242）', L && L.code === '002242', L && (L.code + ' ' + L.name));
  ok('身份非弱标签（趋势可用）', L && !L.weakBasis, L && L.weakBasis);
  if (L && L.verdict) {
    console.log('  判定行：趋势分 ' + L.verdict.trendTotal +
      ' · 数据 ' + (L.verdict.trendSource || '在线') +
      ' · 候选 ' + L.verdict.cands + '（缺趋势 ' + L.verdict.trendMissing + '）');
    ok('判定依据随身份输出', L.verdict.trendTotal != null, L.verdict);
    ok('九阳趋势分 ≥ 35（101日+433% 量级）', L.verdict.trendTotal >= 35, L.verdict.trendTotal);
    /* 只有决赛圈（约 15~25 只）才算趋势，非决赛圈缺趋势是设计使然 */
    ok('决赛圈规模的票拿到了趋势', L.verdict.cands - L.verdict.trendMissing >= 15,
      L.verdict.cands - L.verdict.trendMissing);
  }
  const comp = L && L.companion;
  console.log('  伴生：' + (comp ? comp.name + '（' + comp.kind + (comp.corr != null ? '，相关 ' + comp.corr.toFixed(2) : '') + '）' : '无'));

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR:', e && e.stack || e); process.exit(1); });
