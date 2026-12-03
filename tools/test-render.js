/**
 * 渲染冒烟测试：用真实结构的 state 跑一遍四个页面，
 * 检查是否抛错、是否出现 undefined / NaN 之类的脏输出。
 */
const path = require('path');
const fs = require('fs');

/* 固定时钟：市场时段/当日盈亏的"今天"必须确定，测试不随运行时刻漂移 */
const FIXED_TS = new Date('2026-11-23T20:10:00+08:00').getTime();
const RealDate = Date;
class FixedDate extends RealDate {
  constructor() { if (!arguments.length) super(FIXED_TS); else super(...arguments); }
  static now() { return FIXED_TS; }
}
global.Date = FixedDate;

global.window = {};
const classes = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
const storageMap=new Map();window.localStorage={get length(){return storageMap.size;},key:i=>Array.from(storageMap.keys())[i],getItem:k=>storageMap.get(k)||null,setItem:(k,v)=>storageMap.set(k,v),removeItem:k=>storageMap.delete(k),clear:()=>storageMap.clear()};
global.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  dispatchEvent: () => {},
  getElementById: () => null,
  documentElement: { setAttribute: () => {}, getAttribute: () => 'dark' },
  createElement: () => ({ style: {}, classList: classes, appendChild() {}, setAttribute() {} }),
  head: { appendChild: () => {} },
  body: { appendChild: () => {}, removeChild: () => {} }
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
global.navigator = { userAgent: 'node' };
global.getComputedStyle = () => ({ getPropertyValue: () => '' });
global.localStorage = undefined;

const web = path.resolve(__dirname, '..', 'www', 'js');
['util.js', 'net.js', 'sources.js', 'engine.js', 'shadow.js', 'backup.js', 'portfolio.js', 'kline.js', 'ui.js', 'update.js'].forEach((f) => require(path.join(web, f)));

const YB = global.window.YB;
const E = YB.engine;
const UI = YB.ui;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

function checkHtml(name, html) {
  ok(name + ' 产出 HTML', typeof html === 'string' && html.length > 400, typeof html + ' len=' + (html || '').length);
  ok(name + ' 无 undefined', html.indexOf('undefined') < 0,
    (html.match(/.{0,40}undefined.{0,40}/) || [''])[0]);
  ok(name + ' 无 NaN', html.indexOf('NaN') < 0,
    (html.match(/.{0,40}NaN.{0,40}/) || [''])[0]);
  ok(name + ' 标签闭合平衡', (html.match(/<div/g) || []).length === (html.match(/<\/div>/g) || []).length,
    'open=' + (html.match(/<div/g) || []).length + ' close=' + (html.match(/<\/div>/g) || []).length);
}

/* ---- 构造一份贴近真实的数据 ---- */
const ztPool = [
  { code: '002685', name: '华东重机', price: 7.37, pct: 10, amount: 1.63e8, floatCap: 74.26e8, turnover: 2.2, boards: 4, firstSeal: 92500, sealAmount: 5.32e8, breakTimes: 0, industry: '工程机械' },
  { code: '603324', name: '盛剑科技', price: 22.9, pct: 9.99, amount: 3.1e8, floatCap: 45e8, turnover: 9.1, boards: 2, firstSeal: 101500, sealAmount: 8e7, breakTimes: 1, industry: '环保设备' },
  { code: '002420', name: '毅昌科技', price: 6.42, pct: 9.93, amount: 3.7e7, floatCap: 25.9e8, turnover: 1.4, boards: 1, firstSeal: 92500, sealAmount: 2.5e7, breakTimes: 0, industry: '家电零部件' },
  { code: '300123', name: '某ST股', price: 3.2, pct: 5, amount: 2e7, floatCap: 12e8, turnover: 3.2, boards: 1, firstSeal: 130000, sealAmount: 1e6, breakTimes: 0, industry: '其他' }
];

const emotion = E.emotion({
  zt: 16, dt: 15, zb: 11, maxBoard: 3,
  up: 1500, down: 3700, volRatio: 0.94, premium: 0.8, advanceRate: 0.25
});

const short = E.shortPool(ztPool);

const swingItems = [
  {
    code: '688820', name: '盛合晶微', price: 99.45, pct: 0.05, floatCap: 320e8,
    score: 60, grade: 'B', buyReady: true, heapMonths: 4, gather: 18.3, volShrink: 0.42,
    isYin: true, limitUpDays: 1, pos250: 0.72, pos60: 0.66, weekUp: true, ma20Up: true,
    ma20: 95.2, todayPct: 0.05,
    conditions: { heap: true, weekUp: true, ma20Up: true, bull: true, hasLimitUp: true, shrink: true, yin: true, notHigh: true, steady: true, aboveMa20: true }
  },
  {
    code: '688372', name: '伟测科技', price: 88.96, pct: -3.39, floatCap: 180e8,
    score: 52, grade: 'C', buyReady: false, heapMonths: 3, gather: 22.1, volShrink: 0.61,
    isYin: true, limitUpDays: 1, pos250: 0.81, pos60: 0.7, weekUp: true, ma20Up: true,
    ma20: 87.1, todayPct: -3.39,
    conditions: { heap: false, weekUp: true, ma20Up: true, bull: false, hasLimitUp: true, shrink: true, yin: true, notHigh: true, steady: true, aboveMa20: true }
  }
];

const st = {
  tab: 'market',
  pickTab: 'short',
  market: {
    indexes: [
      { code: '000001', name: '上证指数', price: 3559.94, pct: -0.78, amount: 1.9e11, vol: 1.3e8 },
      { code: '399001', name: '深证成指', price: 10542.86, pct: -1.09, amount: 2.4e11, vol: 1.7e8 },
      { code: '399006', name: '创业板指', price: 2281.70, pct: -1.29, amount: 1.3e11, vol: 8e7 }
    ],
    emotion,
    premium: { avgPct: 0.8, advanceRate: 0.25, count: 41 },
    sectors: short.sectors,
    ladder: [{ boards: 3, count: 2 }, { boards: 2, count: 5 }, { boards: 1, count: 9 }],
    turnover: 4.3e11,
    volume: Object.assign(E.volumeRegime(1.3051472e12, {
      volRatio: 0.894, downDays: 2, peakDrawdown: -0.199, trend5: 0.956
    }), { funds: { ztAmount: 1.2e10, dtAmount: 2.4e9 } }),
    snapshot: { zt: 46, dt: 15, zb: 11, maxBoard: 4, up: 1500, down: 3900, flat: 40 },
    updatedAt: Date.now(),
    counts: { zt: 16, dt: 15, zb: 11 }
  },
  short,
  swing: { items: swingItems, filter: 'ready', scanned: 68 },
  swingScanning: false
};

console.log('\n渲染冒烟测试');

console.log('\n· 市场页');
checkHtml('市场页', UI.renderMarket(st));

console.log('\n· 选股页（短线）');
checkHtml('短线池', UI.renderPicks(st));

console.log('\n· 选股页（波段）');
st.pickTab = 'swing';
checkHtml('波段池', UI.renderPicks(st));
st.pickTab = 'short';

console.log('\n· 风控页');
checkHtml('风控页', UI.renderRisk(st));

console.log('\n· 设置页');
checkHtml('设置页', UI.renderSettings(st));

console.log('\n· 空态');
checkHtml('无数据市场页', UI.renderMarket({ market: null }));
checkHtml('无涨停选股页', UI.renderPicks({ market: st.market, short: { list: [], sectors: [] }, pickTab: 'short' }));
checkHtml('未扫描波段页', UI.renderPicks({ market: st.market, pickTab: 'swing', swing: null, swingScanning: false }));

console.log('\n· 持仓页');
const PF = YB.pf;
const pfPhase = E.emotion({ zt: 35, dt: 5, zb: 12, maxBoard: 4, up: 2400, down: 2600, volRatio: 1.0, premium: 1.2 });

