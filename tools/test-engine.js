/**
 * 引擎单测（Node 直接跑，不需要浏览器）
 * 目的：验证情绪评分、涨停池评分、月线波段判定的行为是否符合文档口径。
 */
const path = require('path');

/* ---- 最小浏览器环境垫片 ---- */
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
global.navigator = { userAgent: 'node' };

const web = path.resolve(__dirname, '..', 'www', 'js');
require(path.join(web, 'util.js'));
require(path.join(web, 'engine.js'));

const YB = global.window.YB;
const E = YB.engine;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function group(t) { console.log('\n' + t); }

/* =========================================================
 * 1. 情绪评分
 * =======================================================*/
group('1. 情绪周期');
{
  const ice = E.emotion({ zt: 12, dt: 22, zb: 6, maxBoard: 2, up: 800, down: 4300, volRatio: 0.82 });
  ok('双杀+跌停潮 → 冰点期', ice.phaseKey === 'freeze', ice.phase + ' ' + ice.mes);
  ok('冰点期仓位上限 0', ice.maxPosition === 0, ice.maxPosition);

  const mid = E.emotion({ zt: 35, dt: 5, zb: 12, maxBoard: 4, up: 2400, down: 2600, volRatio: 1.0, premium: 1.2 });
  ok('中性环境 → 试错期', mid.phaseKey === 'trial', mid.phase + ' ' + mid.mes);

  const hot = E.emotion({ zt: 78, dt: 2, zb: 9, maxBoard: 7, up: 4200, down: 900, volRatio: 1.35, premium: 5.5 });
  ok('高涨停+高溢价 → 主升/高潮', hot.phaseKey === 'main' || hot.phaseKey === 'peak', hot.phase + ' ' + hot.mes);
  ok('主升期仓位上限放大', hot.maxPosition >= 30, hot.maxPosition);

  // 边界：跌停成堆（情绪与指数双杀），分数刚好卡在 32 附近也不能判成试错期
  const edge = E.emotion({ zt: 16, dt: 17, zb: 10, maxBoard: 3, up: 1400, down: 3900, volRatio: 0.95 });
  ok('跌停成堆即使分数≥32 仍判冰点', edge.phaseKey === 'freeze', edge.phase + ' ' + edge.mes);
  ok('冰点边界仓位为 0', edge.maxPosition === 0, edge.maxPosition);

  // 退潮特征：涨停多但封不住 + 跌停抬头
  const retreat = E.emotion({ zt: 48, dt: 10, zb: 26, maxBoard: 3, up: 2600, down: 2400, volRatio: 1.1, premium: -1.8 });
  ok('封不住+跌停抬头 → 触发退潮预警', retreat.retreatRisk >= 2, retreat.retreatVotes);

  // 高度天花板（11-19 复盘：高度压在 2-3 板时短线没有参与价值）
  const h3 = E.emotion({ zt: 40, dt: 5, zb: 10, maxBoard: 3, up: 3000, down: 2000, volRatio: 1.0, premium: 1 });
  ok('最高 3 板判定为高度压制', h3.heightSuppressed === true && h3.heightLabel === '高度压制',
    h3.heightLabel + ' cap=' + h3.heightCap);
  ok('高度压制时仓位上限压到 ≤20%', h3.maxPosition <= 20, h3.maxPosition);
  ok('普涨但无高度被识别', h3.wideButFlat === true, { up: h3.upRatio.toFixed(2), sup: h3.heightSuppressed });

  const h2 = E.emotion({ zt: 40, dt: 5, zb: 10, maxBoard: 2, up: 3000, down: 2000, volRatio: 1.0, premium: 1 });
  ok('最高 2 板判定为极度压制', h2.heightLabel === '极度压制', h2.heightLabel);
  ok('极度压制不给试错仓', h2.firstPosition === 0, h2.firstPosition);

  const h7 = E.emotion({ zt: 60, dt: 3, zb: 8, maxBoard: 7, up: 3500, down: 1200, volRatio: 1.15, premium: 3 });
  ok('最高 7 板判定为空间打开', h7.heightLabel === '空间打开', h7.heightLabel);
  ok('空间打开不做仓位压制', h7.maxPosition >= 30, h7.maxPosition);

  const hPeak = E.emotion({ zt: 30, dt: 6, zb: 10, maxBoard: 2, height5: 6, up: 2600, down: 2400, volRatio: 1, premium: 0 });
  ok('近 5 日峰值参与天花板计算', hPeak.heightCap === 6, hPeak.heightCap);

  // 主升期三条件是并列的：分数 ≥50、涨跌比 ≥0.5、溢价 >0
  const near50 = E.emotion({ zt: 30, dt: 5, zb: 10, maxBoard: 3, up: 2750, down: 2250, volRatio: 1.0, premium: 0.1 });
  ok('分数不足 50 即便普涨也不判主升', near50.mes < 50 && near50.phaseKey === 'trial',
    near50.phase + ' ' + near50.mes);
  ok('不足 50 分时仓位不超过试错期', near50.maxPosition <= 20, near50.maxPosition);

  const noPrem = E.emotion({ zt: 30, dt: 5, zb: 10, maxBoard: 3, up: 2750, down: 2250, volRatio: 1.0 });
  ok('溢价缺失时不当作结构支撑', noPrem.phaseKey !== 'main', noPrem.phase);

  const sumW = E.EMOTION_ITEMS.reduce((s, i) => s + i.w, 0);
  ok('分项权重合计 = 1', Math.abs(sumW - 1) < 1e-9, sumW);
}

/* ---- 两市量能水位 ---- */
group('1b. 两市量能水位');
{
  const dry = E.volumeRegime(0.8e12, 0.85);
  ok('0.8 万亿判为地量', dry.levelKey === 'dry', dry.level);
  ok('地量不支撑指数', dry.canSupportIndex === false, dry.support);
  ok('地量缩量提示按额度控风险', /额度/.test(dry.play), dry.play);

  const mild = E.volumeRegime(1.31e12, 0.98);
  ok('1.31 万亿判为温和', mild.levelKey === 'mild', mild.level);
  ok('温和不支撑趋势', mild.canSupportIndex === false, mild.support);
  ok('算出距 1.5 万亿的差额', Math.round(mild.gapToSupport) === 1900,
    Math.round(mild.gapToSupport) + ' 亿');

  const add = E.volumeRegime(1.7e12, 1.15);
  ok('1.7 万亿判为增量', add.levelKey === 'add', add.level);
  ok('增量支撑指数', add.canSupportIndex === true, add.support);
  ok('放量增量转机构票打法', /机构/.test(add.play), add.play);

  const strong = E.volumeRegime(2.6e12, 1.3);
  ok('2.6 万亿判为强势增量', strong.levelKey === 'strong', strong.level);
  ok('1.5 万亿是支撑分水岭',
    E.volumeRegime(1.49e12, 1).canSupportIndex === false &&
    E.volumeRegime(1.51e12, 1).canSupportIndex === true);
  ok('换手率按流通市值折算', Math.abs(mild.turnoverRate - 1.49) < 0.05,
    mild.turnoverRate.toFixed(2) + '%');

  // 2026-11-19 实盘：连续 2 天递减、距峰值 -19.9%，不能叫「温和」
  const rt = E.volumeRegime(1.31e12, {
    volRatio: 0.894, downDays: 2, peakDrawdown: -0.199, trend5: 0.956
  });
  ok('连续递减 + 距峰值 -20% 判为撤退', rt.trendKey === 'retreat', rt.trendKey);
  ok('缩量时主标签不用「温和」', rt.mainLabel === '短线缩量', rt.mainLabel);
  ok('撤退时不支撑指数', rt.canSupportIndex === false, rt.support);

  // 连续 3 天递减也应判撤退（即使回撤还没到 15%）
  const rt2 = E.volumeRegime(1.4e12, {
    volRatio: 0.97, downDays: 3, peakDrawdown: -0.05, trend5: 0.97
  });
  ok('连续 3 天递减即判撤退', rt2.trendKey === 'retreat', rt2.trendKey);

  // 量在撤时，即使绝对量超过 1.5 万亿也不能说支撑指数
  const rt3 = E.volumeRegime(1.6e12, {
    volRatio: 0.9, downDays: 3, peakDrawdown: -0.2, trend5: 0.9
  });
  ok('量在撤时过 1.5 万亿也不算支撑', rt3.canSupportIndex === false, rt3.support);

  /* ---- 半年尺度：中枢 / 位置 / 量价性质 ---- */
  // 复刻 2026-11 实盘：中枢持续下移 + 缩量下跌
  const shrinkDown = E.volumeRegime(1.07e12, {
    volRatio: 1.10, downDays: 1, peakDrawdown: -0.05, trend5: 1.02,
    ma: { d5: 9.74e11, d20: 1.038e12, d60: 1.049e12, d120: 1.189e12 },
    pct: { p20: 0.70, p60: 0.65, p120: 0.33 },
    centerSlope: -0.049,
    priceChg20: -4.25, priceChg60: -8.6
  });
  ok('中枢下移被识别', shrinkDown.center.key === 'down', shrinkDown.center.label);
  ok('中枢下移时主标签用中枢而非短线', shrinkDown.mainLabel === '中枢下移', shrinkDown.mainLabel);
  ok('120 日分位 33% 判为偏低', shrinkDown.position.label === '偏低',
    shrinkDown.position.label + ' p120=' + shrinkDown.position.p120);
  ok('量价性质判为缩量下跌', shrinkDown.nature.key === 'shrinkDown', shrinkDown.nature.label);
  ok('缩量下跌时指数不支撑', shrinkDown.canSupportIndex === false, shrinkDown.support);
  ok('结论串包含中枢与分位两个维度',
    /中枢|台阶/.test(shrinkDown.summary) && /分位/.test(shrinkDown.summary),
    shrinkDown.summary.slice(0, 60));
  ok('缩量下跌提示核心也受风控约束', /风险/.test(shrinkDown.play), shrinkDown.play);

  // 中枢上移 + 量价齐升
  const expandUp = E.volumeRegime(1.8e12, {
    volRatio: 1.2, downDays: 0, peakDrawdown: 0, trend5: 1.1,
    ma: { d5: 1.8e12, d20: 1.75e12, d60: 1.6e12, d120: 1.5e12 },
    pct: { p20: 0.9, p60: 0.92, p120: 0.88 },
    centerSlope: 0.09, priceChg20: 4.2
  });
  ok('中枢上移被识别', expandUp.center.key === 'up', expandUp.center.label);
  ok('中枢上移 + 量价齐升 → 支撑指数', expandUp.canSupportIndex === true, expandUp.support);
  ok('放量上涨给出做机构票的打法', /机构/.test(expandUp.play), expandUp.play);

  // 缩量上涨（无量反弹）
  const shrinkUp = E.volumeRegime(1.2e12, {
    volRatio: 0.85, ma: { d20: 1.0e12, d60: 1.1e12 },
    pct: { p120: 0.3 }, centerSlope: -0.02, priceChg20: 3.5
  });
  ok('缩量上涨被识别为无量反弹', shrinkUp.nature.key === 'shrinkUp', shrinkUp.nature.label);
  ok('无量反弹时不给支撑结论', shrinkUp.canSupportIndex === false, shrinkUp.support);

  // 放量上行
  const ex = E.volumeRegime(1.6e12, {
    volRatio: 1.18, downDays: 0, peakDrawdown: 0, trend5: 1.12
  });
  ok('放量判为扩张', ex.trendKey === 'expand', ex.trendKey);
  ok('放量且水位够 → 支撑指数', ex.canSupportIndex === true, ex.support);
}

/* =========================================================
 * 2. 涨停池评分
 * =======================================================*/
group('2. 短线涨停池评分');
{
  const pool = [
    { code: '600001', name: '板块A龙一', price: 20, pct: 10, amount: 8e8, floatCap: 120e8, turnover: 8, boards: 4, firstSeal: 93000, sealAmount: 3e8, breakTimes: 0, industry: '算力' },
    { code: '600002', name: '板块A跟风', price: 10, pct: 10, amount: 2e8, floatCap: 60e8, turnover: 12, boards: 2, firstSeal: 110000, sealAmount: 3e7, breakTimes: 1, industry: '算力' },
    { code: '600003', name: '孤零零首板', price: 8, pct: 10, amount: 1e8, floatCap: 30e8, turnover: 5, boards: 1, firstSeal: 145000, sealAmount: 5e6, breakTimes: 2, industry: '纺织' },
    { code: '600004', name: 'ST垃圾', price: 3, pct: 5, amount: 5e7, floatCap: 15e8, turnover: 4, boards: 1, firstSeal: 100000, sealAmount: 1e6, breakTimes: 0, industry: '其他' }
  ];
  const { list, sectors } = E.shortPool(pool);
  const byCode = {};
  list.forEach((x) => { byCode[x.code] = x; });

  ok('龙一评分 > 跟风', byCode['600001'].score > byCode['600002'].score,
    byCode['600001'].score + ' vs ' + byCode['600002'].score);
  /* 2026-11-28:600001 是本池兜底总龙 → 身份唯一性规则下挂「总龙」而非「龙一」
     (全局身份与板块位次不同挂;龙一保留在非总龙的板块第一名上) */
  ok('兜底总龙挂「总龙」而非「龙一」',
    byCode['600001'].tags.indexOf('总龙') >= 0 && byCode['600001'].tags.indexOf('龙一') < 0,
    byCode['600001'].tags);
  ok('跟风打上「跟风」标签', byCode['600002'].tags.indexOf('跟风') >= 0, byCode['600002'].tags);
  ok('ST 被否决', byCode['600004'].veto === true, byCode['600004'].flags);
  ok('否决项评分被封顶 35', byCode['600004'].score <= 35, byCode['600004'].score);
  ok('排序：合规标的排在否决标的前面', list[0].veto === false, list.map((x) => x.code + ':' + x.veto));
  ok('首板非爆发日被标黑名单④', byCode['600003'].flags.some((f) => /首板/.test(f)), byCode['600003'].flags);
  ok('板块榜识别出算力', sectors[0].name === '算力' && sectors[0].count === 2, sectors[0]);
}

/* ---- 高度压制下的接力性价比与龙头识别 ---- */
group('2b. 龙头聚焦（高度天花板）');
{
  const hPool = [
    // 3 板，封单强、成交额最大 → 应是绝对龙头
    { code: '600010', name: '三板强龙', price: 12, pct: 10, amount: 1.2e9, floatCap: 150e8,
      turnover: 12, boards: 3, firstSeal: 93000, sealAmount: 4e8, breakTimes: 0, industry: '算力' },
    // 3 板，封单弱、封板晚
    { code: '600011', name: '三板跟风', price: 9, pct: 10, amount: 2e8, floatCap: 60e8,
      turnover: 8, boards: 3, firstSeal: 140000, sealAmount: 3e7, breakTimes: 1, industry: '算力' },
    // 4 板，超过 3 板天花板
    { code: '600012', name: '四板高位', price: 20, pct: 10, amount: 5e8, floatCap: 80e8,
      turnover: 18, boards: 4, firstSeal: 93500, sealAmount: 1e8, breakTimes: 0, industry: '算力' },
    // 1 板，人气不错
    { code: '600013', name: '一板人气', price: 30, pct: 10, amount: 8e8, floatCap: 200e8,
      turnover: 15, boards: 1, firstSeal: 100000, sealAmount: 1.5e8, breakTimes: 0, industry: '小家电' }
  ];

  const r = E.shortPool(hPool, { heightCap: 3 });
  const by = {};
  r.list.forEach((x) => { by[x.code] = x; });

  ok('天花板=3 时 4 板被判无性价比并否决', by['600012'].veto === true && by['600012'].relay === 'none',
    { veto: by['600012'].veto, relay: by['600012'].relay });
  ok('3 板处于天花板位置', by['600010'].relay === 'ceiling', by['600010'].relay);
  ok('1 板仍有空间', by['600013'].relay === 'ok', by['600013'].relay);
  ok('龙头是龙头度最高的合规标的', r.leader && r.leader.code === '600010',
    r.leader && (r.leader.name + ' ' + r.leader.leaderScore));
  ok('龙头被标记且在列表首位', r.list[0].isLeader === true, r.list[0].name);
  ok('高度压制时非龙头降级为只观察',
    by['600011'].focusOnly === true && by['600013'].focusOnly === true && !by['600010'].focusOnly,
    { a: by['600011'].focusOnly, b: by['600013'].focusOnly });

  // 天花板打开时不应有「只观察」压制
  const r2 = E.shortPool(hPool, { heightCap: 8 });
  ok('天花板打开时不做聚焦限制', r2.focusOnly === false, r2.focusOnly);
  ok('天花板打开时 4 板不再因高度被否决',
    (function () { const x = r2.list.filter((y) => y.code === '600012')[0]; return x.relay !== 'none'; })(),
    r2.list.filter((y) => y.code === '600012')[0].relay);
}

