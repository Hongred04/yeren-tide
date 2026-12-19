/**
 * 集成冒烟测试：桩掉网络层，真跑一遍 app.js 的 loadMarket。
 *
 * 为什么需要它：`node --check` 只验语法，函数被误删、名字写错这类问题
 * 在浏览器里才暴露（例如出现 "recentHeightPeak is not defined"）。
 * 这里把数据源替换成固定桩，端到端跑一次编排流程。
 */
const path = require('path');

/* ---------- 固定时钟 ----------
 * 市场时段判定（盘前/盘中/收盘）依赖真实时间，测试结果不该随「跑测试的机器
 * 和时刻」变化。以前靠外部加载 -r /tmp/freeze.js 才稳定，那个文件只在本机存在，
 * 换个环境就跑出 44 项而不是 45 项——测试必须自带这道垫片。
 */
let FIXED_TS = new Date('2026-11-23T20:10:00+08:00').getTime();
const RealDate = Date;
class FixedDate extends RealDate {
  constructor() {
    if (!arguments.length) super(FIXED_TS);
    else super(...arguments);
  }
  static now() { return FIXED_TS; }
}
global.Date = FixedDate;

/* ---------- DOM 垫片 ---------- */
function fakeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    children: [],
    hidden: false,
    textContent: '',
    innerHTML: '',
    clientWidth: 360,
    clientHeight: 372,
    width: 0,
    height: 0,
    appendChild(c) { this.children.push(c); return c; },
    insertAdjacentHTML(where,html){this.innerHTML+=html;},
    removeChild() {},
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return fakeEl(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 360, height: 372 }; },
    focus() {},
    select() {},
    getContext() {
      return new Proxy({}, {
        get() { return () => ({ width: 10 }); },
        set() { return true; }
      });
    },
    measureText() { return { width: 10 }; }
  };
  return el;
}

global.window = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
const storageMap=new Map();window.localStorage={get length(){return storageMap.size;},key:i=>Array.from(storageMap.keys())[i],getItem:k=>storageMap.get(k)||null,setItem:(k,v)=>storageMap.set(k,v),removeItem:k=>storageMap.delete(k),clear:()=>storageMap.clear()};
global.document = {
  readyState: 'complete',
  querySelector: () => fakeEl(),
  querySelectorAll: () => [],
  getElementById: () => fakeEl(),
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
  documentElement: { setAttribute() {}, getAttribute: () => 'dark', style: {} },
  createElement: (t) => fakeEl(t),
  head: fakeEl('head'),
  body: fakeEl('body')
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
global.navigator = { userAgent: 'node' };
global.getComputedStyle = () => ({ getPropertyValue: () => '' });
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);

const web = path.resolve(__dirname, '..', 'www', 'js');
['util.js', 'net.js', 'sources.js', 'engine.js', 'backup.js', 'export.js', 'portfolio.js', 'kline.js', 'ui.js', 'update.js', 'ledger.js'].forEach((f) => require(path.join(web, f)));

const YB = global.window.YB;

/* ---------- 数据桩 ---------- */
function makeBars(n) {
  const out = [];
  const d = new Date(2026, 3, 1);   // 从 4 月开始，覆盖多个月份
  let p = 10;
  for (let i = 0; i < n; i++) {
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    const ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');

    const o = p;
    // 温和下行 + 波动：用来验证「缩量下跌」能被识别
    const c = +(p * (1 + (i % 5 - 2) * 0.004 - 0.0012)).toFixed(2);
    out.push({
      date: ds,
      open: o, close: c,
      high: +(Math.max(o, c) * 1.01).toFixed(2),
      low: +(Math.min(o, c) * 0.99).toFixed(2),
      // 量能阶梯式递减，模拟真实的量能中枢下移
      vol: 1e6 * Math.max(0.42, 1.45 - i * 0.006)
    });
    p = c;
    d.setDate(d.getDate() + 1);
  }
  return out;
}

const ZT_POOL = [
  { code: '002242', name: '九阳股份', price: 31.21, pct: 10.01, amount: 51.29e8, floatCap: 237.8e8,
    turnover: 23.74, boards: 1, firstSeal: 92500, sealAmount: 6448e4, breakTimes: 13, industry: '小家电' },
  { code: '002771', name: '真视通', price: 14.38, pct: 10.02, amount: 0.61e8, floatCap: 26e8,
    turnover: 2.36, boards: 3, firstSeal: 93100, sealAmount: 4e8, breakTimes: 0, industry: 'IT服务' },
  { code: '603931', name: '格林达', price: 29.15, pct: 10, amount: 3e8, floatCap: 60e8,
    turnover: 9, boards: 1, firstSeal: 101500, sealAmount: 8e7, breakTimes: 1, industry: '电子化学' }
];

const BARS = makeBars(160);

YB.src.indexQuotes = async () => ([
  // vol 要与 BARS 最后一天的量级对得上，否则量能趋势会被算成放量
  { code: '000001', name: '上证指数', price: 3577.62, pct: -0.28, amount: 6369e8, vol: 0.55e6 },
  { code: '399001', name: '深证成指', price: 10583.2, pct: -0.71, amount: 6682e8, vol: 0.55e6 },
  { code: '399006', name: '创业板指', price: 2293.34, pct: -0.79, amount: 0, vol: 0 }
]);
YB.src.limitUpPool = async () => ZT_POOL;
YB.src.limitDownPool = async () => [];
YB.src.brokenPool = async () => [];
YB.src.zdfenbu = async () => ({ up: 1400, down: 3900, flat: 43, limitUp: 23, limitDown: 71 });
YB.src.quotes = async () => ({});
YB.src.hotPool = async () => [];
YB.src.dayKline = async () => BARS;

/* 概念板块桩：九阳/真视通归到「机器人概念」，格林达不在任何概念里 */
YB.src.thsBlocks = async () => ([
  { name: '机器人概念', asOf:YB.util.dateStr(), observedAt:Date.now(), ztNum: 2, continuousNum: 1, high: '3天3板', days: 3,
    codes: ['002242', '002771'] }
]);
/* 炸板池也桩掉，否则测试会去真的打同花顺接口，把首屏拖过快照写入的时点 */
YB.src.thsBroken = async () => ({});

/* 历史桩：窗口外一条 9 板（模拟"半个月没打开"）+ 周末一条 8 板。
   近5日峰值必须无视这两条，只认真实交易日。 */
(function () {
  const hist = {};
  hist[YB.util.prevTradingDay(9)] = { maxBoard: 9, mes: 40, zt: 20, dt: 5, volRatio: 1 };
  hist['2026-11-21'] = { maxBoard: 8, mes: 40, zt: 20, dt: 5, volRatio: 1 };   // 周六
  YB.util.store.set('hist', hist);
})();

/* 旧版本遗留的影子账户/归档：启动时应被清理。 */
window.localStorage.setItem('yb.legacy-paper', JSON.stringify({ version: 'shadow-1.0.0', journal: [] }));
window.localStorage.setItem('yb.legacy-paper-archives', JSON.stringify([{ id: 'paper-1', seal: 'abc', openPositions: 0 }]));

/* ---------- 加载 app.js（会自启动） ---------- */
require(path.join(web, 'app.js'));

const st = YB.app.st;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + extra : '')); }
}

/* ---------- 更新通道：内置 GitHub 源之外，可切到自建目录 ---------- */
{
  const U = YB.util;
  U.store.set('updateBase', 'https://example.com/yeren');
  YB.update.reloadSources();
  ok('自定义地址补结尾斜杠', YB.update.base() === 'https://example.com/yeren/');
  ok('自定义源排在第一位（script + json 两条）',
    YB.update.sources[0].id === 'custom-js' && YB.update.sources[1].id === 'custom-json' &&
    YB.update.sources[0].base === 'https://example.com/yeren/');
  ok('安装包地址拼在自定义目录下',
    YB.update.apkUrls({ versionName: '1.2.43' })[0] === 'https://example.com/yeren/yeren-quant.apk');

  U.store.set('updateBase', 'ftp://example.com/yeren/');
  ok('非 https 地址不生效', YB.update.base() === '');

  U.store.del('updateBase');
  YB.update.reloadSources();
  ok('清空后回到内置源', !YB.update.sources.some((x) => /^custom/.test(x.id)) &&
    YB.update.sources[0].id === 'gitee');

  const gitee = YB.update.sources.filter((x) => x.id === 'gitee')[0];
  ok('内置 Gitee 源走 JSON 清单（raw 的 .js 会被 nosniff 拦）',
    !!gitee && gitee.json === true && /gitee\.com\/xbcla\/the-wildmans-strategy/.test(gitee.base),
    gitee && gitee.base);
  ok('Gitee 安装包走 dist/ 原始文件', !!gitee && gitee.pack === 'dist/yeren-quant.apk', gitee && gitee.pack);

  /* 启动提醒的判定：弹不弹由纯函数决定，弹窗本身在 app.js */
  const metaOf = (code) => ({ versionCode: code, versionName: '9.9.' + code });
  U.store.del('updateSkip');
  U.store.del('updateNoticeAt');
  const curCode = YB.update.current().code;
  ok('新版本会提醒', YB.update.shouldNotify(metaOf(curCode + 1)) === true);
  ok('同版本不提醒', YB.update.shouldNotify(metaOf(curCode)) === false);
  ok('旧版本不提醒', YB.update.shouldNotify(metaOf(curCode - 1)) === false);

  YB.update.skip(curCode + 1);
  ok('跳过此版本后不再提醒', YB.update.shouldNotify(metaOf(curCode + 1)) === false);
  ok('更高的版本仍会提醒', YB.update.shouldNotify(metaOf(curCode + 2)) === true);

  YB.update.markNotified();
  ok('24 小时内不重复提醒', YB.update.shouldNotify(metaOf(curCode + 2)) === false);

  U.store.del('updateSkip');
  U.store.del('updateNoticeAt');
}