PF.reset();
PF.add({ code: '600000', name: '浦发银行', shares: 2000, cost: 10.0 });
PF.add({ code: '002685', name: '华东重机', shares: 5000, cost: 7.6 });

const quotes = {
  '600000': { code: '600000', name: '浦发银行', price: 10.7, prev: 10.65, pct: 0.47 },
  '002685': { code: '002685', name: '华东重机', price: 7.1, prev: 7.3, pct: -2.74 }
};
const snap = PF.snapshot(quotes, 100000, 6, pfPhase);
const pfState = { pf: snap, pfLoading: false, market: st.market };

checkHtml('持仓页', UI.renderPortfolio(pfState));

/* 费用与净盈亏（默认万2.5最低5元）：600000 买 20000 元、卖 21400 元 */
{
  const rate = YB.pf.feeRate();
  const r600 = snap.rows.find((r) => r.code === '600000');
  const expect = YB.pf.feeBreakdown(20000, 21400, rate);
  ok('买入佣金触最低 5 元', expect.buyCommission === 5, expect);
  ok('卖出佣金按万2.5（21400×0.025%=5.35）', Math.abs(expect.sellCommission - 5.35) < 1e-9);
  ok('印花税只在卖出端（21400×0.05%=10.7）', Math.abs(expect.stampTax - 10.7) < 1e-9);
  ok('行内费用与费率公式一致', Math.abs(r600.fees - expect.total) < 1e-9, r600.fees);
  ok('净盈亏 = 毛盈亏 − 费用',
    Math.abs(r600.netPnl - (r600.pnl - r600.fees)) < 1e-9, r600.netPnl);
  ok('保本价 = 成本 + 双边费用摊到每股（2000 股摊得少）',
    r600.breakeven > 10.005 && r600.breakeven < 10.05, r600.breakeven);

  /* 用户实际案例：20.94 买 100 股、20.99 卖 → 亏 6 块多，全被最低佣金吃掉 */
  const demoFee = YB.pf.feeBreakdown(2094, 2099, YB.pf.feeRate());
  ok('100 股小单：双边佣金都被打到最低 5 元',
    demoFee.buyCommission === 5 && demoFee.sellCommission === 5, demoFee);
  ok('该笔净亏 ≈ −6.09 元（毛利 5 − 费用 11.09）',
    Math.abs((2099 - 2094 - demoFee.total) - (-6.0914)) < 0.01, demoFee.total);
  ok('保本卖价 21.051（比成本高 0.53%；2026-11-28 修复:保本价须覆盖卖出侧最低佣金）',
    Math.abs(YB.pf.breakevenPrice(20.94, 100) - 21.051) < 0.01,
    YB.pf.breakevenPrice(20.94, 100));
  ok('持仓页显示保本价与净盈亏',
    UI.renderPortfolio(pfState).indexOf('保本价') >= 0 &&
    UI.renderPortfolio(pfState).indexOf('净盈亏') >= 0);
}

ok('持仓市值 = 2000×10.7 + 5000×7.1', Math.abs(snap.totalMV - (21400 + 35500)) < 1, snap.totalMV);
ok('总盈亏为负', snap.totalPnl < 0, snap.totalPnl);
ok('仓位按总资金算', Math.abs(snap.totalWeight - 56.9) < 0.1, snap.totalWeight);
ok('单只权重 = 市值 ÷ 总资金', Math.abs(snap.rows[0].weight - snap.rows[0].marketValue / 100000 * 100) < 1e-9, snap.rows[0].weight);
ok('跌破止损被识别', snap.rows.some((r) => r.status === 'stop'),
  snap.rows.map((r) => r.code + ':' + r.status));

const issues = PF.audit(snap);
ok('体检发现超仓问题', issues.some((i) => /总仓位/.test(i.title)), issues.map((i) => i.title));

/* 单只上限 = min(总仓上限, 2×首仓)：主升期总仓 50%、首仓 20%，一只票 45% 已是半仓单吊 */
const tight = Object.assign({}, snap, {
  phaseMax: 50, phaseFirst: 20, phaseName: '主升期', totalWeight: 45,
  rows: snap.rows.map((r) => Object.assign({}, r, { weight: 45 }))
});
ok('主升期单只 45% 被判偏重（上限 40% = 首仓×2）',
  PF.audit(tight).some((i) => /单只仓位偏重/.test(i.title)),
  PF.audit(tight).map((i) => i.title));
ok('单只 38% 不触发（低于 2×首仓）',
  !PF.audit(Object.assign({}, tight, { rows: tight.rows.map((r) => Object.assign({}, r, { weight: 38 })) }))
    .some((i) => /单只仓位偏重/.test(i.title)));

// 加权成本合并
PF.add({ code: '600000', name: '浦发银行', shares: 1000, cost: 11.2 });
const merged = PF.list().filter((x) => x.code === '600000')[0];
ok('同代码买入按加权成本合并', merged.shares === 3000 && Math.abs(merged.cost - (2000 * 10 + 1000 * 11.2) / 3000) < 1e-9,
  merged.shares + '股 @ ' + merged.cost.toFixed(4));

PF.close(merged.id, 11.5);
ok('清仓后持仓减少', PF.list().length === 1, PF.list().length);
ok('交割单记一笔', PF.realized().count === 1, PF.realized().count);
const feeClose = YB.pf.feeBreakdown(3000 * 10.4, 3000 * 11.5, YB.pf.feeRate());
ok('清仓已实现 = 毛利 − 双边费用',
  Math.abs(PF.realized().total - (3300 - feeClose.total)) < 0.01, PF.realized().total);
ok('交割单记了费用', Math.abs(PF.closedList()[0].fees - feeClose.total) < 1e-9,
  PF.closedList()[0].fees);

/* 当日盈亏口径：今天买的按成本算，昨天以前买的按昨收算（券商口径） */
const todayStr = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()); })();
const arrNow = PF.list();
ok('add 会记最近买入日', arrNow.every((x) => x.lastBuy === YB.util.dateStr()),
  arrNow.map((x) => x.lastBuy));

const y = arrNow.find((x) => x.code === '002685');
y.lastBuy = '20261122';          // 假装是昨天买的
PF.save(arrNow);
const snap2 = PF.snapshot(quotes, 100000, 6, pfPhase);
ok('今天买的票：当日盈亏 = 现价−成本（600000 昨收 10.65）',
  Math.abs(snap.rows.find((r) => r.code === '600000').todayPnl - (10.7 - 10.0) * 2000) < 1,
  snap.rows.find((r) => r.code === '600000').todayPnl);
ok('昨天买的票：当日盈亏 = 现价−昨收',
  Math.abs(snap2.rows.find((r) => r.code === '002685').todayPnl - (7.1 - 7.3) * 5000) < 1,
  snap2.rows.find((r) => r.code === '002685').todayPnl);
ok('今日清仓的已实现计入 realizedToday', snap2.realizedToday === PF.realized().total,
  snap2.realizedToday);
ok('今日盈亏合计 = 持仓当日 + 已实现',
  Math.abs(snap2.totalToday - ((7.1 - 7.3) * 5000 + PF.realized().total)) < 1, snap2.totalToday);

const pfState2 = { pf: snap2, pfLoading: false, market: st.market };
/* 概览卡改版后，「今日盈亏」是含已实现的总数，已实现部分单独一行标注 */
ok('含已实现时单独标注', UI.renderPortfolio(pfState2).indexOf('其中已实现') >= 0);

PF.reset();
const emptyState = { pf: PF.snapshot({}, 100000, 6, pfPhase), pfLoading: false };
checkHtml('空持仓页', UI.renderPortfolio(emptyState));
ok('空持仓页有添加入口', UI.renderPortfolio(emptyState).indexOf('btnAddPos') >= 0);