group('2b2. 黑名单判定（身份分流 / 周期证据 / 龙头豁免）');
{
  // 板块内无更高板：600010 是 3 板龙一。旧逻辑会把晋级票一律标黑名单⑤
  const h2 = E.shortPool([
    { code: '600010', name: '三板强龙', price: 12, pct: 10, amount: 1.2e9, floatCap: 150e8,
      turnover: 12, boards: 3, firstSeal: 93000, sealAmount: 4e8, breakTimes: 0, industry: '算力' },
    { code: '600011', name: '二板跟风', price: 9, pct: 10, amount: 2e8, floatCap: 60e8,
      turnover: 8, boards: 2, firstSeal: 140000, sealAmount: 3e7, breakTimes: 1, industry: '算力' }
  ], { heightCap: 8 });
  const h2by = {};
  h2.list.forEach((x) => { h2by[x.code] = x; });
  ok('龙一晋级 3 板不再标黑名单（⑤按身份分流）',
    h2by['600010'].tags.indexOf('黑名单') < 0 &&
    h2by['600010'].flags.some((f) => /二进三/.test(f) && /回封确认/.test(f)),
    h2by['600010'].flags);
  ok('跟风晋级 2 板仍标黑名单③⑤',
    h2by['600011'].tags.indexOf('黑名单') >= 0 &&
    h2by['600011'].flags.some((f) => /③⑤/.test(f)),
    h2by['600011'].flags);

  // 绝对龙头按人气识别，身位可能低于板块高标（九阳式龙头）：
  // ③⑤按身位判了跟风，但龙头豁免摘牌，保留可跟踪状态
  const hl = E.shortPool([
    { code: '600010', name: '三板人气龙', price: 12, pct: 10, amount: 1.2e9, floatCap: 150e8,
      turnover: 12, boards: 3, firstSeal: 93000, sealAmount: 4e8, breakTimes: 0, industry: '算力' },
    { code: '600012', name: '四板高标', price: 20, pct: 10, amount: 5e8, floatCap: 80e8,
      turnover: 18, boards: 4, firstSeal: 93500, sealAmount: 1e8, breakTimes: 0, industry: '算力' }
  ], { heightCap: 8 });
  const hlL = hl.list.filter((x) => x.isLeader)[0];
  ok('人气龙身位低于板块高标仍被识别为龙头',
    !!hlL && hlL.code === '600010', hlL && hlL.name);
  ok('龙头豁免摘除身位黑名单并留说明',
    !!hlL && hlL.tags.indexOf('黑名单') < 0 &&
    hlL.flags.some((f) => /豁免/.test(f)),
    hlL && hlL.flags);

  // 板块高位后的身份分流：5 板龙一 + 260 亿中军首板 + 2 板跟风
  const bPool = [
    { code: '600021', name: '五板龙', price: 30, pct: 10, amount: 9e8, floatCap: 100e8,
      turnover: 10, boards: 5, firstSeal: 93000, sealAmount: 3e8, breakTimes: 0, industry: '机器人' },
    { code: '600022', name: '中军首板', price: 15, pct: 10, amount: 6e8, floatCap: 260e8,
      turnover: 6, boards: 1, firstSeal: 100000, sealAmount: 2e8, breakTimes: 0, industry: '机器人' },
    { code: '600023', name: '二板跟风', price: 8, pct: 10, amount: 1.5e8, floatCap: 40e8,
      turnover: 15, boards: 2, firstSeal: 130000, sealAmount: 2e7, breakTimes: 1, industry: '机器人' }
  ];
  const rb = E.shortPool(bPool);
  const bb = {};
  rb.list.forEach((x) => { bb[x.code] = x; });
  ok('板块高位后的低位跟风票判补涨（①②）',
    bb['600023'].flags.some((f) => /补涨/.test(f)) && bb['600023'].tags.indexOf('黑名单') >= 0,
    bb['600023'].flags);
  ok('中军低位不判补涨，只提示控制仓位',
    !bb['600022'].flags.some((f) => /补涨/.test(f)) &&
    bb['600022'].flags.some((f) => /中军启动/.test(f)) &&
    bb['600022'].tags.indexOf('黑名单') < 0,
    bb['600022'].flags);
  ok('板块涨停总数达 3 只即算爆发日（不再只数首板）',
    bb['600022'].tags.some((t) => /首板潮/.test(t)) &&
    bb['600022'].flags.every((f) => !/跟风首板/.test(f)),
    bb['600022'].flags);

  // 穿越龙需要周期证据：独苗 3 板但无退潮信号 → 不判；给足证据 → 判。
  // 池里放一只人气更强的票当龙头，避免独苗自己成为龙头触发豁免
  const cPool = [
    { code: '600031', name: '独苗三板', price: 20, pct: 10, amount: 3e8, floatCap: 80e8,
      turnover: 12, boards: 3, firstSeal: 93500, sealAmount: 8e7, breakTimes: 0, industry: '氢能源' },
    { code: '600032', name: '人气强股', price: 40, pct: 10, amount: 30e8, floatCap: 300e8,
      turnover: 18, boards: 1, firstSeal: 100000, sealAmount: 4e8, breakTimes: 0, industry: '消费电子' }
  ];
  const rc = E.shortPool(cPool);
  ok('独苗高标无周期证据不判穿越龙',
    rc.list.filter((x) => x.code === '600031')[0].tags.indexOf('黑名单') < 0,
    rc.list.filter((x) => x.code === '600031')[0].flags);
  const rc2 = E.shortPool(cPool, {
    emotion: { retreatRisk: 2, heightSuppressed: false, phaseKey: 'trial' }
  });
  ok('人气强股压过独苗高标成为绝对龙头',
    rc2.leader && rc2.leader.code === '600032', rc2.leader && rc2.leader.name);
  ok('独苗高标 + 退潮证据 → 判穿越龙（⑥）',
    rc2.list.filter((x) => x.code === '600031')[0].tags.indexOf('黑名单') >= 0,
    rc2.list.filter((x) => x.code === '600031')[0].flags);

  /* 2026-11-28 总龙身份唯一性(LOGIC.md R-L3A-13):全局总龙未入池时,
     池内不得另立总龙——旧兜底会给池内高分者盖 isLeader+「总龙」,
     与首页总龙打架(两只股票都带总龙描述) */
  const uniPool = [
    { code: '600041', name: '池内高分', price: 30, pct: 10, amount: 20e8, floatCap: 200e8,
      turnover: 15, boards: 3, firstSeal: 93000, sealAmount: 5e8, breakTimes: 0, industry: '机器人' },
    { code: '600042', name: '池内次高', price: 15, pct: 10, amount: 8e8, floatCap: 80e8,
      turnover: 12, boards: 2, firstSeal: 100000, sealAmount: 2e8, breakTimes: 0, industry: '机器人' }
  ];
  const offLeader = { code: '999999', name: '场外总龙', leaderScore: 80 };
  const uni1 = E.shortPool(uniPool, { leader: offLeader, heightCap: 6 });
  ok('全局总龙未入池 → 池内不另立总龙(无 isLeader、无总龙标签)',
    uni1.list.every((x) => !x.isLeader && x.tags.indexOf('总龙') < 0),
    uni1.list.map((x) => x.code + ':' + x.isLeader + ':' + x.tags.join('|')).join(' / '));
  const uni2 = E.shortPool(uniPool, { heightCap: 6 });
  const crowned = uni2.list.filter((x) => x.isLeader || x.tags.indexOf('总龙') >= 0);
  ok('无全局身份 → 池内兜底总龙恰好一只',
    crowned.length === 1 && !!uni2.leader && uni2.leader.code === crowned[0].code,
    crowned.map((x) => x.code).join(','));
  const uni3 = E.shortPool(uniPool, { leader: { code: '600042', name: '池内次高是全局总龙', leaderScore: 90 }, heightCap: 6 });
  ok('全局总龙入池 → 唯一 isLeader 落在它身上',
    uni3.list.filter((x) => x.isLeader).length === 1 &&
    uni3.list.filter((x) => x.code === '600042')[0].isLeader === true,
    uni3.list.map((x) => x.code + ':' + !!x.isLeader).join(' / '));

  /* 2026-11-28 标签卫生(R-L3A-21):伪板块/同挂/名实不符逐一修 */
  const om = E.rankMainlines([
    { code: '600050', industry: '其他', boards: 1, floatCap: 300e8, amount: 5e8 },
    { code: '600051', industry: '其他', boards: 1, floatCap: 300e8, amount: 5e8 },
    { code: '600052', industry: '其他', boards: 1, floatCap: 300e8, amount: 5e8 }
  ], {
    prevPool: [
      { code: '600050', industry: '其他' },
      { code: '600051', industry: '其他' },
      { code: '600052', industry: '其他' }
    ],
    prevQuotes: { '600050': { pct: 3 }, '600051': { pct: 4 }, '600052': { pct: 2 } }
  });
  ok('「其他」伪板块永不判主线(此前批量涨停+溢价即可判主线,垃圾股集体挂金标)',
    om.map['其他'] ? om.map['其他'].isMainline === false : true,
    om.map['其他'] && om.map['其他'].isMainline);
  const osp = E.shortPool([
    { code: '600053', price: 10, pct: 10, amount: 3e8, floatCap: 100e8, turnover: 10,
      boards: 1, firstSeal: 93500, sealAmount: 3e8, breakTimes: 0, industry: '其他' }
  ], { mainline: { '其他': { isMainline: true, featureCount: 5 } }, heightCap: 6 });
  ok('「其他」行业不挂主线/支线标签',
    osp.list[0].tags.indexOf('主线') < 0 && osp.list[0].tags.indexOf('支线') < 0,
    osp.list[0].tags.join('|'));
  const lp = [
    { code: '600060', name: '龙一兼总龙', price: 20, pct: 10, amount: 30e8, floatCap: 200e8,
      turnover: 12, boards: 3, firstSeal: 93000, sealAmount: 6e8, breakTimes: 0, industry: 'AI' },
    { code: '600061', name: '跟风', price: 10, pct: 10, amount: 2e8, floatCap: 50e8,
      turnover: 10, boards: 1, firstSeal: 103000, sealAmount: 1e8, breakTimes: 0, industry: 'AI' }
  ];
  const lsp = E.shortPool(lp, { leader: { code: '600060', leaderScore: 85 } });
  const lrow = lsp.list.filter((x) => x.code === '600060')[0];
  ok('总龙不与「龙一」标签同挂(全局身份唯一)',
    lrow.tags.indexOf('总龙') >= 0 && lrow.tags.indexOf('龙一') < 0,
    lrow.tags.join('|'));
  const fp = [
    { code: '600070', name: '爆发日龙一', price: 20, pct: 10, amount: 3e8, floatCap: 100e8,
      turnover: 10, boards: 1, firstSeal: 93000, sealAmount: 3e8, breakTimes: 0, industry: '固态电池' },
    { code: '600071', name: '爆发日跟风', price: 10, pct: 10, amount: 3e8, floatCap: 100e8,
      turnover: 10, boards: 1, firstSeal: 93500, sealAmount: 3e8, breakTimes: 0, industry: '固态电池' },
    { code: '600072', name: '爆发日第三', price: 10, pct: 10, amount: 3e8, floatCap: 100e8,
      turnover: 10, boards: 1, firstSeal: 94000, sealAmount: 3e8, breakTimes: 0, industry: '固态电池' }
  ];
  const fsp = E.shortPool(fp, { heightCap: 6 });
  const feng = fsp.list.filter((x) => x.code === '600071')[0];
  ok('爆发日跟风首板:④旗标不拉黑,文案不再冒充黑名单',
    feng.tags.indexOf('黑名单') < 0 && feng.flags.some((f) => /④旗标/.test(f)) &&
    feng.flags.every((f) => !/黑名单④/.test(f)),
    feng.flags.join('|'));

  /* 2026-11-28 一进二新鲜度(R-L3A-23):断板再板的节奏股(统计期板数>本段连板数)
     不按③⑤杂毛处理——此前 lbc 口径下 5天3板 节奏股长得和真·一进二一模一样。
     数据口径:stat={days,ct} 是「X天Y板」统计窗口,X含今日;
     非连续晋级 = ct > b(本段连板之外还有板) */
  {
    const rp = [
      /* 真·一进二龙一:3 天 3 板,本段即全部 → 龙一晋级 */
      { code: '600083', name: '新鲜龙一', price: 30, pct: 10, amount: 30e8, floatCap: 200e8,
        turnover: 15, boards: 3, firstSeal: 93000, sealAmount: 6e8, breakTimes: 0,
        industry: '机器人', stat: { days: 3, ct: 3 } },
      /* 非连续晋级跟风 A:本段 2 连板,8 天里共 4 板(此前还有 2 板)→ 不按③⑤拉黑 */
      { code: '600080', name: '节奏股A', price: 20, pct: 10, amount: 20e8, floatCap: 150e8,
        turnover: 12, boards: 2, firstSeal: 93500, sealAmount: 5e8, breakTimes: 0,
        industry: '机器人', stat: { days: 8, ct: 4 } },
      /* 非连续晋级跟风 B:本段 2 连板,6 天里共 3 板(此前 1 板)→ 同上 */
      { code: '600081', name: '节奏股B', price: 10, pct: 10, amount: 3e8, floatCap: 100e8,
        turnover: 10, boards: 2, firstSeal: 93500, sealAmount: 3e8, breakTimes: 0,
        industry: '机器人', stat: { days: 6, ct: 3 } },
      /* 真·一进二跟风:恰好 2 天 2 板 → 维持③⑤拉黑 */
      { code: '600082', name: '新鲜一进二', price: 10, pct: 10, amount: 2e8, floatCap: 60e8,
        turnover: 10, boards: 2, firstSeal: 94000, sealAmount: 2e8, breakTimes: 0,
        industry: '机器人', stat: { days: 2, ct: 2 } }
    ];
    const rsp = E.shortPool(rp, { heightCap: 6 });
    const byC = {};
    rsp.list.forEach((x) => { byC[x.code] = x; });
    ok('非连续晋级跟风 A(8天4板):不拉黑③⑤,按节奏跟踪',
      byC['600080'].tags.some((t) => /8天4板/.test(t)) &&
      byC['600080'].tags.indexOf('黑名单') < 0 &&
      byC['600080'].flags.some((f) => /非连续晋级/.test(f)) &&
      byC['600080'].flags.some((f) => /节奏跟踪/.test(f)) &&
      byC['600080'].flags.every((f) => !/黑名单③⑤/.test(f)),
      byC['600080'].flags.join('|'));
    ok('非连续晋级跟风 B(6天3板):同上',
      byC['600081'].tags.indexOf('黑名单') < 0 &&
      byC['600081'].flags.some((f) => /非连续晋级/.test(f)),
      byC['600081'].flags.join('|'));
    ok('真·一进二跟风(恰好 2天2板)维持③⑤拉黑',
      byC['600082'].tags.indexOf('黑名单') >= 0 &&
      byC['600082'].flags.some((f) => /一进二跟风/.test(f)),
      byC['600082'].flags.join('|') + ' / ' + byC['600082'].tags.join('|'));
    ok('新鲜龙一(3天3板):无非连续字样,按龙一晋级提示',
      byC['600083'].flags.some((f) => /二进三（龙一晋级/.test(f)) &&
      byC['600083'].flags.every((f) => !/非连续晋级/.test(f)),
      byC['600083'].flags.join('|'));
  }

  /* 2026-11-28 指数适配:涨停触发类信号对指数跳过(低位放量涨停需要「低位」,
     构造:先跌 30% 再横盘,末日放量长阳——指数版 +6%,个股版 +9.9%) */
  {
    const mkLow = function (lastPct) {
      const bars = [];
      let p = 100;
      for (let i = 0; i < 160; i++) {
        const o = p;
        const pct = i < 112 ? -0.25 : (i === 159 ? lastPct : 0.05);
        const c = +(p * (1 + pct / 100)).toFixed(2);
        bars.push({ date: 'd' + i, open: o, close: c,
          high: +(Math.max(o, c) * 1.005).toFixed(3),
          low: +(Math.min(o, c) * 0.995).toFixed(3),
          vol: Math.round(1e6 * (i === 159 ? 3 : 1)) });
        p = c;
      }
      return bars;
    };
    const idxSig = E.detectSignals(mkLow(6.0), { code: 'sh000001', isIndex: true });
    ok('指数放量长阳不触发「低位放量涨停」(指数适配)',
      !idxSig.some((s2) => /低位放量涨停/.test(s2.type)), idxSig.map((s2) => s2.type).join(','));
    const stkSig = E.detectSignals(mkLow(9.9), { code: '600001' });
    ok('同形态个股仍触发「低位放量涨停」(口径分叉生效)',
      stkSig.some((s2) => /低位放量涨停/.test(s2.type)), stkSig.map((s2) => s2.type).join(','));
  }

  // 龙头豁免：人气孤首板既是黑名单④又是绝对龙头 → 摘牌留豁免说明
  const rd = E.shortPool([
    { code: '600041', name: '人气孤首板', price: 25, pct: 10, amount: 2.5e9, floatCap: 300e8,
      turnover: 18, boards: 1, firstSeal: 93500, sealAmount: 5e8, breakTimes: 0, industry: '消费电子' }
  ]);
  ok('人气孤首板被识别为绝对龙头',
    rd.leader && rd.leader.code === '600041', rd.leader && rd.leader.name);
  ok('龙头豁免：黑名单④标签被摘除并留说明',
    rd.leader.tags.indexOf('黑名单') < 0 &&
    rd.leader.flags.some((f) => /豁免/.test(f)),
    rd.leader.flags);

  // 个股页联动：非龙头黑名单票不给「可参与」
  const bl = E.analyzeStock(
    (function () {
      const arr = [];
      let p = 10;
      for (let i = 0; i < 40; i++) {
        arr.push({ date: '2026-0' + (i % 9 + 1) + '-15', open: p, close: p, high: p * 1.01, low: p * 0.99, vol: 1e6 });
      }
      return arr;
    })(),
    { price: 10, pct: 0.1, code: '600050' },
    { code: '600050',
      poolItem: { veto: false, relay: 'ok', score: 70, flags: ['一进二跟风（黑名单③⑤）'], tags: ['跟风', '黑名单'] } }
  );
  ok('非龙头黑名单票判定降为只观察',
    bl.verdict === 'watch' && /黑名单/.test(bl.reasons.join('|')),
    bl.verdictText + ' | ' + bl.reasons.join(' ; '));
}

