/**
 * 备用源单测：东财被限流时，涨停池/家数要能切到同花顺
 *
 * 只测 sources.js 的数据映射与降级链：
 *   ① 东财 jsonp 抛错 → limitUpPool 返回同花顺名单（boards 取连板天梯）
 *   ② 东财涨跌分布抛错 → zdfenbu 用同花顺信封补 涨停/跌停/炸板 家数
 * 不测网络本身（fetch 用桩），也不依赖真实接口。
 */
const path = require('path');

/* 备用源夹具按 2026-12-01 的前 5 个自然日构造。测试若是读真实日期，
   过几天后这些池子会滚出 recentZtCodes 窗口，代码没坏却会随机失败。 */
const FIXED_TS = new Date('2026-12-01T12:00:00+08:00').getTime();
const RealDate = Date;
class FixedDate extends RealDate {
  constructor() {
    if (!arguments.length) super(FIXED_TS);
    else super(...arguments);
  }
  static now() { return FIXED_TS; }
}
global.Date = FixedDate;

/* ---------- DOM 垫片（net.js 注 script 用） ---------- */
const fakeEl = () => ({
  style: {}, dataset: {}, children: [],
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  appendChild() {}, removeChild() {}, setAttribute() {}, addEventListener() {},
  parentNode: null
});
global.window = {
  addEventListener() {}, removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} })
};
global.document = {
  readyState: 'complete',
  querySelector: () => fakeEl(),
  querySelectorAll: () => [],
  getElementById: () => fakeEl(),
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  documentElement: { setAttribute() {}, getAttribute: () => 'dark', style: {} },
  createElement: () => fakeEl(),
  head: fakeEl(), body: fakeEl()
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
global.navigator = { userAgent: 'node' };
global.getComputedStyle = () => ({ getPropertyValue: () => '' });

const web = path.resolve(__dirname, '..', 'www', 'js');
require(path.join(web, 'util.js'));
require(path.join(web, 'net.js'));
require(path.join(web, 'sources.js'));

const YB = global.window.YB;
const S = YB.src;

/* ---------- 桩：东财全挂 ---------- */
YB.net.jsonp = () => Promise.reject(new Error('eastmoney 403'));
YB.net.vars = () => Promise.reject(new Error('tencent blocked'));

/* ---------- 桩：同花顺 ---------- */
const THS_POOL = {
  status_code: 0,
  data: {
    limit_up_count: { today: { num: 145, history_num: 168, rate: 0.86, open_num: 23 } },
    limit_down_count: { today: { num: 4 } },
    info: [
      { code: '002242', name: '九阳股份', change_tag: 'FIRST_LIMIT', is_again_limit: 0 },
      { code: '000530', name: '冰山冷热', change_tag: 'LIMIT_BACK', is_again_limit: 1 },
      { code: '002579', name: '中京电子', change_tag: 'LIMIT_BACK', is_again_limit: 1 }
    ]
  }
};
const THS_LADDER = {
  status_code: 0,
  data: [
    { height: 3, number: 1, code_list: [{ code: '002579', name: '中京电子', continue_num: 3 }] },
    { height: 2, number: 1, code_list: [{ code: '000530', name: '冰山冷热', continue_num: 2 }] }
  ]
};
const THS_BLOCKS = {
  status_code: 0,
  data: [
    { name: '机器人概念', change: -2.05, limit_up_num: 67, continuous_plate_num: 8, high: '9天6板', days: 3,
      stock_list: [{ code: '002242' }, { code: '000530' }] },
    { name: '新能源汽车', limit_up_num: 50, continuous_plate_num: 4, high: '3天3板', days: 3,
      stock_list: [{ code: '000530' }] }
  ]
};
let fetchCalls = 0;
const fetchUrls = [];
global.fetch = (url) => {
  fetchCalls++;
  const u = String(url);
  fetchUrls.push(u);
  const body = u.indexOf('continuous_limit_up') >= 0 ? THS_LADDER
    : u.indexOf('block_top') >= 0 ? THS_BLOCKS
    : THS_POOL;
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
};

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

(async () => {
  const quoteFields=Array(60).fill('');Object.assign(quoteFields,{1:'边界',3:'13',4:'10',5:'12',6:'100',30:'20261202100100',32:'30',33:'13',34:'12',37:'10'});
  ok('北交所30%行情按字段关系校验，不用20%误杀',!!S.parseTencent(quoteFields.join('~'),'920001'));
  quoteFields[33]='11';ok('高价低于现价的脏OHLC被拒绝',S.parseTencent(quoteFields.join('~'),'920001')===null);
  quoteFields[33]='13';quoteFields[32]='3';ok('涨幅与价格昨收矛盾被拒绝',S.parseTencent(quoteFields.join('~'),'920001')===null);
  let blocked=0;for(const url of ['http://qt.gtimg.cn/q=x','https://qt.gtimg.cn@bad.invalid/x','javascript:alert(1)','https://qt.gtimg.cn.bad.invalid/x'])try{S.assertEndpoint(url);}catch(e){blocked++;}
  ok('出口白名单拒绝HTTP凭据和伪后缀域名',blocked===4);
  console.log('\n备用源（同花顺）');
  const oldVars=YB.net.vars;
  const fields=Array(60).fill('');Object.assign(fields,{1:'上证指数',3:'3100',4:'3090',5:'3095',6:'10000',30:'20261123150003',31:'10',32:'0.32',33:'3110',34:'3080',37:'10000'});
  YB.net.vars=async()=>({'v_sh000001':fields.join('~'),'v_sz399001':fields.join('~'),'v_sz399006':fields.join('~')});
  const indexes=await S.indexQuotes();
  ok('指数行情真实日期和时间穿透至编排层',indexes.every(q=>q.time==='2026-11-23 15:00:03'));
  YB.net.vars=oldVars;

  const pool = await S.limitUpPool('2026-11-23');
  ok('东财挂掉后仍拿到涨停名单', pool.length === 3, pool.length);
  ok('全部标记为备用源', pool.every((x) => x.src === 'ths'), pool.map((x) => x.src).join(','));
  const byName = {};
  pool.forEach((x) => { byName[x.name] = x; });
  ok('连板高度取连板天梯', byName['中京电子'].boards === 3 && byName['冰山冷热'].boards === 2,
    byName['中京电子'].boards + '/' + byName['冰山冷热'].boards);
  ok('天梯里没有的按 1 板（首板/非连续板）', byName['九阳股份'].boards === 1,
    byName['九阳股份'].boards);
  ok('请求用 limit=200（同花顺上限就是 200，300 会被拒）',
    fetchUrls.some((u) => u.indexOf('limit=200') >= 0) &&
    !fetchUrls.some((u) => u.indexOf('limit=300') >= 0),
    fetchUrls.filter((u) => u.indexOf('limit_up_pool') >= 0));

  ok('缺失字段给出安全默认（行业/封单/首封）',
    byName['九阳股份'].industry === '其他' &&
    byName['九阳股份'].sealAmount === 0 &&
    byName['九阳股份'].firstSeal === 0,
    byName['九阳股份']);

  const blocks = await S.thsBlocks('2026-11-23');
  ok('概念板块解析（题材口径）',
    blocks.length === 2 && blocks[0].name === '机器人概念' && blocks[0].ztNum === 67 &&
    blocks[0].codes.length === 2 && blocks[0].days === 3,
    blocks.map((b) => b.name + ':' + b.ztNum).join(','));
  ok('概念整体涨幅与源日期透传，不从涨停成员推造广度', blocks[0].change === -2.05 && blocks[0].asOf === '2026-11-23' && blocks[0].observedAt > 0);
  ok('缺失概念涨幅留空不填0', blocks[1].change === null);

  const zb = await S.zdfenbu();
  ok('东财涨跌分布挂掉后用同花顺家数兜底',
    zb.limitUp === 145 && zb.limitDown === 4 && zb.zb === 23,
    zb);
  ok('兜底时涨跌家数留空（界面据此隐藏家数条），标记降级',
    zb.up === 0 && zb.down === 0 && zb.degraded === true, zb);

  /* 分页：total 超过一页时必须翻第二页，不能只拿前 200 只。
     （历史池现在会落盘命中——这是 poolApi 的设计行为；测翻页要先清掉落盘与缓存） */
  YB.util.store.del('pool.getTopicZTPool.2026-11-23');
  YB.net.clearCache();
  const pageCalls = [];
  const pack = (data) => ({ ok: true, status: 200, json: () => Promise.resolve({ status_code: 0, data: data }) });
  global.fetch = (url) => {
    const u = String(url);
    pageCalls.push(u);
    if (u.indexOf('continuous_limit_up') >= 0) return Promise.resolve(pack(THS_LADDER.data));
    if (/page=1/.test(u)) {
      return Promise.resolve(pack({ page: { total: 201 }, info: [{ code: '000001', name: '甲' }] }));
    }
    return Promise.resolve(pack({ page: { total: 201 }, info: [{ code: '000002', name: '乙' }] }));
  };
  YB.net.clearCache();
  const paged = await S.limitUpPool('2026-11-23');
  ok('超过一页自动翻 page=2',
    paged.length === 2 && pageCalls.some((u) => /page=2/.test(u)),
    { n: paged.length, calls: pageCalls.length });
  ok('历史分页缺口显式保留覆盖不完整', paged.every(x => x.poolComplete === false && x.poolExpected === 201));

  /* 东财恢复后要能自己切回去，不能粘住备用源 */
  let emCalls = 0;
  YB.net.jsonp = () => {
    emCalls++;
    return Promise.resolve({
      data: { pool: [{ c: '600000', n: '浦发银行', p: 10000, zdp: 10, amount: 1e9,
        ltsz: 2e10, hs: 5, lbc: 2, fbt: 93000, lbt: 93000, fund: 1e8, zbc: 0,
        hybk: '银行', zttj: { days: 2, ct: 2 } }] }
    });
  };
  YB.net.clearCache();
  const back = await S.limitUpPool('2026-11-24');
  ok('东财恢复后自动切回主源', back.length === 1 && !back[0].src && back[0].industry === '银行',
    { calls: emCalls, first: back[0] });

  console.log('\n· 炸板池兜底（同花顺开板池）');
  {
    /* 东财再次挂断：brokenPool 应回落到同花顺开板池（thsBrokenPool）。
       2026-11-27 实测：开板名单只给 code/name，行情字段走腾讯报价补。 */
    YB.net.jsonp = () => Promise.reject(new Error('eastmoney 403 again'));
    const THS_OPEN = {
      status_code: 0,
      data: {
        info: [
          { code: '002265', name: '建设工业', change_tag: 'LIMIT_FAILED' },
          { code: '603278', name: '大业股份', change_tag: 'LIMIT_FAILED' }
        ]
      }
    };
    global.fetch = (url) => {
      fetchCalls++;
      const u = String(url);
      if (u.indexOf('open_limit_pool') >= 0) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(THS_OPEN) });
      }
      if (u.indexOf('continuous_limit_up') >= 0) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(THS_LADDER) });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(THS_POOL) });
    };
    YB.util.store.del('pool.getTopicZBPool.2026-11-25');
    YB.net.clearCache();
    const callsBefore = fetchCalls;
    const zb = await S.brokenPool('2026-11-25');
    ok('东财挂掉后炸板池切同花顺开板池',
      zb.length === 2 && zb[0].code === '002265' && zb[0].name === '建设工业',
      zb.map((x) => x.code + '/' + x.name).join(','));
    ok('炸板行标记备用源、连板高度置 0（同花顺无对应字段）',
      zb.length > 0 && zb.every((x) => x.src === 'ths' && x.boards === 0),
      zb.map((x) => x.src + '/' + x.boards).join(','));
    ok('开板池原始请求只打一次（thsBroken/thsBrokenPool 共享）',
      fetchCalls - callsBefore === 1, fetchCalls - callsBefore);
    const zbSet = await S.thsBroken('2026-11-25');
    ok('thsBroken 从同一份名单取代码集合（不再重复请求）',
      fetchCalls - callsBefore === 1 && zbSet['002265'] === 1,
      { calls: fetchCalls - callsBefore, hit: !!zbSet['002265'] });
  }

  console.log('\n· 同花顺池连板结构重建（stat，R-D0-05）');
  {
    /* 备用源 stat 恒空 → R-D0-02「非连续连板按节奏跟踪」在备用源上永不触发，
       2天2板（歇过一天）被当首板。重建口径：天梯=N天N板；昨日池续板=+1；
       历史池有缺口=非连续；全无痕迹=真首板（stat 留空）。 */
    const yKey = 'pool.getTopicZTPool.' + YB.util.todayStr(new Date(Date.now() - 86400000));
    YB.util.store.set(yKey, [{ c: '002242', n: '九阳股份', boards: 2, amount: 1e9 }]);
    YB.net.clearCache();
    const todayPool = await S.limitUpPool();
    const byName2 = {};
    todayPool.forEach((x) => { byName2[x.name] = x; });
    ok('天梯在榜 = 连续板：stat = N天N板',
      byName2['中京电子'].boards === 3 && byName2['中京电子'].stat &&
        byName2['中京电子'].stat.days === 3 && byName2['中京电子'].stat.ct === 3,
      byName2['中京电子'] && JSON.stringify(byName2['中京电子'].stat));
    ok('昨日池续板 = 连板+1（九阳昨日 2 板 → 今日 3 板）',
      byName2['九阳股份'].boards === 3 && byName2['九阳股份'].stat &&
        byName2['九阳股份'].stat.days === 3 && byName2['九阳股份'].stat.ct === 3,
      byName2['九阳股份'] &&
        (byName2['九阳股份'].boards + '/' + JSON.stringify(byName2['九阳股份'].stat)));
    ok('历史池缺口/真首板的票 boards 回落 1（不比旧口径更差）',
      todayPool.every((x) => x.boards >= 1),
      todayPool.map((x) => x.code + ':' + x.boards).join(','));
    YB.util.store.del(yKey);
  }

  console.log('\n· 同花顺落盘的涨停池按历史池读取');
{
  const key = 'pool.getTopicZTPool.' + '20261130';
  YB.util.store.set(key, [{ code: '002242', name: '九阳股份', boards: 2, amount: 1e9 }]);
  YB.net.clearCache();
  const hist = await S.limitUpPool('20261130');
  ok('同花顺紧凑键读回仍有代码、名称与连板数',
    hist.length === 1 && hist[0].code === '002242' && hist[0].name === '九阳股份' && hist[0].boards === 2,
    hist[0]);
  YB.util.store.del(key);
}