console.log('\n· 减仓与交割单统计');
PF.reset();
PF.add({ code: '600001', name: '邯郸钢铁', shares: 1000, cost: 10 });
const before = PF.list()[0];
const red = PF.reduce(before.id, 400, 11);
const after = PF.list()[0];
ok('减仓后剩余股数正确', after && after.shares === 600, after && after.shares);
ok('减仓不改变成本价', after && Math.abs(after.cost - 10) < 1e-9, after && after.cost);
ok('减仓写一条部分交割单', red && red.partial === true && red.shares === 400, red && red.shares);
const redFee = YB.pf.feeBreakdown(10 * 400, 11 * 400, YB.pf.feeRate());
ok('减仓已实现 = 毛利 − 该笔费用',
  Math.abs(red.pnl - (400 - redFee.total)) < 0.01, red.pnl);
ok('减仓记录剩余股数', red.remain === 600, red.remain);

PF.add({ code: '600002', name: '齐鲁石化', shares: 500, cost: 20 });
const lose = PF.close(PF.list().filter((x) => x.code === '600002')[0].id, 18);
const cs = PF.closedStats();
ok('交割单统计：胜 1 负 1', cs.win === 1 && cs.lose === 1, cs.win + '/' + cs.lose);
ok('盈亏比 = 盈利总额 / 亏损总额',
  Math.abs(cs.payoff - cs.gain / cs.loss) < 1e-9, cs.payoff);
ok('交割单统计含平均持有天数', cs.avgHold >= 1, cs.avgHold);
ok('交割单统计里也有全部记录', cs.list.length === 2, cs.list.length);
ok('亏损笔金额为负', lose.pnl < 0, lose.pnl);

console.log('\n· 持仓排序与自选');
PF.reset();
PF.add({ code: '600003', name: '甲股票', shares: 1000, cost: 10 });
PF.add({ code: '600004', name: '乙股票', shares: 500, cost: 30 });
/* 都当成昨天以前买的：当日盈亏按昨收算，排序才测得出差别 */
PF.save(PF.list().map((x) => Object.assign({}, x, { lastBuy: '20261120' })));
const sortSnap = PF.snapshot({
  '600003': { code: '600003', name: '甲股票', price: 11, prev: 10.9, pct: 0.9 },
  '600004': { code: '600004', name: '乙股票', price: 31, prev: 33, pct: -6 }
}, 100000, 6, pfPhase);
const byMv = UI.renderPortfolio({ pf: sortSnap, pfSort: 'mv' });
const byToday = UI.renderPortfolio({ pf: sortSnap, pfSort: 'today' });
/* 只比「持仓明细」段内的顺序：今日归因卡里也会出现股票名，且按绝对值排 */
const dMv = byMv.slice(byMv.indexOf('持仓明细'));
const dToday = byToday.slice(byToday.indexOf('持仓明细'));
ok('持仓可按市值排序（乙 1.55万 > 甲 1.1万）', dMv.indexOf('乙股票') < dMv.indexOf('甲股票'));
ok('持仓可按今日盈亏排序（甲 +100 > 乙 -1000）', dToday.indexOf('甲股票') < dToday.indexOf('乙股票'));
ok('排序按钮齐全', /data-pfsort="mv"/.test(byMv) && /data-pfsort="risk"/.test(byMv));

ok('自选入池价可写入', (function () {
  YB.pf.watchAdd('600005', '丙股票', 12.5);
  return YB.pf.watchList()[0].base === 12.5;
})());
ok('自选补记入池价只写一次', (function () {
  YB.pf.watchSetBase('600005', 99);
  return YB.pf.watchList()[0].base === 12.5;
})());
ok('自选可批量移出', (function () {
  YB.pf.watchAdd('600006', '丁股票', 8);
  YB.pf.watchRemoveMany(['600005', '600006']);
  return YB.pf.watchList().length === 0;
})());

const wRows = [
  { code: '600003', name: '甲股票', price: 11, pct: 0.9, boards: 2, inPool: true, tags: ['总龙'], base: 10, sincePct: 10, at: Date.now() },
  { code: '600004', name: '乙股票', price: 31, pct: -6, boards: 0, inPool: false, tags: [], base: 33, sincePct: -6.1, at: Date.now() }
];
const wState = { pfTab: 'watch', watch: { rows: wRows, loaded: true }, watchSort: 'pct' };
const wHtml = UI.renderPortfolio(wState);
checkHtml('自选页', wHtml);
ok('自选有添加输入框', wHtml.indexOf('wAddInput') >= 0);
ok('自选按主线/池外分组', wHtml.indexOf('主线在池') >= 0 && wHtml.indexOf('池外观察') >= 0);
ok('自选显示入池以来涨跌', wHtml.indexOf('入池 +10.00%') >= 0);
const wManage = UI.renderPortfolio({ pfTab: 'watch', watch: { rows: wRows }, watchManage: true, watchSel: new Set(['600003']) });
ok('管理态出勾选框', wManage.indexOf('data-wsel="600003"') >= 0);
ok('管理态底部操作条', wManage.indexOf('data-wdelsel') >= 0);
ok('管理态隐藏建仓按钮', wManage.indexOf('data-wpos') < 0);
ok('非管理态有建仓入口', wHtml.indexOf('data-wpos="600004"') >= 0);
checkHtml('自选空态', UI.renderPortfolio({ pfTab: 'watch', watch: { rows: [], loaded: true } }));
ok('自选未加载时显示取数中', UI.renderPortfolio({ pfTab: 'watch', watch: { rows: [], loaded: false } }).indexOf('正在获取自选行情') >= 0);

console.log('\n· 设置二级页');
['datasource', 'advanced', 'about'].forEach(function (n) {
  checkHtml('二级页 ' + n, UI.renderSettingsSub({ stack: [{ name: n }], market: st.market }));
});
const advHtml = UI.renderSettingsSub({ stack: [{ name: 'advanced' }], market: st.market });
ok('高级页有更新通道入口（可切自建源）',
  advHtml.indexOf('更新通道') >= 0 && advHtml.indexOf('fUpdateBase') >= 0);