group('2c. 龙头识别（热度综合，不只看涨停）');
{
  // 真实数据（2026-11-19）：九阳股份 1 板但成交额 51 亿，真视通 3 板成交额仅 0.6 亿
  const cands = [
    { code: '002242', name: '九阳股份', price: 31.21, pct: 10.01, amount: 51.29e8,
      floatCap: 237.8e8, turnover: 23.74, boards: 1, industry: '小家电', inPool: true },
    { code: '002771', name: '真视通', price: 14.38, pct: 10.02, amount: 0.61e8,
      floatCap: 26e8, turnover: 2.36, boards: 3, industry: 'IT服务', inPool: true },
    { code: '600000', name: '未涨停强势股', price: 10, pct: 6.5, amount: 20e8,
      floatCap: 300e8, turnover: 8, boards: 0, industry: '银行', inPool: false }
  ];
  const L = E.pickLeader(cands, { heightCap: 3 });
  ok('龙头取人气最高的那只，不是连板最高的', L.code === '002242',
    L.name + ' 龙头度=' + L.leaderScore);
  ok('3 板但无人气的真视通不是龙头', L.code !== '002771',
    cands.filter(c => c.code === '002771')[0].leaderScore);
  ok('未涨停的强势股也参与比较', cands[2].leaderScore > 0, cands[2].leaderScore);
  ok('人气项在总龙度里占主导', L.leaderParts.pop > 18, L.leaderParts.pop.toFixed(1));

  // 未涨停的强势股可以压过小盘连板股
  const L2 = E.pickLeader([
    { code: 'A', name: '小盘连板', price: 10, pct: 10, amount: 0.5e8,
      floatCap: 25e8, turnover: 3, boards: 3, industry: 'A' },
    { code: 'B', name: '人气未涨停', price: 20, pct: 7, amount: 40e8,
      floatCap: 200e8, turnover: 15, boards: 0, industry: 'B', inPool: false }
  ], { heightCap: 3 });
  ok('未涨停的高人气股能成为龙头', L2.code === 'B', L2.name + ' ' + L2.leaderScore);
}

group('2c-2. 总龙识别（趋势权重）');
{
  /* 2026-11-23 真实盘面：瑞芯微 29 亿、中京电子 25 亿（换手 30%）
     都比九阳的 24 亿更热闹，但九阳自 6/30 低点起连涨 98 日、+305%。
     纯人气口径会选错，趋势参与后才选中真正的总龙。 */
  const cands = [
    { code: '002242', name: '九阳股份', price: 31.86, pct: 10.01, amount: 24.15e8,
      floatCap: 242.7e8, turnover: 10.2, boards: 1, industry: '小家电',
      trend: { days: 98, gain: 3.053, aboveMa20: true, newHigh: true, upRatio20: 0.79 } },
    { code: '002579', name: '中京电子', price: 25.51, pct: 10.01, amount: 25.51e8,
      floatCap: 120e8, turnover: 29.92, boards: 1, industry: 'PCB',
      trend: { days: 76, gain: 0.395, aboveMa20: true, newHigh: false, upRatio20: 0.58 } },
    { code: '603893', name: '瑞芯微', price: 180, pct: 10, amount: 29.28e8,
      floatCap: 400e8, turnover: 3.57, boards: 1, industry: '芯片',
      trend: { days: 110, gain: 0.277, aboveMa20: false, newHigh: false, upRatio20: 0.37 } }
  ];
  const L = E.pickLeader(cands, { heightCap: 6 });
  ok('总龙取趋势最长的九阳，不是成交额最大或换手最高的',
    L.code === '002242', L.name + ' 总龙度=' + L.leaderScore);
  ok('趋势项在总龙度里压过人气项',
    L.leaderParts.tr > L.leaderParts.pop,
    'tr=' + L.leaderParts.tr.toFixed(1) + ' pop=' + L.leaderParts.pop.toFixed(1));
  ok('无趋势数据时不参与总龙（趋势项记 0）',
    cands.filter((c) => c.code === '002579')[0].leaderParts.tr > 0 &&
    E.pickLeader([{ code: 'X', name: '无趋势人气股', pct: 10, amount: 30e8,
      floatCap: 200e8, turnover: 15, boards: 1, industry: 'A' }], { heightCap: 6 })
      .leaderParts.tr === 0);

  // 趋势事实：单调上涨 100 根 → 天数、涨幅、均线、新高都要对得上
  const bars = [];
  for (let i = 0; i < 120; i++) {
    bars.push({ date: 'D' + i, close: 10 * Math.pow(1.02, i), high: 0, low: 0, open: 0, vol: 1 });
  }
  const t = E.trendOfBars(bars);
  ok('趋势起点取窗口内最低收盘', Math.abs(t.startClose - bars[0].close) < 1e-6, t.startClose);
  ok('上涨天数按交易日计', t.days === bars.length - 1, t.days);
  ok('累计涨幅正确', Math.abs(t.gain - (bars[119].close / bars[0].close - 1)) < 1e-6, t.gain);
  ok('站上 20 日线且创新高', t.aboveMa20 === true && t.newHigh === true, t);
  const tp = E.trendParts(t, 10);
  ok('长趋势接近满分（时长项按 120 日折算）', tp.total > 41, tp.total.toFixed(2));
  const dn = E.trendOfBars(bars.slice().reverse());
  ok('下跌趋势不给趋势分', E.trendParts(dn, -1).total === 0, E.trendParts(dn, -1).total);
}

group('2c-3. 主动性 / 首板口径（2026-11-23 收盘实例）');
{
  /* 九阳 09:44 封死、0 炸板、封单 0.99% 流通，换手只有 10.6%；
     冰山 13:59 才封、炸 4 次、换手 37.3%。复盘：前者总龙，后者伴生龙。 */
  const cands = [
    { code: '002242', name: '九阳股份', pct: 10.01, amount: 25.19e8, floatCap: 242.7e8,
      turnover: 10.6, boards: 1, firstSeal: 94439, sealAmount: 2.4e8, breakTimes: 0,
      industry: '小家电',
      trend: { days: 98, gain: 3.05, aboveMa20: true, newHigh: true, upRatio20: 0.79 } },
    { code: '000530', name: '冰山冷热', pct: 9.99, amount: 28.89e8, floatCap: 81.1e8,
      turnover: 37.3, boards: 2, firstSeal: 135918, sealAmount: 0.56e8, breakTimes: 4,
      industry: '通用设备',
      trend: { days: 82, gain: 2.0, aboveMa20: true, newHigh: true, upRatio20: 0.6 } }
  ];
  const L = E.pickLeader(cands, { heightCap: 5 });
  ok('早盘封死的大票压过尾盘回封的伴生票（主动性压过换手）',
    L.code === '002242', L.name + ' ' + L.leaderScore);
  ok('尾盘回封 + 4 次炸板，主动性扣到 0',
    cands[1].leaderParts.init === 0, cands[1].leaderParts.init);
  ok('换手不再进总龙度（大票总龙天然低换手）',
    L.leaderParts.init > cands[1].leaderParts.init,
    L.leaderParts.init + ' vs ' + cands[1].leaderParts.init);

  /* 人气 = 成交额 + 封单：封死的票买不到，成交额被涨停板截断 */
  const sealed = [
    { code: 'A', name: '封死票', pct: 10, amount: 10e8, floatCap: 100e8, turnover: 5,
      boards: 1, firstSeal: 94000, sealAmount: 6e8, breakTimes: 0, industry: 'A' },
    { code: 'B', name: '放量票', pct: 10, amount: 13e8, floatCap: 100e8, turnover: 20,
      boards: 1, firstSeal: 133000, sealAmount: 0.2e8, breakTimes: 2, industry: 'B' }
  ];
  E.pickLeader(sealed, { heightCap: 5 });
  ok('人气按成交额+封单计：封死票的未成交需求被算进去',
    sealed[0].leaderParts.pop > sealed[1].leaderParts.pop,
    sealed[0].leaderParts.pop.toFixed(1) + ' vs ' + sealed[1].leaderParts.pop.toFixed(1));
  ok('封死锁筹判定：早封 + 0 炸板 + 厚封单',
    E.sealedLocked(sealed[0]) === true && E.sealedLocked(sealed[1]) === false,
    E.sealedLocked(sealed[0]) + '/' + E.sealedLocked(sealed[1]));
  const locked = E.shortPool([Object.assign({}, sealed[0], { stat: { days: 5, ct: 3 } })], { heightCap: 5 });
  ok('选股页标注封死锁筹（说明成交额为何偏低）',
    locked.list[0].flags.some((f) => /封死锁筹/.test(f)), locked.list[0].flags);

  /* 首板必须按统计周期（zttj）判：lbc=1 不等于没板过 */
  const pool = [
    { code: '000678', name: '襄阳轴承', pct: 10, amount: 24.5e8, floatCap: 85.9e8,
      turnover: 29.9, boards: 1, firstSeal: 143045, sealAmount: 0.57e8, breakTimes: 0,
      industry: '汽车零部件', stat: { days: 3, ct: 2 } },
    { code: '301052', name: '果麦文化', pct: 10, amount: 14.7e8, floatCap: 35.4e8,
      turnover: 46, boards: 1, firstSeal: 134512, sealAmount: 0.07e8, breakTimes: 12,
      industry: '出版传媒', stat: { days: 1, ct: 1 } }
  ];
  const r = E.shortPool(pool, { heightCap: 5 });
  const xiang = r.list.filter((x) => x.code === '000678')[0];
  const guo = r.list.filter((x) => x.code === '301052')[0];
  ok('3天2板不再是「首板非爆发日」',
    xiang.tags.some((t) => /3天2板/.test(t)) && xiang.tags.indexOf('黑名单') < 0,
    xiang.tags);
  ok('真首板（统计周期内只有这一板）仍按④拉黑',
    guo.tags.indexOf('黑名单') >= 0 && guo.flags.some((f) => /黑名单④/.test(f)),
    guo.flags);
}

group('2c-4. 题材主线（持续性）');
{
  const pool = [];
  for (let i = 0; i < 8; i++) {
    pool.push({ code: 'R' + i, name: '机器' + i, pct: 10,
      amount: i === 0 ? 46e8 : 5e8, floatCap: i === 0 ? 213e8 : 50e8,
      turnover: 10, boards: 1, industry: '机器人概念', conceptDays: 3 });
  }
  for (let i = 0; i < 8; i++) {
    pool.push({ code: 'N' + i, name: '无持续' + i, pct: 10, amount: 5e8, floatCap: 50e8,
      turnover: 10, boards: 1, industry: '无持续概念' });
  }
  const ml = E.rankMainlines(pool, {});
  ok('连续上榜 ≥2 天的题材判为主线（批量+中军+持续）',
    ml.map['机器人概念'].isMainline === true,
    ml.map['机器人概念'].featureCount + '/' + JSON.stringify(ml.map['机器人概念'].features));
  ok('没有持续性的题材只有批量一项，不算主线',
    ml.map['无持续概念'].isMainline === false,
    ml.map['无持续概念'].featureCount);
  ok('persist 来自题材连续天数',
    ml.map['机器人概念'].features.persist === true && ml.map['机器人概念'].days === 3,
    ml.map['机器人概念'].days);
}

group('2c-4b. 母题让位（嵌套概念不再双主线）');
{
  /* 机器人概念 ⊇ 人形机器人：两层标签各自满足「批量+中军+持续」时，
     旧逻辑判成两条主线 → 板块榜双金标。重叠判定在 app 层用 block_top
     成分算（nestedFromBlocks，池内归属一对一比不出重叠），引擎只应用
     ctx.nested = {子概念: 母题}。 */
  const mk = (code, ind) => ({ code, name: '票' + code, pct: 10,
    amount: 20e8, floatCap: 200e8, turnover: 10, boards: 1,
    industry: ind, conceptDays: 3 });
  const pool = [];
  ['1', '2', '3', '4'].forEach((c) => pool.push(mk(c, '机器人概念')));
  ['1', '2', '3'].forEach((c) => pool.push(mk(c, '人形机器人')));
  ['A', 'B', 'C'].forEach((c) => pool.push(mk(c, '新能源车概念')));
  const ml = E.rankMainlines(pool, { nested: { '人形机器人': '机器人概念' } });
  ok('母题照常判主线',
    ml.map['机器人概念'].isMainline === true,
    ml.map['机器人概念'] && ml.map['机器人概念'].featureCount);
  ok('独立概念（未在 nested 表里）不受影响',
    ml.map['新能源车概念'].isMainline === true,
    ml.map['新能源车概念'] && ml.map['新能源车概念'].isMainline);
  ok('推断嵌套不得压低另一板块的独立统计',
    ml.map['人形机器人'].isMainline === true &&
    !ml.map['人形机器人'].nestedIn,
    ml.map['人形机器人']);
  ok('取消无证据的母题让位后按事实排序',
    ml.list[0].name === '机器人概念' && ml.list.every(x=>!x.nestedIn),
    ml.list.map((x) => x.name).join(','));
  /* 不传 nested 时行为与旧版完全一致（向后兼容） */
  const ml0 = E.rankMainlines(pool, {});
  ok('不传 nested：三概念按各自特征独立判定（旧行为不变）',
    ml0.map['人形机器人'].isMainline === true && !ml0.map['人形机器人'].nestedIn,
    ml0.map['人形机器人'] && ml0.map['人形机器人'].isMainline);
}

group('2c-5. 总龙不挂矛盾标签');
{
  /* 11-24 的实例：九阳是市场总龙，但在机器人概念 30 只里排 #7，
     标签行同时出现「总龙」和「跟风」，读起来自相矛盾。 */
  const pool = [
    { code: 'A', name: '板块龙头', pct: 10, amount: 30e8, floatCap: 80e8, turnover: 12,
      boards: 3, firstSeal: 93000, sealAmount: 2e8, breakTimes: 0, industry: '机器人概念' },
    { code: 'B', name: '二排', pct: 10, amount: 20e8, floatCap: 70e8, turnover: 15,
      boards: 2, firstSeal: 100000, sealAmount: 1e8, breakTimes: 0, industry: '机器人概念' },
    { code: 'C', name: '总龙票', pct: 10, amount: 25e8, floatCap: 240e8, turnover: 10,
      boards: 1, firstSeal: 94000, sealAmount: 2.4e8, breakTimes: 0, industry: '机器人概念' }
  ];
  const leader = { code: 'C', name: '总龙票', leaderScore: 82 };
  const r = E.shortPool(pool, { heightCap: 5, leader: leader, mainline: null });
  const c = r.list.filter((x) => x.code === 'C')[0];
  const b = r.list.filter((x) => x.code === 'B')[0];
  ok('总龙不再挂「跟风」（位次信息在个股详情里）',
    c.tags.indexOf('总龙') >= 0 && c.tags.indexOf('跟风') < 0 && c.tags.indexOf('孤军') < 0,
    c.tags);
  ok('非总龙照旧按板块位次标跟风', b.tags.indexOf('跟风') >= 0, b.tags);
}

group('2c-6. 近似平手时按趋势决胜');
{
  /* 11-24 收盘：九阳 79（趋势 39.6）vs 东方海洋 76（趋势 31.1）。
     分差 3，来自当日成交额（缩量 11 亿 vs 放量 25 亿）——
     这种差距不该让总龙换人。 */
  const mk = (code, name, tr, boards) => ({
    code, name, pct: 10, amount: 20e8, floatCap: 80e8, turnover: 10, boards,
    firstSeal: 93000, sealAmount: 1e8, breakTimes: 0, industry: '机器人概念',
    trend: { days: tr > 30 ? 100 : 30, gain: tr > 30 ? 3.0 : 0.8, aboveMa20: true,
      newHigh: true, upRatio20: 0.7 }
  });
  const a = mk('A', '高人气票', 20, 3);
  const b = mk('B', '长趋势票', 35, 2);
  const L = E.pickLeader([a, b], { heightCap: 4 });
  ok('分差在 4 分内时，趋势更长的夺回总龙', L.code === 'B', L.name + ' ' + L.leaderScore);

  const c = mk('C', '碾压票', 20, 4);
  c.amount = 120e8;                       // 人气拉满，分数明显领先
  /* 用 tieMargin=0 把「平手决胜」关掉，验证纯按总分选的是 C */
  const L2 = E.pickLeader([c, b], { heightCap: 4, tieMargin: 0 });
  ok('关掉平手决胜后按总分选', L2.code === 'C', L2.name + ' ' + L2.leaderScore);
}

group('2c-7. 尾盘强度与卡异动');
{
  /* 造分时：09:30 开盘 10.00，13:00 冲到 11.00，14:30 回到 10.60，收盘 10.40 */
  const mkMin = (tailPrice, closePrice, vwap) => {
    const arr = [];
    for (let t = 570; t <= 690; t += 5) arr.push({ t, price: 10 + (t - 570) / 120, avg: 10 });
    arr.push({ t: 780, price: 11.0, avg: 10.4 });          // 13:00 高点
    arr.push({ t: 870, price: 10.6, avg: 10.5 });          // 14:30
    arr.push({ t: 895, price: tailPrice, avg: vwap });     // 收盘
    return arr;
  };

  const drop = E.tailStats(mkMin(10.4, 10.4, 10.45), null);
  ok('尾盘一路走弱判「投河」', drop.kind === '投河' && drop.tail < -1.5,
    drop.kind + ' ' + drop.tail.toFixed(2));
  ok('收在均价下方被记下来', drop.aboveVwap === false, drop.aboveVwap);

  const strong = E.tailStats(mkMin(10.8, 10.8, 10.6), null);
  ok('尾盘拉高且站上均价判「走强」', strong.kind === '走强', strong.kind);

  /* 贴异动线 + 尾盘回落 → 主动压盘，不能记成烂板 */
  const pressed = E.tailStats(mkMin(10.4, 10.4, 10.45), {state:'estimate', dev3: 0.192, line3: 0.20 });
  ok('近参考线回落仅描述现象，不解释为主动压盘', pressed.kind === '近线回落' && !/主动/.test(pressed.text), pressed.kind);

  /* 异动空间 */
  const bars = [];
  for (let i = 0; i < 40; i++) bars.push({ date:new Date(Date.UTC(2026,9,i+1)).toISOString().slice(0,10), close: 10 });
  bars[36].close = 9.5;
  bars[39].close = 11.3;        // 3 日 +18.9%
  const room = E.alertRoom(bars, '600000',{adjustment:'qfq',benchmarkCode:'sh000002',benchmarkBars:bars.map(b=>({date:b.date,close:100}))});
  ok('异动空间按 3 日累计算', Math.abs(room.dev3 - 0.189) < 0.001, room.dev3);
  ok('贴线时标记 near3', room.near3 === true && room.room3 > 0, room.room3);
  ok('创业板线是 30%', E.alertRoom(bars, '300001').line3 === 0.30);
}