setTimeout(async () => {
  console.log('\n集成冒烟（桩数据）');

  ok('loadMarket 跑通并产出 market', !!st.market, st.market ? 'ok' : 'null');
  if (!st.market) {
    console.log('\n通过 ' + pass + ' / 失败 ' + fail);
    process.exit(1);
  }

  const m = st.market;
  ok('启动时清理旧版影子账户与归档',
    YB.util.store.get('legacy-paper', null) === null && YB.util.store.get('legacy-paper-archives', null) === null);
  {
    const market=st.market,short=st.short,zb=st.zbPool,series=YB.src.alertSeries,minute=YB.src.minuteData;
    const date=YB.util.dateStr(),dates=['2026-11-18','2026-11-19','2026-11-20',date];
    const stock=dates.map((d,i)=>({date:d,close:i===3?12.2:10})),index=dates.map((d,i)=>({date:d,close:i===3?103:100}));
    st.market={indexes:[{time:date+' 15:00:03'}],emotion:market.emotion,updatedAt:Date.now()};
    const row={code:'600111',name:'异动样本',industry:'设备',score:80,flags:[],tags:[]};
    st.short={list:[row]};st.zbPool=[];
    let calls=[];
    YB.src.minuteData=async()=>null;
    YB.src.alertSeries=async code=>{calls.push(code);return{code,source:'fixture',adjustment:code==='600111'?'qfq':'index',bars:code==='600111'?stock:index};};
    await YB.app.enrichTails();
    ok('分时缺失不阻止独立异动计算，编排选对基准',row.alertRoom.state==='estimate'&&Math.abs(row.alertRoom.dev3-.19)<1e-9&&calls.includes('sh000002'));
    let releaseSeries;row.tailDone=false;
    YB.src.alertSeries=code=>code==='600111'?new Promise(resolve=>{releaseSeries=resolve;}):Promise.resolve({code,bars:index});
    const pending=YB.app.enrichTails();await new Promise(r=>setTimeout(r,0));
    const beforeAlert=JSON.stringify(row.alertRoom);
    st.market={...st.market,updatedAt:Date.now()+1};
    releaseSeries({code:'600111',source:'fixture',adjustment:'qfq',bars:stock});
    // The old pass may request a benchmark before reaching its guard; return one immediately.
    YB.src.alertSeries=async code=>({code,bars:index});
    await pending;
    ok('旧市场异动补数不写入新的市场对象',st.market.updatedAt>market.updatedAt&&JSON.stringify(row.alertRoom)===beforeAlert);
    YB.src.alertSeries=series;YB.src.minuteData=minute;st.market=market;st.short=short;st.zbPool=zb;
  }
  {
    const originalMarket = st.market;
    const originalLock = YB.util.store.get('phase.lock', null);
    const originalEmotion = YB.engine.emotion;
    YB.engine.emotion = (s, opts) => originalEmotion(Object.assign({}, s, {
      zt: 35, dt: 5, zb: 12, maxBoard: 4, up: 2400, down: 2600, premium: 1.2
    }), opts);
    const lock = { key: 'freeze', since: YB.util.todayStr() };
    st.market.emotion.phaseLock = lock;
    await YB.app.loadMarket(true);
    ok('刷新真正读取emotion里的确认锁，不绕过两日确认',
      st.market.emotion.phaseKey === 'freeze' && !!st.market.emotion.phaseLock.pending);
    await YB.app.loadMarket(true);
    ok('同日刷新不放宽仓位', st.market.emotion.phaseKey === 'freeze');
    st.market = null;
    await YB.app.loadMarket(true);
    ok('首屏快照缺失时仍从独立持久化记录恢复确认锁',
      st.market.emotion.phaseKey === 'freeze' && !!st.market.emotion.phaseLock.pending);
    st.market = originalMarket;
    YB.engine.emotion = originalEmotion;
    YB.util.store.set('phase.lock', originalLock);
  }
  {
    const before = st.market;
    const originalBreadth = YB.src.zdfenbu;
    YB.src.zdfenbu = async () => ({ up: 0, down: 0, flat: 0 });
    await YB.app.loadMarket(true);
    ok('涨停池可用但涨跌分布缺失时禁止新增风险',
      st.market.emotion.dataIncomplete && st.market.emotion.firstPosition === 0);
    YB.src.zdfenbu = originalBreadth;
    st.market = before;
  }
  ok('情绪评分已生成', !!m.emotion && typeof m.emotion.mes === 'number', m.emotion && m.emotion.mes);
  ok('高度天花板已计算', m.emotion.heightCap === 3, m.emotion.heightCap);
  ok('近5日峰值按交易日取，窗口外的旧高度不算',
    m.emotion.heightPeak5 === 3, m.emotion.heightPeak5);
  ok('两市量能已计算', !!m.volume, m.volume ? m.volume.mainLabel : 'null');
  ok('量能识别为下行（撤退或走弱）',
    m.volume && (m.volume.trendKey === 'retreat' || m.volume.trendKey === 'weak'),
    m.volume && m.volume.trendKey);

  /* 2026-11-28 概念归属当日粘滞(R-L3A-22):盘成分数接近的概念会来回翻转,
     旧逻辑每次刷新按「成分最大」重选 → 板块榜一直变。第一次 loadMarket 后
     九阳归入机器人概念;把另一个更大的概念塞进来(成分更大、包含九阳),
     再跑一次 loadMarket —— 归属必须保持不变 */
  {
    const zt = st.ztPool || [];
    const jy = zt.filter((x) => x.code === '002242')[0];
    ok('题材口径已生效(九阳=机器人概念)',
      !!jy && jy.industry === '机器人概念' && !!m.conceptMode,
      jy && jy.industry);
    const origBlocks = YB.src.thsBlocks;
    YB.src.thsBlocks = async () => ([
      { name: 'AI应用', asOf:YB.util.dateStr(), observedAt:Date.now(), ztNum: 9, continuousNum: 1, high: '2天2板', days: 1,
        /* 只圈已粘滞的两只票——变异块若新拉无关票入伙,会在共享池对象上
           污染后续断言(生产环境今日/昨日池是独立对象,无此问题) */
        codes: ['002242', '002771'],
        stocks: [{ code: '002242', first: 34000 }, { code: '002771', first: 34000 }] },
      { name: '机器人概念', asOf:YB.util.dateStr(), observedAt:Date.now(), ztNum: 4, continuousNum: 2, high: '6天6板', days: 4,
        codes: ['002242', '002771', '300448', '603960'], stocks: [{ code: '002771', first: 34000 }] }
    ]);
    await YB.app.loadMarket(true);
    const jy2 = (st.ztPool || []).filter((x) => x.code === '002242')[0];
    ok('概念归属当日粘滞:更大的新概念不抢走已归属的票',
      !!jy2 && jy2.industry === '机器人概念',
      jy2 && jy2.industry);
    /* 粘滞落盘（2026-11-28）：清掉内存态只留落盘——模拟盘中 WebView 被杀重启，
       归属仍不得跳变（R-L3A-22 跨会话延伸） */
    st.conceptSticky = null;
    await YB.app.loadMarket(true);
    const jy2b = (st.ztPool || []).filter((x) => x.code === '002242')[0];
    ok('内存清空后从落盘恢复粘滞归属（重启场景不跳）',
      !!jy2b && jy2b.industry === '机器人概念' &&
      !!st.conceptSticky && st.conceptSticky.date === YB.util.dateStr(),
      jy2b && jy2b.industry);
    /* 概念接口本次超时 → 退回当日粘滞归属,而不是跳回东财行业口径。
       内存与嵌套表都清掉：归属和嵌套必须从落盘一起恢复（重启场景） */
    YB.src.thsBlocks = async () => { throw new Error('timeout'); };
    st.conceptSticky = null;
    st.conceptNested = null;
    await YB.app.loadMarket(true);
    const jy3 = (st.ztPool || []).filter((x) => x.code === '002242')[0];
    ok('概念接口超时 → 用当日粘滞归属,口径不再来回切',
      !!jy3 && jy3.industry === '机器人概念' && st.market.conceptMode === true,
      jy3 && (jy3.industry + '/conceptMode=' + st.market.conceptMode));
    ok('接口失败不从旧缓存恢复推断的母子分类',
      !!st.conceptNested && Object.keys(st.conceptNested).length === 0,
      st.conceptNested);
    /* 恢复原桩 + 清当日粘滞（内存与落盘都清，让后续断言回到「首次加载」语义） */
    YB.src.thsBlocks = origBlocks;
    st.conceptSticky = null;
    YB.util.store.del('conceptSticky');
    await YB.app.loadMarket(true);
  }

  {
    const original=YB.src.thsBlocks;let releaseOld;
    const oldResponse=new Promise(resolve=>{releaseOld=resolve;});
    YB.src.thsBlocks=()=>oldResponse;st.conceptSticky=null;YB.util.store.del('conceptSticky');
    await YB.app.loadMarket(true);
    YB.src.thsBlocks=async()=>[{name:'新一轮题材',codes:['002242','002771'],asOf:YB.util.dateStr(),observedAt:Date.now()}];
    await YB.app.loadMarket(true);
    releaseOld([{name:'旧一轮题材',codes:['002242','002771'],asOf:YB.util.dateStr(),observedAt:Date.now()}]);
    await new Promise(r=>setTimeout(r,50));
    ok('旧轮迟到概念响应不得覆盖新轮归属',st.ztPool.find(x=>x.code==='002242').industry==='新一轮题材'&&!st.market.mainlineMap['旧一轮题材']);
    YB.src.thsBlocks=original;st.conceptSticky=null;YB.util.store.del('conceptSticky');await YB.app.loadMarket(true);
  }

  /* 2026-11-28 板块数据同花顺优先(R-D0-06):概念接口「慢」不等于「失败」。
     800/1700ms 首屏预算内没等到 → 先按东财行业出图(过渡态),概念到达后
     立即补挂题材并重算板块榜,不等 30s 刷新;东财行业只是迟到期间的显示 */
  {
    const origBlocks2 = YB.src.thsBlocks;
    let release;
    const gate = new Promise(function (res) { release = res; });
    YB.src.thsBlocks = function () { return gate; };
    st.conceptSticky = null;
    YB.util.store.del('conceptSticky');   // 落盘粘滞一并清掉，否则超时分支会提前归属
    /* 桩池是共享对象：前几轮已把行业改成概念并留在行上（生产环境每次
       拉到的是新对象）。先还原成东财行业，模拟「概念还没到」的新池。 */
    (st.ztPool || []).forEach(function (x) {
      if (x.hybk) { x.industry = x.hybk; delete x.hybk; }
      delete x.conceptDays;
    });
    await YB.app.loadMarket(true);
    const jy0 = (st.ztPool || []).filter((x) => x.code === '002242')[0];
    ok('概念迟到时首屏先按东财行业出图（过渡态）',
      st.market && st.market.conceptMode === false &&
        !!jy0 && jy0.industry !== '机器人概念',
      jy0 && (jy0.industry + '/conceptMode=' + st.market.conceptMode));
    release([
      { name: '机器人概念', asOf:YB.util.dateStr(), observedAt:Date.now(), ztNum: 4, continuousNum: 2, high: '6天6板', days: 4,
        codes: ['002242', '002771'],
        stocks: [{ code: '002242', first: 34000 }, { code: '002771', first: 34000 }] },
      [], {}
    ]);
    await new Promise((r) => setTimeout(r, 80));
    const jy1 = (st.ztPool || []).filter((x) => x.code === '002242')[0];
    ok('概念迟到到达后立即补挂题材（不等下一次刷新）',
      !!jy1 && jy1.industry === '机器人概念' && st.market.conceptMode === true,
      jy1 && (jy1.industry + '/conceptMode=' + st.market.conceptMode));
    ok('补挂后板块榜已按题材重算',
      (st.market.sectors || []).some((x) => x.name === '机器人概念' && x.count === 2),
      (st.market.sectors || []).map((x) => x.name + ':' + x.count).join(','));
    /* 恢复原桩 + 清粘滞（内存+落盘），后续断言回到正常路径 */
    YB.src.thsBlocks = origBlocks2;
    st.conceptSticky = null;
    YB.util.store.del('conceptSticky');
    await YB.app.loadMarket(true);
  }

  {
    const mk=(name,codes,extra={})=>({name,codes,asOf:YB.util.dateStr(),observedAt:Date.now(),days:2,...extra});
    const stock={code:'600111',industry:'有色金属'}, cache={};
    YB.app.assignConcepts([stock],[mk('稀土',['600111','600111']),mk('机器人',['600111'])],cache);
    ok('一股保留全部逐代码命中题材，重复成员只留一次',stock.concepts.length===2&&stock.hybk==='有色金属');
    const first=stock.industry;
    YB.app.assignConcepts([stock],[mk('稀土',['600111'],{ztNum:100}),mk('机器人',['600111'],{ztNum:1})],cache);
    ok('板块热度翻转不切主展示，也不改变第二归属',stock.industry===first&&stock.concepts.length===2);
    YB.app.assignConcepts([stock],[mk('稀土',['600111']),mk('机器人',['600222'])],cache);
    ok('主展示仍在榜但代码已移出时必须撤掉旧关联',stock.industry==='稀土'&&stock.concepts.length===1);
    const restore={code:'600111',industry:'有色金属'};
    YB.app.restoreConcepts([restore],cache);
    ok('同日断网恢复多关联时标记缓存及原日期',restore.concepts[0].stale&&restore.concepts[0].asOf===YB.util.dateStr());
    YB.app.assignConcepts([stock],[mk('昨日题材',['600111'],{asOf:'2026-11-20'})],cache);
    ok('不同日期源不被当作今日关联，已消失成员回原行业',stock.concepts.length===0&&stock.industry==='有色金属');
    const sealed={code:'600111',industry:'有色金属'};
    YB.app.assignConcepts([sealed],[mk('甲',['600111'],{stocks:[{code:'600111',first:0}]}),mk('乙',['600111'],{stocks:[{code:'600111',first:34200}]})],{});
    ok('无封板时间的板块不遮住后面板块的有效首封时间',sealed.firstSeal===173000,sealed.firstSeal);
    const sealed2={code:'600112',industry:'有色金属'};
    YB.app.assignConcepts([sealed2],[mk('甲',['600112'],{stocks:[{code:'600112',first:34200}]}),mk('乙',['600112'],{stocks:[{code:'600112',first:0}]})],{});
    ok('后一个板块缺封板时间不覆盖已有的有效值',sealed2.firstSeal===173000,sealed2.firstSeal);
    const raw={code:'600222',industry:'家电'};
    const proved={code:'600111',industry:'稀土',hybk:'有色金属',concepts:restore.concepts};
    const bridged=YB.app.bridgedExtras([raw,{code:'600111',industry:'有色金属'}],YB.app.conceptBridgeFrom([proved]));
    ok('关联表按代码补成员，不按行业扩散',bridged[0]===raw&&bridged[1].concepts.length===1&&bridged[1].industry==='稀土');
    const oldAnchors=YB.util.store.get('risk.anchors',null);
    YB.util.store.set('risk.anchors',{date:YB.util.dateStr(),items:[{code:'600999',name:'旧核心',industry:'旧推断概念'}]});
    const migrated=YB.app.captureRiskAnchors();
    ok('旧版风险锚点保留身份但不沿用无证据概念',migrated[0].code==='600999'&&!migrated[0].industry&&migrated[0].concepts.length===0);
    if(oldAnchors)YB.util.store.set('risk.anchors',oldAnchors);else YB.util.store.del('risk.anchors');
    const old=YB.util.store.get('conceptSticky',null),oldMemory=st.conceptSticky;
    st.conceptSticky=null;YB.util.store.set('conceptSticky',{date:YB.util.dateStr(),map:{600222:{name:'旧推断'}}});
    ok('旧版无证据归属缓存不会迁移成事实',Object.keys(YB.app.stickyMap()).length===0);
    if(old)YB.util.store.set('conceptSticky',old);else YB.util.store.del('conceptSticky');st.conceptSticky=oldMemory;
  }

  /* 回归：旧行业投票不能继续当作逐代码成员证据。 */
  {
    const bridge = YB.app.conceptBridgeFrom([
      { code: '1', hybk: '小家电', industry: '机器人概念' },
      { code: '2', hybk: '小家电', industry: '机器人概念' },
      { code: '3', hybk: 'IT服务', industry: '机器人概念' },
      { code: '5', hybk: 'IT服务', industry: '机器人概念' },
      { code: '4', hybk: '纺织', industry: '半导体' }
    ]);
    ok('同业多票也不能证明其他股票的概念归属',
      !bridge['小家电'] && !bridge['IT服务'],
      bridge);
    ok('口径桥:单票行业不桥接（≥2 票门槛）', !bridge['纺织'], bridge['纺织']);
    const amb = YB.app.conceptBridgeFrom([
      { code: '1', hybk: 'X', industry: 'A' },
      { code: '2', hybk: 'X', industry: 'B' }
    ]);
    ok('口径桥:行业票数分裂时不桥接', !amb['X'], amb);
    const mapped = YB.app.bridgedExtras(
      [{ code: '9', industry: '小家电', pct: 6 }, { code: '8', industry: '电子化学', pct: 3 }],
      bridge);
    ok('不按其他股票投票更改强势股行业',
      mapped[0].industry === '小家电' && mapped[0].bridged === undefined &&
      mapped[1].industry === '电子化学' && mapped[1].bridged === undefined,
      mapped.map((x) => x.industry).join(','));
    const nested = YB.app.nestedFromBlocks([
      { name: '机器人概念', codes: ['1', '2', '3', '4'] },
      { name: '人形机器人', codes: ['1', '2', '3'] },
      { name: '新能源车概念', codes: ['A', 'B', 'C'] }
    ]);
    ok('涨停样本重合不能证明概念母子关系',
      Object.keys(nested).length === 0,
      JSON.stringify(nested));
  }

  /* 行业 memo（R-D0-08 补全）：off-pool 候选（近5日/卫冕/盘前翻正）来自
     腾讯报价——报价没有行业字段，恒落「其他」，题材口径下主线/板块地位分
     被系统性压掉。memo 从本地归属事实解析：池 → 粘滞 → 强势股(套桥) → 缓存 */
  {
    const memo = YB.app.industryMemoFrom(
      [{ code: 'A1', industry: '机器人概念' }],
      [{ code: 'A2', industry: '机器人概念' }],
      { A3: { name: '机器人概念' } },
      [{ code: 'A4', industry: '小家电' }],
      { 小家电: '机器人概念' },
      [{ code: 'A5', industry: '小家电' }]
    );
    ok('行业 memo保留原行业，拒绝没有逐代码证据的旧粘滞与行业桥',
      memo.A1 === '机器人概念' && memo.A2 === '机器人概念' &&
      !memo.A3 && memo.A4 === '小家电' &&
      memo.A5 === '小家电',
      JSON.stringify(memo));
    const memo2 = YB.app.industryMemoFrom(
      [{ code: 'B1', industry: '机器人概念' }], null, null,
      [{ code: 'B1', industry: '小家电' }], {}, []);
    ok('行业 memo:池内概念优先于强势股行业（首个写入者胜）',
      memo2.B1 === '机器人概念', memo2.B1);
    const memo3 = YB.app.industryMemoFrom(null, null, null,
      [{ code: 'C1', industry: '' }], {}, []);
    ok('行业 memo:空行业/「其他」不写入', !memo3.C1, memo3.C1);
  }

  /* 口径桥端到端：强势股经桥进入概念板块 → 题材口径下共振特征活了，
     管线自测数（覆盖率/预算miss）也真实可测。
     默认桩池每个行业只有 1 只匹配票，凑不到桥的 ≥2 票门槛——
     块内换局部桩（双小家电），测完恢复。 */
  {
    const origPool = YB.src.limitUpPool;
    const origBlocks3 = YB.src.thsBlocks;
    const POOL4 = ZT_POOL.concat([
      { code: '002475', name: '小家电二号', price: 20, pct: 10, amount: 15e8,
        floatCap: 90e8, turnover: 12, boards: 1, firstSeal: 94000,
        sealAmount: 3e8, breakTimes: 0, industry: '小家电' }
    ]);
    YB.src.limitUpPool = async () => POOL4;
    YB.src.thsBlocks = async () => ([
      { name: '机器人概念', asOf:YB.util.dateStr(), observedAt:Date.now(), ztNum: 3, continuousNum: 1, high: '3天3板', days: 3,
        codes: ['002242', '002771', '002475'] }
    ]);
    YB.util.store.set('hot.disk', { at: Date.now(), list: [
      { code: '600999', name: '强势小家电', industry: '小家电', pct: 6,
        amount: 8e8, floatCap: 120e8, turnover: 9, volRatio: 2 }
    ]});
    YB.util.store.del('conceptSticky');
    st.conceptSticky = null;
    await YB.app.loadMarket(true);
    const mlRobot = (st.market.mainline || []).filter((x) => x.name === '机器人概念')[0];
    ok('同业强势股没有概念成员证据，不计题材共振',
      !!mlRobot && mlRobot.features.resonance === false,
      mlRobot && JSON.stringify(mlRobot.features));
    ok('同业强势股不再被无依据推入概念',
      !st.conceptBridge['小家电'] &&
      (st.hotBridged || []).some((x) => x.code === '600999' && x.industry === '小家电'),
      st.conceptBridge);
    ok('题材管线自测:覆盖率/预算miss 真实测量（3/4 命中，预算内赶上）',
      st.market.conceptStats && st.market.conceptStats.coverage > 0.7 &&
        st.market.conceptStats.coverage <= 1 &&
        st.market.conceptStats.budgetMiss === false,
      st.market.conceptStats);
    ok('候选归属解析保留逐代码概念与原行业的区别',
      st.industryMemo['002242'] === '机器人概念' &&
      st.industryMemo['002475'] === '机器人概念' &&
      st.industryMemo['600999'] === '小家电',
      JSON.stringify(st.industryMemo));
    YB.src.limitUpPool = origPool;
    YB.src.thsBlocks = origBlocks3;
    YB.util.store.del('hot.disk');
    YB.util.store.del('conceptSticky');
    st.conceptSticky = null;
    await YB.app.loadMarket(true);
  }

  /* 2026-11-29 总龙漏选修复（R-L3A-12）：决赛圈旧口径只按成交额取前 10，
     「缩量封死的总龙」（战法核心形态）作为新龙排不进、拿不到趋势分——
     卫冕锁只保旧龙、漏新龙。扩成多入口：额前10/高度前5/主线高标前4/强势前3 */
  {
    const rows = [];
    for (let i = 1; i <= 12; i++) {
      rows.push({ code: 'C' + i, amount: (13 - i) * 1e8, boards: 1,
        industry: i <= 6 ? '机器人概念' : '纺织', inPool: true });
    }
    /* 缩量高度龙：成交额排第 11（2e8），但 6 板 */
    rows[10].boards = 6;
    /* 主线分支高标：成交额垫底（1e8），但主线内 3 板（主线龙一保送的形态） */
    rows[11].boards = 3;
    rows[11].industry = '机器人概念';
    /* 三不管对照票：非主线、额排 13、1 板——三个门都不该放它进来 */
    rows.push({ code: 'C13', amount: 0.5e8, boards: 1, industry: '纺织', inPool: true });
    const mainlineMap = { '机器人概念': { isMainline: true, featureCount: 4 } };
    const fin = YB.app.finalistEntries(rows, [], mainlineMap);
    const codes = fin.map((x) => x.code);
    ok('决赛圈:成交额前 10 入围', codes.indexOf('C1') >= 0 && codes.indexOf('C10') >= 0,
      codes.join(','));
    ok('决赛圈:缩量高度龙（额排 11 的 6 板）不再漏',
      codes.indexOf('C11') >= 0, codes.join(','));
    ok('决赛圈:主线高标（额垫底的主线 3 板龙一）入围',
      codes.indexOf('C12') >= 0, codes.join(','));
    ok('决赛圈:三不管票（非主线/额垫底/1板）不入围',
      codes.indexOf('C13') < 0, codes.join(','));
    ok('决赛圈:入口去重后总数收敛（≤10+5+4）',
      fin.length <= 19 && fin.length >= 12,
      fin.length + '/' + codes.join(','));
    /* 无 mainlineMap 时主线门关闭，但高度门照常工作
       （C12 是 3 板，仍从高度门入围——这是正确行为） */
    const fin2 = YB.app.finalistEntries(rows, [], null);
    ok('决赛圈:无主线图时退化为 额前10+高度前5（主线门关闭，C12 走高度门）',
      fin2.length === 12 && fin2.indexOf(rows[11]) >= 0 && fin2.indexOf(rows[12]) < 0,
      fin2.map((x) => x.code).join(','));
    /* 强势股（未涨停）仍只给 3 个名额 */
    const hot = [{ code: 'H1', amount: 50e8, inPool: false, boards: 0 },
      { code: 'H2', amount: 40e8, inPool: false, boards: 0 },
      { code: 'H3', amount: 30e8, inPool: false, boards: 0 },
      { code: 'H4', amount: 20e8, inPool: false, boards: 0 }];
    const fin3 = YB.app.finalistEntries(rows, hot, mainlineMap);
    ok('决赛圈:强势股榜仍只给前 3 个名额',
      ['H1', 'H2', 'H3'].every((c) => fin3.some((x) => x.code === c)) &&
        !fin3.some((x) => x.code === 'H4'),
      fin3.filter((x) => !x.inPool).map((x) => x.code).join(','));
  }

  /* 2026-11-29 趋势门（总龙漏选第二层修复）：三个池类入口都依赖本地池子
     缓存恰好覆盖——实测新开会话只有 2 天池子，九阳（102日 +336% 趋势分 38
     全场最高）连参评资格都没有。趋势门从 bundle 全量算趋势（实测 34ms），
     高分未破位者保送决赛圈，不依赖涨停池历史。 */
  {
    /* 上行趋势桩：130 根慢牛（+200%），全程 MA20 上方，无连跌 */
    const upBars = [];
    let p = 10;
    for (let i = 0; i < 130; i++) {
      p = +(p * (1 + 0.0085 + (i % 7 === 6 ? -0.004 : 0.001))).toFixed(2);
      const ds = '2026-' + String(5 + Math.floor(i / 30)).padStart(2, '0') + '-' +
        String(1 + (i % 28)).padStart(2, '0');
      upBars.push({ date: ds, open: p * 0.99, close: p,
        high: +(p * 1.01).toFixed(2), low: +(p * 0.985).toFixed(2), vol: 1e6 });
    }
    const barsMap = { '600777': upBars, '600778': upBars.slice(0, 10) };  // 后者太短
    const picked = YB.app.trendGatePick(barsMap, ['002242']);
    ok('趋势门:高分未破位者入选（短于 20 根的不参评）',
      picked.length === 1 && picked[0].code === '600777' &&
      picked[0].trend && picked[0].bars === upBars,
      picked.map((x) => x.code).join(','));
    ok('趋势门:排除表生效（已在候选的不再重复入围）',
      YB.app.trendGatePick({ '600777': upBars }, ['600777']).length === 0);
    ok('趋势门:阈值语义（minTotal 抬高后弱趋势落选）',
      YB.app.trendGatePick(barsMap, [], 999).length === 0);

    /* 集成：注入 bundle 桩 → trendGateCandidates 出候选行 →
       loadMarket 后入围决赛圈（verdict.finalists +1）。注意生产上趋势门
       候选的 trend 会被 trendOf 用同源 bundle 日线重算覆盖；测试桩里
       dayKline 恒返下行 BARS → 重算后变弱趋势 → 不夺魁，九阳仍是总龙 */
    const origBundle = global.window.KLINES_BUNDLE;
    global.window.KLINES_BUNDLE = {
      '600777': upBars.map((b) => [b.date, b.open, b.high, b.low, b.close, b.vol])
    };
    const gateRows = await YB.app.trendGateCandidates(['002242']);
    ok('趋势门:候选行带趋势与日线（行情字段 quotes 桩缺省为 0）',
      gateRows.length === 1 && gateRows[0].code === '600777' &&
      !!gateRows[0].trend && !!gateRows[0].bars && gateRows[0].inPool === false,
      gateRows.map((x) => x.code).join(','));
    const finBefore = (st.market && st.market.leader && st.market.leader.verdict &&
      st.market.leader.verdict.finalists) || 0;
    YB.util.store.del('conceptSticky');
    st.conceptSticky = null;
    await YB.app.loadMarket(true);
    const vAfter = st.market && st.market.leader && st.market.leader.verdict;
    ok('趋势门:集成后决赛圈扩容（finalists ' + finBefore + ' → ' +
      (vAfter && vAfter.finalists) + '）',
      !!vAfter && vAfter.finalists > finBefore,
      vAfter);
    ok('趋势门:强趋势候选夺魁——趋势门候选带 bundle 强趋势，pickByTrend 按趋势选它'
      + '（生产中正是九阳式趋势龙凭 38 分压过 29 分当选的路径）',
      st.market.leader && st.market.leader.code === '600777' &&
      st.market.leader.verdict && st.market.leader.verdict.finalists > finBefore,
      st.market.leader && (st.market.leader.code + '/' +
        (st.market.leader.verdict && st.market.leader.verdict.finalists)));
    /* 清理：bundle 桩与趋势门缓存都不能泄漏到后续断言 */
    delete global.window.KLINES_BUNDLE;
    YB.app.trendGateMemoReset();
    YB.util.store.del('conceptSticky');
    st.conceptSticky = null;
    await YB.app.loadMarket(true);
    ok('趋势门:bundle 撤桩后决赛圈复原、总龙不变',
      st.market.leader && st.market.leader.code === '002242' &&
      st.market.leader.verdict && st.market.leader.verdict.finalists >= 1,
      st.market.leader && (st.market.leader.code + '/' +
        (st.market.leader.verdict && st.market.leader.verdict.finalists)));
  }

  /* 2026-11-29 伴生龙判定修正（用户口径「同期启动的只有冰山跟得上九阳」）：
     ①趋势门候选豁免综合分门槛（实测冰山被 75% 门槛挡在池外）
     ②共振证据加同期规模层：累计涨幅 ≥ 总龙 50%（实测冰山 56% vs 东方 38%，
       corr 对同期慢牛恒不成立 0.06/0.04，跟随次数 4:4 平手——规模是唯一区分维度）
     ③伴生排序加规模比 ④真伴生龙让位卫冕保持 */
  {
    const leader = {
      code: '002242', name: '九阳股份', bars: BARS,
      trend: { days: 102, gain: 4.36 }, leaderParts: { tr: 38 },
      leaderScore: 50, boards: 1, industry: '机器人概念'
    };
    const bingshan = {   // 冰山式：趋势门候选，同期启动、规模 56%、综合分低
      code: '000530', name: '冰山冷热', bars: BARS,
      trend: { days: 86, gain: 2.43 }, leaderParts: { tr: 30 },
      leaderScore: 30, boards: 0, industry: '其他', trendGate: true
    };
    const dongfang = {   // 东方式：池内高分候选，同期但规模 38% 跟不上、板数超总龙
      code: '002086', name: '东方海洋', bars: BARS,
      trend: { days: 104, gain: 1.66 }, leaderParts: { tr: 28 },
      leaderScore: 45, boards: 2, industry: '海洋'
    };
    const comp = await YB.app.pickCompanion([leader, bingshan, dongfang], leader);
    ok('伴生:趋势门候选豁免综合分门槛入池（冰山 30 分 < 门槛 37.5 仍参评）',
      !!comp, comp);
    ok('伴生:规模比裁决——冰山(56%)当选真伴生龙',
      comp && comp.code === '000530' && comp.kind === '伴生龙' && !comp.why,
      comp && (comp.code + '/' + comp.kind + '/' + comp.pace + '/' + comp.why));
    ok('伴生:东方规模 38% 跟不上且板数超总龙 → 不入伴生组（others=0）',
      comp && comp.others === 0, comp && comp.others);
  }

  /* 2026-11-29 启动日战法口径（用户纠错「启动日是第一次连板涨停日才是」）：
     启动日 = 第一次连板的首日，不是趋势起点。构造连板序列：总龙首连板在
     idx60，同期伴生 idx63（差 3 个交易日），晚启动 idx95（差 35 日）。
     平坦尾部让 returnCorr 零方差返回 null → 共振走同线兜底，路径确定。 */
  {
    const mkLianbanBars = function (startIdx) {
      const arr = [];
      let p = 10;
      for (let i = 0; i < 100; i++) {
        let close = p;
        if (i >= startIdx && i < startIdx + 2) close = +(p * 1.101).toFixed(2);
        arr.push({ date: 'd' + String(i).padStart(3, '0'), open: p, close: close,
          high: close, low: p, vol: 1e6 });
        p = close;
      }
      return arr;
    };
    ok('启动日:首次连板首日定位（idx60/d060）',
      YB.engine.firstLianbanStart(mkLianbanBars(60), '002242').idx === 60 &&
      YB.engine.firstLianbanStart(mkLianbanBars(60), '002242').date === 'd060',
      YB.engine.firstLianbanStart(mkLianbanBars(60), '002242'));
    ok('启动日:无连板序列返回 null（零星首板不算启动）',
      YB.engine.firstLianbanStart(mkLianbanBars(-1), '002242') === null);
    const lb2 = mkLianbanBars(60);
    const leader2 = { code: '002242', name: '总龙', bars: lb2,
      trend: { days: 40, gain: 2 }, leaderParts: { tr: 38 },
      leaderScore: 50, boards: 1, industry: '机器人概念' };
    const peer = { code: '000530', name: '同期伴生', bars: mkLianbanBars(63),
      trend: { days: 37, gain: 1.8 }, leaderParts: { tr: 30 },
      leaderScore: 30, boards: 1, industry: '机器人概念', trendGate: true };
    const late = { code: '002086', name: '晚启动', bars: mkLianbanBars(95),
      trend: { days: 5, gain: 1.2 }, leaderParts: { tr: 25 },
      leaderScore: 45, boards: 1, industry: '机器人概念' };
    const comp2 = await YB.app.pickCompanion([leader2, peer, late], leader2);
    ok('启动日:首次连板相差 3 个交易日 → 伴生龙',
      comp2 && comp2.code === '000530' && comp2.kind === '伴生龙',
      comp2 && (comp2.code + '/' + comp2.kind + '/' + comp2.why));
    const lateRow = await YB.app.pickCompanion([leader2, late], leader2);
    ok('启动日:晚 35 日的票降级次龙，why 带双方启动日',
      lateRow && lateRow.kind === '次龙' &&
      /启动相差 35 个交易日/.test(lateRow.why) &&
      /d095/.test(lateRow.why) && /d060/.test(lateRow.why),
      lateRow && lateRow.why);
  }

  ok('量能中枢下移被识别', m.volume && m.volume.center.key === 'down',
    m.volume && m.volume.center.label);
  ok('月度量能序列覆盖多个月', m.volume && m.volume.monthly.length >= 4,
    m.volume && m.volume.monthly.length);
  ok('120 日分位已计算', m.volume && m.volume.position.p120 != null,
    m.volume && m.volume.position.p120);
  ok('下行时主标签不用「温和」', m.volume && m.volume.mainLabel !== '温和',
    m.volume && m.volume.mainLabel);
  ok('龙头已识别', !!m.leader, m.leader && m.leader.name);
  ok('总龙是九阳股份（人气 + 趋势）', m.leader && m.leader.code === '002242',
    m.leader && m.leader.name + ' ' + m.leader.leaderScore);
  ok('题材口径生效：涨停股归属概念板块', m.conceptMode === true &&
    st.ztPool.filter((x) => x.industry === '机器人概念').length === 2,
    st.ztPool.map((x) => x.industry).join(','));
  ok('没命中概念的票保留东财行业', st.ztPool.some((x) => x.industry === '电子化学'),
    st.ztPool.map((x) => x.industry).join(','));
  ok('板块榜按题材统计（机器人概念 2 只）',
    (m.sectors || []).some((x) => x.name === '机器人概念' && x.count === 2),
    (m.sectors || []).map((x) => x.name + ':' + x.count).join(','));

  ok('总龙带趋势事实（涨了多久、涨了多少）',
    !!(m.leader && m.leader.trend && typeof m.leader.trend.days === 'number'),
    m.leader && m.leader.trend && m.leader.trend.days);
  ok('涨跌家数进入快照', m.snapshot && m.snapshot.up > 0 && m.snapshot.down > 0,
    m.snapshot && (m.snapshot.up + '/' + m.snapshot.down + '/' + m.snapshot.flat));
  ok('涨停池已评分', st.short && st.short.list.length === ZT_POOL.length,
    st.short && st.short.list.length);
  ok('梯队带个股列表', m.ladder.length > 0 && Array.isArray(m.ladder[0].list));

  // 渲染一次，确保 UI 能吃下这份数据
  try {
    const html = YB.ui.renderMarket(st);
    ok('市场页渲染成功', html.indexOf('两市量能') >= 0 && html.length > 500, html.length);
    /* 融合后家数条不再自带卡片外壳，改成「大盘卡内嵌」，断言改成顺序关系：
       指数 → 家数 → 情绪，仍然是最先看到的三块。 */
    ok('市场页首个数字块是涨跌家数条',
      html.indexOf('index-row') >= 0 &&
      html.indexOf('index-row') < html.indexOf('breadth-hd') &&
      html.indexOf('breadth-hd') < html.indexOf('emotion-hero'),
      [html.indexOf('index-row'), html.indexOf('breadth-hd'), html.indexOf('emotion-hero')]);
    ok('涨跌家数条按跌绿涨红分色',
      html.indexOf('breadth-n down') >= 0 && html.indexOf('breadth-n up') >= 0,
      'segments');
    ok('总龙卡出现在市场页', html.indexOf('总龙') >= 0, html.indexOf('总龙'));
    ok('概念模式下板块榜标题改「题材涨停榜」', html.indexOf('题材涨停榜') >= 0,
      html.indexOf('题材涨停榜'));

    // 伴生龙：有就多一行，没有就不占位
    st.market.leader.companion = { code: '000530', name: '冰山冷热', score: 75, boards: 2 };
    const html2 = YB.ui.renderMarket(st);
    ok('有伴生龙时总龙卡多一行', html2.indexOf('伴生龙') >= 0 && html2.indexOf('冰山冷热') >= 0,
      html2.indexOf('伴生龙'));

    // 次龙降级要写明原因，卡位龙单独一行
    st.market.leader.companion = { code: '002242', name: '晚启动', score: 72, boards: 2,
      kind: '次龙', why: '启动相差 20 天' };
    st.market.leader.siege = { code: '002086', name: '卡位票', boards: 4, gap: 2, score: 78 };
    const html3 = YB.ui.renderMarket(st);
    ok('次龙降级写明差在哪', html3.indexOf('次龙 · 晚启动') >= 0 &&
      html3.indexOf('启动相差 20 天') >= 0, html3.indexOf('启动相差 20 天'));
    ok('卡位候选单独一行且不冒充接管成功',
      html3.indexOf('卡位候选 · 卡位票 4 板（当前高度差 2 板）') >= 0, 'siege');
    delete st.market.leader.companion;
    delete st.market.leader.siege;
    ok('无伴生龙时不渲染占位', YB.ui.renderMarket(st).indexOf('伴生龙') < 0, 'ok');
  } catch (e) {
    ok('市场页渲染成功', false, e.message);
  }

  /* 盘前场景（11-24 早上实测）：涨停池为空但网络正常。
     不能判成加载失败，也不能让选股页骨架屏一直转。 */
  {
    const oldKline = YB.src.kline, oldQuotes = YB.src.quotes, oldMinute = YB.src.minuteData;
    const oldMarket = st.market, oldShort = st.short;
    const flatBars = Array.from({ length: 30 }, (_, i) => ({ date: '2026-11-' + (i + 1),
      open: 10, high: 10.1, low: 9.9, close: 10, vol: 1000 }));
    YB.src.kline = async () => flatBars;
    YB.src.quotes = async () => ({ '600001': { code: '600001', price: 10, pct: 0, name: '测试候选',
      prevClose: 10, open: 10, high: 10.1, low: 9.9, time: '2026-11-23 15:00:03' } });
    YB.src.minuteData = async () => null;
    st.market = { emotion: { phaseKey: 'main', maxPosition: 50, firstPosition: 20 } };
    st.short = { list: [{ code: '600001', score: 90, isLeader: true, relay: 'ok', tags: [], flags: [] }] };
    YB.pf.reset();
    await YB.app.openKline('600001', '测试候选');
    ok('个股页真实编排采用共享参与条件', st.kline.analysis.verdict === 'buy' && st.kline.analysis.plan.suggested === 33);
    st.market.emotion.maxPosition = 0;
    st.market.emotion.firstPosition = 0;
    await YB.app.openKline('600001', '测试候选');
    ok('市场约束变化后重新分析撤销旧开仓额度', st.kline.analysis.verdict === 'watch' && st.kline.analysis.plan.amount === 0);
    YB.util.store.del('risk.anchors');
    st.market = { leader: { code: '600001', name: '昨日核心', industry: '机器人', companion: { code: '600002', name: '昨日伴生', industry: '设备' } },
      emotion: { phaseKey: 'main', maxPosition: 50, firstPosition: 20 },
      premium: { avg: 1, avgPct: 1, median: 1, redRate: 0.8, complete: true, count: 30, date: '2026-11-23' } };
    st.short = { list: [{ code: '600003', industry: '算力', score: 80, tags: [], relay: 'ok' }] };
    YB.app.captureRiskAnchors();
    st.market.leader = { code: '600003', name: '新高标', industry: '算力' };
    const riskQ = code => ({ code, name: code, price: 9, pct: -10, prevClose: 10,
      open: 9, high: 9.5, low: 9, time: '2026-11-23 15:00:03' });
    YB.src.quotes = async () => ({ '600001': riskQ('600001'), '600002': riskQ('600002'),
      '600003': Object.assign(riskQ('600003'), { price: 10, pct: 0, open: 10, high: 10.1, low: 9.9 }) });
    await YB.app.refreshDecisionContext();
    ok('盘中换总龙不丢旧核心风险锚点', st.market.anchorRisk.globalPause && st.market.anchorRisk.anchors[0].code === '600001');
    ok('同轮批量行情到列表执行门槛', st.short.list[0].executionQuote && st.short.list[0].executionQuote.code === '600003');
    await YB.app.openKline('600003', '新高标');
    ok('旧核心同步受损传入个股决策并清零新增', st.kline.analysis.plan.amount === 0 &&
      st.kline.analysis.reasons.some(r => r.includes('同步受损')));
    YB.app.saveSnapshot();
    const snap = YB.util.store.get('snap.market', null);
    ok('风险与赚钱效应随快照保存', snap.market.anchorRisk.globalPause && snap.market.premiumState);
    YB.util.store.del('risk.anchors');
    st.stack = [];
    st.kline = null;
    st.market = oldMarket;
    st.short = oldShort;
    YB.src.kline = oldKline;
    YB.src.quotes = oldQuotes;
    YB.src.minuteData = oldMinute;
  }
  const goodMarket = st.market;      // 第一轮跑出来的完整盘面（含 emotion）
  YB.src.limitUpPool = async () => [];
  st.market = null;
  st.short = null;
  await YB.app.loadMarket(true);
  ok('盘前空池不判加载失败', st.marketLoadError === false && st.preopen === true,
    'error=' + st.marketLoadError + ' preopen=' + st.preopen);
  ok('盘前选股池给空数组而不是 null',
    !!st.short && st.short.list.length === 0, st.short && st.short.list.length);
  const preHtml = YB.ui.renderMarket(st);
  ok('盘前市场页给空态而不是骨架屏',
    preHtml.indexOf('暂无涨停数据') >= 0 && preHtml.indexOf('正在获取市场数据') < 0,
    preHtml.indexOf('暂无涨停数据'));
  const prePicks = YB.ui.renderPicks(st);
  ok('盘前选股页给空态而不是骨架屏',
    prePicks.indexOf('今日暂无涨停数据') >= 0, prePicks.indexOf('今日暂无涨停数据'));

  /* 短线池口径说明必须可见：否则榜首会被当成总龙 */
  const shortState = { short: { list: [{ code: '002242', name: '九阳股份', score: 60,
    price: 10, pct: 1, turnover: 6.9, floatCap: 3.2e10, amount: 5.2e8,
    tags: ['龙一'], flags: [], isLeader: false }], sectors: [], heightCap: 3 },
    market: st.market, pickTab: 'short' };
  const shortHtml = YB.ui.renderPicks(shortState);
  ok('短线池头部标明按接力分排序（不再用整段口径说明）',
    shortHtml.indexOf('按接力分') >= 0 && shortHtml.indexOf('本池 =') < 0,
    shortHtml.indexOf('按接力分'));

  /* 标签残留：总龙换人后，旧总龙行上的「总龙」章必须摘掉 */
  if (!st.market) st.market = goodMarket;
  const rows = [{ code: '002685', name: '华东重机', score: 60, price: 10, pct: 1,
    turnover: 6.9, floatCap: 3.2e10, amount: 5.2e8, tags: ['总龙', '龙一'], flags: [] }];
  st.market.leader = { code: '002242', name: '九阳股份', leaderScore: 80, trend: {} };
  st.short = { list: rows, sectors: [], heightCap: 3 };
  YB.app.stampIdentityTags();
  ok('换人后旧总龙的章被摘掉', rows[0].tags.indexOf('总龙') < 0, rows[0].tags);

  /* 弱身份（趋势缺失回退的榜首）不得在池内盖「总龙」章——
     1.2.32 的误导标签就是这么来的：回退榜首被当成确认的总龙盖章 */
  const weakLeader = { code: '000001', name: '甲', leaderScore: 47, weakBasis: true };
  st.market.leader = weakLeader;
  const weakRows = [{ code: '000002', name: '乙', score: 46, tags: ['龙一'], flags: [] }];
  st.short = { list: weakRows, sectors: [], heightCap: 3 };
  YB.app.stampIdentityTags();
  ok('弱身份不盖总龙章（回退榜首没有趋势背书）',
    weakRows[0].tags.indexOf('总龙') < 0 && weakRows[0].tags.indexOf('龙一') >= 0,
    weakRows[0].tags);
  ok('新总龙不在池内时不乱盖章', rows[0].tags.indexOf('龙一') >= 0, rows[0].tags);

  /* 更常见的一条路径：开机恢复了昨天快照（st.market 有值）+ 盘前空池。
     原逻辑走「东财限流，暂用上一份」分支，st.short 仍是 null → 选股页卡死。 */
  st.market = goodMarket;
  st.short = null;
  await YB.app.loadMarket(true);
  ok('盘前有快照时保留旧盘面', st.market === goodMarket, !!st.market);
  ok('盘前有快照时选股池也要给出空池（不再卡骨架屏）',
    !!st.short && st.short.list.length === 0 && st.preopen === true,
    'short=' + (st.short && st.short.list.length) + ' preopen=' + st.preopen);

  {
    const originalQuotes=YB.src.quotes,savedPositions=JSON.parse(JSON.stringify(YB.pf.list())),oldPfAt=st.pfQuotesAt,oldWatchAt=st.watchAt;
    YB.pf.reset();YB.pf.add({code:'600001',name:'竞态',shares:100,cost:10});
    const pending=[];YB.src.quotes=()=>new Promise(resolve=>pending.push(resolve));
    const first=YB.app.loadPortfolio(true),second=YB.app.loadPortfolio(true);
    pending[1]({'600001':{price:12,prev:10}});await second;pending[0]({'600001':{price:9,prev:10}});await first;
    ok('持仓旧响应不能覆盖后发新报价',st.pf.rows[0].price===12);
    YB.pf.watchAdd('600009','待移出');st.watchAt=0;pending.length=0;
    const watch=YB.app.loadWatch();YB.pf.watchRemove('600009');pending[0]({'600009':{price:10,prev:10}});await watch;
    ok('自选移出后旧响应不能把删除项重新放回界面',!st.watch.rows.some(x=>x.code==='600009'));
    YB.src.quotes=originalQuotes;YB.pf.save(savedPositions);st.pfQuotesAt=oldPfAt;st.watchAt=oldWatchAt;
    const oldTab=st.tab,oldStack=st.stack,renderSettings=YB.ui.renderSettings,errorCount=YB.util.errors.length;
    st.tab='mine';st.stack=[];YB.ui.renderSettings=()=>{throw Error('render fixture');};YB.app.render();
    ok('渲染失败记录异常并不向外抛出',YB.util.errors.length===errorCount+1&&YB.util.errors.at(-1).where==='页面渲染');
    YB.ui.renderSettings=renderSettings;st.tab=oldTab;st.stack=oldStack;
    ok('状态变化可追踪且保留有界记录',YB.app.stateTrace().length<=32&&YB.app.stateTrace().some(x=>x.key==='tab'));
  }
  {
    /* 15 秒复用窗口不能让自选的增删在界面上“看不见”。 */
    const oldQuotes = YB.src.quotes;
    YB.pf.watchRemoveMany(YB.pf.watchList().map(x => x.code));
    await YB.app.loadWatch();
    st.watchAt = Date.now();
    YB.src.quotes = async (codes) => {
      const o = {}; codes.forEach(c => { o[c] = { code: c, name: c, price: 11, prev: 10, pct: 10 }; }); return o;
    };
    YB.pf.watchAdd('600010', '新股A');
    await YB.app.loadWatch();
    ok('复用窗口内新增自选立即出现在列表', !!st.watch && st.watch.rows.some(x => x.code === '600010'),
      st.watch && st.watch.rows.map(x => x.code).join(','));
    YB.pf.watchRemove('600010');
    await YB.app.loadWatch();
    ok('复用窗口内移出自选立即消失', !!st.watch && !st.watch.rows.some(x => x.code === '600010'),
      st.watch && st.watch.rows.map(x => x.code).join(','));
    YB.src.quotes = oldQuotes;
  }

  {
    /* 周末/节假日溢价回退（前日池 × 最近收盘）也必须保留真实连板数。 */
    const oldState = YB.util.marketState, oldPool = YB.src.limitUpPool, oldQuotes = YB.src.quotes, oldMarket = st.market;
    const pd = YB.util.prevTradingDay(1), pd2 = YB.util.prevTradingDay(2);
    const clock = new Date(Date.now() + 8 * 3600e3), pp = n => String(n).padStart(2, '0');
    const stamp = clock.getUTCFullYear() + '-' + pp(clock.getUTCMonth() + 1) + '-' + pp(clock.getUTCDate()) + ' ' +
      pp(clock.getUTCHours()) + ':' + pp(clock.getUTCMinutes()) + ':' + pp(clock.getUTCSeconds());
    const P = ['600011', '600012', '600013', '600014', '600015'];
    const Q = ['600021', '600022', '600023', '600024', '600025'];
    YB.util.marketState = () => 'open';
    YB.src.limitUpPool = async (date) => {
      if (date === pd) return P.map(c => ({ code: c, name: 'P' + c, price: 10, pct: 10, amount: 1e8, boards: 2, industry: '甲' }));
      if (date === pd2) return Q.map(c => ({ code: c, name: 'Q' + c, price: 10, pct: 2, amount: 1e8, boards: 3, industry: '乙' }));
      return ZT_POOL.map(x => Object.assign({}, x));
    };
    YB.src.quotes = async (codes) => {
      const out = {};
      (codes || []).forEach(c => {
        out[c] = { code: c, name: c, price: 10, prev: 9.5, pct: P.indexOf(c) >= 0 ? 10 : 2, amount: 1e8,
          high: 10, low: 9.4, open: 9.6, limitUp: 11, time: stamp };
      });
      return out;
    };
    st.loading = false; st.market = null; st.lastMarketLoad = 0;
    await YB.app.loadMarket(true);
    const pm = st.market && st.market.premium;
    ok('周末溢价回退保留连板分档（3板以上不是空桶）',
      !!(pm && pm.weekend && pm.promotion[2].total === 5 && pm.promotion[0].total === 0),
      pm && JSON.stringify(pm.promotion));
    YB.util.marketState = oldState; YB.src.limitUpPool = oldPool; YB.src.quotes = oldQuotes; st.market = oldMarket;
  }

  {
    /* 集合竞价期间 isTrading 为真；不能在判断盘前之前就发池子/指数请求。 */
    const oldState = YB.util.marketState, oldIdx = YB.src.indexQuotes, oldPool = YB.src.limitUpPool;
    let calls = 0;
    YB.util.marketState = () => 'auction';
    YB.src.indexQuotes = async () => { calls++; return []; };
    YB.src.limitUpPool = async () => { calls++; return []; };
    st.loading = false; st.lastMarketLoad = 0;
    await YB.app.loadMarket(true);
    ok('盘前/集合竞价在发请求前返回，并记录刷新时刻',
      calls === 0 && st.preopen === true && st.lastMarketLoad > 0, 'calls=' + calls);
    YB.util.marketState = oldState; YB.src.indexQuotes = oldIdx; YB.src.limitUpPool = oldPool;
  }

  {
    /* 恢复备份会在加载中发强制刷新；旧实现直接 return，数据一直不更新。 */
    const oldState = YB.util.marketState, oldIdx = YB.src.indexQuotes;
    YB.util.marketState = () => 'open';
    let calls = 0, release = null;
    const gate = new Promise(r => { release = r; });
    YB.src.indexQuotes = async () => {
      calls++;
      if (calls === 1) await gate;
      return [{ code: '000001', name: '上证指数', price: 3000, pct: 0, amount: 1e8, vol: 1e6 }];
    };
    st.loading = false; st.market = st.market || {}; st.lastMarketLoad = 0;
    const first = YB.app.loadMarket(false);
    await new Promise(r => setTimeout(r, 10));
    const second = YB.app.loadMarket(true);   // 本轮在飞 → 应排队
    release();
    await first; await second;
    await new Promise(r => setTimeout(r, 80));
    ok('加载中收到的强制刷新在本轮结束后补跑，不被吞掉', calls >= 2, 'indexQuotes=' + calls);
    YB.util.marketState = oldState; YB.src.indexQuotes = oldIdx;
  }

  {
    const save=YB.backup.saveFile,quotes=YB.src.quotes;let output=null,newRequests=0;
    YB.backup.saveFile=async(bytes,name,mime)=>{output={bytes,name,mime};return{saved:true};};
    YB.src.quotes=async()=>{newRequests++;return{};};
    const positions=JSON.stringify(YB.pf.list());await YB.app.exportAnalysis();
    ok('真实导出编排生成ZIP并调用统一保存接口',output&&output.mime==='application/zip'&&output.bytes[0]===0x50&&output.name.endsWith('.zip'));
    ok('导出不联网补行情也不修改持仓',newRequests===0&&JSON.stringify(YB.pf.list())===positions);
    YB.backup.saveFile=save;YB.src.quotes=quotes;
  }
  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
}, 300);
/* ---------- 快照：秒开的核心链路 ---------- */
(async () => {
  await new Promise(r => setTimeout(r, 80));

  const snap = YB.util.store.get('snap.market', null);
  ok('相位锁与情绪一起写入快照', snap && snap.market.phaseLock && snap.market.emotion.phaseLock &&
    snap.market.phaseLock.key === snap.market.emotion.phaseLock.key);
  ok('加载完成后写入了本地快照', !!(snap && snap.market), snap && snap.v);
  ok('快照带版本号，结构变更时能作废旧数据', snap && snap.v === 4, snap && snap.v);
  ok('快照精简了梯队（只保留渲染字段）',
    snap && snap.market.ladder && snap.market.ladder[0] &&
    Object.keys(snap.market.ladder[0].list[0]).length <= 9,
    snap && snap.market.ladder && snap.market.ladder[0] &&
    Object.keys(snap.market.ladder[0].list[0]).join(','));

  const size = JSON.stringify(snap).length;
  ok('快照体积在安全范围（< 900KB）', size < 900000, (size / 1024).toFixed(0) + 'KB');

  // 清空内存态后从快照恢复
  const realMarket = st.market;
  st.market = null;
  const restored = YB.app.restoreSnapshot();
  ok('能从快照恢复出市场态', restored === true && !!st.market.emotion, restored);
  ok('恢复后标记为 stale，界面会提示正在刷新', st.market && st.market.stale === true, st.market && st.market.stale);
  ok('缓存提示不假称刷新仍在进行', YB.ui.renderMarket({ market: st.market }).includes('缓存待更新'));

  // 恢复后仍能正常渲染（字段被精简过，最容易在这里崩）
  let html = '';
  try {
    html = YB.ui.renderMarket({ market: st.market, short: st.short, ladderPick: null, tab: 'market' });
    ok('快照数据能正常渲染市场页', html.length > 500, html.length + ' 字符');
  } catch (e) {
    ok('快照数据能正常渲染市场页', false, e.message);
  }

  // 版本不匹配时应作废
  const bad = JSON.parse(JSON.stringify(snap));
  bad.v = 1;
  YB.util.store.set('snap.market', bad);
  st.market = null;
  ok('旧版本快照被作废（不会渲染错结构）', YB.app.restoreSnapshot() === false);

  // 恢复现场
  st.market = realMarket;
  YB.util.store.set('snap.market', snap);
})();