console.log('\n· 行情兜底（东财 push2）');
{
  /* 用真实返回片段测映射：fltt=2 下 f2 就是价格 */
  const diff = [
    { f2: 41.9, f3: 8.66, f4: 3.34, f5: 1270610, f6: 5175133433.13,
      f7: 10.02, f8: 6.9, f9: 21.3, f12: '002242', f14: '九阳股份',
      f15: 42.42, f16: 37.66, f17: 38.56, f18: 38.56, f20: 3.19e10, f21: 3.19e10, f23: 4.1, f124: 1767225600 },
    { f2: '-', f3: '-', f12: '000000', f14: '停牌股' }
  ];
  const m = YB.src.mapEMQuotes(diff);
  ok('东财行情映射出价格与涨幅', m['002242'] && m['002242'].price === 41.9 && m['002242'].pct === 8.66, m['002242']);
  ok('字段与腾讯口径对齐（prev/prevClose/high/low）',
    m['002242'].prev === 38.56 && m['002242'].prevClose === 38.56 &&
    m['002242'].high === 42.42 && m['002242'].low === 37.66, m['002242']);
  ok('成交额/流通市值单位换算正确',
    m['002242'].amount === 5175133433.13 && m['002242'].floatCap === 3.19e10);
  ok('成交量从手换成股', m['002242'].vol === 127061000);
  ok('停牌/无价的行被丢弃', !m['000000']);
  ok('来源标记为 eastmoney（界面据此提示降级）', m['002242'].src === 'eastmoney');
  ok('东财行情带上东八区行情时间，报价新鲜度可核验', m['002242'].time === '2026-01-01 08:00:00', m['002242'].time);
}

