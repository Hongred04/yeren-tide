#!/usr/bin/env node
'use strict';
// Account-level historical plumbing exercise; absent live gates are never invented.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.resolve(__dirname, '..'), OUT = path.join(ROOT, 'reports');
global.window = {}; require('../www/js/util.js'); require('../www/js/engine.js');
const E = window.YB.engine, S = require('../www/js/shadow.js'), { reconcile } = require('./reconcile-shadow.js');
const input = process.argv[2] || path.join(ROOT, 'reports', 'audit-bars.json');
const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
const entries = Object.keys(raw).filter(c => /^(60|00|30|68)/.test(c)).sort();
const bars = {}, byDate = {}, datesSet = new Set();
for (const code of entries) {
  bars[code] = raw[code].map(r => ({ date: r[0], open: r[1], high: r[2], low: r[3], close: r[4], vol: r[5], rawClose: r[6], di: r[7] }));
  byDate[code] = {}; bars[code].forEach((r,i) => { byDate[code][r.date] = i; if (r.date >= '2025-01-01') datesSet.add(r.date); });
}
const dates = Array.from(datesSet).sort();
const modelHash = S.hash(E.swingPatterns.toString() + 'frozen-pullback/code-order/unknown-theme/2025+');
let account = S.create({ initialCash: 100000, maxEvents: 120000, maxBytes: 50000000 },
  { at: Date.parse(dates[0] + 'T01:00:00+08:00'), id: 'historical-proxy-20261202', mode: 'historical-proxy', modelHash });
const selected = {}, checksum = crypto.createHash('sha256').update(fs.readFileSync(input)).digest('hex');
let sessions = 0, detected = 0;
function rawQuote(code, i, phase) {
  const b = bars[code][i], previous = bars[code][i-1]; if (!b || !previous) return null;
  const scale = b.rawClose / b.close, prevScale = previous.rawClose / previous.close;
  const price = phase === 'open' ? b.open * scale : b.rawClose;
  const prevClose = previous.rawClose, lim = /^(30|68)/.test(code) ? .20 : .10;
  const action = Math.abs(scale / prevScale - 1) > .002;
  const q = { code, name: code, price, open: b.open * scale,
    high: phase === 'open' ? price : b.high * scale, low: phase === 'open' ? price : b.low * scale,
    prevClose, limitUp: Math.round(prevClose * (1+lim)*100)/100, limitDown: Math.round(prevClose*(1-lim)*100)/100,
    amount: phase === 'close' ? b.rawClose*b.vol*100 : 1,
    corporateAction: action, time: b.date + (phase === 'open' ? ' 09:30:00' : ' 15:00:03') };
  return q;
}
for (let di=0; di<dates.length; di++) {
  const date = dates[di], candidates = [];
  for (const code of entries) {
    const i = byDate[code][date]; if (!(i >= 250)) continue;
    const recent = bars[code].slice(i-179, i+1), p = E.swingPatterns(recent, code);
    // This hypothesis is frozen before account evaluation; not chosen by best result afterwards.
    if (p.pullback) candidates.push({ code, name: code, theme: '未分类', eligible: true,
      weight: 10, reason: '历史代理：共享强趋势回踩；缺实盘核心/板块/分时门槛，不视为实盘策略' });
  }
  detected += candidates.length;
  const pending = account.orders.map(o => o.code).concat(account.positions.map(p => p.code));
  const openingQuotes = {}, turnover = {};
  for (const code of new Set(pending)) {
    const i = byDate[code][date]; if (!(i > 0) || bars[code][i].di !== bars[code][i-1].di + 1) continue;
    openingQuotes[code] = rawQuote(code, i, 'open');
    // Previous day's liquidity is known at the opening; today's final turnover is future data.
    turnover[code] = bars[code][i-1].rawClose * bars[code][i-1].vol * 100;
  }
  account = S.step(account, { at: Date.parse(date+'T09:30:01+08:00'), date, phase:'open', trading:true,
    sessionVerified:true, modelHash, sessionCalendar: dates.slice(Math.max(0,di-20),di+1),
    quotes:openingQuotes, previousTurnover:turnover, decisions:[], allowNew:true, marketCap:50 });
  const decisions = candidates.slice(0,10), closingQuotes = {};
  const codes = new Set(account.positions.map(p=>p.code).concat(account.orders.map(o=>o.code),decisions.map(d=>d.code)));
  for (const code of codes) { const i=byDate[code][date];if(i>0) closingQuotes[code]=rawQuote(code,i,'close'); }
  account = S.step(account,{at:Date.parse(date+'T15:00:04+08:00'),date,phase:'close',trading:false,
    sessionVerified:true,modelHash,quotes:closingQuotes,decisions,allowNew:true,marketCap:50});
  if(++sessions%50===0) console.log('sessions '+sessions+'/'+dates.length+' equity='+S.summary(account).equity+' status='+account.status);
  if(account.status!=='running')break;
}
const result = { generated:'2026-12-02', mode:'historical-proxy', modelHash, simulatorHash:S.fingerprint(), inputSHA256:checksum,
  start:dates[0],end:dates[sessions-1],sessions,universe:entries.length,detected,
  summary:S.summary(account),reconciliation:reconcile(account),
  limits:['Frozen active-stock selection with survivorship bias','No historical ST identities or exchange-accurate limit calendar',
    'Daily-open price with previous-day turnover capacity is a proxy, not observed order fills',
    'All unknown themes share one conservative25% bucket; actual theme concentration not reconstructed',
    'Full live core risk, breadth, premium and intraday execution proof absent; results are NOT full App strategy performance',
    'Corporate actions pause reconciliation rather than inventing entitlements; no repaired equity or dividends assumed',
    'Stops sampled at observations, exit at a later open; no low-of-day hindsight stop fills',
    '2025+ data already used in prior studies; no untouched out-of-sample claim',
    'Unresolved corporate-action marks are frozen; return and drawdown then remain unconfirmed and may be understated'] };