console.log('\nDONE');
console.log('\n· 自选观察');
{
  ['600519', '000001', '002242'].forEach(function (c) { YB.pf.watchRemove(c); });
  ok('初始为空', YB.pf.watchList().length === 0, YB.pf.watchList().length);

  YB.pf.watchAdd('600519', '贵州茅台');
  YB.pf.watchAdd('000001', '平安银行');
  ok('加入两只', YB.pf.watchList().length === 2);
  ok('重复加入不会出现两条', YB.pf.watchAdd('600519', '贵州茅台').length === 2);
  ok('非法代码被拒', YB.pf.watchAdd('abc', 'x').length === 2);
  ok('能查到在自选里', YB.pf.watchHas('600519') === true);
  ok('移出后查不到', YB.pf.watchRemove('600519').length === 1 && !YB.pf.watchHas('600519'));

  for (let i = 0; i < 35; i++) YB.pf.watchAdd(String(600000 + i), 'x');
  ok('自选上限 30 只（再多就不是"观察"了）', YB.pf.watchList().length === 30,
    YB.pf.watchList().length);

  const wHtml = YB.ui.renderPortfolio(Object.assign({}, st, {
    pfTab: 'watch',
    watch: { loaded: true, rows: [{ code: '600519', name: '贵州茅台', price: 1700, pct: 2.1, boards: 2,
      tags: ['总龙', '主线'], inPool: true }] }
  }));
  ok('自选页渲染名称与身份标签',
    wHtml.indexOf('贵州茅台') >= 0 && wHtml.indexOf('总龙') >= 0);
  /* 移出改到「管理」多选里：常驻小叉号太容易误触，一点就没了还不好恢复 */
  const wManageHtml = YB.ui.renderPortfolio(Object.assign({}, st, {
    pfTab: 'watch',
    watchManage: true,
    watchSel: new Set(),
    watch: { loaded: true, rows: [{ code: '600519', name: '贵州茅台', price: 1700, pct: 2.1, boards: 2,
      tags: ['总龙', '主线'], inPool: true }] }
  }));
  ok('自选页可多选移出', wManageHtml.indexOf('data-wsel="600519"') >= 0 &&
    wManageHtml.indexOf('data-wdelsel') >= 0);
}