console.log('\n· 近期涨停候选（recentZtCodes 双结构适配）');
{
  /* 池子缓存有两种历史形态：东财原始（c/n/lbc）与同花顺映射（code/name/boards）。
     之前只认后者、还用带横线的日期读键——一条都读不出来，九阳进不了总龙评选。 */
  /* 两种键格式都要能读：紧凑（poolApi/prevTradingDay 口径）与带横线（历史版本） */
  YB.util.store.set('pool.getTopicZTPool.20261125', [
    { c: '002242', n: '九阳股份', lbc: 2, amount: 4108991100 }
  ]);
  YB.util.store.set('pool.getTopicZTPool.2026-11-24', [
    { code: '000530', name: '冰山冷热', boards: 1, amount: 5175133 }
  ]);
  const list = YB.src.recentZtCodes(5);
  const jiuy = list.find((x) => x.code === '002242');
  const ice = list.find((x) => x.code === '000530');
  ok('东财原始结构能读出（c/n/lbc 适配）',
    jiuy && jiuy.name === '九阳股份' && jiuy.boards === 2, jiuy);
  ok('同花顺映射结构能读出', ice && ice.name === '冰山冷热' && ice.boards === 1, ice);
  ok('窗口内的其他票也能读到（THS 翻页夹具落盘）',
    list.some((x) => x.code === '000001' && x.name === '甲'), list.map((x) => x.code));
}