group('2c-8. 家数对账');
{
  const same = E.reconcileCounts(55, 55);
  ok('两源一致时不报警', same.flag === false && same.diff === 0, same);

  const small = E.reconcileCounts(55, 58);
  ok('差 3 只在小样本日的容忍度内', small.flag === false && small.tol === 3,
    { diff: small.diff, tol: small.tol });

  const big = E.reconcileCounts(55, 90);
  ok('差 35 只判为覆盖范围不一致', big.flag === true, big);

  ok('小样本日至少容 2 只', E.reconcileCounts(20, 22).flag === false,
    E.reconcileCounts(20, 22));
  ok('缺一方数据时不瞎判', E.reconcileCounts(55, 0) === null && E.reconcileCounts(0, 55) === null);
}

group('2c-9. 降级源下的主动性上限');
{
  /* 备用源拿不到封单额：主动性最多 4 分（封板时间），不可能到 6。
     这条写死，避免有人日后把封单分无条件加上，让降级日和正常日的分数混为一谈。 */
  const noSeal = E.initiativeScore({ boards: 1, firstSeal: 93100, sealAmount: 0, breakTimes: 0 });
  ok('无封单数据时主动性封顶 4 分', noSeal === 4, noSeal);

  const withSeal = E.initiativeScore({ boards: 1, firstSeal: 93100, sealAmount: 2.4e8, floatCap: 242e8, breakTimes: 0 });
  ok('有封单时才可能到 6 分', withSeal > 4, withSeal);

  /* 旧的 brokeBoard 拍脑袋扣 1.5 已删：炸板以 breakTimes 数据为准 */
  const oneBreak = E.initiativeScore({ boards: 1, firstSeal: 93100, sealAmount: 0, breakTimes: 1 });
  ok('开板一次扣 0.5', oneBreak === 3.5, oneBreak);
  const manyBreak = E.initiativeScore({ boards: 1, firstSeal: 93100, sealAmount: 0, breakTimes: 8 });
  ok('开板扣分封顶 2 分（09:31 首封 4 分 − 2）', manyBreak === 2, manyBreak);
}

group('2c-10. 日线聚合周线/月线');
{
  const days = [
    { date: '2026-11-20', open: 30, high: 31, low: 29.5, close: 30.5, vol: 100 },  // 周五
    { date: '2026-11-23', open: 31, high: 33, low: 30.8, close: 32, vol: 200 },    // 周一
    { date: '2026-11-24', open: 32, high: 34, low: 31, close: 33, vol: 150 },
    { date: '2026-11-26', open: 33, high: 35, low: 32.5, close: 34, vol: 120 }
  ];
  const w = E.aggregateBars(days, 'week');
  ok('按自然周分组（跨周末不合并）', w.length === 2, w.length);
  ok('周线开高低收量正确',
    w[1].open === 31 && w[1].high === 35 && w[1].low === 30.8 &&
    w[1].close === 34 && w[1].vol === 470, w[1]);
  ok('周期标签取区间最后一个交易日', w[1].date === '2026-11-26', w[1].date);

  const m = E.aggregateBars(days, 'month');
  ok('同一自然月合成一根月线', m.length === 1 && m[0].high === 35 && m[0].vol === 570, m);
  ok('非聚合周期原样返回', E.aggregateBars(days, 'day').length === 4);
  ok('空输入不炸', E.aggregateBars([], 'week').length === 0);

  /* 波段分析的周线走 aggregate（不是 aggregateBars）：跨年同一自然周
     不能被拆成 12/29 与 1/2 两根，否则周线趋势在新年前后失真。 */
  const cross = E.aggregate([
    { date: '2025-12-29', open: 10, high: 11, low: 9.8, close: 10.8, vol: 100 },
    { date: '2025-12-30', open: 10.8, high: 11.2, low: 10.5, close: 11, vol: 120 },
    { date: '2026-01-02', open: 11, high: 11.5, low: 10.9, close: 11.4, vol: 90 }
  ], 'week');
  ok('跨年同一自然周聚合为一根周线', cross.length === 1 && cross[0].days === 3, cross.length);
}

group('2c-11. 收益相关性（伴生的共振判据）');
{
  const mkBars = (rets) => {
    let p = 10;
    return rets.map((r, i) => {
      p = p * (1 + r);
      return { date: '2026-11-' + String(3 + i).padStart(2, '0'), close: p };
    });
  };
  const a = mkBars([0.02, -0.01, 0.03, -0.02, 0.01, 0.04, -0.03, 0.02, -0.01, 0.02]);
  const b = mkBars([0.021, -0.009, 0.028, -0.019, 0.012, 0.038, -0.031, 0.019, -0.011, 0.021]);
  const c = mkBars([-0.02, 0.01, -0.03, 0.02, -0.01, -0.04, 0.03, -0.02, 0.01, -0.02]);

  ok('同涨同跌的两只票相关系数接近 1', E.returnCorr(a, b, 20) > 0.95,
    E.returnCorr(a, b, 20));
  ok('反向走势相关系数接近 -1', E.returnCorr(a, c, 20) < -0.95,
    E.returnCorr(a, c, 20));
  ok('样本不足时返回 null 而不是瞎算', E.returnCorr(a.slice(0, 3), b.slice(0, 3), 20) === null);
  ok('价格不变（零方差）返回 null', E.returnCorr(mkBars([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), b, 20) === null);
}

group('2c-12. 趋势破位（总龙卸任判据）');
{
  const mk = (closes, lastDate) => closes.map((c, i) => ({
    date: '2026-10-' + String(1 + i).padStart(2, '0'),
    open: c, high: c, low: c, close: c, vol: 1
  })).map((b, i, arr) => (lastDate && i === arr.length - 1 ? Object.assign(b, { date: lastDate }) : b));
  const up = Array.from({ length: 21 }, (_, i) => 10 + i);

  ok('连跌 4 日且跌破 MA10/MA20 → 趋势破',
    E.trendBroken(mk(up.concat([26, 24, 22, 20]))).broken === true,
    E.trendBroken(mk(up.concat([26, 24, 22, 20]))));

  ok('连跌 2 日不算破（还在正常回调范围）',
    E.trendBroken(mk(up.concat([31, 30]))).broken === false);

  ok('连跌中有 ≥5% 修复阳线就不算破',
    E.trendBroken(mk(up.concat([26, 24, 26, 24]))).broken === false,
    E.trendBroken(mk(up.concat([26, 24, 26, 24]))));

  /* 已知今天日期时，最后一根未收盘的要被剔除 */
  const today = (function () {
    const d = new Date();
    const m = d.getMonth() + 1, dd = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (dd < 10 ? '0' : '') + dd;
  })();
  /* 已收盘的那段是健康上涨，今天盘中暴跌 20 —— 剔除今天后不应判破 */
  const withToday = mk(up.concat([31, 32, 31.5, 20]), today);
  ok('盘中今天那根不参与趋势判定', E.trendBroken(withToday).broken === false,
    E.trendBroken(withToday).why);
}

group('2c-13. 情绪相位稳定（转坏即时、转好两日确认）');
{
  const cur = (k) => ({ phaseKey: k });

  const first = E.stabilizePhase(null, cur('trial'), '2026-11-24');
  ok('首次判定直接采用', first.key === 'trial' && first.pending === false, first);

  const same = E.stabilizePhase({ key: 'trial', since: '2026-11-20' }, cur('trial'), '2026-11-25');
  ok('同相位沿用首次日期', same.key === 'trial' && same.since === '2026-11-20');

  const down = E.stabilizePhase({ key: 'main', since: '2026-11-20' }, cur('trial'), '2026-11-25');
  ok('转弱立刻生效（风险优先）', down.key === 'trial' && down.flipped === 'down', down);

  const up1 = E.stabilizePhase({ key: 'trial', since: '2026-11-20' }, cur('main'), '2026-11-25');
  ok('转强第一次只记待确认，仓位按旧相位', up1.key === 'trial' && up1.pending === true, up1);

  const up2 = E.stabilizePhase(
    { key: 'trial', since: '2026-11-20', pending: { key: 'main', date: '2026-11-25' } },
    cur('main'), '2026-11-26');
  ok('次日仍是同一相位才确认升级', up2.key === 'main' && up2.flipped === 'up', up2);

  const up3 = E.stabilizePhase(
    { key: 'trial', since: '2026-11-20', pending: { key: 'main', date: '2026-11-26' } },
    cur('main'), '2026-11-26');
  ok('同一天内重复转强不提前确认', up3.key === 'trial' && up3.pending === true, up3);

  const peak = E.stabilizePhase({ key: 'main', since: '2026-11-20' }, cur('peak'), '2026-11-26');
  ok('主升到高潮收紧风险，当天生效', peak.key === 'peak' && peak.flipped === 'down');
  const peakBack = E.stabilizePhase({ key: 'peak', since: '2026-11-25' }, cur('main'), '2026-11-26');
  ok('高潮返回主升放宽风险，需确认', peakBack.key === 'peak' && peakBack.pending === true);
}

group('2c-14. 封板画像（首封/开板/回封）');
{
  const day = (fn) => {
    const out = [];
    for (let t = 570; t <= 900; t++) out.push({ t: t, price: fn(t), avg: fn(t) });
    return out;
  };

  const oneWord = E.sealProfile(day((t) => (t < 572 ? 10 : 10.5)));
  ok('一字板：0 次开板', oneWord && oneWord.breaks === 0 && oneWord.firstSeal === 572, oneWord);

  const reseal = E.sealProfile(day((t) => {
    if (t < 612) return 10; if (t < 640) return 10.5; if (t < 665) return 10.2; return 10.5;
  }));
  ok('10:12 首封、10:40 炸、11:05 回封',
    reseal && reseal.breaks === 1 && reseal.reseals === 1 && reseal.lastReseal === 665, reseal);
  ok('回封时间转成 HH:MM', E.hhmm(665) === '11:05', E.hhmm(665));
  ok('回封早于 14:30 不算晚', reseal.late === false);

  const late = E.sealProfile(day((t) => {
    if (t < 600) return 10; if (t < 700) return 10.5; if (t < 892) return 10.2; return 10.5;
  }));
  ok('14:52 才回封记为「晚回封」', late && late.lastReseal === 892 && late.late === true, late);

  const never = E.sealProfile(day((t) => (t < 600 ? 10 : t < 700 ? 10.5 : 10.2)));
  ok('炸了没回封：atClose=false', never && never.breaks === 1 && never.reseals === 0 && never.atClose === false, never);

  ok('分时太短不硬算', E.sealProfile([{ t: 570, price: 10 }]) === null);
}

group('2c-15. 总龙由趋势决定（不是当日分数）');
{
  const up = Array.from({ length: 25 }, (_, i) => 10 + i * 0.5);
  const flat = Array.from({ length: 25 }, () => 10);
  const mk = (closes) => closes.map((c, i) => ({
    date: '2026-10-' + String(1 + i).padStart(2, '0'),
    open: c, high: c, low: c, close: c, vol: 1
  }));

  /* 用真实形状的 trend（只有 days/gain/aboveMa20/...，没有 total）——
     之前测试里自造了 total 字段，正好把"排序读到 undefined"这个 bug 掩护过去了 */
  const trendLong = { code: 'A', name: '长趋势', leaderScore: 70,
    trend: { days: 100, gain: 3, aboveMa20: true, newHigh: true, upRatio20: 0.8 }, bars: mk(up) };
  const scoreHigh = { code: 'B', name: '分数高', leaderScore: 92,
    trend: { days: 20, gain: 0.5, aboveMa20: true, newHigh: false, upRatio20: 0.5 }, bars: mk(flat) };

  const pick = E.pickByTrend([trendLong, scoreHigh]);
  ok('趋势最长者当选，哪怕当日分数更低', pick && pick.code === 'A', pick && pick.code);

  ok('没有趋势数据时返回 null（上层应标注不可用）',
    E.pickByTrend([{ code: 'C', leaderScore: 80 }]) === null);

  /* 连跌 + 跌破均线 → 不算合格总龙 */
  const down = mk(Array.from({ length: 25 }, (_, i) => 30 - i * 0.6));
  const brokenOne = { code: 'D', name: '破位', leaderScore: 60,
    trend: { days: 30, gain: 0.6, aboveMa20: false, newHigh: false, upRatio20: 0.3 }, bars: down };
  ok('趋势已破的票不参与总龙评选', E.pickByTrend([brokenOne]) === null,
    E.trendBroken(down).why);
}

group('2c-17. 涨停判定阈值与昨停溢价统计（口径对齐 GitHub Vibe-Astock）');
{
  ok('阈值：主板 9.8%', E.limitChg('002242') === 0.098, E.limitChg('002242'));
  ok('阈值：创业板/科创 19.8%', E.limitChg('300001') === 0.198 && E.limitChg('688001') === 0.198);
  ok('阈值：北交所 29.8%', E.limitChg('830001') === 0.298 && E.limitChg('920001') === 0.298);
  ok('阈值：ST 4.5%', E.limitChg('600001', true) === 0.045);

  /* 昨停溢价统计：均值/中位数/翻红率/再涨停率/亏钱效应/分档晋级率 */
  /* 昨日涨停股 ×8：昨日档位 / 今日涨幅 / 是否晋级（今日再涨停） */
  const rows = [
    { pct: 10.02, boards: 1, limitUp: 10, price: 11 },    // 1板 晋级
    { pct: 4.00, boards: 1, limitUp: 10, price: 9.9 },    // 1板 未晋级
    { pct: 10.02, boards: 2, limitUp: 11, price: 12.1 },  // 2板 晋级
    { pct: -6.00, boards: 2, limitUp: 11, price: 10.3 },  // 2板 未晋级
    { pct: 10.05, boards: 3, limitUp: 11, price: 12.2 },  // 3板以上 晋级
    { pct: -9.60, boards: 3, limitUp: 11, price: 9.9 },   // 3板以上 跌停
    { pct: -5.40, boards: 1, limitUp: 10, price: 9.5 },   // 亏钱样本
    { pct: -7.20, boards: 2, limitUp: 11, price: 10.2 }   // 亏钱样本
  ];
  const ps = E.premiumStats(rows);
  ok('样本不足 5 只拒绝统计', E.premiumStats(rows.slice(0, 3)) === null);
  ok('均值 = 算术平均', Math.abs(ps.avg -
    rows.reduce((s2, r) => s2 + r.pct, 0) / rows.length) < 1e-9, ps.avg);
  ok('中位数 = 排序取中（-5.4 与 4.0 的均值）', Math.abs(ps.median + 0.7) < 1e-9, ps.median);
  ok('翻红率 4/8', Math.abs(ps.redRate - 4 / 8) < 1e-9, ps.redRate);
  ok('再涨停率 3/8', Math.abs(ps.reLimit - 3 / 8) < 1e-9, ps.reLimit);
  ok('亏钱效应：跌超5% 4/8、跌超7% 2/8、跌停 1/8',
    Math.abs(ps.down5 - 0.5) < 1e-9 && Math.abs(ps.down7 - 0.25) < 1e-9 &&
    Math.abs(ps.dtRate - 0.125) < 1e-9, ps);
  const p12 = ps.promotion.find((x) => x.label === '1进2');
  const p23 = ps.promotion.find((x) => x.label === '2进3');
  const p3p = ps.promotion.find((x) => x.label === '3板以上');
  ok('1进2 晋级率 33%（1/3，含未晋级样本）', p12 && p12.total === 3 && Math.abs(p12.rate - 1 / 3) < 1e-9, p12);
  ok('2进3 晋级率 33%（1/3）', p23 && p23.total === 3 && Math.abs(p23.rate - 1 / 3) < 1e-9, p23);
  ok('3板以上晋级 1/2', p3p && p3p.total === 2 && p3p.promoted === 1, p3p);
  ok('整体晋级率字段兼容旧 UI', Math.abs(ps.advanceRate - ps.reLimit) < 1e-9, ps.advanceRate);
}


{
  /* 通用构造：limitIdx 处按 mult 跳变（主板 1.1 / 创业板 1.2），其余微涨 */
  const mkPair = (limitIdx, base, mult, code) => {
    const bars = [];
    let c = base;
    for (let i = 0; i < 20; i++) {
      c = limitIdx.indexOf(i) >= 0 ? +(c * mult).toFixed(2) : +(c * 1.001).toFixed(2);
      bars.push({ date: '2026-11-' + String(1 + i).padStart(2, '0'),
        open: c, high: c, low: c, close: c, vol: 1000, code: code });
    }
    return bars;
  };
  const leader = mkPair([5, 7, 9], 10, 1.1, '002242');
  const companion = mkPair([2, 4, 7, 10, 14], 20, 1.1, '000530');
  ok('前后 1 日 + 同日涨停各记一次跟随 → follow=3',
    E.limitUpFollowCount(companion, leader, 20) === 3,
    E.limitUpFollowCount(companion, leader, 20));
  const stranger = mkPair([2, 14], 30, 1.1, '002086');
  ok('错位超过 1 日的涨停不配对 → follow=0',
    E.limitUpFollowCount(stranger, leader, 20) === 0,
    E.limitUpFollowCount(stranger, leader, 20));
  /* 创业板 20% 阈值：双方 20% 跳变 → 配对；双方 10% → 不判涨停 */
  const cybLeader = mkPair([5], 50, 1.2, '300001');
  const cybComp = mkPair([4, 6], 80, 1.2, '300002');
  ok('创业板 20% 跳变：前后 1 日各配对 → follow=2',
    E.limitUpFollowCount(cybComp, cybLeader, 20) === 2,
    E.limitUpFollowCount(cybComp, cybLeader, 20));
  /* 2026-11-28 回归:阈值随 code 走——创业板票 +10% 的普通大阳不再判涨停
     (此前 bars 无 code,恒按主板 9.8%,伴生共振被高估) */
  const cybFlatA = mkPair([5], 50, 1.1, '300001');
  const cybFlatB = mkPair([4], 80, 1.1, '300002');
  ok('创业板 +10% 大阳(传 code)不判涨停 → follow=0',
    E.limitUpFollowCount(cybFlatB, cybFlatA, 20, '300002', '300001') === 0,
    E.limitUpFollowCount(cybFlatB, cybFlatA, 20, '300002', '300001'));
  const cybLeader10 = mkPair([5], 50, 1.1, '300001');
  const cybComp10 = mkPair([4], 80, 1.1, '300002');
  ok('10% 跳变在创业板口径下不判涨停',
    E.limitUpFollowCount(cybComp10, cybLeader10, 20) === 0,
    E.limitUpFollowCount(cybComp10, cybLeader10, 20));
}


group('2e. 个股深度分析');
{
  // 造一段含涨停的日线：主板阈值 9.5%
  function mk(pcts, start) {
    const out = [];
    let p = start || 10;
    const d = new Date(2025, 0, 1);
    for (let i = 0; i < pcts.length; i++) {
      while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
      const open = p;
      const close = +(open * (1 + pcts[i] / 100)).toFixed(2);
      out.push({
        date: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
          String(d.getDate()).padStart(2, '0'),
        open: open, close: close,
        high: +(Math.max(open, close) * 1.005).toFixed(2),
        low: +(Math.min(open, close) * 0.995).toFixed(2),
        vol: 1e6
      });
      p = close;
      d.setDate(d.getDate() + 1);
    }
    return out;
  }

  // 前半段横盘，中间两次涨停且次日都涨
  const seq = [];
  for (let i = 0; i < 30; i++) seq.push(0.2);
  seq.push(10, 3.5);      // 涨停 → 次日 +3.5%
  for (let i = 0; i < 20; i++) seq.push(0.1);
  seq.push(10, 6);        // 涨停 → 次日 +6%
  for (let i = 0; i < 20; i++) seq.push(0.1);
  seq.push(10, -2);       // 涨停 → 次日 -2%（破板）
  for (let i = 0; i < 30; i++) seq.push(0.1);

  const bars = mk(seq, 10);
  const g = E.limitUpGene(bars, '600001', 250);
  ok('识别出 3 次涨停', g.count === 3, g.count);
  ok('次日平均涨幅算对', Math.abs(g.avgNext - (3.5 + 6 - 2) / 3) < 0.05,
    g.avgNext.toFixed(2) + '%');
  ok('次日溢价率 = 2/3', Math.abs(g.premiumRate - 2 / 3) < 0.01,
    g.premiumRate.toFixed(2));
  ok('涨停基因给出可执行结论', typeof g.verdict === 'string' && g.verdict.length > 5, g.verdict);
  ok('记录最近一次涨停距今', g.lastDaysAgo != null && g.lastDaysAgo >= 0, g.lastDaysAgo);

  // 今天涨停：计入次数、最近涨停为 0 天前，但不参与次日溢价统计
  const seqToday = [];
  for (let i = 0; i < 40; i++) seqToday.push(0.1);
  seqToday.push(10);
  const gToday = E.limitUpGene(mk(seqToday, 10), '600001', 250);
  ok('今天涨停计入次数', gToday.count === 1, gToday.count);
  ok('今天涨停 → 最近 0 天前', gToday.lastDaysAgo === 0, gToday.lastDaysAgo);
  ok('今天涨停没有次日数据，均值应为空', gToday.avgNext == null, gToday.avgNext);

  // 20cm 标的要用 19.5% 阈值
  ok('创业板阈值 19.5', E.limitThreshold('300750') === 19.5, E.limitThreshold('300750'));
  ok('科创板阈值 19.5', E.limitThreshold('688981') === 19.5, E.limitThreshold('688981'));
  ok('主板阈值 9.5', E.limitThreshold('600000') === 9.5, E.limitThreshold('600000'));
  ok('北交所阈值 29.5', E.limitThreshold('920001') === 29.5, E.limitThreshold('920001'));

  // 10% 的涨停在创业板不算涨停
  const cybSeq = [];
  for (let i = 0; i < 40; i++) cybSeq.push(0.1);
  cybSeq.push(10, 2);
  for (let i = 0; i < 20; i++) cybSeq.push(0.1);
  const cybBars = mk(cybSeq, 10);
  ok('创业板 10% 不算涨停', E.limitUpGene(cybBars, '300001', 250).count === 0,
    E.limitUpGene(cybBars, '300001', 250).count);

  // ---- 技术位 ----
  const up = mk(Array(80).fill(0.5), 10);
  const t = E.techLevels(up, up[up.length - 1].close);
  ok('多头排列被识别', t.align === '多头排列', t.align);
  ok('支撑在现价之下', t.support == null || t.support < up[up.length - 1].close, t.support);
  ok('压力在现价之上', t.resistance == null || t.resistance > up[up.length - 1].close, t.resistance);

  const down = mk(Array(80).fill(-0.5), 30);
  const t2 = E.techLevels(down, down[down.length - 1].close);
  ok('空头排列被识别', t2.align === '空头排列', t2.align);

  // ---- 相对强弱 ----
  const idxFlat = mk(Array(40).fill(0), 100);
  const stockUp = mk(Array(40).fill(0.8), 10);
  const rs = E.relStrength(stockUp, idxFlat, 20);
  ok('个股明显跑赢 → RS > 1.05', rs.rs > 1.05, rs.rs.toFixed(3));
  ok('标注强于大盘', rs.label === '强于大盘', rs.label);

  // ---- 综合评估 ----
  const full = mk(seq, 10);
  const a = E.analyzeStock(full, { price: full[full.length - 1].close, pct: 0.1, code: '600001' }, {
    code: '600001', emotion: { phaseKey: 'trial', maxPosition: 30, heightSuppressed: false, heightCap: 6 },
    indexBars: idxFlat, capital: 100000, stopPct: 6
  });
  ok('综合评估返回结构完整', !!(a && a.position && a.gene && a.tech && a.plan), !!a);
  ok('给出止损价且低于现价', a.plan.stopPrice < a.price, a.plan.stopPrice + ' < ' + a.price);

  // 被否决的涨停股 → 回避
  const av = E.analyzeStock(full, { price: 10, pct: 10 }, {
    code: '600001', poolItem: { veto: true, flags: ['ST'], score: 20 },
    emotion: { phaseKey: 'trial', maxPosition: 30, heightSuppressed: false, heightCap: 6 }
  });
  ok('涨停池被否决 → 结论回避', av.verdict === 'avoid', av.verdict + '/' + av.verdictText);
  ok('回避时建议仓位为 0', av.plan.suggested === 0, av.plan.suggested);

  // 超出天花板 → 回避
  const av2 = E.analyzeStock(full, { price: 10, pct: 10 }, {
    code: '600001',
    poolItem: { veto: false, relay: 'none', relayText: '超出天花板', score: 80, flags: [] },
    emotion: { phaseKey: 'trial', maxPosition: 30, heightSuppressed: true, heightCap: 3 }
  });
  ok('超出高度天花板 → 回避', av2.verdict === 'avoid', av2.verdict);

  // 龙头 → 可参与
  const ld = E.analyzeStock(full, { code: '600001', price: 10, pct: 0, prevClose: 10,
    open: 9.9, high: 10.1, low: 9.8, time: E.cstDateStr() + ' ' +
      new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 19) }, {
    code: '600001',
    poolItem: { veto: false, relay: 'ok', isLeader: true, score: 90, flags: [] },
    emotion: { phaseKey: 'main', maxPosition: 50, heightSuppressed: false, heightCap: 6 }
  });
  ok('龙头 + 有空间 → 可参与', ld.verdict === 'buy', ld.verdict + '/' + ld.verdictText);

  /* ---- 非涨停池：按位置与当日走势判断 ---- */
  // 造一段已跌破均线的下跌趋势，最后一天放量大跌
  function mkTrend(step, n, lastPct, lastVolMul) {
    const pcts = [];
    for (let i = 0; i < n; i++) pcts.push(step);
    if (lastPct != null) pcts[pcts.length - 1] = lastPct;
    const b = mk(pcts, 40);
    if (lastVolMul) b[b.length - 1].vol = b[b.length - 1].vol * lastVolMul;
    return b;
  }

  const dropVol = mkTrend(-0.4, 80, -7, 3);   // 放量大跌
  const r1 = E.analyzeStock(dropVol, { price: dropVol[dropVol.length - 1].close, pct: -7 }, {
    code: '600001', emotion: { phaseKey: 'trial', maxPosition: 30, heightSuppressed: false, heightCap: 6 }
  });
  ok('放量大跌 → 回避', r1.verdict === 'avoid', r1.verdict + '/' + r1.verdictText);
  ok('放量大跌说明观测风险，不推断出货意图',
    r1.reasons.some((r) => /下行风险/.test(r)) && r1.reasons.every(r => !/是出货/.test(r)), r1.reasons.join('；'));

  const dropShrink = mkTrend(-0.4, 80, -7, 0.3);   // 缩量大跌
  const r2 = E.analyzeStock(dropShrink, { price: dropShrink[dropShrink.length - 1].close, pct: -7 }, {
    code: '600001', emotion: { phaseKey: 'trial', maxPosition: 30, heightSuppressed: false, heightCap: 6 }
  });
  // 空头排列 + 缩量大跌：结论仍是回避，但必须说清"没人接"这个事实
  ok('缩量大跌不推断无人接盘',
    r2.reasons.some((r) => /承接强弱需另行确认/.test(r)), r2.reasons.join('；'));

  // 远离 20 日线（高位）→ 等回踩
  const high = mk(Array(60).fill(1.2), 10);
  const r3 = E.analyzeStock(high, { price: high[high.length - 1].close, pct: 1 }, {
    code: '600001', emotion: { phaseKey: 'main', maxPosition: 50, heightSuppressed: false, heightCap: 6 }
  });
  ok('远离 20 日线 → 提示等回踩/偏离偏大',
    r3.verdict === 'watch' && /回踩|偏离/.test(r3.verdictText), r3.verdict + '/' + r3.verdictText);

  // 跌破 20 日线 → 等企稳
  const broke = mkTrend(-0.3, 90, -1, 1);
  const r4 = E.analyzeStock(broke, { price: broke[broke.length - 1].close, pct: -1 }, {
    code: '600001', emotion: { phaseKey: 'trial', maxPosition: 30, heightSuppressed: false, heightCap: 6 }
  });
  ok('跌破 20 日线给出明确处置',
    /回避|企稳|均线/.test(r4.verdictText) || r4.reasons.some((r) => /20 日线|空头/.test(r)),
    r4.verdictText + ' | ' + r4.reasons.join('；'));
}

