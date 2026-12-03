'use strict';
const assert = require('assert');
const S = require('../www/js/shadow.js');
let pass = 0, fail = 0;
function ok(name, test) { try { assert.ok(test); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name); } }
const time = (d, t = '10:00:00') => Date.parse(d + 'T' + t + '+08:00');
const d1 = '2026-12-02', d2 = '2026-12-03', d3 = '2026-12-04';
const quote = (d = d1, t = '10:00:00', extra = {}) => Object.assign({ code: '600001', name: '样本',
  time: d + ' ' + t, price: 10, open: 10, high: 10.1, low: 9.9, prevClose: 10,
  limitUp: 11, limitDown: 9, amount: 1e8 }, extra);
const frame = (d = d1, t = '10:00:00', extra = {}) => Object.assign({ date: d, at: time(d, t), trading: true,
  sessionVerified: true, allowNew: true, marketCap: 50, modelHash: 'model1', quotes: { '600001': quote(d, t) },
  decisions: [{ code: '600001', name: '样本', theme: '同题材', eligible: true, weight: 20, reason: '固定样本' }] }, extra);
const start = extra => S.create(Object.assign({}, extra), { at: time(d1, '09:59:00'), modelHash: 'model1' });
const order = extra => S.step(start(extra), frame());
const bought = extra => S.step(order(extra), frame(d1, '10:01:00', { quotes: { '600001': quote(d1, '10:01:00', { amount: 1.1e8 }) } }));

let a = start();
ok('初始现金与净值一致', S.summary(a).equity === 100000 && a.positions.length === 0);
ok('参数与日志可校验', S.verify(a).ok && a.ruleHash && a.modelHash === 'model1');
const original = JSON.stringify(a); const pending = S.step(a, frame());
ok('纯函数不修改旧账户', JSON.stringify(a) === original);
ok('决策当下只记订单不追认成交', pending.positions.length === 0 && pending.orders.length === 1);
ok('日志先观察后订单', pending.journal[1].type === 'OBSERVATION' && pending.journal[2].type === 'ORDER');
const filled = bought();
ok('后续新报价和新增成交额才模拟成交', filled.positions.length === 1 && filled.counters.buys === 1);
ok('滑点向不利方向且股数按整手', filled.positions[0].price === 10.01 && filled.positions[0].qty % 100 === 0);
ok('成交有最低佣金和余额约束', filled.totalFees >= 5 && filled.cash >= 0 && filled.cash < 100000);
ok('逐笔现金对账', Math.abs(filled.cash + filled.positions[0].qty * filled.positions[0].price + filled.totalFees - 100000) < .011);
ok('同一观察幂等', JSON.stringify(S.step(filled, frame(d1, '10:01:00'))) === JSON.stringify(filled));
const stale = S.step(pending, frame(d1, '10:01:00', { quotes: { '600001': quote(d1) } }));
ok('报价没有晚于决策就不成交', stale.positions.length === 0);
const noTurn = S.step(pending, frame(d1, '10:01:00'));
ok('成交额没有增加不成交', noTurn.positions.length === 0);
const limit = S.step(pending, frame(d1, '10:01:00', { quotes: { '600001': quote(d1, '10:01:00', {
  price: 11, open: 11, high: 11, low: 11, amount: 2e8 }) } }));