console.log('\n· 伴生龙 / 次龙 / 卡位龙');
(async () => {
  /* 伴生判据用收益相关性；用例直接把日线挂在候选身上（c.bars），
     不走网络、也不需要给全局打桩（全局打桩会污染趋势分那条主链路断言）。 */
  const mkBars = (rets) => {
    let p = 10;
    return rets.map((r, i) => {
      p = p * (1 + r);
      return { date: '2026-11-' + String(3 + i).padStart(2, '0'), close: p };
    });
  };
  const barsA = mkBars([0.02, -0.01, 0.03, -0.02, 0.01, 0.04, -0.03, 0.02, -0.01, 0.02]);
  const mk = (o) => Object.assign({
    code: 'X', name: 'X', boards: 2, leaderScore: 70, industry: '机器人概念',
    leaderParts: { tr: 30 }, trend: { days: 100, gain: 2.0 }
  }, o);
  const leader = mk({ code: 'L', name: '总龙', boards: 2, leaderScore: 80,
    trend: { days: 100, gain: 3 }, bars: barsA });

  const strict = await YB.app.pickCompanion([leader,
    mk({ code: 'A', name: '真伴生', leaderScore: 72, industry: '券商', bars: barsA })], leader);
  /* 故意把「真伴生」的行业设成不同（券商）：靠相关性判定也应成立——
     这正是九阳（机器人）与冰山（制冷设备）的实际情况 */
  ok('同期 + 不超高度 + 走势共振 → 伴生龙（跨行业也算）',
    strict && strict.kind === '伴生龙' && strict.why === '', strict);

  /* 九阳 100 日 / 冰山 84 日：差 16 天，同一波行情，仍应判伴生 */
  const near = await YB.app.pickCompanion([leader,
    mk({ code: 'F', name: '晚半月', leaderScore: 72, industry: '券商',
      trend: { days: 84, gain: 2.2 }, bars: barsA })], leader);
  ok('启动相差 16 天但走势共振 → 仍判伴生龙',
    near && near.kind === '伴生龙', near && (near.kind + '／' + near.why));

  const late = await YB.app.pickCompanion([leader, mk({ code: 'B', name: '晚启动', leaderScore: 72, trend: { days: 130, gain: 2 } })], leader);
  ok('启动相差太远 → 降级次龙并说明',
    late && late.kind === '次龙' && /启动相差/.test(late.why), late && late.why);

  const higher = await YB.app.pickCompanion([leader, mk({ code: 'C', name: '更高', leaderScore: 76, boards: 4 })], leader);
  ok('板数超过总龙 → 不是伴生（属于抢高度）',
    higher && higher.kind === '次龙' && /板数已超/.test(higher.why), higher && higher.why);

  const other = await YB.app.pickCompanion([leader, mk({ code: 'D', name: '别的线', leaderScore: 72, industry: '券商', trend: { days: 100, gain: 1 } })], leader);
  ok('不在同一条线 → 降级次龙', other && other.kind === '次龙' && /同一条线/.test(other.why), other && other.why);

  const siege = YB.app.pickSiege([leader, mk({ code: 'E', name: '卡位票', leaderScore: 78, boards: 4 })], leader);
  ok('同线且高度超总龙 → 卡位龙', siege && siege.code === 'E' && siege.gap === 2, siege);
  const cross = YB.app.pickSiege([mk({ code: 'CROSS', industry: '算力', mainSector: true, boards: 5 })],
    Object.assign({}, leader, { mainSector: true }));
  ok('不同题材都在主线不误认卡位', cross === null);
  const offpool = YB.app.pickSiege([mk({ code: 'NEW', boards: 3, pct: 10 })],
    Object.assign({}, leader, { inPool: false, boards: 0, recentBoards: 4, pct: -10 }));
  ok('老龙今日0板仍可观察同题材接管候选', offpool && offpool.status === 'candidate' && offpool.recentBoards === 4 && offpool.currentBoards === 0);
  ok('总龙上涨时不把任意低板当接管', !YB.app.pickSiege([mk({ code: 'NEW', boards: 3, pct: 10 })],
    Object.assign({}, leader, { inPool: false, boards: 0, pct: 3 })));

  /* 身份延续（新语义）：趋势可用 → 每次按趋势确认，旧锁不构成保护；
     趋势不可用 → 延续未破位的在位者。这正是 1.2.25 冰山问题的解药。 */
  /* 2026-11-28:boot() 启动即触发一次未 await 的 loadMarket,其
     pickTotalLeader→holdLeader 续延若插进本块两步断言之间,会把
     leaderLock 重置成桩池总龙,污染下面的锁断言(结构性竞态,
     时序敏感)。先排空在飞的 loadMarket 再开测。 */
  for (let guard = 0; guard < 200 && YB.app.st.loading; guard++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  await new Promise((r) => setTimeout(r, 50));
  const mkCloses = (closes) => closes.map((c, i) => ({
    date: '2026-10-' + String(1 + i).padStart(2, '0'), close: c, open: c, high: c, low: c, vol: 1
  }));
  const uptrend = Array.from({ length: 21 }, (_, i) => 10 + i);
  const healthy = mkCloses(uptrend.concat([31, 32, 31.5]));
  const broken = mkCloses(uptrend.concat([26, 24, 22, 20]));

  const A = mk({ code: 'A', name: '九阳', leaderScore: 80, pct: 3,
    trend: { days: 100, gain: 3, aboveMa20: true, newHigh: true, upRatio20: 0.8 },
    bars: healthy });
  const B = mk({ code: 'B', name: '冰山', leaderScore: 88, pct: 10,
    trend: { days: 84, gain: 2.2, aboveMa20: true, newHigh: true, upRatio20: 0.7 },
    bars: mkCloses(uptrend.concat([32, 33, 32.5])) });

  const first = await YB.app.holdLeader([A, B], A, true);
  ok('趋势可用：按趋势确认身份', first && first.code === 'A' && first.lockHeld === true);

  const second = await YB.app.holdLeader([A, B], B, true);
  ok('趋势可用时旧锁不构成保护（错误锁定被自动纠正）',
    second && second.code === 'B' && second.tookOver &&
    /按趋势确认/.test(second.tookOver.why), second && second.code);

  await YB.app.holdLeader([A, B], A, true);      // 把锁切回九阳
  const third = await YB.app.holdLeader([A, B], B, false);
  ok('趋势拿不到：延续未破位的在位者', third && third.code === 'A', third && third.code);

  A.bars = broken;                                // 九阳趋势破了
  const fourth = await YB.app.holdLeader([A, B], B, false);
  ok('在位者趋势破位 → 当日分最高者接任',
    fourth && fourth.code === 'B' && fourth.tookOver, fourth && fourth.code);
})();
