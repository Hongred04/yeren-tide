#!/usr/bin/env node
'use strict';
const fs = require('fs'), path = require('path'), S = require('../www/js/shadow.js');
function outcomes(account) {
  let decisions = {}; const orders = {}, lots = {}, closed = [], groups = {};
  const group = label => groups[label] || (groups[label] = { label, observedDays: new Set(),
    eligibleDays: new Set(), rejectedDays: new Set(), closedTrades: 0, netPnl: 0, entryCost: 0, wins: 0 });
  for (const e of account.journal) {
    if (e.type === 'OBSERVATION') {
      decisions = {};
      for (const d of e.data.decisions || []) {
        decisions[d.code] = d;
        for (const tag of Array.from(new Set(d.tags?.length ? d.tags : ['未标注标签']))) {
          const g=group(tag), key=e.data.date+':'+d.code;
          g.observedDays.add(key);g[d.eligible?'eligibleDays':'rejectedDays'].add(key);
        }
      }
    } else if (e.type === 'ORDER' && e.data.side === 'buy') {
      const d=decisions[e.data.code] || {};
      orders[e.data.id]={tags:d.tags?.length ? Array.from(new Set(d.tags)) : ['未标注标签'], reason:d.reason || e.data.reason};
    } else if (e.type === 'FILL') {
      const f=e.data;
      if (f.side === 'buy') lots[f.code]={code:f.code, qty:f.qty, remaining:f.qty, entryCost:f.qty*f.price+f.fee,
        netPnl:0, openedAt:e.at, ...orders[f.order]};
      else if (lots[f.code]) {
        const p=lots[f.code];p.remaining-=f.qty;p.netPnl+=f.pnl;
        if(p.remaining===0){p.closedAt=e.at;closed.push(p);delete lots[f.code];}
      }
    }
  }
  for(const p of closed) for(const tag of p.tags || ['未标注标签']) {
    const g=group(tag);g.closedTrades++;g.netPnl+=p.netPnl;g.entryCost+=p.entryCost;if(p.netPnl>0)g.wins++;
  }
  return {closedTrades:closed.length,openTrades:Object.keys(lots).length, labels:Object.values(groups).map(g=>({label:g.label,
    observedStockDays:g.observedDays.size,eligibleStockDays:g.eligibleDays.size,rejectedStockDays:g.rejectedDays.size,
    closedTrades:g.closedTrades,netPnl:Math.round(g.netPnl*100)/100,
    capitalWeightedNetReturnPct:g.entryCost>0?g.netPnl/g.entryCost*100:null,
    winPct:g.closedTrades?g.wins/g.closedTrades*100:null,
    interpretation:g.closedTrades<30?'完成交易不足30笔，仅描述；同日样本仍有关联':'完成模拟交易描述，非独立样本/因果检验'})),
    limits:'同一交易可含多个标签，各组不得相加；拒绝样本没有虚构成交收益。仅已完成成交条件样本，无同日对照或置信区间，不能自动确认标签有效。未退出和权益异常持仓另列，不能只凭已实现盈亏评价账户。'};
}
function reconcile(account) {
  const integrity = S.verify(account);
  if (!integrity.ok) return { ok: false, reason: integrity.reason };
  if (account.simulatorHash !== S.fingerprint()) return { ok: false, reason: '模拟器版本不匹配，需使用导出时对应源码重放' };
  let rebuilt = S.create(account.rules, { id: account.id, at: account.createdAt, modelHash: account.modelHash,
    mode: account.mode, previousExperiment: account.previousExperiment });
  const observations = account.journal.filter(e => e.type === 'OBSERVATION');
  for (const row of observations) rebuilt = S.step(rebuilt, row.data);
  const terminal = account.journal[account.journal.length - 1];
  if (terminal?.type === 'PAUSE') rebuilt = S.step(rebuilt, terminal.data.trigger);
  const fills = a => a.journal.filter(e => e.type === 'FILL').map(e => e.data);
  const cashDiff = Math.abs(account.cash - rebuilt.cash), equityDiff = Math.abs(S.summary(account).equity - S.summary(rebuilt).equity);
  const fillMatch = JSON.stringify(fills(account)) === JSON.stringify(fills(rebuilt));
  const stateMatch = account.seal === rebuilt.seal;
  const overview = S.summary(account), confirmed = account.curve.filter(p => !p.stale);
  const reasons = {};
  for (const e of observations) for (const d of e.data.decisions || []) if (!d.eligible)
    reasons[d.reason || '未记录原因'] = (reasons[d.reason || '未记录原因'] || 0) + 1;
  const evidence = { mode: account.mode, modelHash: account.modelHash, ruleHash: account.ruleHash,
    firstObservation: observations[0]?.at || null, lastObservation: observations[observations.length-1]?.at || null,
    sampledSessions: new Set(observations.map(e => e.data.date)).size,
    closingSessions: new Set(observations.filter(e=>Object.values(e.data.quotes || {}).some(q=>String(q.time || '').slice(11,16)>='15:00')).map(e=>e.data.date)).size,
    confirmedNavSessions: confirmed.length, coverageGaps: overview.coverageGaps,
    unresolvedPositions: overview.stale, openPositions: account.positions.length,
    rejectedReasons: reasons,
    performanceStatus: overview.stale || overview.coverageGaps ? 'incomplete-valuation-or-coverage' :
      observations.length ? 'sampled-paper-observations-only' : 'awaiting-observations',
    strategyValidated: false,
    interpretation: account.mode === 'historical-proxy' ? '仅检验历史代理账户管线，缺完整App历史输入；不能验证完整策略或自动提升标签' :
      '冻结模型的前瞻模拟记录；采样遗漏、报价容量代理及观察样本限制仍在，重放一致不证明收益优势' };
  return { ok: cashDiff <= .001 && equityDiff <= .001 && fillMatch && stateMatch,
    observations: observations.length, cashDiff, equityDiff, fillMatch, stateMatch,
    evidence, labelOutcomes: outcomes(account),
    expected: S.summary(account), replayed: S.summary(rebuilt),
    reason: stateMatch ? '观察日志逐条重放，现金、持仓、成交与净值一致' : '事件或状态未完全重放；暂停实验并检查版本与最后状态' };
}
if (require.main === module) {
  const input = process.argv[2]; if (!input) { console.error('Usage: node tools/reconcile-shadow.js exported.json [report.json]'); process.exit(1); }
  const data = JSON.parse(fs.readFileSync(path.resolve(input), 'utf8')), account = data.account || data;
  const report = reconcile(account); if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2)); process.exitCode = report.ok ? 0 : 1;
}
module.exports = { reconcile, outcomes };