ok('涨停锁定不假定排队买入', limit.positions.length === 0 && limit.journal.some(e => e.type === 'NO_FILL'));
const tiny = S.step(pending, frame(d1, '10:01:00', { quotes: { '600001': quote(d1, '10:01:00', { amount: 1e8 + 100 }) } }));
ok('新增成交量不足整手保留未成交', tiny.positions.length === 0);
const drop = q => ({ quotes: { '600001': q }, decisions: [], allowNew: false });
a = S.step(filled, frame(d1, '14:00:00', drop(quote(d1, '14:00:00', { price: 9.2, low: 9.2, amount: 2e8 }))));
ok('触发止损先产生退出意图', a.positions[0].exit === 'stop' && a.positions.length === 1);
a = S.step(a, frame(d1, '14:01:00', drop(quote(d1, '14:01:00', { price: 9.2, low: 9.2, amount: 2.1e8 }))));
ok('T+1当日不得止损卖出', a.positions.length === 1 && a.journal.some(e => e.data.reason?.includes('T+1')));
a = S.step(a, frame(d1, '15:00:03', Object.assign(drop(quote(d1, '15:00:03', { amount: 2.2e8 })), {trading:false})));
a = S.step(a, frame(d2, '10:00:00', drop(quote(d2, '10:00:00', { price: 9, open: 9, high: 9, low: 9, amount: 3e8 }))));
ok('跌停锁死退出保留持仓与意图', a.positions.length === 1 && a.orders.some(o => o.side === 'sell'));
const beforeSale = a;
a = S.step(a, frame(d2, '10:01:00', drop(quote(d2, '10:01:00', { price: 9.1, open: 9, low: 9, high: 9.2, amount: 3.1e8 }))));
ok('开板有新成交证据后不按原止损价美化卖出', a.positions.length === 0 && a.realized < -1500 && a.realized < -S.summary(filled).plannedRisk);
ok('清仓净值等于现金并计入双边费用', S.summary(a).equity === a.cash && a.totalFees > filled.totalFees);
ok('回撤包含无法卖出的跌停估值', S.summary(a).maxDrawdownPct > 1);
ok('单日与连续跌停压力损失独立于计划止损', S.summary(filled).stressOneLimit > S.summary(filled).plannedRisk &&
  S.summary(filled).stressThreeLimits > S.summary(filled).stressOneLimit);
const expire = S.step(pending, frame(d2, '10:00:00', { decisions: [] }));
ok('未成交买单跨日到期，不补造次日买入', expire.positions.length === 0 && expire.orders.length === 0 && expire.journal.some(e => e.type === 'EXPIRE'));
const changed = S.step(filled, frame(d2, '10:00:00', { modelHash: 'model2' }));
ok('模型版本变化自动暂停旧实验', changed.status === 'rules-changed' && changed.lastAt === filled.lastAt);
const corrupt = JSON.parse(JSON.stringify(filled)); corrupt.cash++;
ok('账户被改写可检测', !S.verify(corrupt).ok);
const logCorrupt = JSON.parse(JSON.stringify(filled)); logCorrupt.journal[1].data.marketCap = 100;
ok('历史输入改写可检测', !S.verify(logCorrupt).ok);
const noQuote = S.step(filled, frame(d2, '10:00:00', { quotes: {}, decisions: [] }));
ok('缺当日行情保留旧值但标待确认', S.summary(noQuote).stale === 1 && noQuote.positions.length === 1);
const action = S.step(filled, frame(d2, '10:00:00', drop(quote(d2, '10:00:00', { corporateAction: true, price: 5, open: 5, high: 5, low: 5 }))));
ok('除权证据不足不把价格腰斩当真实盈亏', action.positions[0].reconcile && S.summary(action).stale === 1);
const gap = S.step(filled, frame(d3, '10:00:00', { decisions: [], sessionCalendar: [d1, d2, d3] }));
ok('未打开App的交易日显式计覆盖缺口', gap.coverageGaps === 1 && gap.sessions.length === 3);
const unverified = S.step(filled, frame(d2, '10:00:00', { sessionVerified: false }));
ok('无交易日证据不推进持有天数', unverified.sessions.length === 1);
const maxed = start({ maxEvents: 30 });
ok('日志接近容量先暂停不删除记录', S.step(maxed, frame()).status === 'capacity');
const rejected = S.step(start(), frame(d1, '10:00:00', { decisions: [{ code: '600001', eligible: false, reason: '封板' }] }));
ok('拒绝原因也进入不可覆盖观察记录', rejected.journal.some(e => e.type === 'OBSERVATION' && e.data.decisions[0].reason === '封板') && rejected.orders.length === 0);
const themeA = bought();
const two = frame(d1, '10:02:00', { quotes: { '600001': quote(d1, '10:02:00', { amount: 1.2e8 }),
  '600002': quote(d1, '10:02:00', { code: '600002', amount: 1e8 }) },
  decisions: [{ code: '600002', eligible: true, name: '同线', theme: '同题材', weight: 20 }] });