/* =========================================================
 * 2f. 主力洗盘判定（阈值来自 tools/validate-shakeout.js 历史回测）
 * =======================================================*/
group('2f. 主力洗盘判定');
{
  /* 合成洗盘形态：40 根横盘 → 放量大阳(+8%, 量2.5x) 冲高 → 缩量(-1%×3)浅回踩
     回调段每根量 = 启动量 × 0.4（落在回测最优的 35%~45% 缩量带） */
  function mkShakeout(opts) {
    const o = Object.assign({ legPct: 8, legVolX: 2.5, pullPct: -1, pullVolX: 0.4, pullDays: 3 }, opts || {});
    const bars = [];
    let p = 10;
    for (let i = 0; i < 40; i++) {
      bars.push({ date: 'd' + i, open: p, close: p, high: p * 1.005, low: p * 0.995, vol: 1e6 });
    }
    // 启动阳线
    const legClose = +(p * (1 + o.legPct / 100)).toFixed(3);
    bars.push({ date: 'leg', open: p, close: legClose, high: legClose * 1.01, low: p * 0.995, vol: 1e6 * o.legVolX });
    let c = legClose;
    // 冲高日（量平稳，让启动日保持最高收盘）
    bars.push({ date: 'peak', open: c, close: +(c * 1.001).toFixed(3), high: c * 1.02, low: c * 0.995, vol: 1e6 });
    c = +(c * 1.001).toFixed(3);
    const hiClose = c;
    // 回调段
    for (let i = 0; i < o.pullDays; i++) {
      c = +(c * (1 + o.pullPct / 100)).toFixed(3);
      bars.push({ date: 'pull' + i, open: c, close: c, high: c * 1.005, low: c * 0.99, vol: 1e6 * o.legVolX * o.pullVolX });
    }
    return { bars: bars, hiClose: hiClose, legBase: 10 };
  }

  const good = mkShakeout();
  const g = E.detectShakeout(good.bars);
  ok('洗盘形态被识别', !!g && g.signal.type === '主力洗盘',
    g && g.signal.desc);
  ok('浅回踩+温和缩量给 3 星',
    !!g && g.signal.stars === 3,
    g && (g.metrics.drawdown + '/' + g.metrics.shrinkRatio));
  ok('回撤落在回测最优带（2%~4%）',
    !!g && g.metrics.drawdown >= 0.02 && g.metrics.drawdown <= 0.04,
    g && (g.metrics.drawdown * 100).toFixed(2) + '%');
  ok('信号已接入盘口信号列表',
    E.detectSignals(good.bars, {}).some((s) => s.type === '主力洗盘'),
    E.detectSignals(good.bars, {}).map((s) => s.type).join(','));

  // 回撤过深（-2%×3 ≈ 6%+）→ 出货不是洗盘
  const deep = E.detectShakeout(mkShakeout({ pullPct: -2.2 }).bars);
  ok('回撤超 4% 不判洗盘', deep === null, deep && deep.metrics.drawdown);
  // 回撤太浅（<2%）：横盘不判（该分型回测跑输基线已删）
  const shallow = E.detectShakeout(mkShakeout({ pullPct: -0.5 }).bars);
  ok('回撤不足 2% 不判洗盘', shallow === null, shallow && shallow.metrics.drawdown);
  // 缩量过头（<35%）→ 无承接阴跌，不判
  const dry = E.detectShakeout(mkShakeout({ pullVolX: 0.15 }).bars);
  ok('缩量过头不判洗盘', dry === null, dry && dry.metrics.shrinkRatio);
  // 回调放量（>45%）→ 分歧未出清，不判
  const heavy = E.detectShakeout(mkShakeout({ pullVolX: 0.8 }).bars);
  ok('回调放量不判洗盘', heavy === null, heavy && heavy.metrics.shrinkRatio);
  // 没有启动阳线 → 不判
  const noleg = E.detectShakeout(mkShakeout({ legPct: 3, legVolX: 1.2 }).bars);
  ok('无放量大阳启动不判洗盘', noleg === null, noleg && noleg.signal);
  // 放量跌破启动位 → 结构破坏，不判
  const broken = mkShakeout();
  const bl = broken.bars.length - 1;
  broken.bars[bl].close = 9.5;
  broken.bars[bl].open = 9.5;
  const brokeRes = E.detectShakeout(broken.bars);
  ok('跌破启动成本区不判洗盘', brokeRes === null, brokeRes && brokeRes.signal);
}

group('2b3. 补涨节点（龙头断板日首板）');
{
  /* 前日池：机器人板块龙头 3 板；今日池：龙头缺席（断板），同板块首板出现 */
  const prevPool = [
    { code: '600060', name: '机器人龙头', boards: 3, industry: '机器人', sealAmount: 3e8,
      firstSeal: 93000, floatCap: 100e8, turnover: 10, price: 12, pct: 10, amount: 5e8 },
    { code: '600062', name: '机器人跟风', boards: 1, industry: '机器人', sealAmount: 1e8,
      firstSeal: 100000, floatCap: 60e8, turnover: 8, price: 8, pct: 10, amount: 2e8 }
  ];
  const todayPool = [
    { code: '600061', name: '断板日首板', price: 9, pct: 10, amount: 3e8, floatCap: 80e8,
      turnover: 12, boards: 1, firstSeal: 94500, sealAmount: 2e8, breakTimes: 0, industry: '机器人' }
  ];
  const r1 = E.shortPool(todayPool, { prevPool: prevPool });
  const node = r1.list[0];
  ok('龙头断板日的同题材首板标「补涨节点」',
    node.tags.indexOf('补涨节点') >= 0, node.tags);
  ok('补涨节点不按孤板黑名单④拉黑',
    node.tags.indexOf('黑名单') < 0 && node.flags.some((f) => /补涨节点/.test(f)),
    node.flags);
  ok('补涨节点携带预期高度带',
    node.relayNode && node.relayNode.h === 3 && node.relayNode.expectedLo === 2 &&
    node.relayNode.expectedHi === 2,
    node.relayNode);

  /* 晋级日：龙头今日继续涨停（4 板），低位首板按 ①② 拉黑 */
  const todayPool2 = [
    { code: '600060', name: '机器人龙头', price: 13.2, pct: 10, amount: 6e8, floatCap: 100e8,
      turnover: 10, boards: 4, firstSeal: 93100, sealAmount: 3e8, breakTimes: 0, industry: '机器人' },
    { code: '600063', name: '晋级日跟风首板', price: 9, pct: 10, amount: 3e8, floatCap: 80e8,
      turnover: 12, boards: 1, firstSeal: 94500, sealAmount: 2e8, breakTimes: 0, industry: '机器人' }
  ];
  const r2 = E.shortPool(todayPool2, { prevPool: prevPool });
  const by = {};
  r2.list.forEach((x) => { by[x.code] = x; });
  ok('晋级日的低位首板仍按补涨掩护拉黑（①②）',
    by['600063'].tags.indexOf('黑名单') >= 0 &&
    by['600063'].flags.some((f) => /补涨/.test(f)),
    by['600063'].flags);
  ok('晋级日首板不标补涨节点',
    by['600063'].tags.indexOf('补涨节点') < 0, by['600063'].tags);
  ok('晋级日旗标带回测证据',
    by['600063'].flags.some((f) => /晋级日跟风首板回测/.test(f)), by['600063'].flags);

  /* 个股页联动：补涨节点票的决策卡给出节点理由 */
  const arr = [];
  let p = 10;
  for (let i = 0; i < 40; i++) {
    arr.push({ date: 'd' + i, open: p, close: p, high: p * 1.01, low: p * 0.99, vol: 1e6 });
  }
  const a1 = E.analyzeStock(arr, { price: 10, pct: 0.1, code: '600061' }, {
    code: '600061',
    poolItem: { veto: false, relay: 'ok', score: 55, flags: [], tags: ['补涨节点'],
      relayNode: { h: 3, expectedLo: 2, expectedHi: 2 } }
  });
  ok('个股页决策卡展示补涨节点理由',
    a1.reasons.some((r) => /补涨节点/.test(r) && /经验高度参考带/.test(r)), a1.reasons.join('；'));
}