console.log('\n· 本地日线快照兜底（klines-bundle）');
{
  /* 桩 bundle：600001 十根上行日线（同花顺口径数组）。
     在线源全部失败（jsonp 拒绝 + script 不加载），dayKline 应回落到快照。 */
  global.window.KLINES_BUNDLE = { '600001': Array.from({ length: 30 }, (_, i) => {
    const d = '2026-10-' + String(1 + i).padStart(2, '0');
    const c = 10 + i * 0.1;
    return [d, c, c + 0.1, c - 0.1, c, 1000];
  }) };
  const t0 = Date.now();
  const bars = await YB.src.dayKline('600001', 130, 20);
  ok('在线全挂时回落到本地快照', bars && bars.length === 30 && bars.source === 'bundle',
    bars && (bars.length + '/' + bars.source));
  ok('快照字段解码正确（THS 口径数组 → 对象）',
    bars[0].date === '2026-10-01' && bars[0].close === 10 && bars[29].close === 12.9,
    bars[29]);
  /* 合并：在线只有 5 根新数据时，bundle 的更早历史应接在前面 */
  const b = YB.src.bundleBars('600001');
  const liveTail = b.slice(-5).map((x) => Object.assign({}, x));
  const merged = YB.src.mergeBundleHead(b, liveTail);
  ok('合并后 = bundle 全量 + 去重（在线段是子集）', merged.length === 30, merged.length);
  /* 2026-11-28 回归:指数码防串包——sh000001 不得取到 000001(平安银行)的快照 */
  global.window.KLINES_BUNDLE['000001'] = b.slice(0, 3);
  ok('指数码防串包:sh000001 不取股票快照,纯代码 000001 仍可用',
    YB.src.bundleBars('sh000001') === null && YB.src.bundleBars('000001') !== null);
  const disk = b.slice(-6).map((bar, i) => Object.assign({}, bar, { date: '2026-11-' + (23 + i) }));
  YB.util.store.set('kline.day.sh600001', { at: Date.now(), bars: disk });
  YB.net.clearCache();
  const oldPick = YB.net.pick;
  let refreshCalls = 0;
  YB.net.pick = async () => {
    refreshCalls++;
    return { data: { sh600001: { qfqday: disk.map(bar => [bar.date, bar.open, bar.close, bar.high, bar.low, bar.vol]) } } };
  };
  const fast = await YB.src.dayKline('600001', 130, 20);
  ok('bundle+disk快路可用，不在fresh初始化前调用', fast.source === 'bundle+disk' && fast.length === 36,
    fast.length + '/' + fast.source);
  ok('快路返回后仍启动后台更新', refreshCalls > 0, refreshCalls);
  YB.net.pick = oldPick;
  YB.util.store.del('kline.day.sh600001');
  delete global.window.KLINES_BUNDLE['000001'];
  delete global.window.KLINES_BUNDLE;
}