fs.mkdirSync(OUT,{recursive:true});
fs.writeFileSync(path.join(OUT,'shadow-account.json'),JSON.stringify({type:'yeren-paper-export',account}));
fs.writeFileSync(path.join(OUT,'shadow-replay.json'),JSON.stringify(result,null,2));
const m=result.summary;
fs.writeFileSync(path.join(OUT,'账户闭环回放.md'),['# 账户闭环历史代理回放 · 2026-12-02','',
  '**仅用于核验账户管线；缺历史实盘门槛，不代表完整App策略绩效。**','',
  m.stale ? '**本次存在估值待核对持仓。以下净值、回报和回撤是冻结旧价的诊断值，尚未确认，不能用于评价策略收益。**' : '本次净值为采样模拟账户估值，仍不代表真实可成交绩效。', '',
  `冻结区间 ${result.start} → ${result.end}，${sessions}个交易日，${entries.length}只活跃股列表。`,
  `起始100000元，末次估值${m.equity.toFixed(2)}元，现金${m.cash.toFixed(2)}元。`,
  `观测回报${m.returnPct.toFixed(2)}%，已观察最大回撤${m.maxDrawdownPct.toFixed(2)}%，费用${m.fees.toFixed(2)}元。`,
  `模拟买入${m.counters.buys}笔、卖出${m.counters.sells}笔，未成交/受限${m.counters.noFill}次，估值待确认${m.stale}只。`,
  `重放对账：${result.reconciliation.ok?'通过':'未通过'}；现金差${result.reconciliation.cashDiff}，净值差${result.reconciliation.equityDiff}。`,
  `最新模拟器指纹 ${result.simulatorHash}，模型指纹 ${modelHash}，输入SHA256 ${checksum}。`,
  '原始观察、拒绝、模拟成交及净值全部保留在shadow-account.json；使用同目录源码运行tools/reconcile-shadow.js即可逐条复算。',
  '',...result.limits.map(x=>'- '+x)].join('\n'));
console.log(JSON.stringify({summary:result.summary,reconciliation:result.reconciliation.ok,sessions},null,2));