let themeB = S.step(themeA, two); two.at = time(d1, '10:03:00');two.quotes['600002'].time = d1 + ' 10:03:00';two.quotes['600002'].amount = 2e8;two.quotes['600001'].time = d1 + ' 10:03:00';
themeB = S.step(themeB, two);
ok('同题材总敞口限制25%而非逐只20%叠加', (S.summary(themeB).themes['同题材'] || 0) / S.summary(themeB).equity <= .251);
const small = bought({ initialCash: 500 });
ok('资金不足最小整手不会透支', small.positions.length === 0 && small.cash === 500);
const first = S.step(start(), frame(d1, '10:00:00', { allowNew: false }));
ok('全局暂停新增仍记录观测', first.journal.some(e => e.type === 'OBSERVATION') && first.orders.length === 0);
ok('日志按序可审计，实验结束后链仍完整', S.verify(a).ok && a.journal.every((e, i) => e.seq === i + 1));
const reconcile = require('./reconcile-shadow.js').reconcile;
ok('导出观察逐条重放现金净值逐笔完全一致',reconcile(a).ok&&reconcile(a).cashDiff===0&&reconcile(a).equityDiff===0);
ok('拒绝记录亦可确定性重放',reconcile(rejected).ok);
ok('规则变更暂停结果同样可对账',reconcile(changed).ok);
ok('容量暂停完整保留触发输入，可重放对账',reconcile(S.step(maxed,frame())).ok);
ok('损坏账户摘要显式失效而非崩溃或假称有效',S.summary(corrupt).integrity===false);
const overnight = S.step(filled,frame(d2,'10:00:00',{decisions:[]}));
ok('漏采收盘不把跨日权益当已核对',overnight.positions[0].reconcile&&S.summary(overnight).stale===1);
const exact=bought({initialCash:50050.4,singleWeight:20,maxWeight:20,themeWeight:20});
ok('成交后按实际权益约束总仓单股题材，不因费用越界',S.summary(exact).weight<=20&&
  S.summary(exact).themes['同题材']/S.summary(exact).equity*100<=20);
const memory={}; const store={get:(k,d)=>k in memory?JSON.parse(JSON.stringify(memory[k])):d,
  set:(k,v)=>{memory[k]=JSON.parse(JSON.stringify(v));return true;}};
S.save(store,filled);
const restarted=S.restart(store,null,{at:time(d2),modelHash:'model2'});
ok('另启前先保留旧实验完整日志',restarted.ok&&S.archived(store,filled.id).account.seal===filled.seal&&S.archives(store).length===1);
ok('新实验资金独立，不把未退出持仓补成成交',S.read(store).cash===100000&&S.read(store).positions.length===0&&
  S.read(store).previousExperiment.openPositions===1);
ok('带前实验引用的新实验仍能确定性重放',reconcile(S.read(store)).ok);
const blocked={get:(k,d)=>k===S.KEY?filled:d,set:()=>false};
ok('归档落盘失败不覆盖当前实验',!S.restart(blocked,null,{at:time(d2),modelHash:'model2'}).ok&&blocked.get(S.KEY).seal===filled.seal);
const badStore={get:(k,d)=>k===S.KEY?corrupt:d,set:()=>{throw Error('不应覆盖');}};
ok('损坏日志不能以另启功能悄悄覆盖',!S.restart(badStore,null,{at:time(d2)}).ok);
const described=require('./reconcile-shadow.js').outcomes(a);
ok('标签结果由当时日志还原完成交易，未退出不假定平仓',described.closedTrades===1&&described.openTrades===0&&
  described.labels[0].netPnl===a.realized&&require('./reconcile-shadow.js').outcomes(filled).openTrades===1);
ok('对账结果明确工程通过不等于收益优势',reconcile(a).evidence.strategyValidated===false&&reconcile(action).evidence.unresolvedPositions===1);
console.log('\n通过 ' + pass + ' / 失败 ' + fail); process.exit(fail ? 1 : 0);