group('2b4. 低吸信号（突破回踩 / 二波低吸，阈值来自回测）');
{
  /* P2 突破回踩：40 根平台 → 涨停突破 → 2 根缩量回踩到平台顶 ±5% */
  const bars = [];
  let p = 10;
  for (let i = 0; i < 40; i++) {
    bars.push({ date: 'd' + i, open: p, close: p, high: p * 1.005, low: p * 0.995, vol: 1e6 });
  }
  const brkClose = +(p * 1.099).toFixed(3);
  bars.push({ date: 'brk', open: p, close: brkClose, high: brkClose * 1.01, low: p * 1.0, vol: 4e6 });
  let c = brkClose;
  for (let i = 0; i < 2; i++) {
    c = +(c * 0.975).toFixed(3);   // 回踩：11.0 → 10.73 → 10.46（平台顶 10×1.05=10.5 内）
    bars.push({ date: 'pb' + i, open: c, close: c, high: c * 1.005, low: c * 0.99, vol: 1.2e6 });
  }
  const p2 = E.detectSignals(bars, { code: '600001' })
    .filter((s) => s.type === '突破回踩')[0];
  ok('突破回踩形态被识别', !!p2, E.detectSignals(bars, { code: '600001' }).map((s) => s.type).join(','));
  ok('突破回踩带缩量与平台位信息',
    !!p2 && /缩至突破日/.test(p2.desc) && /平台顶/.test(p2.note), p2 && p2.desc);
  /* 放量回踩 → 形态失败 */
  const heavyBars = bars.slice();
  heavyBars[41].vol = 3.5e6; heavyBars[42].vol = 3.5e6;
  const p2h = E.detectSignals(heavyBars, { code: '600001' })
    .filter((s) => s.type === '突破回踩')[0];
  ok('放量回踩不判突破回踩', !p2h, p2h && p2h.desc);

  /* 8 日窗口里同时有一次 7 天前的旧突破和一次 3 天前的新突破。
     旧实现从最老一根往新扫，先撞到 7 天前那次，然后被 dist>6 丢掉，
     3 天前的有效形态永远识别不到。 */
  const dual = [];
  for (let i = 0; i < 37; i++) dual.push({ date: 'd' + i, open: 10, close: 10, high: 10.02, low: 9.98, vol: 1e6 });
  dual.push({ date: 'old', open: 10.4, close: 11.0, high: 11.05, low: 10.3, vol: 4e6 });
  dual.push({ date: 'x38', open: 10.7, close: 10.3, high: 10.8, low: 10.2, vol: 2e6 });
  dual.push({ date: 'x39', open: 10.3, close: 10.1, high: 10.4, low: 10.0, vol: 1.5e6 });
  dual.push({ date: 'x40', open: 10.1, close: 10.0, high: 10.2, low: 9.9, vol: 1.2e6 });
  dual.push({ date: 'new', open: 10.2, close: 11.03, high: 11.05, low: 10.1, vol: 4e6 });
  dual.push({ date: 'y42', open: 11.0, close: 11.0, high: 11.02, low: 10.95, vol: 4e5 });
  dual.push({ date: 'y43', open: 11.0, close: 11.02, high: 11.04, low: 10.98, vol: 4e5 });
  dual.push({ date: 'y44', open: 11.02, close: 11.01, high: 11.03, low: 10.97, vol: 4e5 });
  const p2dual = E.detectSignals(dual, { code: '600001' })
    .filter((s) => s.type === '突破回踩')[0];
  ok('窗口内有多根突破时取最近一次，而不是被 7 天前的旧突破挡住',
    !!p2dual, E.detectSignals(dual, { code: '600001' }).map((s) => s.type).join(','));

  /* P5 二波低吸：20 根横盘 → 25 根拉升 +64% → 8 根回踩触 20 日线 → 3 连阳 */
  const w = [];
  let q = 10;
  for (let i = 0; i < 20; i++) w.push({ date: 'd' + i, open: q, close: q, high: q * 1.005, low: q * 0.995, vol: 1e6 });
  for (let i = 0; i < 25; i++) {
    q = +(q * 1.02).toFixed(3);
    w.push({ date: 'u' + i, open: q, close: q, high: q * 1.01, low: q * 0.995, vol: 1.5e6 });
  }
  for (let i = 0; i < 8; i++) {
    q = +(q * 0.992).toFixed(3);   // 缓跌回踩 20 日线
    w.push({ date: 'pb' + i, open: q, close: q, high: q * 1.005, low: q * 0.985, vol: 0.8e6 });
  }
  for (let i = 0; i < 3; i++) {
    q = +(q * 1.005).toFixed(3);
    w.push({ date: 'r' + i, open: q, close: q, high: q * 1.006, low: q * 0.997, vol: 1.1e6 });
  }
  const p5 = E.detectSignals(w, { code: '600001' }).filter((s) => s.type === '二波低吸')[0];
  ok('二波低吸形态被识别', !!p5, E.detectSignals(w, { code: '600001' }).map((s) => s.type).join(','));
  ok('连续回升不直接承诺二波启动',
    !!p5 && /尚不能确认/.test(p5.note), p5 && p5.note);
  /* 深破 20 日线 → 不是二波是反转 */
  const wBroken = w.slice();
  wBroken[wBroken.length - 4].close = wBroken[wBroken.length - 4].close * 0.85;
  const p5b = E.detectSignals(wBroken, { code: '600001' }).filter((s) => s.type === '二波低吸')[0];
  ok('深破 20 日线不判二波低吸', !p5b, p5b && p5b.desc);

  /* 2026-11-28 断板反包两条风险信号(LOGIC.md R-L3C-13,v2.1 回测)
     本地生成器:makeBars 依赖 rnd(文件后段才定义),这里不用它 */
  const mkSeq = (pcts, opens) => {
    const bars = [];
    let price = 20;
    for (let i = 0; i < pcts.length; i++) {
      const o = opens && opens[i] != null ? opens[i] : price;
      const c = +(price * (1 + pcts[i] / 100)).toFixed(2);
      bars.push({ date: 'd' + i, open: +o.toFixed(2), close: c,
        high: +(Math.max(o, c) * 1.005).toFixed(2),
        low: +(Math.min(o, c) * 0.995).toFixed(2), vol: 1e6 });
      price = c;
    }
    return bars;
  };
  const flat60 = Array(60).fill(0.2);
  const breakPcts = flat60.slice();
  breakPcts[58] = 9.9; breakPcts[59] = -3;
  const sb1 = E.detectSignals(mkSeq(breakPcts), { code: '600001' })
    .filter((x) => x.type === '断板首日')[0];
  ok('昨日涨停今日断板 → 断板首日风险提示(不接飞刀)',
    !!sb1 && sb1.level === 'risk' && /接飞刀/.test(sb1.desc),
    sb1 && sb1.desc);
  ok('未断板的普通上涨不提示断板首日',
    !E.detectSignals(mkSeq(flat60), { code: '600001' }).some((x) => x.type === '断板首日'));
  const gapPcts = flat60.slice();
  gapPcts[57] = 9.9; gapPcts[58] = -3; gapPcts[59] = 0.5;
  const gapBars2 = mkSeq(gapPcts);
  gapBars2[gapBars2.length - 1].open = +(gapBars2[gapBars2.length - 2].close * 1.05).toFixed(2);
  const sb2 = E.detectSignals(gapBars2, { code: '600001' })
    .filter((x) => x.type === '断板次日大幅高开')[0];
  ok('断板次日高开 >4% → 追高回避提示',
    !!sb2 && sb2.level === 'risk', sb2 && sb2.desc);
}

group('2b5. 四方向复盘信号（老龙反抽 / 抱团临界）');
{
  /* 老龙反抽：横盘 → 2 连板龙 → 25 根阴跌 -53% → 涨停反抽（收盘 < MA20） */
  function mkBounce(f) {
    const bars = [];
    let q = 10;
    for (let i = 0; i < 105; i++) {
      bars.push({ date: 'd' + i, open: q, close: q, high: q * 1.005, low: q * 0.995, vol: 1e6 });
    }
    q = +(q * 1.099).toFixed(3);
    bars.push({ date: 'z1', open: 10, close: q, high: q * 1.01, low: 10 * 0.99, vol: 3e6 });
    q = +(q * 1.099).toFixed(3);
    bars.push({ date: 'z2', open: 10.99, close: q, high: q * 1.01, low: 10.99 * 0.99, vol: 3e6 });
    q = +(q * 1.08).toFixed(3);           // 峰值 13.04
    bars.push({ date: 'peak', open: 12.07, close: q, high: q * 1.01, low: 12.07 * 0.99, vol: 2e6 });
    for (let i = 0; i < 25; i++) {         // 阴跌
      q = +(q * f).toFixed(3);
      bars.push({ date: 'd2' + i, open: q, close: q, high: q * 1.008, low: q * 0.985, vol: 0.9e6 });
    }
    const b = +(q * 1.099).toFixed(3);     // 涨停反抽
    bars.push({ date: 'bounce', open: q, close: b, high: b * 1.01, low: q * 0.99, vol: 2.5e6 });
    return bars;
  }
  const deep = E.detectSignals(mkBounce(0.97), { code: '600001' })
    .filter((s) => s.type === '老龙反抽')[0];
  ok('深跌≥30%的老龙涨停反抽被识别', !!deep, deep && deep.desc);
  ok('反抽说明少数日期样本的局限',
    !!deep && /少数日期/.test(deep.note) && /小样本/.test(deep.note), deep && deep.note);
  const shallow = E.detectSignals(mkBounce(0.9815), { code: '600001' })
    .filter((s) => s.type === '老龙反抽')[0];
  ok('浅跌（-25%）不判老龙反抽（回测：接飞刀段）', !shallow, shallow && shallow.desc);

  /* 抱团临界：独苗龙头晋级但封单强度大幅衰减 */
  const prevPool = [
    { code: '600060', name: '独苗抱团龙', boards: 4, industry: '通用设备', sealAmount: 6e8,
      firstSeal: 93000, floatCap: 100e8, turnover: 10, price: 12, pct: 10, amount: 5e8 }
  ];
  const mkToday = (seal, brk) => ([
    { code: '600060', name: '独苗抱团龙', price: 13.2, pct: 10, amount: 6e8, floatCap: 100e8,
      turnover: 10, boards: 5, firstSeal: 93100, sealAmount: seal, breakTimes: brk || 0,
      industry: '通用设备' }
  ]);
  const rc = E.shortPool(mkToday(2e8, 0), { prevPool: prevPool });
  ok('封单占比 6%→2% 标抱团临界',
    rc.list[0].flags.some((f) => /抱团临界/.test(f)), rc.list[0].flags);
  const rc2 = E.shortPool(mkToday(5.5e8, 0), { prevPool: prevPool });
  ok('封单强度维持不标抱团临界',
    !rc2.list[0].flags.some((f) => /抱团临界/.test(f)), rc2.list[0].flags);
  const rc3 = E.shortPool(mkToday(5e8, 1), { prevPool: prevPool });
  ok('炸板即标抱团临界（承接变弱的信号）',
    rc3.list[0].flags.some((f) => /抱团临界/.test(f)), rc3.list[0].flags);
}

group('2b6. 环境分类与信号证据');
{
  /* regimeOf：与回测分桶同一公式（涨停家数分位 × 昨停溢价符号） */
  const B = E.SIGNAL_EVIDENCE.regimeBounds;
  ok('证据表包含全部上线信号',
    ['低位放量涨停', '老龙反抽', '主力洗盘', '突破回踩', '二波低吸', '分歧转一致', '龙头首阴']
      .every((t) => E.SIGNAL_EVIDENCE.sig[t]), Object.keys(E.SIGNAL_EVIDENCE.sig));
  ok('环境边界与回测一致',
    B.ztP60 === 55 && B.ztP40 === 48, B);
  ok('强环境：涨停家数过 60 分位且溢价为正',
    E.regimeOf({ zt: 80, premium: 1.2 }, B) === '强',
    E.regimeOf({ zt: 80, premium: 1.2 }, B));
  ok('弱环境：涨停家数低于 40 分位且溢价为负',
    E.regimeOf({ zt: 30, premium: -1.5 }, B) === '弱',
    E.regimeOf({ zt: 30, premium: -1.5 }, B));
  ok('涨停家数高但溢价为负 → 不判强',
    E.regimeOf({ zt: 80, premium: -1.0 }, B) !== '强',
    E.regimeOf({ zt: 80, premium: -1.0 }, B));
  ok('溢价缺失按中性偏强处理（涨停家数过线判强）',
    E.regimeOf({ zt: 80, premium: null }, B) === '强',
    E.regimeOf({ zt: 80, premium: null }, B));

  /* 个股页：证据文本随环境变化 */
  const arr = [];
  let p = 10;
  for (let i = 0; i < 40; i++) {
    arr.push({ date: 'd' + i, open: p, close: p, high: p * 1.01, low: p * 0.99, vol: 1e6 });
  }
  const a1 = E.analyzeStock(arr, { price: 10, pct: 0.1, code: '600001' }, {
    code: '600001',
    snapshot: { zt: 30, premium: -1.5 }
  });
  ok('决策卡带市场环境上下文',
    a1.reasons.some((r) => /市场环境弱：涨停 30 家/.test(r)), a1.reasons.join('；'));
  ok('证据文本带不显著标注格式',
    !a1.signals.length || a1.signals.every((x) => typeof x.type === 'string'),
    a1.signals.map((x) => x.type).join(','));
}

/* =========================================================
 * 3. 月线波段判定
 * =======================================================*/
group('2c. 备用源降级（同花顺无行业 / 封单字段）');
{
  const mk = function (code, name, boards) {
    return {
      code: code, name: name, price: 10, pct: 9.9, amount: 5e8, floatCap: 60e8,
      turnover: 8, boards: boards, firstSeal: 0, sealAmount: 0, breakTimes: 0,
      industry: '其他', stat: null, src: 'ths'
    };
  };
  const pool = [mk('600001', '甲', 3), mk('600002', '乙', 2), mk('600003', '丙', 1)];
  const r = E.shortPool(pool, { heightCap: 6 });
  ok('降级源不判龙一/跟风位次',
    !r.list.some((x) => x.tags.indexOf('龙一') >= 0 || x.tags.indexOf('跟风') >= 0),
    r.list.map((x) => x.tags.join('/')));
  ok('降级源位次给中性分 12', r.list.every((x) => x.parts.sector === 12),
    r.list.map((x) => x.parts.sector));
  ok('降级源 2 板不按跟风晋级拉黑',
    !r.list.some((x) => (x.tags || []).indexOf('黑名单') >= 0),
    r.list.map((x) => (x.tags || []).join('/')));
  ok('降级源首板只标注不拉黑',
    r.list.filter((x) => x.code === '600003')[0].flags.join('').indexOf('人工确认') >= 0,
    r.list.filter((x) => x.code === '600003')[0].flags);
}

group('3. 波段月线资金流');

/** 确定性伪随机：测试不能因为 Math.random() 抖动而偶发失败 */
let __seed = 20261119;
function rnd() {
  __seed = (__seed * 1103515245 + 12345) & 0x7FFFFFFF;
  return __seed / 0x7FFFFFFF;
}

function makeBars(opts) {
  const o = Object.assign({
    n: 400, start: 100, dailyDrift: 0.0006, volBase: 1e6,
    volTrend: 1.0,          // 近期放量倍数（作用于最后约 5 个月）
    lastPct: -1.5,          // 最后一根涨跌幅
    lastVolMul: 0.5,        // 最后一根缩量倍数
    pctAt: null             // 自定义每日涨跌幅函数 (i, n) => pct
  }, opts || {});

  const bars = [];
  const d = new Date(2024, 10, 1);
  let price = o.start;
  for (let i = 0; i < o.n; i++) {
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    const dateStr = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const open = price;
    let pct = o.pctAt ? o.pctAt(i, o.n) : o.dailyDrift * 100;
    if (i === o.n - 1 && o.lastPct != null) pct = o.lastPct;
    const close = +(open * (1 + pct / 100)).toFixed(2);
    const late = i > o.n - 110 ? o.volTrend : 1;
    const vol = o.volBase * late * (0.95 + rnd() * 0.1) *
      (i === o.n - 1 ? o.lastVolMul : 1);
    bars.push({
      date: dateStr,
      open: +open.toFixed(2),
      close: close,
      high: +(Math.max(open, close) * 1.005).toFixed(2),
      low: +(Math.min(open, close) * 0.995).toFixed(2),
      vol: Math.round(vol)
    });
    price = close;
    d.setDate(d.getDate() + 1);
  }
  return bars;
}