checkHtml('设置主页', UI.renderSettings(st));
const settingsHtml = UI.renderSettings(st);
ok('设置主页有 5 个二级入口（风控与纪律/数据源/高级/更新/关于）',
  (settingsHtml.match(/data-nav="/g) || []).length === 5,
  (settingsHtml.match(/data-nav="/g) || []).length);
ok('设置页含软件更新入口', settingsHtml.indexOf('软件更新') >= 0);
ok('设置页显示真实版本号而非 v1.0',
  /野人量化 v[\d.]+/.test(settingsHtml) && settingsHtml.indexOf('野人量化 v1.0') < 0,
  (settingsHtml.match(/野人量化 v[\d.]*/) || [])[0]);

console.log('\n· 个股页（极简布局）');
{
  const bars = [];
  let px = 10;
  for (let i = 0; i < 60; i++) {
    const o = px, c2 = +(px * (1 + Math.sin(i / 5) * 0.02)).toFixed(2);
    bars.push({
      date: '2026-0' + (1 + Math.floor(i / 30)) + '-' + String((i % 28) + 1).padStart(2, '0'),
      open: o, close: c2, high: +(Math.max(o, c2) * 1.01).toFixed(2),
      low: +(Math.min(o, c2) * 0.99).toFixed(2), vol: 1e6 + i * 1e4
    });
    px = c2;
  }

  const analysis = {
    code: '600000', name: '浦发银行', price: 10.5, pct: 1.2,
    verdict: 'watch', verdictText: '只做回封',
    reasons: ['当前绝对龙头，市场注意力集中在这里', '已在天花板，需破局才可参与'],
    position: {
      vwap60: 8.21, devFromCost: 27.9, pos60: 0.79, pos250: 0.79,
      volTrend: 1.41, vol: { r20: 1.4, r60: 2.2, pct120: 0.65 }
    },
    gene: { count: 16, window: 250, threshold: 9.5, avgNext: 2.67, premiumRate: 0.56,
      continueRate: 0.44, lastDaysAgo: 1, verdict: '中性，接力看当天盘口' },
    tech: { ma5: 10.74, ma10: 10.12, ma20: 9.54, ma60: 8.48, align: '多头排列',
      resistance: 10.74, support: 10.12, toResistance: 2.7, toSupport: -2.9, aboveMa20: 10.1 },
    rs: { stockReturn: 34.5, indexReturn: -4.2, rs: 1.405, label: '强于大盘' },
    plan: { stopPrice: 10.02, stopBasis: '跌破支撑 10.12', stopPct: 4.6,
      target1: 11.55, target2: 13.65, suggested: 10, firstEntry: 10, amount: 10000 },
    sector: { name: '家电', rank: 1, total: 4, limitUp: 2 }
  };

  const chips = {
    dist: [], lo: 8, hi: 12, step: 0.04, price: 10.5,
    profitRatio: 0.52, avgCost: 9.86, p5: 8.9, p95: 11.4,
    concentration: 18.1, peakPrice: 10.3, window: 150, devFromAvg: 6.5
  };

  const minute = [];
  for (let i = 0; i < 240; i++) {
    const t = i < 120 ? 570 + i : 780 + (i - 120);
    minute.push({ t: t, price: 10 + Math.sin(i / 20) * 0.15, avg: 10.02,
      vol: 1000 + (i % 20) * 60, cumVol: (i + 1) * 1000, cumAmt: 0 });
  }

  const quote = { price: 10.5, pct: 1.2, open: 10.4, high: 10.6, low: 10.3,
    amount: 1.2e8, turnover: 19.3, volRatio: 1.04, floatCap: 200e8, pe: 12, prev: 10.37 };

  const mk = function (extra) {
    return {
      stack: [{ name: 'kline', code: '600000' }],
      kline: Object.assign({
        code: '600000', name: '浦发银行', period: 'day', loading: false,
        view: bars, bars: { day: bars }, analysis: analysis,
        minute: minute, chips: chips, quote: quote
      }, extra || {})
    };
  };

  const html = UI.renderKline(mk({}));
  checkHtml('个股页', html);

  /* 结构 */
  ok('默认显示日K（筹码叠加在K线上）', html.indexOf('data-chart="day" class="on"') >= 0);
  ok('主图切换四档：分时/日K/周K/月K', (html.match(/data-chart=/g) || []).length === 4);
  ok('周K与月K按钮存在', html.indexOf('data-chart="week"') >= 0 &&
    html.indexOf('data-chart="month"') >= 0);
  ok('不再有侧边竖排菜单', html.indexOf('chart-tabs') < 0);
  ok('不沿用旧版 kperiod 结构', html.indexOf('kperiod') < 0);
  ok('不再有十字光标 DOM 行', html.indexOf('klineInfo') < 0);
  ok('决策在主图之前', html.indexOf('dv-v') < html.indexOf('mainChart'));

  /* 决策：结论 + 三格 */
  ok('显示结论', html.indexOf('只做回封') >= 0);
  ok('显示止损价', html.indexOf('10.02') >= 0);
  ok('显示目标价', html.indexOf('11.55') >= 0);
  ok('显示模拟新增预算', html.indexOf('模拟新增') >= 0 && html.indexOf('10%') >= 0);

  /* 指标网格：信息不能因极简而丢失；分组重构后标签更完整 */
  const must = ['量价均值', '偏离成本', '获利盘', '压力', '支撑', '均线',
    '20日RS', '量能倍数', '涨停次数', '次日溢价', '连板率'];
  must.forEach(function (label) {
    ok('网格含「' + label + '」', html.indexOf('>' + label + '<') >= 0 ||
      html.indexOf('>' + label + '</em>') >= 0, label);
  });
  /* 分组小节标题（语义分组，比旧的四行裸格子好读） */
  ['位置与筹码', '关键价位', '强弱与板块', '涨停基因 · 近1年'].forEach(function (cap) {
    ok('网格分组「' + cap + '」', html.indexOf(cap) >= 0, cap);
  });
  ok('网格含板块排名', html.indexOf('家电') >= 0 && html.indexOf('1/4') >= 0);
  ok('网格保留量价均值数值', html.indexOf('8.21') >= 0);
  ok('网格含获利比例', html.indexOf('52%') >= 0);

  /* 废话必须没有（「涨停基因」从被删的说明文字变成了分组小节标题，不再列入噪音） */
  const noise = ['按住图表滑动', '来源腾讯行情', '绝对数值供参照', '决定这一笔亏在哪',
    '决定值不值得接力', '位置与技术位', '两市量能', '正在刷新'];
  noise.forEach(function (t) {
    ok('已删除说明文字「' + t + '」', html.indexOf(t) < 0, t);
  });

  /* 价格行 */
  ok('价格行含换手与量比', html.indexOf('换手') >= 0 && html.indexOf('量比') >= 0);
  ok('价格行不重复开高低额（图上已有）', html.indexOf('开 ') < 0 && html.indexOf('额 ') < 0);

  /* 分时模式 */
  const minuteHtml = UI.renderKline(mk({ chart: 'minute' }));
  checkHtml('分时模式', minuteHtml);
  ok('分时模式仍显示指标网格', minuteHtml.indexOf('成本') >= 0);
  ok('分时模式隐藏缩放按钮', minuteHtml.indexOf('data-zoom') < 0);
  ok('分时模式价格行显示均价与高低',
    minuteHtml.indexOf('均价') >= 0 && minuteHtml.indexOf('高 <b>') >= 0);
  ok('分时模式不再显示换手/量比', minuteHtml.indexOf('换手') < 0);
  ok('日K 模式显示缩放按钮', html.indexOf('data-zoom') >= 0);
  ok('周K/月K 同样显示缩放按钮', (function () {
    const wk = UI.renderKline(mk({ chart: 'week', period: 'week', view: bars, bars: { day: bars, week: bars } }));
    const mo = UI.renderKline(mk({ chart: 'month', period: 'month', view: bars, bars: { day: bars, month: bars } }));
    return wk.indexOf('data-zoom') >= 0 && mo.indexOf('data-zoom') >= 0;
  })());

  /* 无筹码时降级 */
  const noChips = UI.renderKline(mk({ chart: 'day', chips: null }));
  checkHtml('无筹码', noChips);
  ok('无筹码时仍正常渲染网格', noChips.indexOf('成本') >= 0);

  /* 加载态与错误态 */
  checkHtml('加载态', UI.renderKline({
    stack: [{ name: 'kline' }],
    kline: { code: '1', name: '测试', loading: true }
  }));
  checkHtml('错误态', UI.renderKline({
    stack: [{ name: 'kline' }],
    kline: { code: '1', name: '测试', loading: false, error: '获取失败', view: [] }
  }));
}

console.log('\n· 软件更新页');
{
  const U2 = YB.update;
  const page = function () { return UI.renderSettingsSub({ stack: [{ name: 'update' }] }); };

  /* 1) 还没查过 */
  U2.state.latest = null; U2.state.error = ''; U2.state.checking = false;
  U2.state.downloading = false; U2.state.installError = '';
  const h1 = page();
  checkHtml('更新页-初始', h1);
  ok('初始态只给检查按钮', h1.indexOf('data-up="check"') >= 0 && h1.indexOf('data-up="install"') < 0);
  ok('初始态显示当前版本', /v1\.\d+\.\d+/.test(h1));

  /* 2) 发现新版本 */
  U2.state.latest = {
    versionCode: 99, versionName: '9.9.9', size: 150000,
    releasedAt: '2026-11-21T10:00:00+08:00',
    notes: ['K 线手势按方向分流', '筹码叠加到日 K 右侧']
  };
  const h2 = page();
  checkHtml('更新页-有新版本', h2);
  ok('显示新版本号', h2.indexOf('v9.9.9') >= 0);
  ok('给出下载按钮', h2.indexOf('data-up="install"') >= 0);
  ok('更新说明逐条列出',
    h2.indexOf('手势按方向分流') >= 0 && h2.indexOf('筹码叠加') >= 0);
  ok('显示包体积', /KB/.test(h2));

  /* 3) 已是最新 */
  U2.state.latest = { versionCode: 1, versionName: '0.0.1', notes: [] };
  const h3 = page();
  checkHtml('更新页-已最新', h3);
  ok('无更新时提示已最新', h3.indexOf('已是最新') >= 0);
  ok('无更新时不给下载按钮', h3.indexOf('data-up="install"') < 0);

  /* 4) 检查失败要给出下一步，而不只是报错 */
  U2.state.latest = null;
  U2.state.error = '检查超时，GitHub 相关域名可能需要代理';
  const h4 = page();
  checkHtml('更新页-失败', h4);
  ok('失败时给出可执行的提示', h4.indexOf('代理') >= 0);
  ok('失败时仍能重试', h4.indexOf('data-up="check"') >= 0);

  /* 5) 下载中 */
  U2.state.error = '';
  U2.state.latest = { versionCode: 99, versionName: '9.9.9', notes: [] };
  U2.state.downloading = true;
  U2.state.done = 73; U2.state.total = 100;
  U2.state.stage = '下载中';
  const h5 = page();
  checkHtml('更新页-下载中', h5);
  ok('下载中显示进度条', h5.indexOf('up-prog') >= 0);
  ok('下载中显示百分比', h5.indexOf('73%') >= 0);
  ok('下载中不再重复给下载按钮', h5.indexOf('data-up="install"') < 0);

  /* 复原，避免影响后续用例 */
  U2.state.downloading = false;
  U2.state.done = 0; U2.state.total = 0; U2.state.stage = '';
  U2.state.latest = null;
}

console.log('\n· 更新地址与安装调用');
{
  const U2 = YB.update;
  const meta = {
    versionCode: 99, versionName: '9.9.9', size: 1000, sha256: 'abc123',
    apk: 'dist/yeren-quant.apk', apkCdn: 'dist/cdn/yeren-quant-9.9.9.apk.js'
  };
  const urls = U2.apkUrls(meta);

  ok('给出多个候选源（单点必挂）', urls.length >= 6, urls.length + ' 条');
  ok('地址无重复', new Set(urls).size === urls.length, urls.length + '/' + new Set(urls).size);
  ok('排第一的是 Gitee 镜像（国内快路）',
    /gitee\.com\/xbcla\/the-wildmans-strategy\/raw\/main\/dist\/yeren-quant\.apk$/.test(urls[0]), urls[0]);
  ok('release 固定路径仍在候选里（内容不可变）',
    urls.some(function (u) { return /releases\/latest\/download\/yeren-quant\.apk$/.test(u); }), '');
  ok('有走 .apk.js 的 CDN 副本（jsDelivr 不代理 .apk）',
    urls.some(function (u) { return /\.apk\.js$/.test(u); }), '');
  ok('有仓库原始 .apk 通道',
    urls.some(function (u) { return /\/dist\/yeren-quant\.apk$/.test(u); }), '');
  ok('末尾补了 Release 直链',
    /releases\/download\/v9\.9\.9/.test(urls[urls.length - 1]), urls[urls.length - 1]);

  /* install 必须把 sha256 交给原生，否则镜像缓存旧包会被当成新包装上去 */
  let got = null;
  global.window.__ybBridgeToken='top-frame-token';
  const realBridge = global.window.AndroidBridge;
  global.window.AndroidBridge = {
    versionName: function () { return '1.1.4'; },
    versionCode: function () { return 15; },
    installUpdate: function (json, ver, sha, token) {
      got = { urls: JSON.parse(json), ver: ver, sha: sha, token };
    }
  };
  U2.state.latest = meta;
  const r = U2.install();
  ok('安装走原生通道', r.ok && r.mode === 'native', JSON.stringify(r));
  ok('原生收到版本号', got && got.ver === 99, got && got.ver);
  ok('原生收到 sha256', got && got.sha === 'abc123', got && got.sha);
  ok('原生更新携带主页面独占令牌',got&&got.token==='top-frame-token');
  ok('原生收到完整地址表', got && got.urls.length === urls.length, got && got.urls.length);

  U2.state.downloading = false;
  U2.state.latest = null;
  if (realBridge === undefined) delete global.window.AndroidBridge;
  else global.window.AndroidBridge = realBridge;
}

console.log('\n· 板块二级页');
{
  const pool = [
    { code: '002242', name: '九阳股份', pct: 10.01, amount: 51.29e8, floatCap: 237.8e8,
      turnover: 23.74, boards: 1, firstSeal: 92500, sealAmount: 6448e4,
      sealRatio: 6448e4 / 237.8e8, industry: '小家电', breakTimes: 13 },
    { code: '603868', name: '飞科电器', pct: 10, amount: 3e8, floatCap: 60e8,
      turnover: 5, boards: 2, firstSeal: 95500, sealAmount: 1.5e8,
      sealRatio: 1.5e8 / 60e8, industry: '小家电', breakTimes: 0 }
  ];
  const sst = {
    stack: [{ name: 'sector', key: '小家电' }],
    short: { list: pool, sectors: [] },
    market: st.market
  };
  const secHtml = UI.renderSector(sst);
  checkHtml('板块页', secHtml);
  ok('板块页含返回按钮', secHtml.indexOf('data-nav="back"') >= 0);
  ok('板块页列出全部成员', secHtml.indexOf('九阳股份') >= 0 && secHtml.indexOf('飞科电器') >= 0);
  ok('板块页含审美分', /class="aes-score num">\d+/.test(secHtml));
  ok('板块页成员可点进K线', secHtml.indexOf('data-kline="002242"') >= 0);
  ok('板块页已删排序说明（信息靠排序本身表达）', secHtml.indexOf('按<b>审美</b>排序') < 0);

  const noSec = UI.renderSector({ stack: [{ name: 'sector', key: '空板块' }], short: { list: pool }, market: st.market });
  checkHtml('板块空态', noSec);
  ok('空板块给出提示', noSec.indexOf('没有该板块') >= 0);
}

console.log('\n· 涨停梯队二级页');
{
  const ladder = [
    { boards: 3, count: 2, list: [
      { code: '600001', name: '甲股票', price: 12.3, pct: 10, sealAmount: 2e8, industry: '算力' },
      { code: '600002', name: '乙股票', price: 8.8, pct: 10, sealAmount: 1e8, industry: '算力' }
    ] },
    { boards: 2, count: 1, list: [
      { code: '600003', name: '丙股票', price: 5.5, pct: 10, sealAmount: 5e7, industry: '纺织' }
    ] }
  ];
  const mst = {
    market: {
      indexes: st.market.indexes, emotion: st.market.emotion,
      premium: st.market.premium, sectors: st.market.sectors,
      ladder: ladder, turnover: 4.3e11, updatedAt: Date.now()
    },
    short: st.short
  };
  const collapsed = UI.renderMarket(mst);
  checkHtml('梯队条', collapsed);
  ok('提示点数字查看该档', collapsed.indexOf('点数字查看该档个股') >= 0);
  ok('市场页不再内联展开个股', collapsed.indexOf('甲股票') < 0);

  const lst = { stack: [{ name: 'ladder', boards: 3, code: '3' }], market: { ladder: ladder } };
  const page = UI.renderLadderPage(lst);
  checkHtml('梯队二级页', page);
  ok('二级页展示该档个股', page.indexOf('甲股票') >= 0 && page.indexOf('乙股票') >= 0);
  ok('另一档不显示', page.indexOf('丙股票') < 0);
  ok('个股行带 data-kline', page.indexOf('data-kline="600001"') >= 0);
  ok('标题带板数', page.indexOf('3 板梯队') >= 0);
  ok('汇总给出封单合计', page.indexOf('封单合计') >= 0);

  const emptyPage = UI.renderLadderPage({
    stack: [{ name: 'ladder', boards: 5, code: '5' }], market: { ladder: ladder }
  });
  checkHtml('空档二级页', emptyPage);
  ok('空档给出提示', emptyPage.indexOf('该档暂无个股') >= 0);
}

console.log('\n· 关键内容断言');
const marketHtml = UI.renderMarket(st);
ok('市场页显示阶段', marketHtml.indexOf(emotion.phase) >= 0, emotion.phase);
ok('市场页显示仓位上限', marketHtml.indexOf(String(emotion.maxPosition)) >= 0, emotion.maxPosition);
ok('市场页含涨停梯队', marketHtml.indexOf('涨停梯队') >= 0);
ok('市场页含板块榜', marketHtml.indexOf('板块涨停榜') >= 0);
ok('板块榜行可点击进入二级页', marketHtml.indexOf('data-sector=') >= 0);
ok('市场页含两市量能', marketHtml.indexOf('两市量能') >= 0);
ok('涨停四格已并进家数条（首屏更短）',
  marketHtml.indexOf('breadth-stats') >= 0 && marketHtml.indexOf('stat-grid') < 0);
ok('梯队与高度天花板合并成一张卡（只有一个卡标题）',
  (marketHtml.match(/涨停梯队/g) || []).length >= 1 && marketHtml.indexOf('inline-head') >= 0);
ok('首屏不展开量能资金去向', marketHtml.indexOf('涨停吸金') < 0);
const tailHtml = UI.renderMarket(Object.assign({}, st, {
  market: Object.assign({}, st.market, {
    zbTails: [{ code: '000530', name: '冰山冷热', kind: '投河',
      text: '尾盘投河 -2.9%，收在均价下', tail: -2.9 }]
  })
}));
const dsHtml = UI.renderDataSourcePage({ market: { conceptMode: true, degraded: false } });
ok('数据源页列出同花顺', dsHtml.indexOf('同花顺') >= 0);
ok('数据源页给出当前口径（板块归类走同花顺概念）',
  dsHtml.indexOf('同花顺概念') >= 0, dsHtml.indexOf('同花顺概念'));
const dsHtmlX = UI.renderDataSourcePage({ market: { conceptMode: true,
  xcheck: { east: 55, ths: 90, diff: 35, tol: 3, flag: true,
    text: '东财 55 / 同花顺 90（差 +35）' } } });
ok('家数对账异常时明确提示可能漏票',
  dsHtmlX.indexOf('家数对账') >= 0 && dsHtmlX.indexOf('漏票') >= 0);

const dsHtml2 = UI.renderDataSourcePage({ market: { conceptMode: false } });
ok('概念没取到时说明会退回东财行业', dsHtml2.indexOf('东财行业') >= 0);

/* 管线自测行措辞（2026-11-28）：「等待补挂」只允许出现在还可能等到的时候——
   同花顺真失败（超时未回且未补挂）要明说已退行业口径，不挂着假希望 */
const dsLate = UI.renderDataSourcePage({ market: { conceptMode: true,
  conceptStats: { at: Date.now(), coverage: 0.8, budgetMiss: true, lateMs: 2100 } } });
ok('管线自测:迟到补挂有明确措辞', dsLate.indexOf('已补挂') >= 0);
const dsWait = UI.renderDataSourcePage({ market: { conceptMode: false,
  conceptStats: { at: Date.now(), coverage: 0, budgetMiss: true, lateMs: null } } });
ok('管线自测:预算未赶上且在等待窗口内 → 显示等待补挂',
  dsWait.indexOf('等待补挂') >= 0);
const dsFail = UI.renderDataSourcePage({ market: { conceptMode: false,
  conceptStats: { at: Date.now() - 60000, coverage: 0, budgetMiss: true, lateMs: null } } });
ok('管线自测:同花顺真失败时不再挂「等待补挂」（明说已退行业口径）',
  dsFail.indexOf('已按东财行业出图') >= 0 && dsFail.indexOf('等待补挂') < 0);

ok('市场页提示炸板股的尾盘投河',
  tailHtml.indexOf('尾盘投河') >= 0 && tailHtml.indexOf('冰山冷热') >= 0);
const deepHtml = UI.renderMarket(Object.assign({}, st, { volumeDeep: true }));
ok('深度读数展开后仍能看到资金去向', deepHtml.indexOf('涨停吸金') >= 0);
ok('量能缩量时不用「温和」作主标签', marketHtml.indexOf('温和') < 0);

const picksHtml = UI.renderPicks(st);
ok('选股页含龙一标签', picksHtml.indexOf('龙一') >= 0);
ok('选股页含 ST 否决提示', picksHtml.indexOf('ST') >= 0);

const riskHtml = UI.renderRisk(st);
ok('风控页含黑名单', riskHtml.indexOf('黑名单') >= 0);
ok('风控页含执行清单', riskHtml.indexOf('每日执行清单') >= 0);

{
  const em = { phaseKey: 'main', phase: '主升期', maxPosition: 20, firstPosition: 10 };
  const state = { market: { emotion: em }, pickTab: 'short', short: { list: [{
    code: '600001', name: '测试候选', score: 90, grade: 'A', price: 10, pct: 10,
    boards: 2, turnover: 5, floatCap: 30e8, sealRatio: 0.1, flags: [], tags: [], relay: 'ok'
  }] } };
  state.short.list[0].executionQuote = { code: '600001', price: 10, pct: 0, prevClose: 10,
    open: 10, high: 10.1, low: 9.9, time: '2026-11-23 15:00:03' };
  YB.pf.reset();
  YB.pf.add({ code: '600002', name: '已持仓', cost: 10, shares: 1900 });
  state.pfQuotes = { '600002': { price: 10, prev: 10 } };
  const html = UI.renderPicks(state);
  ok('选股页显示扣除已持仓后的新增上限1%', html.includes('本次新增上限 1%'));
  const previewPicks = html;
  const previewRisk = UI.renderRisk(state);
  state.market.stale = true;
  ok('缓存未确认不显示正数开仓额度', UI.renderPicks(state).includes('等待更新：市场数据尚未确认'));
  delete state.market.stale;
  state.pfQuotes = {};
  ok('持仓报价缺失不把成本估值当可用额度', UI.renderPicks(state).includes('持仓报价未齐'));
  const market = Object.assign({}, st.market, { emotion: Object.assign({}, st.market.emotion, {
    phaseFlipped: 'up', phaseLock: { key: 'main', pending: null }
  }) });
  ok('已确认转强不访问空pending导致崩溃', UI.renderMarket({ market }).includes('确认放宽'));
  const partial = Object.assign({}, market, { emotion: Object.assign({}, market.emotion, { dataIncomplete: true }) });
  ok('关键数据缺失明确给重试入口', UI.renderMarket({ market: partial }).includes('市场关键数据缺失'));
  if (process.argv.includes('--preview')) {
    const a = E.analyzeStock(Array.from({ length: 30 }, (_, i) => ({ date: '2026-11-' + (i + 1),
      close: 10, open: 10, high: 10.1, low: 9.9, vol: 1000 })), { price: 10, name: '测试候选' }, {
      emotion: em, poolItem: state.short.list[0], currentWeight: 20, code: '600001'
    });
    const stock = UI.renderKline({ kline: { code: '600001', name: '测试候选', period: 'day',
      bars: { day: [{ close: 10 }, { close: 10 }] }, view: [{ close: 10 }, { close: 10 }],
      quote: { price: 10, pct: 0 }, analysis: a, reasonOpen: true } });
    const previewMarket = Object.assign({}, partial, { emotion: Object.assign({}, partial.emotion, {
      phaseFlipped: null, phaseLock: null
    }) });
    const pages = [previewPicks.replace('class="stock"', 'class="stock open"'), previewRisk, stock,
      UI.renderMarket({ market: previewMarket })];
    const preview = '<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>风控决策离线核验</title>' +
      '<link rel="stylesheet" href="/www/css/app.css"><style>body{overflow:auto}#app{max-width:390px;margin:auto}' +
      '.qa-nav{position:sticky;top:0;z-index:100;background:var(--bg);padding:12px;display:flex;gap:8px;flex-wrap:wrap}' +
      '.qa-label{width:100%;font-size:12px;color:var(--text-3)}main#view{padding:12px}canvas{width:100%;height:150px}' +
      '</style><body><div id="app"><nav class="qa-nav"><span class="qa-label">离线核验 · 固定数据 · 390px</span>' +
      ['选股额度', '风控', '满仓个股', '缺失数据'].map((label, i) => '<button class="btn" data-page="' + i + '">' + label + '</button>').join('') +
      '<button class="btn" id="theme">切换主题</button></nav><main id="view">' + pages[0] + '</main></div>' +
      '<script>const pages=' + JSON.stringify(pages).replace(/</g, '\\u003c') +
      ';document.addEventListener("click",e=>{const b=e.target.closest("[data-page]");if(b)document.getElementById("view").innerHTML=pages[+b.dataset.page];' +
      'if(e.target.id==="theme")document.documentElement.dataset.theme=document.documentElement.dataset.theme==="dark"?"light":"dark"});</script></body></html>';
    fs.writeFileSync(path.resolve(__dirname, '..', '.verification', 'preview.html'), preview);
  }
  YB.pf.reset();
}

console.log('\n· 核心受损与可成交性');
{
  const em = E.emotion({ zt: 55, dt: 2, zb: 8, maxBoard: 7, up: 3500, down: 1500, volRatio: 1.1, premium: 1 });
  const q = { code: '600001', price: 11, pct: 10, prevClose: 10, open: 11, high: 11, low: 11, time: '2026-11-23 15:00:03' };
  const row = { code: '600001', name: '一字核心', price: 11, pct: 10, score: 90, grade: 'A', boards: 4,
    turnover: 5, floatCap: 80e8, sealRatio: 0.01, firstSeal: 92500,
    flags: [], tags: [], relay: 'ok', executionQuote: q };
  const m = { emotion: em, indexes: [], sectors: [], ladder: [],
    leader: { code: '002242', name: '九阳股份', boards: 0, pct: -10, leaderScore: 80,
      companion: { name: '冰山冷热', code: '000530', kind: '伴生龙', score: 70 } },
    anchorRisk: { level: 'severe', globalPause: true, anchors: [], affected: [], text: '九阳股份 -10.00%、冰山冷热 -10.00%：旧核心同步受损，短线暂停新增' },
    premiumState: { pause: true, text: '少数强股抬高均值，中位溢价与翻红率未确认赚钱效应' },
    premium: { avgPct: 0.57, median: -0.05, redRate: 0.48, count: 221, expected: 221, down5: 0.11 } };
  const state = { market: m, short: { list: [row] }, pickTab: 'short' };
  const html = UI.renderMarket(state);
  ok('总龙保留身份同时展示核心受损', html.includes('九阳股份') && html.includes('旧核心同步受损'));
  ok('趋势伴生不再套用67%或破位才离场', !html.includes('67%') && !html.includes('自身破位才离场'));
  ok('市场卡不以抱团叙事安抚持仓', !html.includes('大概率不崩') && !html.includes('不恐慌抛售'));
  ok('分布展示亏损尾部和整池覆盖', html.includes('跌≥5% 11%') && html.includes('221/221'));
  ok('列表拒绝给核心受损时正数新增额度', UI.renderPicks(state).includes('暂停新增'));
  delete m.anchorRisk; delete m.premiumState;
  const lockedHtml = UI.renderPicks(state);
  ok('一字高分候选显示等待成交机会', UI.renderPicks(state).includes('等待成交机会'));
  m.mainlineMap = { 算力: { isMainline: true, featureCount: 4, breadth: { pct: -2, pause: true } } };
  m.sectors = [{ name: '算力', count: 10, leader: { name: '高标' } }];
  ok('板块榜同屏显示涨停数量和整体负涨幅', UI.renderMarket(state).includes('整体 -2.00%'));
  if (process.argv.includes('--preview')) {
    m.anchorRisk = { level: 'severe', globalPause: true, text: '旧核心同步受损，短线暂停新增' };
    const pages = [html, lockedHtml, UI.renderMarket(state)];
    const preview = '<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>互动五项融合核验</title><link rel="stylesheet" href="/www/css/app.css"><style>body{overflow:auto}#app{max-width:390px;margin:auto}nav{position:sticky;top:0;background:var(--bg);z-index:5;padding:12px;display:flex;gap:6px}main{padding:12px}</style>' +
      '<body><div id="app"><nav><button class="btn" data-p="0">核心风险</button><button class="btn" data-p="1">一字候选</button><button class="btn" data-p="2">板块分化</button><button class="btn" id="theme">主题</button></nav><main>' + pages[0] + '</main></div><script>const pages=' + JSON.stringify(pages).replace(/</g, '\\u003c') +
      ';document.addEventListener("click",e=>{const b=e.target.closest("[data-p]");if(b)document.querySelector("main").innerHTML=pages[b.dataset.p];if(e.target.id==="theme")document.documentElement.dataset.theme=document.documentElement.dataset.theme==="dark"?"light":"dark";const row=e.target.closest(".stock-main");if(row)row.parentElement.classList.toggle("open")});</script></body></html>';
    fs.writeFileSync(path.resolve(__dirname, '..', '.verification', 'dialogue-preview.html'), preview);
  }
}

/* 文字截断是纯 CSS 行为，JS 用例看不见——单独钉住这两条：
   灰字里的回测证据与判定口径必须能读完，不允许 clamp / nowrap 回潮。 */
{
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'www', 'css', 'app.css'), 'utf8');
  const rule = function (sel) {
    const i = css.indexOf(sel + ' {');
    if (i < 0) return '';
    return css.slice(i, css.indexOf('}', i));
  };
  const dv = rule('.dv-r');
  ok('决策理由不截断（无 line-clamp / overflow hidden）',
    dv.length > 0 && dv.indexOf('line-clamp') < 0 && dv.indexOf('overflow: hidden') < 0, dv);
  const trend = rule('.h-leader-trend');
  ok('总龙判定行允许换行', trend.indexOf('white-space: normal') >= 0, trend);
  ok('总龙名称行不再单行省略', rule('.h-leader-n').indexOf('nowrap') < 0, rule('.h-leader-n'));
}

{
  const sample=Object.assign({},swingItems[0],{pbBuyReady:true,pbTags:['周线多头回踩','主力洗盘']});
  const state={pickTab:'swing',swing:{items:[sample],filter:'ready',scanned:1}};
  const html=UI.renderPicks(state);
  ok('波段形态触发不等同买点成立',html.includes('形态触发')&&!html.includes('>买点成立<'));
  ok('形态不再使用收益保证的红色买入条',!html.includes('class="signal buy"'));
  ok('旧缓存收益数字已撤下',!html.includes('+3.05%')&&!html.includes('其余躺到'));
  ok('标签有身份事实形态风险分组语义',html.includes('data-label-group="pattern"'));
  ok('展示洗盘形态时不推断主力意图',html.includes('拉升后缩量回撤')&&!html.includes('>主力洗盘<'));
  const old=UI.renderPicks({pickTab:'swing',swing:{items:[Object.assign({},sample,{pbBuyReady:false,buyReady:true})],filter:'ready'}});
  ok('旧观察组合不会混入新形态筛选',old.includes('没有触发候选形态'));
  if(process.argv.includes('--preview')){
    const shortRow={code:'600001',name:'标签结构示例',price:10,pct:2,score:80,boards:3,turnover:5,
      floatCap:30e8,sealRatio:.01,flags:['风险纪律：历史样本不足，不给失败概率'],
      tags:['黑名单','总龙','主力洗盘','总龙'],relay:'ok'};
    const short=UI.renderPicks({pickTab:'short',short:{list:[shortRow]},market:{emotion:st.market.emotion}});
    const pages=[html,short,UI.renderRisk(st)];
    const preview='<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<title>标签结构核验</title><link rel="stylesheet" href="/www/css/app.css"><style>body{overflow:auto}#app{max-width:390px;margin:auto}nav{position:sticky;top:0;background:var(--bg);padding:10px;display:flex;gap:6px;z-index:5}main{padding:12px}</style>'+
      '<body><div id="app"><nav><button class="btn" data-p="0">波段形态</button><button class="btn" data-p="1">标签分层</button><button class="btn" data-p="2">风险纪律</button><button class="btn" id="theme">主题</button></nav><main>'+pages[0]+'</main></div>'+
      '<script>const pages='+JSON.stringify(pages).replace(/</g,'\\u003c')+';document.addEventListener("click",e=>{const b=e.target.closest("[data-p]");if(b)document.querySelector("main").innerHTML=pages[b.dataset.p];if(e.target.id==="theme")document.documentElement.dataset.theme=document.documentElement.dataset.theme==="dark"?"light":"dark";const row=e.target.closest(".stock-main");if(row)row.parentElement.classList.toggle("open")});</script></body></html>';
    fs.writeFileSync(path.resolve(__dirname,'..','.verification','label-preview.html'),preview);
  }
}

console.log('\n────────────────────────');
{
  const P=YB.shadow;
  ok('风控页提供独立影子账户入口',UI.renderShadow({}).includes('启动影子验证'));
  const oldStorage=window.localStorage, saved=new Map();
  window.localStorage={getItem:k=>saved.get(k)||null,setItem:(k,v)=>saved.set(k,v)};
  const a=P.create(null,{at:Date.parse('2026-12-02T09:30:00+08:00'),modelHash:'fixed'});
  P.save(YB.util.store,a);
  const html=UI.renderRisk(st);
  ok('影子卡显示现金净值与回撤',html.includes('模拟净值')&&html.includes('现金')&&html.includes('已观察最大回撤'));
  ok('计划止损与连续跌停压力分开显示',html.includes('计划止损损失')&&html.includes('连续三次跌停压力'));
  ok('移除最大亏损保证',!html.includes('单笔最大亏损控制在')&&html.includes('可能使实际损失更大'));
  ok('影子日志可下载和复制',html.includes('data-shadow="export"')&&html.includes('data-shadow="copy"'));
  ok('录入持仓风险与模拟账户独立展示',html.includes('当前录入持仓的风险估算')&&html.includes('模拟风险余额'));
  ok('显示记录需要持续观察与规则版本',html.includes('模型')&&html.includes('规则'));
  YB.util.store.set('autoRefresh',false);
  ok('自动观察关闭与最近采样状态对用户可见',UI.renderShadow(st).includes('自动观察已关闭')&&UI.renderShadow(st).includes('最近有效观察'));
  YB.util.store.set('autoRefresh',true);
  const ended=P.restart(YB.util.store,null,{at:Date.parse('2026-12-03T09:30:00+08:00'),modelHash:'fixed2'});
  ok('归档实验可分别导出且新旧不拼接',ended.ok&&UI.renderShadow(st).includes('下载归档')&&UI.renderShadow(st).includes('归档并另启实验'));
  checkHtml('影子账户风控页',html);
  const ts=t=>Date.parse('2026-12-02T'+t+'+08:00');
  const frame=t=>({date:'2026-12-02',at:ts(t),modelHash:'fixed',sessionVerified:true,trading:true,allowNew:true,marketCap:50,
    quotes:{'600001':{price:10,open:10,high:10.2,low:9.9,prevClose:10,amount:t==='10:00:00'?1e8:1.1e8,time:'2026-12-02 '+t}},
    decisions:[{code:'600001',name:'页面示例',theme:'示例题材',eligible:true,weight:20,reason:'仅用于页面检查'}]});
  let sample=P.step(P.step(a,frame('10:00:00')),frame('10:03:01'));
  const action=frame('10:06:02');action.quotes['600001'].corporateAction=true;
  sample=P.step(sample,action);P.save(YB.util.store,sample);
  ok('估值缺口隐藏回报数值并中断净值曲线',UI.renderShadow(st).includes('净值参考（待核对）')&&
    /累计回报<\/div><div class="v[^\"]*">待核对/.test(UI.renderShadow(st))&&!UI.renderShadow(st).includes('<polyline'));
  const gapHtml=UI.renderRisk(st);
  P.save(YB.util.store,P.step(P.step(a,frame('10:00:00')),frame('10:03:01')));
  if(process.argv.includes('--preview')) {
    const css=fs.readFileSync(path.resolve(__dirname,'../www/css/app.css'),'utf8');
    const pages=[UI.renderRisk(st),gapHtml];
    fs.writeFileSync(path.resolve(__dirname,'../.verification/shadow-preview.html'),
      '<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<title>影子验证 · 页面检查</title><style>'+css+'body{margin:0}#app{width:390px;max-width:100%;margin:auto;min-height:100vh}main{padding:12px}nav{padding:10px;display:flex;gap:8px}</style>'+
      '<body><div id="app"><nav><button class="btn" id="theme">切换主题</button><button class="btn" data-p="0">模拟记录</button><button class="btn" data-p="1">估值缺口</button></nav><main>'+pages[0]+'</main></div><script>const pages='+JSON.stringify(pages).replace(/</g,'\\u003c')+';document.addEventListener("click",e=>{const b=e.target.closest("[data-p]");if(b)document.querySelector("main").innerHTML=pages[b.dataset.p];if(e.target.id==="theme")document.documentElement.dataset.theme=document.documentElement.dataset.theme==="dark"?"light":"dark"});const params=new URLSearchParams(location.search);if(params.get("theme")==="light")document.documentElement.dataset.theme="light";if(params.get("page")==="1")document.querySelector("main").innerHTML=pages[1];addEventListener("load",()=>{const overflow=[...document.querySelectorAll("main *")].filter(el=>el.getBoundingClientRect().right>innerWidth+1);document.body.dataset.qaOverflow=String(overflow.length);document.body.dataset.qaWidth=String(innerWidth);});</script></body></html>');
  }
  YB.util.store.del(P.KEY);
  window.localStorage=oldStorage;
}
{
  const advanced=UI.renderSettingsSub({stack:[{name:'advanced'}]});
  ok('高级页提供完整备份和恢复入口',advanced.includes('data-backup="export"')&&advanced.includes('data-backup="import"'));
  const items=Array.from({length:100},(_,i)=>Object.assign({},swingItems[0],{code:String(600000+i),pbBuyReady:true}));
  const html=UI.renderPicks({pickTab:'swing',swing:{items,filter:'all'}});
  ok('长波段列表首批40只并提供继续显示',(html.match(/class="sw-row/g)||[]).length<=40&&html.includes('data-list-more="swingLimit"'));
  const empty={pickTab:'swing',swing:null,swingScanning:false};const before=JSON.stringify(empty);UI.renderPicks(empty);
  ok('视图渲染不再修改状态或启动扫描',JSON.stringify(empty)===before);
}
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