{
  /* 波段形态要 179 根；磁盘只留 130 根。声明 minBars 后不能把短缓存当完整历史。 */
  const disk = Array.from({ length: 130 }, (_, i) => ({
    date: '2026-' + String(1 + Math.floor(i / 28)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0'),
    open: 10, close: 10 + i * 0.01, high: 10.1, low: 9.9, vol: 1e6
  }));
  YB.util.store.set('kline.day.sh600003', { at: Date.now(), bars: disk });
  YB.net.clearCache();
  const oldPick2 = YB.net.pick;
  let netCalls = 0;
  const longBars = Array.from({ length: 200 }, (_, i) => {
    const d = new Date(Date.UTC(2025, 0, 1) + i * 86400000);
    return [d.toISOString().slice(0, 10).replace(/-/g, ''), 10, 10 + i * 0.01, 10.2, 9.8, 1e6];
  });
  YB.net.pick = async () => {
    netCalls++;
    return { data: { sh600003: { qfqday: longBars } } };
  };
  const bars = await YB.src.dayKline('600003', 380, 179);
  ok('声明最少 179 根时不再拿 130 根磁盘缓存冒充完整历史',
    bars.length >= 179 && netCalls > 0, bars.length + '/net=' + netCalls);
  YB.net.pick = oldPick2;
  YB.util.store.del('kline.day.sh600003');
}

{
  const oldFetch=global.fetch;let calls=0;
  global.fetch=async url=>{calls++;return{ok:true,json:async()=>({status_code:0,data:{limit_up_count:{today:{num:String(url).includes('20261124')?24:25}}}})}};
  YB.net.clearCache();YB.net.mark('ths',true);
  const a=await S.thsCounts('20261124'),b=await S.thsCounts('20261125');
  ok('同花顺家数缓存按日期隔离而非整会话复用',a.zt===24&&b.zt===25&&calls===2);
  global.fetch=oldFetch;
}
{
  const old=YB.net.pick;let calls=0;
  const rows=Array.from({length:5},(_,i)=>['2026-11-'+String(20+i),10,10+i,11+i,9,100]);
  YB.net.clearCache();
  YB.net.pick=async(url)=>{calls++;const code=String(url).match(/param=([^,]+)/)[1];return{data:{[code]:code.startsWith('sh000')?{day:rows}:{qfqday:rows}}};};
  window.KLINES_BUNDLE={'000002':rows.map(r=>[r[0],1,1,1,1,1])};
  const x=await S.alertSeries('600111'),y=await S.alertSeries('600111'),index=await S.alertSeries('sh000002');
  ok('异动专用序列缓存复用并保留复权与来源',x===y&&calls===2&&x.adjustment==='qfq'&&x.source==='tencent');
  ok('基准指数允许裸day且不拼接同号股票快照',index.bars.length===5&&index.bars[0].close===10&&S.bundleBars('sh000002')===null);
  YB.net.clearCache();YB.net.pick=async()=>({data:{sh600111:{day:rows}}});
  let rejected=false;try{await S.alertSeries('600111');}catch(e){rejected=true;}
  ok('个股仅有裸day不能假称前复权异动输入',rejected);
  YB.net.pick=old;delete window.KLINES_BUNDLE;
}
console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})();