/** 横盘 → 缓涨 → 今日缩量小阴，且 15 天前有涨停（典型波段买点形态） */
function swingShape(i, n) {
  if (i === n - 15) return 10;          // 前有涨停
  if (i < n * 0.55) return 0.05;        // 前段横盘
  return 0.12;                          // 后段缓涨
}

{
  // A：月线堆量 + 缩量小阴回踩（应成立）
  const good = makeBars({ volTrend: 2.2, lastPct: -1.2, lastVolMul: 0.45, pctAt: swingShape });
  const ra = E.analyzeSwing(good);
  ok('A 月线堆量被识别（≥4 个月）', ra.heapMonths >= 4, ra.heapMonths);
  ok('A 6 个月涨幅 ≤50%', ra.gather <= 50, ra.gather.toFixed(1) + '%');
  ok('A 判定为可买点', ra.buyReady === true,
    { ready: ra.buyReady, cond: ra.conditions, pct: ra.todayPct.toFixed(2) });

  // B：同样形态但今天大跌 -8%（破位，不能算买点）
  const broke = makeBars({ volTrend: 2.2, lastPct: -8, lastVolMul: 0.45, pctAt: swingShape });
  const rb = E.analyzeSwing(broke);
  ok('B 破位大阴不算买点', rb.buyReady === false,
    { ready: rb.buyReady, pct: rb.todayPct.toFixed(2), steady: rb.conditions.steady });

  // C：翻倍股不能进波段池
  const doubled = makeBars({ dailyDrift: 0.004, volTrend: 2.2, lastPct: -1, lastVolMul: 0.45 });
  const rc = E.analyzeSwing(doubled);
  ok('C 翻倍股月线堆量判定失效', rc.conditions.heap === false,
    { gather: rc.gather.toFixed(1) + '%', heap: rc.conditions.heap });

  // D：放量阳线不触发「买阴线」
  const upDay = makeBars({ volTrend: 2.2, lastPct: 3.5, lastVolMul: 0.45, pctAt: swingShape });
  const rd = E.analyzeSwing(upDay);
  ok('D 阳线不触发买阴线', rd.buyReady === false, { yin: rd.conditions.yin });

  // E：当月不完整时，月线堆量仍应正常识别（回归测试）
  const partial = makeBars({ n: 401, volTrend: 2.2, lastPct: -1.0, lastVolMul: 0.5, pctAt: swingShape });
  const re = E.analyzeSwing(partial);
  const lastMonth = re.months[re.months.length - 1];
  ok('E 当月不完整也能判断堆量', re.heapMonths >= 3,
    { heapMonths: re.heapMonths, lastMonthDays: lastMonth.days });
}

/* 2026-11-29 波段买点 v2（R-L3B-04~06，tools/research-swing.js 回测证据）：
   周线多头回踩 / 强趋势回踩 / 平台突破。夹具用 pctAt 精确摆形状。 */
{
  /* H4 周线多头回踩：缓涨抬升 MA20 → 放量 +0.2% → 阴 -1.5% → 缩量阴 -0.8%
     （三日回撤 ≈2.3%，量 1.5→1.2→0.8 单调缩，全程 MA20 上方）——
     确定性构造，不用 makeBars 的随机量抖动（量单调缩条件会被噪声打翻） */
  {
    /* 形态：120 日平台 → 10 天陡拉 +12%（MA20 远在价格下方）→ 峰后两天
       -1.5%/-1.0% 回撤 2.5%、量 1.5→1.2→0.8 单调缩 */
    const h4bars = [];
    let p = 10;
    for (let i = 0; i < 300; i++) {
      let pct = 0.0, vol = 1e6;
      if (i >= 287 && i <= 296) { pct = 1.2; vol = 1.2e6; }
      if (i === 297) { pct = 0.3; vol = 1.5e6; }
      if (i === 298) { pct = -1.5; vol = 1.2e6; }
      if (i === 299) { pct = -1.0; vol = 0.8e6; }
      const close = +(p * (1 + pct / 100)).toFixed(2);
      h4bars.push({ date: 'd' + String(i).padStart(3, '0'), open: p, close: close,
        high: Math.max(p, close) * 1.002, low: Math.min(p, close) * 0.998, vol: vol });
      p = close;
    }
    const r4 = E.analyzeSwing(h4bars);
    ok('v2 周线多头回踩被识别（缓涨后缩量连阴回踩 MA20 上方）',
      r4.pb && r4.pb.weeklyPullback === true,
      r4.pb && JSON.stringify(r4.pb));
  }

  /* H1 强趋势回踩：0.3%/日 涨 295 天（远创 120 日高，高点落在最近 60 日内）
     → 最后 5 天 -1.0%/day 回撤 ≈4.9% 至 MA20 上方 + 缩量 0.5× */
  {
    const h1bars = [];
    let p = 10;
    for (let i = 0; i < 300; i++) {
      let pct = 0.3, vol = 1e6;
      if (i >= 295) { pct = -1.0; }
      if (i === 299) { vol = 0.4e6; }
      const close = +(p * (1 + pct / 100)).toFixed(2);
      h1bars.push({ date: 'e' + String(i).padStart(3, '0'), open: p, close: close,
        high: Math.max(p, close) * 1.002, low: Math.min(p, close) * 0.998, vol: vol });
      p = close;
    }
    const r1p = E.analyzeSwing(h1bars);
    ok('v2 强趋势回踩被识别（120日新高后缩量回撤至 MA20 上方）',
      r1p.pb && r1p.pb.pullback === true,
      r1p.pb && JSON.stringify(r1p.pb));
  }

  /* H2 平台突破：60 日窄幅平台 → 今日 2 倍量长阳破平台顶 */
  const platform = makeBars({
    n: 300, lastPct: 5.5, lastVolMul: 3.2,
    pctAt: (i, n) => (i < n - 1 ? (i % 2 === 0 ? 0.3 : -0.3) : 5.5)
  });
  const r2b = E.analyzeSwing(platform);
  ok('v2 平台突破被识别（窄平台 + 2倍量长阳破 60 日高）',
    r2b.pb && r2b.pb.breakout === true,
    r2b.pb && { pct: r2b.todayPct });

  /* 三个信号不应同时恒真：旧 buyReady 语义不受影响（回归） */
  const ra = E.analyzeSwing(makeBars({ volTrend: 2.2, lastPct: -1.2, lastVolMul: 0.45, pctAt: swingShape }));
  ok('v2 不影响旧 buyReady 判定（字段与语义保留）',
    ra.buyReady === true && typeof ra.pbBuyReady === 'boolean',
    { ready: ra.buyReady, pb: ra.pbBuyReady });
}

/* =========================================================
 * 4. 买点识别
 * =======================================================*/
group('4. 买点识别');
{
  // 低位：先跌 30% 再横盘，今日放量涨停
  const lowBars = makeBars({
    n: 160, lastPct: 9.9, lastVolMul: 3.0,
    pctAt: (i, n) => (i < n * 0.7 ? -0.25 : 0.05)
  });
  const sig = E.detectSignals(lowBars, {});
  ok('低位放量涨停被识别', sig.some((s) => /低位放量涨停/.test(s.type)), sig.map((s) => s.type));

  // 高位：持续上涨后放量滞涨
  const riskBars = makeBars({ n: 160, dailyDrift: 0.003, lastPct: 0.4, lastVolMul: 2.4 });
  // 涨停阈值按板块：300/688 是 20%，主板 10%
  const lowBars300 = makeBars({
    n: 160, lastPct: 9.9, lastVolMul: 3.0,
    pctAt: (i, n) => (i < n * 0.7 ? -0.6 : 0.05)
  });
  ok('创业板 +10% 不算涨停',
    !E.detectSignals(lowBars300, { code: '300001' }).some((x) => /低位放量涨停/.test(x.type)),
    E.detectSignals(lowBars300, { code: '300001' }).map((x) => x.type));

  const limBars300 = makeBars({
    n: 160, lastPct: 19.7, lastVolMul: 3.0,
    pctAt: (i, n) => (i < n * 0.7 ? -0.6 : 0.05)
  });
  ok('创业板 +20% 才判低位放量涨停',
    E.detectSignals(limBars300, { code: '300001' }).some((x) => /低位放量涨停/.test(x.type)),
    E.detectSignals(limBars300, { code: '300001' }).map((x) => x.type));

  const sig2 = E.detectSignals(riskBars, {});
  ok('高位放量滞涨给出风险信号', sig2.some((s) => s.level === 'risk'), sig2.map((s) => s.type));
}

/* =========================================================
 * 5. 仓位与止损
 * =======================================================*/
group('5. 风控层');
{
  const em = { phaseKey: 'main', maxPosition: 20, firstPosition: 10 };
  const capped = E.plan({ phaseKey: 'main', score: 90, emotion: em });
  ok('退潮后的实际上限覆盖基础相位50%', capped.suggested <= 20 && capped.phaseCap === 20, capped);
  const remain = E.plan({ phaseKey: 'main', score: 90, emotion: em, currentWeight: 19 });
  ok('已有19%持仓、总上限20%时只能新增1%', remain.suggested === 1, remain);
  const full = E.plan({ phaseKey: 'main', score: 90, emotion: em, currentWeight: 20 });
  ok('满额时首仓与金额一起归零', full.suggested === 0 && full.firstEntry === 0 && full.amount === 0, full);
  const noFirst = E.plan({ phaseKey: 'main', score: 90, emotion: { maxPosition: 10, firstPosition: 0 } });
  ok('首仓0不被默认10覆盖', noFirst.firstEntry === 0 && noFirst.suggested === 0, noFirst);
  const single = E.plan({ phaseKey: 'trial', score: 90, stockWeight: 19, currentWeight: 19 });
  ok('单只已有仓位也扣减可加额度', single.suggested === 1, single);
  const existingRisk = E.plan({ phaseKey: 'main', score: 90, stockWeight: 30, currentWeight: 30 });
  ok('加仓后同股总风险仍在2%预算内', existingRisk.suggested === 3 &&
    (30 + existingRisk.suggested) * 6 / 100 <= 2, existingRisk);
  const noRisk = E.plan({ stopPct: 0, score: 90 });
  ok('止损0不能转为无限风险额度', noRisk.suggested === 0 && Number.isFinite(noRisk.riskCap), noRisk);
  [NaN, Infinity, -100].forEach(capital => {
    const bad = E.plan({ capital });
    ok('非法资金不生成金额 ' + capital, bad.suggested === 0 && bad.amount === 0, bad);
  });
  const rounding = E.plan({ phaseKey: 'main', stopPct: 7.1, riskBudgetPct: 2, score: 90 });
  ok('取整后仍不超过风险预算', rounding.suggested * 7.1 / 100 <= 2, rounding);
  const candidate = { score: 90, isLeader: true, relay: 'ok', flags: [] };
  const bars = Array.from({ length: 30 }, (_, i) => ({
    date: '2026-11-' + String(i + 1).padStart(2, '0'), open: 10, close: 10, high: 10.1, low: 9.9, vol: 1000
  }));
  [
    { emotion: { phaseKey: 'freeze', maxPosition: 0, firstPosition: 0 } },
    { emotion: { phaseKey: 'peak', maxPosition: 30, firstPosition: 10 } },
    { emotion: em, stale: true },
    { emotion: em, quoteMissing: true },
    { emotion: em, preopen: true },
    { emotion: Object.assign({}, em, { dataIncomplete: true }) },
    { emotion: em, poolItem: Object.assign({}, candidate, { relay: 'ceiling' }) },
    { emotion: em, poolItem: Object.assign({}, candidate, { isLeader: false, score: 60 }) }
  ].forEach((context, i) => {
    const a = E.analyzeStock(bars, { price: 10 }, Object.assign({ poolItem: candidate }, context));
    ok('不可开仓场景' + i + '结论与金额一致', a.verdict !== 'buy' && a.plan.amount === 0 && a.plan.suggested === 0, a);
  });
  const ice = E.plan({ capital: 100000, phaseKey: 'freeze', score: 90 });
  ok('冰点期建议仓位 0', ice.suggested === 0, ice.suggested);

  const main = E.plan({ capital: 100000, phaseKey: 'main', score: 85, stopPct: 6, riskBudgetPct: 2 });
  ok('主升+高分 → 仓位被风险预算约束到 33%', main.suggested <= 34, main.suggested);
  ok('首仓不超过建议仓位', main.firstEntry <= main.suggested, main.firstEntry + '/' + main.suggested);
  ok('单笔风险 = 总资金 2%', main.singleRisk === 2000, main.singleRisk);

  const exMain = E.exits(10, { code: '600001' });
  const exGem = E.exits(10, { code: '300001' });
  ok('主板第一目标 = 一个 10% 板', Math.abs(exMain.target1 - 11) < 0.011, exMain.target1);
  ok('创业板第一目标 = 一个 20% 板', Math.abs(exGem.target1 - 12) < 0.011, exGem.target1);

  const veto = E.plan({ capital: 100000, phaseKey: 'main', score: 80, veto: true });
  ok('否决标的仓位强制 0', veto.suggested === 0, veto.suggested);

  const ex = E.exits(10, { stopPct: 6 });
  ok('止损价 = 9.40', ex.stop === 9.4, ex.stop);
  ok('保本价在成本上方', ex.breakeven > 10, ex.breakeven);

  /* 2026-11-28 回归:双边吃最低佣金时,保本价必须覆盖两侧 min
     (旧 withMin 分支漏了卖出侧,100 股 20 元的仓低估约 0.045 元/股) */
  require(path.join(web, 'portfolio.js'));
  const P = YB.pf.breakevenPrice(20, 100,
    { key: 't', commission: 0.00025, min: 5, stamp: 0.0005, transfer: 0.00001 });
  const trueMin = (20 * (1 + 0.00001) + 2 * 5 / 100) / (1 - 0.0005 - 0.00001);
  ok('保本价覆盖双边最低佣金(≈20.111)', Math.abs(P - trueMin) < 0.005 && P > 20.10, P);
}

group('5. 核心风险、成交与分布确认');
{
  const now = Date.parse('2026-12-01T13:34:00+08:00');
  const ctx = { asOf: '2026-12-01', nowMs: now };
  const quote = { code: '600001', name: '核心', price: 10, pct: 0, prevClose: 10,
    open: 10, high: 10.1, low: 9.9, time: '2026-12-01 13:34:00' };
  const q = extra => Object.assign({}, quote, extra);
  ok('东八区日期与盘中报价均新鲜', E.quoteStatus(quote, ctx).fresh);
  ok('旧报价与未来报价拒绝确认', !E.quoteStatus(q({ time: '2026-12-01 13:30:00' }), ctx).fresh &&
    !E.quoteStatus(q({ time: '2026-12-01 13:36:00' }), ctx).fresh);
  ok('午休11:30报价可用', E.quoteStatus(q({ time: '2026-12-01 11:30:00' }), Object.assign({}, ctx, {
    nowMs: Date.parse('2026-12-01T12:20:00+08:00') })).fresh);
  ok('隔日旧收盘不能作为今日实时行情', !E.quoteStatus(q({ time: '2026-11-30 15:00:00' }), ctx).fresh);
  ok('两条主线不同题材不判同线', !E.sameTheme({ industry: '机器人', mainSector: true }, { industry: '算力', mainSector: true }));
  ok('旧嵌套推断不再作为同题材证据', !E.sameTheme({ industry: '人形机器人' }, { industry: '机器人' }, { 人形机器人: '机器人' }));
  ok('未知行业之间不能互相充当同线证据', !E.sameTheme({ industry: '其他' }, { industry: '其他' }));
  const anchors = [{ code: '600001', name: '旧核心', industry: '机器人' }, { code: '600002', name: '伴生', industry: '设备' }];
  const qs = { '600001': q({ price: 9, pct: -10, low: 9, high: 9.5, open: 9 }),
    '600002': q({ code: '600002', price: 9, pct: -10, low: 9, high: 9.5, open: 9 }) };
  const risk = E.anchorRisk(anchors, qs, ctx);
  ok('两个固定旧核心严重下跌暂停短线新增', risk.globalPause && risk.level === 'severe');
  ok('重复核心不算两票', !E.anchorRisk([anchors[0], anchors[0]], qs, ctx).globalPause);
  ok('核心报价缺失显示未知而非正常', E.anchorRisk(anchors, {}, ctx).level === 'unknown');
  const tech = E.anchorRisk([{ code: '300001', name: '创业板核心' }], { '300001': q({ code: '300001', pct: -10, price: 9 }) }, ctx);
  ok('20cm股票跌10%仅预警不误判跌停级风险', tech.level === 'warning');
  ok('ST按5%制度触发严重风险', E.anchorRisk([{ code: '600001', name: 'ST核心' }], { '600001': q({ name: 'ST核心', pct: -5, price: 9.5 }) }, ctx).level === 'severe');
  const ex = E.executionState(quote, ctx);
  ok('未触板且字段齐全可确认当前成交状态', ex.state === 'confirmed');
  const locked = q({ price: 11, pct: 10, open: 11, high: 11, low: 11 });
  ok('一字板保留强势但成交状态锁定', E.executionState(locked, ctx).state === 'locked');
  const opened = q({ price: 10.5, pct: 5, open: 10.4, high: 11, low: 10.3 });
  ok('开板本身不自动确认承接', E.executionState(opened, ctx).state === 'opened-unconfirmed');
  ok('数据缺字段保持未知', E.executionState(q({ time: '' }), ctx).state === 'unknown');
  const minutes = Array.from({ length: 6 }, (_, i) => ({ t: 809 + i, price: 10.4 + i * 0.02, avg: 10.3 }));
  minutes.date = ctx.asOf;
  const proof = E.executionProof(minutes, opened, ctx);
  ok('同日同步分时在均价上方且风险合格才形成承接证据', proof && proof.riskPct > 0);
  ok('有效承接证据可确认开板现价', E.executionState(opened, Object.assign({}, ctx, { proof })).state === 'confirmed');
  const barsForEntry = Array.from({ length: 30 }, (_, i) => ({ date: '2026-10-' + String(i + 1).padStart(2, '0'),
    open: 10.5, close: 10.5, high: 10.6, low: 10.3, vol: 100000 }));
  const liveTime = E.cstDateStr() + ' ' + new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 19);
  const detail = E.analyzeStock(barsForEntry, Object.assign({}, opened, { time: liveTime }), { code: quote.code,
    executionProof: Object.assign({}, proof, { date: E.cstDateStr(), quoteTime: liveTime }) });
  ok('详情实际止损使用通过核验的开板结构', detail.plan.stopPrice === proof.stopPrice && detail.plan.stopBasis.includes('分时'));
  ok('报价变化不能沿用旧承接证据', E.executionState(q({ price: 10.49, pct: 4.9, open: 10.4, high: 11, low: 10.3 }), Object.assign({}, ctx, { proof })).state !== 'confirmed');
  const noDate = minutes.slice();
  ok('无分时日期不伪造当日承接', !E.executionProof(noDate, opened, ctx));
  const stats = E.premiumStats(Array.from({ length: 20 }, (_, i) => q({ code: String(i), pct: i < 11 ? -1 : 2 })), Object.assign({}, ctx, { expected: 20 }));
  const split = E.premiumState(stats, ctx);
  ok('均值别名一致且覆盖完整', stats.avg === stats.avgPct && stats.complete);
  ok('均值正而中位负、翻红不足半数识别分化', split.state === 'split' && split.pause);
  ok('缺报价不能将分化样本冒充全池结论', !E.premiumState(E.premiumStats(Array.from({ length: 20 }, () => q({ pct: -1 })), Object.assign({}, ctx, { expected: 21 }))).pause);
  const evidence = { source: 'crowd-2017-2026', date: ctx.asOf, complete: true,
    leaderProxy: 'previousHighestBoard', companionProxy: 'previousSecondBoard', leaderPct: -5, marketEqualPct: 1.2 };
  ok('条件证据只在原样本定义齐全时展示', E.companionEvidence(evidence, ctx.asOf).includes('不代表后续买入收益'));
  ok('市场下跌或趋势核心不能套用伴生67%', !E.companionEvidence(Object.assign({}, evidence, { marketEqualPct: -1 }), ctx.asOf) &&
    !E.companionEvidence(Object.assign({}, evidence, { leaderProxy: 'trendCore' }), ctx.asOf));
  const blockPool = ['A', 'B', 'C'].map(code => ({ code, industry: '算力', conceptDays: 3, boards: 3, amount: 15e8, floatCap: 200e8 }));
  const bctx = { blocks: [{ name: '算力', change: -2, asOf: E.cstDateStr(), observedAt: Date.now() }] };
  const ml = E.rankMainlines(blockPool, bctx).map['算力'];
  ok('主线身份保留同时标记整体走弱', ml.isMainline && ml.breadth.pause && ml.breadth.scope === 'concept-index');
  ok('热点成员不能冒充全板块广度', E.rankMainlines(blockPool, { extras: [{ industry: '算力', pct: 10 }] }).map['算力'].breadth.state === 'unknown');
  ok('旧概念涨幅不用于当前确认', E.rankMainlines(blockPool, { blocks: [{ name: '算力', change: 2, asOf: '2026-01-01', observedAt: Date.now() }] }).map['算力'].breadth.state === 'unknown');
  const indMap = E.rankMainlines([{ code: '600002', hybk: '有色', industry: '有色', boards: 2, amount: 2e8, floatCap: 100e8 }],
    { blocks: bctx.blocks }).map;
  ok('行业口径分组不伪造题材整体涨幅（不能因此永久阻断买入）',
    indMap['行业 · 有色'] && indMap['行业 · 有色'].breadth === null,
    indMap['行业 · 有色'] && indMap['行业 · 有色'].breadth);
  const gateCtx = Object.assign({}, ctx, { execution: ex });
  const item = { code: '600003', industry: '算力', score: 80, relay: 'ok', tags: [] };
  const em = { phaseKey: 'main', maxPosition: 50, firstPosition: 20 };
  ok('核心同步受损优先于高评分', E.entryDecision(item, em, Object.assign({}, gateCtx, { anchorRisk: risk })).verdict === 'watch');
  ok('单核心受损仅约束同组与同题材', E.entryDecision(item, em, Object.assign({}, gateCtx, {
    anchorRisk: E.anchorRisk([anchors[0]], qs, ctx) })).verdict === 'buy');
  ok('题材整体弱时高评分等待扩散', E.entryDecision(Object.assign({}, item, { sectorBreadth: ml.breadth }), em, gateCtx).text === '等待扩散');
  ok('分布恶化不加退潮票但独立阻止新增', E.entryDecision(item, em, Object.assign({}, gateCtx, { premiumState: split })).text === '等待赚钱效应');
}

group('6. 标签语义与共享形态');
{
  const combined=E.plan({capital:100000,phaseKey:'main',score:90,stopPct:6,currentPlannedRisk:2700});
  ok('账户只剩300元计划风险时新增模拟预算不超过5%',combined.suggested<=5&&combined.riskRemaining===300);
  const fullRisk=E.plan({capital:100000,phaseKey:'main',score:90,currentPlannedRisk:3100});
  ok('账户计划风险超3%时即使总仓尚有余额也停止新增',fullRisk.suggested===0&&/3%/.test(fullRisk.note));
  const mixed=E.prioritizedSignals([{type:'正向形态',level:'observe',stars:3},
    {type:'断板首日',level:'risk',stars:1}]);
  ok('低星风险不能被高星观察形态遮住',mixed[0].type==='断板首日');
  ok('洗盘展示名只描述量价事实',E.labelInfo('主力洗盘').label==='拉升后缩量回撤');
  ok('黑名单明确属于策略风险约束',E.labelInfo('黑名单').group==='risk'&&/策略/.test(E.labelInfo('黑名单').label));
  const bars=Array.from({length:180},(_,i)=>({date:'d'+i,open:10,close:10,high:10.1,low:9.9,vol:1000}));
  bars[175]=Object.assign({},bars[175],{open:10,close:11,high:11.01,low:9.99,vol:4000});
  for(let i=176;i<180;i++)bars[i]=Object.assign({},bars[i],{open:11,close:11,high:11.01,low:10.99,vol:500});
  const gem=E.swingPatterns(bars,'300001'),main=E.swingPatterns(bars,'600001');
  ok('创业板普通10%长阳不能标涨停后横盘',!gem.limitBase);
  ok('同一段主板涨停后横盘可以被识别',main.limitBase);
  const sameDay=bars.slice();sameDay[179]=Object.assign({},sameDay[179],{close:12.1,high:12.11,vol:100});
  ok('涨停当日不能立即标涨停后横盘',!E.swingPatterns(sameDay,'600001').limitBase);
  ok('120根历史不足完整60×120新高窗口时不造强趋势标签',!E.swingPatterns(bars.slice(-130),'600001').pullback);
  const a=E.analyzeSwing(bars,'600001');
  ok('App与研究复用同一形态判定',JSON.stringify(a.pb)===JSON.stringify(main));
  const x={code:'600001',name:'普通股',boards:1,floatCap:30e8,turnover:5,firstSeal:0,
    sealAmount:1e7,industry:'测试',amount:1e8};
  const item=E.shortPool([x],{leader:{code:'other'}}).list[0];
  ok('缺首封时间不给早盘封板分',item.parts.time===0);
  const text=E.evidenceText('老龙反抽','中性');
  ok('证据带日期数成本和执行口径',/次日开盘/.test(text)&&/成本30bp/.test(text)&&/日/.test(text));
  ok('撤下旧小样本90%必胜暗示',!text.includes('90%')&&!text.includes('★'));
  const index=E.analyzeStock(bars,{price:11,pct:0},{code:'sh000001',isIndex:true});
  ok('指数综合分析链路透传isIndex',index.signals.every(s=>!['低位放量涨停','龙头首阴','老龙反抽','断板首日'].includes(s.type)));
  const combo=Array.from({length:40},(_,i)=>({date:'d'+i,open:10,close:10,high:10.1,low:9.9,vol:1000}));
  combo[38]={date:'d38',open:10,close:11,high:11,low:10,vol:10000};
  combo[39]={date:'d39',open:11,close:11.1,high:11.2,low:11,vol:1000};
  const evaluated=E.analyzeStock(combo,{price:11.1,pct:.9},{code:'600001',
    poolItem:{score:90,isLeader:true,flags:[],tags:[],relay:'ok'},
    emotion:{phaseKey:'main',maxPosition:50,firstPosition:20},execution:{state:'confirmed',text:'已确认'}});
  ok('真实分析同时含高星观察与低星风险',evaluated.signals.some(s=>s.type==='分歧转一致')&&evaluated.signals.some(s=>s.type==='断板首日'));
  ok('真实分析保留低星风险理由与零新增',evaluated.reasons.some(r=>/风险信号.*断板首日/.test(r))&&evaluated.plan.suggested===0);
}

group('多板块与异动参考的证据边界');
{
  const member=name=>({name,source:'ths-block-top',scope:'limit-up-sample',asOf:'2026-12-03',observedAt:Date.now(),days:3});
  const a={code:'600111',industry:'A概念',hybk:'有色',concepts:[member('A概念'),member('B概念'),member('A概念')],boards:2,amount:20e8,floatCap:200e8,sealAmount:2e8,turnover:8,pct:10,firstSeal:94500,name:'甲'};
  const b={...a,code:'600222',industry:'B概念',hybk:'设备',concepts:[member('B概念')]};
  const groups=E.buildSectors([a,a,b]);
  ok('各板块内按代码去重，第二概念与原行业均可查',groups['A概念'].length===1&&groups['B概念'].length===2&&groups['行业 · 有色'].length===1);
  const ml=E.rankMainlines([a,a,b],{});
  ok('主线家数不因源重复而翻倍',ml.map['A概念'].count===1&&ml.map['B概念'].count===2);
  ok('板块详情能找到第二概念成员，补充列表不重复',E.sectorDetail('B概念',[a,b],[a,b]).count===2);
  ok('主展示不同仍能识别共享第二题材风险',E.sameTheme(a,b));
  ok('不同来源命名空间相同文字不视为已验证同题材',!E.sameTheme(a,{industry:'A概念'}));
  ok('源没有代码成员证据时不接受随意概念数组',E.conceptsOf({concepts:[{name:'随意概念'}]}).length===0);
  const base=E.shortPool([a,b],{heightCap:5}), enlarged=E.shortPool([a,{...b,concepts:[member('B概念'),member('C概念')]}],{heightCap:5});
  ok('增加第二题材不会按最有利板块自动抬高主评分',base.list.find(x=>x.code===a.code).score===enlarged.list.find(x=>x.code===a.code).score);
  const days=Array.from({length:35},(_,i)=>new Date(Date.UTC(2026,9,i+1)).toISOString().slice(0,10));
  const stock=days.map(date=>({date,close:10})), idx=days.map(date=>({date,close:100}));
  const end=days.length-1; stock[end].close=12.2; idx[end].close=103;
  const ctx={adjustment:'qfq',benchmarkCode:'sh000002',benchmarkBars:idx,asOf:days[end]};
  const r=E.alertRoom(stock,'600111',ctx);
  ok('股票涨22%指数涨3%时偏离为19%而非22%',Math.abs(r.gain3-.22)<1e-9&&Math.abs(r.dev3-.19)<1e-9&&!r.upperCrossed&&r.near3);
  const noIndex=E.alertRoom(stock,'600111',{adjustment:'qfq'});
  ok('基准缺失只保留价格涨幅，不断言异动或严重状态',noIndex.state==='unknown'&&noIndex.dev3===null&&noIndex.gain3>.21&&noIndex.severe===null);
  ok('错用上证综指不能冒充上证A股基准',E.alertRoom(stock,'600111',{...ctx,benchmarkCode:'sh000001'}).state==='unknown');
  ok('创业板与科创板基准分别配置',E.alertRule('300001').benchmarkCode==='sz399102'&&E.alertRule('688001').benchmarkCode==='sh000688');
  ok('深市主板使用深证A股而非深成指',E.alertRule('000001').benchmarkCode==='sz399107');
  const missing=idx.filter((_,i)=>i!==end-1);
  ok('窗口基准日期缺失不使用错位指数',E.alertRoom(stock,'600111',{...ctx,benchmarkBars:missing}).state==='unknown');
  ok('停牌缺少一个市场交易日不跨日凑三根',E.alertRoom(stock.filter((_,i)=>i!==end-1),'600111',ctx).state==='unknown');
  ok('股票与基准截止日不同不生成偏离',E.alertRoom(stock,'600111',{...ctx,benchmarkBars:idx.slice(0,-1)}).state==='unknown');
  ok('复权来源不明不计算监管参考',E.alertRoom(stock,'600111',{...ctx,adjustment:'unadjusted'}).state==='unknown');
  ok('旧日线不能冒充当前交易日参考',E.alertRoom(stock,'600111',{...ctx,asOf:'2026-12-03'}).state==='unknown');
  ok('ST退市和无涨跌幅限制状态不强套普通阈值',E.alertRoom(stock,'600111',{...ctx,name:'ST样本'}).state==='unknown'&&E.alertRoom(stock,'600111',{...ctx,noPriceLimit:true}).state==='unknown');
  ok('北交所未覆盖规则时明确未知',E.alertRoom(stock,'920001',ctx).state==='unknown'&&E.alertRule('920001')===null);
  const duplicate=stock.slice();duplicate[end]={...duplicate[end-1]};
  ok('股票日期重复拒绝计算',E.alertRoom(duplicate,'600111',ctx).state==='unknown');
  const flat=idx.map(b=>({...b,close:100}));
  stock[end].close=12;
  const edge=E.alertRoom(stock,'600111',{...ctx,benchmarkBars:flat});
  ok('20%边界包含浮点误差容忍且不宣称正式认定',edge.upperCrossed&&edge.state==='estimate'&&edge.caveat.includes('公告'));
  stock[end].close=20;
  const severe=E.alertRoom(stock,'600111',{...ctx,benchmarkBars:flat});
  ok('10日100%偏离只提示参考值，不宣称停牌',severe.severe&&Math.abs(severe.dev10-1)<1e-9&&!JSON.stringify(severe).includes('触发停牌'));
  stock[end].close=30;
  ok('30日200%涨幅偏离能够覆盖',Math.abs(E.alertRoom(stock,'600111',{...ctx,benchmarkBars:flat}).dev30-2)<1e-9);
  stock[end].close=5;
  ok('下跌偏离同样提示，不只检查上涨',E.alertRoom(stock,'600111',{...ctx,benchmarkBars:flat}).lowerCrossed);
  const partial=E.alertRoom(stock.slice(-5),'600111',{...ctx,benchmarkBars:flat.slice(-5)});
  ok('长期窗口缺失不返回严重异动正常结论',partial.state==='estimate'&&partial.dev10===null&&partial.severe===null);
  const mins=Array.from({length:30},(_,i)=>({t:570+i,price:10,avg:10}));
  ok('早盘最后30点不能当作尾盘',E.tailStats(mins,r)===null);
  mins.forEach((m,i)=>{m.t=870+i;m.price=10-i*.01;});
  ok('只有原始涨幅没有偏离证据不能叫近线回落',E.tailStats(mins,{dev3:.195,line3:.20}).kind!=='近线回落');
}

{
  const member=name=>({name,source:'ths-block-top',scope:'limit-up-sample',asOf:'2026-12-03',observedAt:Date.now()});
  const item={code:'600111',industry:'A',hybk:'行业甲',concepts:[member('A'),member('共用')],score:90,relay:'ok',tags:[]};
  const anchor={code:'600222',industry:'B',hybk:'行业乙',concepts:[member('B'),member('共用')]};
  const verdict=E.entryDecision(item,{phaseKey:'main',maxPosition:50,firstPosition:20},
    {anchorRisk:{affected:[anchor],text:'第二题材核心受损'},execution:{state:'confirmed'}});
  ok('共享第二题材的核心受损实际阻断新增，不仅展示关联',verdict.verdict==='watch'&&verdict.text==='核心受损');
  const old=[0,1,2,3].map(i=>({date:'2026-06-'+String(20+i),close:10+i}));
  const r=E.alertRoom(old,'600111',{adjustment:'qfq',benchmarkCode:'sh000002',benchmarkBars:old});
  ok('规则生效前历史不能套现行阈值结论',r.state==='unknown'&&r.reason.includes('规则版本'));
}

{
  const m={name:'设备',source:'ths-block-top',scope:'limit-up-sample',asOf:'2026-12-03',observedAt:Date.now()};
  const x={code:'600111',industry:'设备',hybk:'设备',concepts:[m],boards:2};
  const groups=E.buildSectors([x]);
  ok('同名行业与概念使用不同分组，原行业不冒充概念成员',groups['设备'].length===1&&groups['行业 · 设备'].length===1&&E.primarySector(x)==='设备');
  const dates=['2026-11-30','2026-12-01','2026-12-02','2026-12-03'],bars=dates.map(date=>({date,close:10}));
  const r=E.alertRoom(bars,'600111',{adjustment:'qfq',benchmarkCode:'sh000002',benchmarkBars:bars,quoteTime:'2026-12-03 10:30:00'});
  ok('盘中与收盘参考状态明确区分',r.state==='estimate'&&r.provisional&&r.quoteTime.includes('10:30'));
}

console.log('\n────────────────────────');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
