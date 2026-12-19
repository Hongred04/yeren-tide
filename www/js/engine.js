/* ============================================================
 * 野人量化 · 核心模型
 *
 * 全部规则来自《全能野人交易方法完整总结》，注释中标注章节出处。
 * 模型分四层（对应文档「体系总纲」的三步 + 预期管理）：
 *   L1 情绪周期   → 择时，决定能不能做、该用多少仓位
 *   L2 量能资金   → 量在价先，判断资金真假
 *   L3 选股/买点  → 短线情绪流 + 波段月线流，两套池子
 *   L4 风控       → 试错仓、止损、黑名单，硬约束
 *
 * 免责：本模型为规则化归纳，非投资建议。
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("engine",["util"]);

  const U = YB.util;
  const { norm, clamp, num } = U;

  // 只有逐代码命中的源记录才能成为题材归属；行业与题材分别保留。
  function conceptsOf(x) {
    const seen = new Set();
    return (Array.isArray(x && x.concepts) ? x.concepts : []).filter(function (c) {
      if (!c || !c.name || c.source !== 'ths-block-top' || c.scope !== 'limit-up-sample' ||
          !/^\d{4}-\d\d-\d\d$/.test(c.asOf || '') || !(c.observedAt > 0) || seen.has(c.name)) return false;
      seen.add(c.name); return true;
    });
  }
  function originalIndustry(x) { return x && (x.hybk || (!conceptsOf(x).length && x.industry)) || ''; }
  function industrySector(x) {
    const ind=originalIndustry(x);
    // 新记录明确区分同名行业与概念；旧历史字符串仅保留为旧口径。
    return ind && ind!=='其他' ? (x.hybk ? '行业 · '+ind : ind) : '';
  }
  function primarySector(x) {
    return conceptsOf(x).some(c=>c.name===x.industry) ? x.industry : industrySector(x) || '其他';
  }
  function sectorNames(x) {
    const names = conceptsOf(x).map(c => c.name), ind = industrySector(x);
    if (ind && names.indexOf(ind) < 0) names.push(ind);
    return names.length ? names : ['其他'];
  }
  function themeKeys(x) {
    const keys = conceptsOf(x).map(c => 'concept:' + c.name), ind = originalIndustry(x);
    if (ind && ind !== '其他') keys.push('industry:' + ind);
    return keys;
  }
  function membershipFields(x) {
    return { industry: x && x.industry || '其他', hybk: originalIndustry(x),
      concepts: conceptsOf(x).map(c => Object.assign({}, c)) };
  }

  /* ==========================================================
   * L1 · 情绪周期引擎（文档第三章）
   * ========================================================== */

  /**
   * 七个分项，权重合计 1.00。每项先归一化到 [0,1]。
   * 归一化区间取自 A 股近年的常识分布，写在参数里便于调参。
   */
  const EMOTION_ITEMS = [
    { key: 'zt',      name: '涨停强度', w: 0.16, range:[12,80], hint: '涨停家数' },
    { key: 'dt',      name: '跌停反向', w: 0.16, range:[0,22], reverse:true, hint: '跌停家数' },
    { key: 'seal',    name: '封板率',   w: 0.12, range:[.55,.88], hint: '封住/曾涨停' },
    { key: 'height',  name: '连板高度', w: 0.10, range:[1,8], hint: '最高连板' },
    { key: 'volume',  name: '量能环比', w: 0.14, range:[.8,1.25], hint: '今日量/5日均量' },
    { key: 'breadth', name: '涨跌比',   w: 0.14, range:[.3,.7], hint: '上涨家数占比' },
    { key: 'premium', name: '昨停溢价', w: 0.18, range:[-3,5], hint: '昨日涨停今日均涨' }
  ];
  EMOTION_ITEMS.forEach(it=>{Object.freeze(it.range);Object.freeze(it);});Object.freeze(EMOTION_ITEMS);

  /**
   * @param {Object} s 市场快照
   *  zt 涨停数 | dt 跌停数 | zb 炸板数 | maxBoard 最高连板
   *  up 上涨家数 | down 下跌家数 | volRatio 量能环比
   *  premium 昨日涨停今日平均涨幅(%) | advanceRate 晋级率
   */
  function emotion(s, opts) {
    const zt = num(s.zt), dt = num(s.dt), zb = num(s.zb);
    const up = num(s.up), down = num(s.down);
    const sealTotal = zt + zb;
    const sealRate = sealTotal > 0 ? zt / sealTotal : 0.5;
    const upRatio = (up + down) > 0 ? up / (up + down) : 0.5;
    const volRatio = num(s.volRatio, 1);
    const premium = (s.premium == null || !isFinite(s.premium)) ? null : s.premium;

    const values={zt,dt,seal:sealRate,height:num(s.maxBoard),volume:volRatio,breadth:upRatio,premium};
    const raw={};EMOTION_ITEMS.forEach(it=>{const value=values[it.key];const ratio=value==null?.5:norm(value,it.range[0],it.range[1]);raw[it.key]=it.reverse?1-ratio:ratio;});

    const items = EMOTION_ITEMS.map((it) => ({
      key: it.key, name: it.name, hint: it.hint, weight: it.w,
      ratio: raw[it.key], score: raw[it.key] * it.w * 100
    }));

    const mes = clamp(Math.round(items.reduce((a, b) => a + b.score, 0)), 0, 100);

    /* --- 阶段判定（文档 3.3）---
     * 主升期不能只看分数：文档对主升的定义是「龙头回封、小弟批量助攻、中军启动」，
     * 对应到数据就是「涨多跌少的普涨」+「昨停还能溢价」。
     * 分数够但结构不支撑时，仍然按试错期对待（控制回撤优先）。
     */
    /* 文档 3.3 对主升期的三个条件是并列的：分数 ≥50、涨跌比 ≥0.5、昨停溢价 >0。
       旧实现漏了分数条件，mes=47 只要普涨就会被判主升、直接给 50% 仓位；
       溢价缺失时也当作「结构支撑」，等于在数据不全时放宽到最高仓位。 */
    const broadStrong = mes >= 50 && upRatio >= 0.50 && premium != null && premium > 0;
    // 冰点按「结构」判，不只看分数：文档说冰点是「情绪与指数双杀，核心股、情绪标都跌停」。
    // 跌停成堆 + 涨停稀少就是这个结构，分数偶尔卡在 32 附近不该被误判成试错期。
    const bloodbath = dt >= 12 && zt <= 25;
    let phase, phaseKey;
    if ((bloodbath && mes < 40) || (dt >= 12 && mes < 32)) { phase = '冰点期'; phaseKey = 'freeze'; }
    else if (mes < 30) { phase = '冰点修复'; phaseKey = 'thaw'; }
    else if (mes < 46) { phase = '试错期'; phaseKey = 'trial'; }
    else if (mes >= 74) { phase = '高潮期'; phaseKey = 'peak'; }
    else if (broadStrong) { phase = '主升期'; phaseKey = 'main'; }
    else { phase = '试错期(结构不足)'; phaseKey = 'trial'; }

    /* 相位锁定（见 stabilizePhase）：转好需两日确认，期间按旧相位给仓位与建议，
       否则「今天分数回升一点」就会把仓位上限抬上去，第二天塌回来。 */
    if (opts && opts.phaseKey && PHASE_NAME[opts.phaseKey] &&
        opts.phaseKey !== phaseKey) {
      phase = PHASE_NAME[opts.phaseKey];
      phaseKey = opts.phaseKey;
    }

    /* --- 退潮预警（文档 3.3 / 3.4）---
     * 「中军负反馈 → 龙头高位滞涨 → 中位股先杀 → 龙头补跌」
     * 用四个结构特征投票，命中 2 项即预警。
     */
    const retreatVotes = [];
    if (zt >= 25 && sealRate < 0.62) retreatVotes.push('涨停多但封不住');
    if (dt >= 8) retreatVotes.push('跌停抬头');
    if (zt >= 45 && num(s.maxBoard) <= 3) retreatVotes.push('高度被压制');
    if (premium != null && premium < 0) retreatVotes.push('昨停今日亏钱');
    const retreatRisk = retreatVotes.length;

    /* --- 高度天花板 ---
     * 取「今日最高板」与「近 5 日最高板峰值」的较大者：
     * 单日断板会把天花板看低，但资金记忆还在，所以要看近期峰值。
     */
    const maxBoardNow = num(s.maxBoard);
    const height5 = num(s.height5, maxBoardNow);
    const heightCap = Math.max(maxBoardNow, height5);
    const heightLabel = heightCap <= 2 ? '极度压制'
      : heightCap <= 3 ? '高度压制'
      : heightCap <= 5 ? '空间尚可' : '空间打开';
    const heightSuppressed = heightCap <= 3;

    /* 普涨但无高度：资金分散在低位轮动，短线反而最难做（11-19 复盘的盘面） */
    const wideButFlat = upRatio >= 0.60 && heightSuppressed;

    const base = POSITION_TABLE[phaseKey];
    let maxPos = base.max, firstPos = base.first;

    // 退潮预警直接压制仓位
    if (retreatRisk >= 2) {
      maxPos = Math.min(maxPos, 20);
      firstPos = Math.min(firstPos, 10);
    }
    if (retreatRisk >= 3) {
      maxPos = Math.min(maxPos, 10);
      firstPos = 0;
    }

    // 高度压制：短线没有参与价值，仓位再压一层
    if (heightCap <= 2) {
      maxPos = Math.min(maxPos, 10);
      firstPos = 0;
    } else if (heightCap <= 3) {
      maxPos = Math.min(maxPos, 20);
      firstPos = Math.min(firstPos, 10);
    }
    // 分布或指数缺失时，默认值只供读数参考，不能据此增加风险。
    if (s.dataIncomplete) {
      maxPos = Math.min(maxPos, 20);
      firstPos = 0;
    }

    return {
      mes, items, phase, phaseKey,
      sealRate, upRatio, volRatio, premium,
      advanceRate: s.advanceRate,
      retreatRisk, retreatVotes,
      advice: PHASE_ADVICE[phaseKey],
      maxPosition: maxPos,
      firstPosition: firstPos,
      dataIncomplete: !!s.dataIncomplete,
      // 高度天花板
      heightCap, heightLabel, heightSuppressed, wideButFlat,
      todayBoard: maxBoardNow, heightPeak5: height5 > 0 ? height5 : null,
      heightAdvice: HEIGHT_ADVICE[heightLabel],
      inputs: { zt, dt, zb, up, down, maxBoard: maxBoardNow }
    };
  }

  /**
   * 高度天花板的分档与操作口径。
   * 来自文档 3.3/3.4 与 2026-11-19 复盘：
   * 「若老龙头无法打开上涨高度，下方接力资金会直接退潮，短线高度最多到 3 板，
   *   3 板以上就没有性价比，资金会停止参与。」
   * 「市场高度被压制在 2-3 板时，短线基本没有参与价值，此时只能聚焦龙头。」
   */
  const HEIGHT_ADVICE = {
    '极度压制': { title: '最高 2 板', text: '暂停新增接力，等高度与承接改善' },
    '高度压制': { title: '天花板 3 板', text: '收紧非核心接力' },
    '空间尚可': { title: '高度 4-5 板', text: '优先核心与容量标的' },
    '空间打开': { title: '高度 6 板以上', text: '仍需确认风险、承接与可成交' }
  };

  /** 各阶段仓位上限（%），文档 3.3 + 第八章 */
  const POSITION_TABLE = {
    freeze: { max: 0,  first: 0  },   // 冰点：空仓
    thaw:   { max: 10, first: 10 },   // 冰点后第3天：可10%试错
    trial:  { max: 20, first: 10 },   // 试错期：小仓反复试错
    main:   { max: 50, first: 20 },   // 主升确认：加重仓
    peak:   { max: 30, first: 10 }    // 高潮：不追高，边打边撤
  };

  /* 展示用相位顺序。风控转换按 POSITION_TABLE 的实际风险上限比较。 */
  const PHASE_ORDER = { freeze: 0, thaw: 1, trial: 2, main: 3, peak: 4 };
  const PHASE_NAME = {
    freeze: '冰点期', thaw: '冰点修复', trial: '试错期', main: '主升期', peak: '高潮期'
  };

  /**
   * 情绪相位稳定器（2026-11-26，参考短线复盘类项目的「两日确认」做法）
   *
   * 输入上一次的锁定记录与本日原始相位，输出该用哪个相位：
   *   · 风险收紧（如 main → peak/trial）→ 立刻生效
   *   · 风险放宽（如 trial/peak → main）→ 第一次只记 pending，第二天同相位才生效
   *   · 同一相位 → 保持（记录首次日期）
   * 这样盘中来回抖动的分数不会把仓位上限一天里改三次。
   */
  function stabilizePhase(prev, cur, today) {
    const key = cur && cur.phaseKey;
    if (!key || !PHASE_ORDER.hasOwnProperty(key)) {
      return { key: prev && prev.key, pending: false, flipped: null };
    }
    if (!prev || !Object.prototype.hasOwnProperty.call(PHASE_ORDER, prev.key)) {
      return { key: key, since: today, pending: false, flipped: null };
    }
    if (prev.key === key) {
      return { key: key, since: prev.since || today, pending: false, flipped: null };
    }
    // 按允许承担的风险比较：主升→高潮是 50%→30% 收紧，必须立即执行。
    const a = POSITION_TABLE[prev.key].max;
    const b = POSITION_TABLE[key].max;
    if (b < a) {
      return { key: key, since: today, pending: false, flipped: 'down' };
    }
    /* 放宽：pending 且是此前交易日记下的同一相位，才确认 */
    const p = prev.pending;
    if (p && p.key === key && p.date && today && p.date < today) {
      return { key: key, since: today, pending: false, flipped: 'up' };
    }
    return {
      key: prev.key, since: prev.since || today,
      pending: true, pendingKey: key, pendingDate: today, flipped: null
    };
  }

  const PHASE_ADVICE = {
    freeze: { title: '空仓等待', text: '情绪与指数双杀，核心股跌停才叫冰点。此时空仓，等新题材。' },
    thaw:   { title: '修复观察', text: '情绪分数较低，按风险纪律观察修复；该分类不代表已到冰点后第3天。' },
    trial:  { title: '小仓试错', text: '只做新题材，反复试错，符合预期才加仓。' },
    main:   { title: '结构较强', text: '广度、溢价与情绪分数满足主升分类，仍需逐股确认风险与成交条件。' },
    peak:   { title: '边打边撤', text: '高位只认一条：滞涨即风险。不加仓，只减仓。' }
  };

  /* ==========================================================
   * L1-B · 两市量能水位（文档 4.4 增量行情 vs 存量行情）
   *
   * 环比（量能比）只告诉你「今天比前几天多还是少」，
   * 不告诉你「这个量级本身够不够支撑指数」。这是两件事，都要看。
   *
   * 刻度基准：上证 3500-3600 点、两市流通市值约 88 万亿（2026-11）。
   * 换手率 = 成交额 / 流通市值，是比绝对金额更稳的口径；
   * 市值大幅变化后需要按换手率重新换算这张表。
   * ========================================================== */
  const VOLUME_BASE_CAP = 88e12;   // 两市流通市值基准（元），用于折算换手率

  const VOLUME_LEVELS = [
    {
      key: 'dry', label: '地量', max: 0.9e12,
      support: '不支撑',
      play: '绝对量能较低，按策略缩小观察范围；不据此排除所有趋势机会'
    },
    {
      key: 'stock', label: '存量', max: 1.2e12,
      support: '不支撑',
      play: '零和博弈，资金被迫抱团。缩量震荡反而好做短线核心'
    },
    {
      key: 'mild', label: '温和', max: 1.5e12,
      support: '勉强支撑',
      play: '按当前刻度量能适中，价格趋势仍需独立判断'
    },
    {
      key: 'add', label: '增量', max: 2.0e12,
      support: '支撑趋势',
      play: '场外资金进场，普涨。情绪题材被瓦解，转做机构方向与大票'
    },
    {
      key: 'strong', label: '强势增量', max: Infinity,
      support: '支撑强势',
      play: '牛市级别的量。做中军与大票，短线性价比反而下降'
    }
  ];

  /**
   * @param {Number} turnover 两市成交额（元）
   * @param {Number} volRatio 今日成交量 / 近5日均量
   */
  function volumeRegime(turnover, volInfo) {
    const t = num(turnover);
    if (t <= 0) return null;

    // 第二参数兼容旧写法（传数字）与新写法（传统计对象）
    const info = (typeof volInfo === 'number') ? { volRatio: volInfo } : (volInfo || {});
    const vr = num(info.volRatio, 1);
    const downDays = num(info.downDays, 0);
    const peakDrawdown = num(info.peakDrawdown, 0);   // 负数：距近 10 日峰值的回撤
    const trend5 = num(info.trend5, 1);
    const ma = info.ma || {};
    const pct = info.pct || {};
    const slope = info.centerSlope;                    // 60 日均量相对 20 日前的变化
    const chg20 = info.priceChg20;                     // 指数近 20 日涨幅

    let lv = VOLUME_LEVELS[VOLUME_LEVELS.length - 1];
    for (let i = 0; i < VOLUME_LEVELS.length; i++) {
      if (t < VOLUME_LEVELS[i].max) { lv = VOLUME_LEVELS[i]; break; }
    }

    /* ---------- 1) 中枢：量能台阶在上移还是下移 ----------
     * 这是最容易被忽略、却最决定性质的维度。
     * 「今日比上周多 10%」在一个持续下移的中枢里毫无意义。
     */
    let centerKey, centerLabel, centerText;
    if (slope == null) {
      centerKey = 'unknown'; centerLabel = '中枢未知';
      centerText = '历史样本不足，无法判断量能中枢方向';
    } else if (slope <= -0.03) {
      centerKey = 'down'; centerLabel = '中枢下移';
      centerText = '60 日均量较 20 日前下降 ' + Math.abs(slope * 100).toFixed(0) +
        '%，量能台阶在下移——场外资金持续离场，这不是一两天的缩量';
    } else if (slope >= 0.03) {
      centerKey = 'up'; centerLabel = '中枢上移';
      centerText = '60 日均量较 20 日前上升 ' + (slope * 100).toFixed(0) +
        '%，增量资金在进场，属于可持续的量';
    } else {
      centerKey = 'flat'; centerLabel = '中枢走平';
      centerText = '60 日均量基本走平，存量资金博弈';
    }

    /* ---------- 2) 位置：今日量在长周期里的分位 ----------
     * 「量比 1.1」和「半年地量」可以是同一天，必须看分位。
     */
    const p120 = pct.p120;
    let posLabel = '';
    let posKey = 'mid';
    if (p120 != null) {
      if (p120 <= 0.25) { posKey = 'low'; posLabel = '地量区'; }
      else if (p120 <= 0.45) { posKey = 'lowmid'; posLabel = '偏低'; }
      else if (p120 >= 0.8) { posKey = 'high'; posLabel = '高位量'; }
      else if (p120 >= 0.6) { posKey = 'highmid'; posLabel = '偏高'; }
      else posLabel = '中位';
    }

    /* ---------- 3) 性质：量价配合 ----------
     * 用「20 日均量 ÷ 60 日均量」代表中期量能方向，「20 日涨幅」代表价格方向。
     * 只用当日量比会被单日脉冲骗，用 20 日才稳定。
     */
    /* 量能方向用「20 日均量 ÷ 120 日均量」——
       用 d20/d60 看不出半年缩量：两个窗口都包含下跌段，比值会互相抵消。
       d20/d120 直接回答「现在的量比半年前少多少」。 */
    const r2060 = (ma.d20 > 0 && ma.d120 > 0) ? ma.d20 / ma.d120
      : (ma.d20 > 0 && ma.d60 > 0) ? ma.d20 / ma.d60 : null;
    let natureKey, natureLabel, natureText;
    if (r2060 == null || chg20 == null) {
      natureKey = 'unknown'; natureLabel = '量价未知';
      natureText = '样本不足，暂不判断量价配合';
    } else {
      const volUp = r2060 >= 1.08;
      const volDown = r2060 <= 0.92;
      const priceUp = chg20 >= 1.5;
      const priceDown = chg20 <= -1.5;

      if (volDown && priceDown) {
        natureKey = 'shrinkDown'; natureLabel = '缩量下跌';
        natureText = '中期成交量与价格同时下降，按策略观察承接；不能由缩量推断无人接盘或何时反转';
      } else if (volDown && priceUp) {
        natureKey = 'shrinkUp'; natureLabel = '缩量上涨';
        natureText = '中期价格上涨、成交量下降，记录为缩量上涨；持续性需由后续走势验证';
      } else if (volUp && priceDown) {
        natureKey = 'expandDown'; natureLabel = '放量下跌';
        natureText = '放量下跌，说明有资金在出。可能是恐慌赶底，也可能是趋势破坏，' +
          '要看后续能否止跌——放量跌之后的第一根缩量阳线才是信号';
      } else if (volUp && priceUp) {
        natureKey = 'expandUp'; natureLabel = '放量上涨';
        natureText = '中期价格与成交量同步上升；量价配合较强，不代表趋势必然持续';
      } else {
        natureKey = 'balance'; natureLabel = '量价平衡';
        natureText = '量能与指数变化都不显著，处于选择方向的僵持阶段';
      }
    }

    /* ---------- 4) 趋势标签：短周期方向 ---------- */
    let trendKey, trendLabel;
    if (peakDrawdown <= -0.15 || downDays >= 3 || trend5 <= 0.90) {
      trendKey = 'retreat'; trendLabel = '短线缩量';
    } else if (peakDrawdown <= -0.08 || downDays >= 2 || trend5 <= 0.95) {
      trendKey = 'weak'; trendLabel = '短线走弱';
    } else if (vr >= 1.12 || trend5 >= 1.08) {
      trendKey = 'expand'; trendLabel = '短线放量';
    } else {
      trendKey = 'flat'; trendLabel = '短线平稳';
    }

    /* 主标签：中枢方向比短线波动更重要，优先显示 */
    const mainLabel = centerKey === 'down' ? centerLabel
      : centerKey === 'up' ? centerLabel
      : (trendKey === 'retreat' || trendKey === 'weak') ? trendLabel : lv.label;

    /* 指数支撑：绝对量够 + 中枢不在下移 + 中期不是缩量下跌。
       中枢数据缺失时（样本不足）不能乐观——用短线趋势兜底，
       宁可判「不支撑」，也不要给一个没有依据的看多结论。 */
    const centerDown = centerKey === 'down' ||
      (centerKey === 'unknown' && (trendKey === 'retreat' || trendKey === 'weak'));
    const canSupportIndex = t >= 1.5e12 && !centerDown && natureKey !== 'shrinkDown';

    /* 打法指引：量价性质决定该做哪一类票，这是野人体系的核心结论 */
    let play;
    if (natureKey === 'shrinkDown') {
      play = '缩量下跌：控制新增风险，核心身份同样受止损与成交条件约束';
    } else if (natureKey === 'shrinkUp') {
      play = '无量反弹：不追高，反弹到压力位要减，等放量再谈趋势';
    } else if (natureKey === 'expandDown') {
      play = '放量下跌：等止跌信号（放量后的第一根缩量阳线），不抄底';
    } else if (natureKey === 'expandUp') {
      play = '量价齐升：做机构方向与大票，情绪短线性价比反而下降';
    } else if (lv.key === 'dry' || lv.key === 'stock') {
      play = vr <= 0.95
        ? '缩量存量：缩小观察范围，按账户额度控制风险'
        : '存量放量：分歧加剧，拉高要防退潮，不追高';
    } else {
      play = lv.play;
    }

    /* ---------- 5) 一句话结论（复盘口径） ---------- */
    const parts = [];
    parts.push(centerText);
    if (p120 != null) {
      parts.push('今日量能处于近 120 日的 ' + Math.round(p120 * 100) + '% 分位（' + posLabel + '）');
    }
    parts.push(natureText);
    if (t < 1.5e12) {
      parts.push('距 1.5 万亿的支撑线还差 ' + Math.round((1.5e12 - t) / 1e8) + ' 亿');
    }
    const summary = parts.join('。');

    return {
      /* 水位 */
      turnover: t,
      yi: t / 1e8,
      level: lv.label,
      levelKey: lv.key,
      turnoverRate: t / VOLUME_BASE_CAP * 100,
      gapToSupport: t >= 1.5e12 ? 0 : (1.5e12 - t) / 1e8,
      canSupportIndex: canSupportIndex,
      support: canSupportIndex ? '量能条件较足' : '量能条件偏弱',

      /* 中枢 */
      center: { slope: slope, label: centerLabel, key: centerKey, text: centerText },

      /* 位置 */
      position: {
        p20: pct.p20, p60: pct.p60, p120: pct.p120,
        label: posLabel, key: posKey
      },

      /* 量价性质 */
      nature: { key: natureKey, label: natureLabel, text: natureText },

      /* 短周期 */
      trend: trendLabel,
      trendKey: trendKey,
      downDays: downDays,
      peakDrawdown: peakDrawdown,
      trend5: trend5,
      volRatio: vr,
      mainLabel: mainLabel,
      play: play,
      summary: summary,

      /* 明细（界面用） */
      ma: ma,
      monthly: info.monthly || [],
      priceChg20: chg20,
      priceChg60: info.priceChg60
    };
  }

  /* ==========================================================
   * L2 · 量能工具（文档第四章）
   * ========================================================== */

  function volMA(bars, n, offset) {
    const end = bars.length - (offset || 0);
    if (end < n) return 0;
    let sum = 0;
    for (let i = end - n; i < end; i++) sum += bars[i].vol;
    return sum / n;
  }

  function ma(bars, n) {
    if (bars.length < n) return 0;
    let s = 0;
    for (let i = bars.length - n; i < bars.length; i++) s += bars[i].close;
    return s / n;
  }

  /** 位置：当前价处于近 n 日高低区间的分位（0=最低 1=最高） */
  function position(bars, n) {
    const seg = bars.slice(-n);
    if (!seg.length) return 0.5;
    let hi = -Infinity, lo = Infinity;
    seg.forEach((b) => { if (b.high > hi) hi = b.high; if (b.low < lo) lo = b.low; });
    if (hi <= lo) return 0.5;
    return clamp((seg[seg.length - 1].close - lo) / (hi - lo), 0, 1);
  }

  /** 日线聚合成周线 / 月线；days 记录该周期内包含的交易日数 */
  function aggregate(bars, unit) {
    const out = [];
    let cur = null;
    const keyOf = (d) => {
      const iso = String(d).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
      const dt = new Date(iso + 'T00:00:00Z');
      if (isNaN(dt.getTime())) return iso;
      if (unit === 'month') return iso.slice(0, 7);
      if (unit === 'week') {
        /* 以周一为锚：跨年的同一自然周（12/29–1/4）不能被拆成两周。 */
        const monday = new Date(dt.getTime() - ((dt.getUTCDay() + 6) % 7) * 86400000);
        return monday.toISOString().slice(0, 10);
      }
      return iso;
    };
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const k = keyOf(b.date);
      if (!cur || cur.k !== k) {
        cur = { k, date: b.date, open: b.open, close: b.close, high: b.high, low: b.low, vol: b.vol, days: 1 };
        out.push(cur);
      } else {
        cur.close = b.close;
        cur.high = Math.max(cur.high, b.high);
        cur.low = Math.min(cur.low, b.low);
        cur.vol += b.vol;
        cur.days += 1;
        cur.date = b.date;
      }
    }
    return out;
  }

  /* ==========================================================
   * L3-A0 · 主线题材判定（审美·第一优先级：题材地位）
   *
   * 审美核心：只认主线题材，支线、边角蹭概念直接排除。
   * 主线的六个可量化特征（命中越多越主线，≥3 且批量涨停才算主线；2026-11-28 把
   *  注释里「五个」的旧数改齐——特征实为六项）：
   *   批量涨停  板块涨停家数 ≥ 3
   *   有中军    板块内存在「大市值 + 大成交」的中军票（容量要素）
   *   持续      题材连续上榜 ≥2 天（同花顺 block_top 的 days；行业口径恒为 0）
   *   指数共振  板块未涨停强势股的平均涨幅显著跑赢指数
   *   老龙异动  昨日涨停的同板块票今天涨了但没封板（资金提前抢筹）
   *   溢价验证  昨日该板块涨停票今日平均溢价 > 0（接力有钱赚）
   * 想象力（审美三要素）：昨日同板块涨停越少、今天批量越大，新预期越足；
   *   昨日就一大堆、今天不再多的，按「炒烂的老故事」降级。
   * ========================================================== */
  function rankMainlines(pool, ctx) {
    const c = ctx || {};
    const prevPool = c.prevPool || [];
    const prevQuotes = c.prevQuotes || {};
    const extras = c.extras || [];
    const indexPct = typeof c.indexPct === 'number' && isFinite(c.indexPct) ? c.indexPct : 0;

    /* 今日：涨停家数 / 中军 / 板块内强势股相对强度 */
    const map = {};
    const seenToday = new Set(), seenExtra = new Set(), seenPrev = new Set();
    (pool || []).forEach(function (x) { sectorNames(x).forEach(function (k) {
      const id = k + ':' + x.code; if (seenToday.has(id)) return; seenToday.add(id);
      const m = map[k] || (map[k] = {
        name: k, count: 0, maxBoards: 0, zhongjun: false,
        resPcts: [], earlyMove: false, premiumPcts: [], prevCount: 0, days: 0
      });
      m.count++;
      if ((x.boards || 0) > m.maxBoards) m.maxBoards = x.boards;
      if (x.floatCap >= 150e8 && x.amount >= 10e8) m.zhongjun = true;
      /* 题材连续上榜天数（同花顺 block_top 的 days）：连续两天以上就是"这条线还在"，
         这是复盘里「机器人连续两天最强」最直接的量。用行业口径时该值为 0，不参与。 */
      const member = conceptsOf(x).find(c => c.name === k);
      if (member && member.days > m.days) m.days = member.days;
      else if (!conceptsOf(x).length && (x.conceptDays || 0) > m.days) m.days = x.conceptDays;
    }); });
    (extras || []).forEach(function (x) { sectorNames(x).forEach(function (k) {
      const id = k + ':' + x.code; if (seenExtra.has(id) || seenToday.has(id)) return; seenExtra.add(id);
      const m = map[k];
      if (!m) return;                       // 只评判今天已有涨停的板块
      if (x.pct != null && isFinite(x.pct)) m.resPcts.push(x.pct);
    }); });

    /* 昨日：老龙提前异动 / 溢价验证 / 想象力
       板块昨日涨停家数（prevCount）始终是事实；
       但周末/节假日/盘前拿到的行情是涨停当天的快照（ctx.prevQuotesValid=false），
       基于 pct 的「溢价验证 / 老龙异动」失真，跳过不参与特征计数。 */
    prevPool.forEach(function (x) { sectorNames(x).forEach(function (k) {
      const id = k + ':' + x.code; if (seenPrev.has(id)) return; seenPrev.add(id);
      const m = map[k];
      if (!m) return;
      m.prevCount++;
      if (c.prevQuotesValid === false) return;
      const q = prevQuotes[x.code];
      if (!q || !isFinite(q.pct)) return;
      m.premiumPcts.push(q.pct);
      if (q.pct > 1 && q.pct < 8.5) m.earlyMove = true;   // 涨了但没封板
    }); });

    const list = Object.keys(map).map(function (k) {
      const m = map[k];
      const resAvg = m.resPcts.length
        ? m.resPcts.reduce(function (s, v) { return s + v; }, 0) / m.resPcts.length : null;
      const premium = m.premiumPcts.length
        ? m.premiumPcts.reduce(function (s, v) { return s + v; }, 0) / m.premiumPcts.length : null;
      const features = {
        batch: m.count >= 3,
        zhongjun: m.zhongjun,
        persist: m.days >= 2,          // 题材连续上榜 ≥2 天
        resonance: resAvg != null ? resAvg >= indexPct + 2 : false,
        earlyMove: m.earlyMove,
        premium: premium != null && premium > 0
      };
      let featureCount = 0;
      Object.keys(features).forEach(function (k2) { if (features[k2]) featureCount++; });

      /* 行业口径分组没有概念整体涨幅来源（blocks 只有概念名），不能伪造
         「unknown」再让开仓门槛把它当成待确认：那会让所有未命中概念的票
         在东财行业口径下永久不可买。概念分组才带广度。 */
      const isIndustry = k.indexOf('行业 · ') === 0;
      const block = isIndustry ? null : (c.blocks || []).filter(function (b) { return b.name === k; })[0];
      const blockFresh = block && block.asOf === (c.asOf || cstDateStr()) && !block.stale &&
        block.observedAt > 0 && Date.now() - block.observedAt >= 0 && Date.now() - block.observedAt <= 6 * 60000;
      const change = blockFresh && typeof block.change === 'number' && isFinite(block.change) ? block.change : null;
      const breadth = isIndustry ? null : { state: change == null ? 'unknown' : change < 0 ? 'weak' : 'positive',
        pct: change, pause: change != null && change < 0, scope: 'concept-index',
        text: change == null ? '题材数据待确认' : '题材 ' + (change >= 0 ? '+' : '') + change.toFixed(2) + '%' };
      return {
        name: k,
        count: m.count,
        maxBoards: m.maxBoards,
        features: features,
        featureCount: featureCount,
        days: m.days,
        /* 2026-11-28 修复:「其他」是未归类的伪板块——批量涨停在垃圾桶里没有
           意义,禁止判主线(否则未知行业股票集体挂「主线」金标) */
        isMainline: k !== '其他' && features.batch && featureCount >= 3,
        sectorPremium: premium,
        breadth: breadth,
        imagination: m.prevCount === 0 ? '新爆发'
          : m.prevCount < m.count ? '发酵中'
          : m.prevCount >= 5 ? '持续炒' : '反复炒'
      };
    }).sort(function (a, b) {
      return (Number(b.isMainline) - Number(a.isMainline)) ||
        (b.featureCount - a.featureCount) || (b.count - a.count) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);   /* 2026-11-28:并列按名字,消除刷新间顺序抖动 */
    });

    // 榜单样本重合不能证明业务上的母子关系，不再自动压低另一板块。
    const byName = {};
    list.forEach(function (m) { byName[m.name] = m; });
    return { map: byName, list: list };
  }

  /* ==========================================================
   * L3-A · 短线情绪池（文档第五章 5.1）
   * ========================================================== */

  /** 板块分组 → 每个行业的涨停家数与内部排序 */
  function buildSectors(pool) {
    const map = {};
    const seen = new Set();
    (pool || []).forEach(x => sectorNames(x).forEach(k => {
      const id = k + ':' + x.code; if (seen.has(id)) return; seen.add(id);
      (map[k] = map[k] || []).push(x);
    }));
    Object.keys(map).forEach((k) => {
      map[k].sort((a, b) => (b.boards - a.boards) || (b.sealAmount - a.sealAmount));
    });
    return map;
  }

  /** 主线榜：按涨停家数排序（文档 4.7「板块连续3天成交额居前」的当日代理） */
  function sectorRank(pool, topN) {
    const map = buildSectors(pool);
    return Object.keys(map).map((k) => {
      const arr = map[k];
      return {
        name: k,
        count: arr.length,
        maxBoards: arr.reduce((m, x) => Math.max(m, x.boards), 0),
        leader: arr[0],
        amount: arr.reduce((s, x) => s + (x.amount || 0), 0)
      };
    /* 2026-11-28:并列按名字,消除刷新间顺序抖动 */
    }).sort((a, b) => (b.count - a.count) || (b.maxBoards - a.maxBoards) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, topN || 10);
  }

  /**
   * 单只涨停股评分（满分 100）
   * 30 板块地位 + 22 连板高度 + 16 封单强度 + 14 市值适配 + 10 换手健康 + 8 封板时间
   */
  function scoreLimitUpStock(x, ctx, heightCap) {
    const cap = heightCap || 8;
    const sectorKey=primarySector(x);
    const sectorArr = ctx.sectors[sectorKey] || [x];
    const sectorSize = sectorArr.length;
    const rank = sectorArr.indexOf(x);
    const maxBoards = ctx.sectorMax[sectorKey] || x.boards;
    const maxFloat = ctx.sectorMaxFloat[sectorKey] || x.floatCap;

    const parts = {};
    const tags = [];
    const flags = [];
    let veto = false;

    /* 备用源（同花顺）本身没有行业字段，靠 block_top 的概念归属补；
       补不到的票会留在「其他」，全池挤在同一个伪板块里——
       照常判断会给一只随机票「龙一」、其余全「跟风」，并连锁触发
       ③⑤ 跟风晋级、①② 补涨龙这些黑名单，等于把半个池子误杀。
       所以只在「行业确实未知」时把板块维度整体关掉：
       位次给中性分、标「未知」，板块类否决全部跳过。 */
    const degraded = x.src === 'ths' && (!x.industry || x.industry === '其他');

    /* --- 板块地位 30（文档 5.1 第4步：只做龙一或中军） --- */
    let pos = 10;
    if (degraded) {
      pos = 12;                       // 中性：低于龙一/中军，高于跟风
      tags.push('位次未知');
    } else if (rank === 0 && sectorSize >= 2) { pos = 30; tags.push('龙一'); }
    else if (rank === 0) { pos = 14; tags.push('孤军'); }
    else if (sectorSize > 1 && x.boards === maxBoards) { pos = 24; tags.push('并列龙一'); }
    else if (x.floatCap >= 200e8 && sectorSize >= 3 && x.floatCap >= maxFloat) {
      pos = 22; tags.push('中军');           // 中军硬指标：辨识度 + 容量
    } else { pos = 9; tags.push('跟风'); }

    /* --- 连板高度 22 --- */
    const b = x.boards;
    const boardScore = b >= 5 ? 22 : b === 4 ? 20 : b === 3 ? 17 : b === 2 ? 12 : 5;

    /* --- 封单强度 16（封单额 / 流通市值） --- */
    const sealRatio = x.floatCap > 0 ? (x.sealAmount || 0) / x.floatCap : 0;
    const sealScore = sealRatio >= 0.06 ? 16 : sealRatio >= 0.025 ? 13 : sealRatio >= 0.01 ? 9 : sealRatio >= 0.003 ? 5 : 2;

    /* --- 市值适配 14（文档 5.3 大票优先 / 5.1 杂毛排除） --- */
    const capYi = x.floatCap / 1e8;
    const capScore = capYi >= 50 && capYi <= 300 ? 14
      : capYi > 300 && capYi <= 800 ? 11
      : capYi >= 20 && capYi < 50 ? 9
      : capYi > 800 ? 7 : 3;

    /* --- 换手健康 10 --- */
    const t = x.turnover || 0;
    const turnScore = t >= 3 && t <= 20 ? 10 : t > 20 && t <= 30 ? 7 : t >= 1 && t < 3 ? 6 : t > 30 ? 3 : 5;

    /* --- 封板时间 8（越早封板越强） --- */
    const fs = x.firstSeal || 0;
    const timeScore = !(fs > 0) ? 0 : fs <= 93100 ? 8 : fs <= 103500 ? 6 : fs <= 113500 ? 4 : 2;

    /* --- 扣分 ---
     * 炸板惩罚不能线性累加：13 次 ×4 会把分数直接砸成 0，
     * 而且高换手下的反复开板属于分歧释放，不该按大盘股同等力度罚。
     */
    const zbcCount = x.breakTimes || 0;
    let penalty = Math.min(zbcCount * 4, 20);
    if (t >= 15) penalty = penalty * 0.5;
    if (zbcCount > 0) tags.push('炸板' + zbcCount + '次');

    /* ---- 黑名单自动标注（①②③④⑤⑥⑦）----
     * 风控页的黑名单不只是一张表：可从盘面数据判定的条目直接在
     * 选股页标出来。只做标注不改评分——与既有否决/高度体系不双计。
     *
     * 关键口径：黑名单判的是「可买到的跟风票」。⑤的原文是
     * 「龙头一字买不到，买到的全是杂毛」——主语是跟风票，不是龙头；
     * 龙一/中军的正常晋级只提示回封确认，总龙的摘牌在
     * shortPool 识别出龙头后统一做（scoreLimitUpStock 还不知道谁是龙头）。
     */
    let blacklisted = false;
    const isZhongJun = tags.indexOf('中军') >= 0;
    const isFollower = tags.indexOf('跟风') >= 0;
    const mlSec = ctx.mainline && ctx.mainline[sectorKey];
    const em = ctx.emotion;
    /* 补涨龙接力上下文：本板块昨日龙头今日断板了吗（buildRelayContext） */
    /* 补涨链的输入是「同题材」，行业缺失时同题材=全市场，结论无意义 */
    const rl = degraded ? null : (ctx.relay && ctx.relay[sectorKey]);
    const relayNode = !!(rl && rl.broke && rl.h >= 2);

    /* 封死锁筹：早盘封死 + 几乎不开板 + 封单厚 → 成交额被涨停板截断。
       这不是"没人气"，是"买不到"：人气口径按 成交额+封单 计（见 popAmount）。 */
    if (sealedLocked(x)) {
      flags.push('封死锁筹：' + ((x.sealAmount || 0) / 1e8).toFixed(1) +
        ' 亿封单未成交，成交额被涨停板截断（人气按成交额+封单计）');
    }

    /* ④ 首板：题材爆发日（板块涨停总数 ≥ 3）或标准补涨节点。
       补涨节点是龙头断板日同题材首板；仅标记事件，旧收益数字不适用于当前口径。
       爆发日只打龙一首板：跟风首板给旗标不拉黑，中军低位启动属于主升结构。

       「首板」必须按统计周期判，不能拿连板数 =1 当首板：
       东财的 lbc 是「连续板数」，今天不连板不等于没板过。
       11-23 的实例——九阳 5天3板、北纬科技 9天6板、华东重机 7天5板、
       襄阳轴承 3天2板，全都 lbc=1。若一律按首板④拉黑，正好把复盘里
       「修复先于襄阳」「北纬/华东重机韧性超预期」这些强票判成了孤板杂毛。
       现在只有 statBoards ≤ 1（统计期内确实只有这一板）才算首板。 */
    const statDays = (x.stat && x.stat.days) || 0;   // 统计周期内的板数（东财 zttj）
    const statBoards = (x.stat && x.stat.ct) || 0;
    const repeatBoard = statBoards >= 2 && statDays >= 2 && statDays <= 10;
    const isFirstBoard = b === 1 && !repeatBoard;

    if (repeatBoard && b === 1) {
      tags.push(statDays + '天' + statBoards + '板');
      flags.push('非连续连板（' + statDays + '天' + statBoards + '板），按节奏跟踪，不按孤板处理');
    }

    if (b === 1 && degraded) {
      tags.push('首板');
      flags.push('备用源缺行业：不做首板黑名单④判定，需人工确认板块地位');
    } else if (b === 1) {
      if (relayNode) {
        tags.push('补涨节点');
        flags.push('龙头 ' + rl.h + ' 板今日断板，同题材首板形成补涨节点；仅为事件描述，收益优势待确认');
      } else if (!isFirstBoard) {
        /* 非首板（如 5天3板）：④ 判的是「孤零零一个首板」，不适用于有板史的票，
           上面已打「N天M板」标签，这里不重复判定 */
      } else if (sectorSize >= 3) {
        tags.push('题材首板潮');
        if (rank > 0 && !isZhongJun) {
          /* 2026-11-28 修复:此分支本就不拉黑,旧文案「黑名单④」名实不符 */
          flags.push('首板潮跟风（④旗标：爆发日只打龙一首板，不拉黑）');
        }
      } else {
        tags.push('孤板');
        flags.push('首板非爆发日（黑名单④）');
        blacklisted = true;
      }
    }
    // ③⑤ 一进二/二进三：按身份分流。
    //    跟风票晋级 → 黑名单（买得到的都是杂毛）；
    //    龙一/中军/独苗晋级 → 不是黑名单，按文档 6.1 提示「需回封确认」；
    //    跟风走到 4 板以上 → ③跟风龙（板块高度在别处）。
    // 2026-11-28 新鲜度修正(用户报障):「一进二」必须考虑前面几天涨停过的干扰——
    //   断板再板的节奏股(如 5天3板:3天前有板,昨天重新首板,今天 2 连)在
    //   lbc 口径下长得和真·一进二一模一样,但它是节奏股不是新鲜晋级的跟风杂毛。
    //   判据:统计期板数 > 本段连板数 ⇒ 本段之外还有板 ⇒ 非连续晋级。
    const statKnown = statBoards > 0 && statDays > 0;
    const priorBoards = statKnown ? statBoards - b : null;
    const repeatPromo = statKnown && priorBoards >= 1 && statDays <= 10;
    if (repeatPromo && (b === 2 || b === 3)) {
      tags.push(statDays + '天' + statBoards + '板');
    }
    if (b === 2 || b === 3) {
      const step = b === 2 ? '一进二' : '二进三';
      if (degraded) {
        flags.push(step + '（降级日不判身份，需回封确认）');
      } else if (isFollower && repeatPromo) {
        flags.push(step + '非连续晋级（' + statDays + '天' + statBoards + '板，此前已有 ' +
          priorBoards + ' 板），按节奏跟踪，不按③⑤杂毛处理；需回封确认');
      } else if (isFollower) {
        flags.push(step + '跟风（黑名单③⑤，板块高度在龙头那里）');
        blacklisted = true;
      } else {
        const who = isZhongJun ? '中军启动' : sectorSize >= 2 ? '龙一晋级' : '板块独苗';
        flags.push(step + '（' + who + (repeatPromo ? '，非连续晋级' : '') + '，需回封确认）');
      }
    } else if (b >= 4 && isFollower) {
      flags.push('高位跟风（黑名单③，龙头另有其人）');
      blacklisted = true;
    }
    if (b >= 5) tags.push('高位区');

    // ① 补涨龙 / ② 高切低：板块已走出 4 板以上高度，你看的是低位票。
    //    两类豁免（都来自回测）：
    //    a) 断板日的同题材首板——龙头已断，低位首板是标准补涨节点不是掩护；
    //    b) 中军——「只做龙一与中军」，改为提示控制仓位。
    //    晋级日（龙头还在板上）的低位首板保持拉黑：回测次日中位 -1.3%、
    //    3日中位 -2.1%，正是视频里「买得到的都是杂毛」的百洋式掩护位。
    if (!degraded && maxBoards >= 4 && b >= 1 && b <= maxBoards - 3) {
      if (b === 1 && rl && rl.broke) {
        /* 补涨节点已在④标注，不重复 */
      } else if (isZhongJun) {
        flags.push('板块高位后的中军启动，可看但仓位减半');
      } else {
        flags.push('板块已 ' + maxBoards + ' 板，此为低位补涨票'
          + '（黑名单①补涨龙 / ②高切低' + (rl && !rl.broke ? '；晋级日跟风首板回测次日中位 -1.3%' : '') + '）');
        blacklisted = true;
      }
    }
    /* 补涨预期高度带（视频口径 60%~80%）：断板后本板块跑出来的最高板票
       达到带上界时提示断板预期。窗口内无大周期样本，提示性不否决。 */
    if (rl && rl.broke && b >= 2 && b === maxBoards && b >= rl.expectedHi) {
      flags.push('已达补涨预期高度参考带（龙头 ' + rl.h + ' 板 × 80% ≈ ' +
        rl.expectedHi + ' 板）；比例为经验观察，不预测何时断板');
    }
    /* 抱团临界（"一个人抬"的观察点）：板块独苗龙头继续晋级，但封单占比
       大幅衰减或已有炸板——两种结局二选一：竞价锁死或放量分歧。
       竞价/龙虎榜日线拿不到，标注给盘中人工观察。提示性不否决。 */
    if (rl && !rl.broke && x.code === rl.leaderCode && b >= 3 &&
        (sealRatio < rl.prevSealRatio * 0.6 || (x.breakTimes || 0) > 0)) {
      flags.push('抱团临界：封单强度由昨日 ' + Math.round(rl.prevSealRatio * 100) +
        '% 降至 ' + Math.round(sealRatio * 100) + '%，需结合后续承接和预设止损评估');
    }
    // ⑥ 穿越龙：板块独苗还挂高位 ≠ 穿越龙——板块今天没人涨停可能只是轮空。
    //    必须有周期走完的证据（退潮预警 ≥ 2 或高度被压制），
    //    且板块不在当前主线上，按既有策略限制新增，不赋失败概率。
    if (!degraded && sectorSize === 1 && b >= 3 && !(mlSec && mlSec.isMainline) &&
        !!(em && (em.retreatRisk >= 2 || em.heightSuppressed))) {
      flags.push('板块独苗高标且当前环境受限（黑名单⑥穿越龙：风险纪律，历史样本不足）');
      blacklisted = true;
    }
    // ⑦ 鱼尾期的高位接力：退潮预警成立或高潮期还看 3 板以上
    if (em && (em.retreatRisk >= 2 || em.phaseKey === 'peak') && b >= 3) {
      flags.push('退潮/高潮期的高位接力（黑名单⑦鱼尾：不吃鱼尾）');
      blacklisted = true;
    }
    if (blacklisted) tags.push('黑名单');

    /* --- 接力性价比（高度天花板）---
     * 天花板是多高，决定这一板还能不能接：
     *   剩余空间 0 → 已在天花板，必须破局才有意义
     *   超出天花板 → 无性价比，资金不会接力
     */
    const headroom = cap - b;
    let relay = 'ok', relayText = '';
    if (cap <= 3 && b >= 4) {
      relay = 'none'; relayText = '超出天花板，3 板以上无性价比';
    } else if (headroom < 0) {
      relay = 'none'; relayText = '已在天花板之外，接力风险极高';
    } else if (headroom === 0) {
      relay = 'ceiling'; relayText = '已到天花板，需破局才可参与';
    } else if (headroom === 1) {
      relay = 'thin'; relayText = '距天花板仅 1 板，性价比下降';
    }
    if (relay === 'none') { veto = true; flags.push(relayText); }
    else if (relay === 'ceiling') { flags.push(relayText); }
    else if (relay === 'thin') { flags.push(relayText); }

    /* --- 硬否决 --- */
    if (/ST/i.test(x.name)) { veto = true; flags.push('ST'); }
    if (/^(8|4|920)/.test(x.code)) { veto = true; flags.push('北交所'); }
    if (capYi < 20) { veto = true; flags.push('流通<20亿（策略市值限制）'); }
    if (b >= 6 && t > 35) { veto = true; flags.push('高位巨换手'); }
    // 反复炸板要分情况：小盘、低换手还炸多次是真弱；
    // 大盘巨量换手反复开板属于分歧释放，文档 6.1-3「炸板后再度回封」本身就是买点。
    const zbc = x.breakTimes || 0;
    if (zbc >= 6 && t < 20) { veto = true; flags.push('反复炸板且换手不足'); }
    else if (zbc >= 5) { tags.push('烂板回封'); }

    parts.sector = pos;
    parts.board = boardScore;
    parts.seal = sealScore;
    parts.cap = capScore;
    parts.turnover = turnScore;
    parts.time = timeScore;

    const rawScore = clamp(Math.round(
      pos + boardScore + sealScore + capScore + turnScore + timeScore - penalty), 0, 100);
    let score = veto ? Math.min(rawScore, 35) : rawScore;

    return {
      ...x,
      score, rawScore, parts, tags, flags, veto,
      rank: rank + 1,
      sectorSize,
      sealRatio,
      headroom, relay, relayText,
      sector: sectorKey,
      // 补涨节点信息（个股页 reasons 用）：仅断板日的同题材首板携带
      relayNode: relayNode && b === 1
        ? { h: rl.h, expectedLo: rl.expectedLo, expectedHi: rl.expectedHi } : null,
      grade: score >= 78 ? 'A' : score >= 62 ? 'B' : score >= 45 ? 'C' : 'D'
    };
  }

  /* ==========================================================
   * 总龙识别（原「绝对龙头」，文档 5.1 第 3 步「审美」）
   *
   * 关键认知：总龙不等于连板最高的那只，也不等于当天成交额最大的那只。
   *
   * 2026-11-19 的实例——九阳股份只有 1 板，但成交额 51 亿、换手 23.7%，
   * 当天 3 板的真视通成交额只有 0.6 亿。市场注意力在哪，总龙就在哪。
   *
   * 2026-11-23 的实例更能说明问题：当天瑞芯微 29 亿、中京电子 25 亿
   * （换手 30%）都比九阳的 24 亿更「热闹」，按纯人气口径选出来的会是
   * 中京电子；但九阳自 6 月 30 日低点 7.86 起连涨 98 个交易日、累计 +305%，
   * 一天都没破位——市场的总龙头是它。当天换手最高的那只，只是当天的票。
   *
   * 所以总龙度分两层（满分 100）：
   *   趋势 42  中期涨幅 20 + 上涨时长 10 + 结构 10 + 当日未断 2
   *   人气 24  成交额，sqrt 压缩，避免一只巨量票把其余归零
   *   强度 14  当日涨幅，涨停封顶
   *   主动  6  封板时间 4 + 封单强度 2 − 炸板扣分（换手不再是加分项：
   *             大票总龙天然低换手，尾盘回封的伴生票才换手高）
   *   身位  6  连板数 / 天花板（只做确认，1 板也能当总龙）
   *   板块  4  板块内成交额第一
   *   主线  4  题材地位特征
   *
   * 趋势分来自日线（trendOfBars），由调用方只给决赛圈补齐：
   * 总龙是企业级容量 + 中期趋势的共识，没有趋势证据的票不参与评选。
   * 早期版本把身位给到 40 分、封单/流通市值给到 25 分，结果是
   * 小盘连板股永远压过真正的龙头，而且「封单/流通市值」衡量的其实是
   * 「盘子小容易封」，不是抢筹强度，对大盘股系统性不公。
   * ========================================================== */
  const TREND_WINDOW = 120;      // 日线窗口：约半年，够看清一轮中期趋势
  const TREND_FULL_DAYS = 120;   // 涨满 120 个交易日即拿满时长分
  const TREND_FULL_GAIN = 3;     // 累计 +300% 即拿满涨幅分（九阳量级）

  function meanClose(arr) {
    if (!arr || !arr.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i].close || 0;
    return s / arr.length;
  }

  /**
   * 趋势事实（只算事实，不打分——打分见 trendParts，方便用当日涨幅复算）
   *
   * 起点用「窗口内最低收盘」：用最低价会把长下影拉成起点（那个价位其实
   * 没成交过），用收盘更接近真实的建仓成本带。
   */
  function trendOfBars(bars) {
    const arr = (bars || []).filter(function (b) { return b && b.close > 0; });
    if (arr.length < 20) return null;
    const win = arr.slice(-TREND_WINDOW);
    const last = win[win.length - 1];

    let lo = 0;
    for (let i = 1; i < win.length; i++) if (win[i].close < win[lo].close) lo = i;

    const days = win.length - 1 - lo;
    const gain = win[lo].close > 0 ? last.close / win[lo].close - 1 : 0;
    const ma20 = meanClose(win.slice(-20));

    let prevHigh = 0;
    for (let i = Math.max(0, win.length - 61); i < win.length - 1; i++) {
      if (win[i].close > prevHigh) prevHigh = win[i].close;
    }

    let up = 0, cnt = 0;
    for (let i = Math.max(1, win.length - 20); i < win.length; i++) {
      cnt++;
      if (win[i].close > win[i - 1].close) up++;
    }

    return {
      days: days,
      gain: gain,
      aboveMa20: ma20 > 0 && last.close >= ma20,
      newHigh: prevHigh > 0 && last.close >= prevHigh,
      upRatio20: cnt ? up / cnt : 0,
      startDate: win[lo].date,
      startClose: win[lo].close,
      // 起点落在窗口边界：只能说明「窗口内一路涨」，不能断言起涨日
      edge: lo === 0
    };
  }

  /** 趋势分 0~42 */
  function trendParts(t, pct) {
    if (!t) return { gain: 0, days: 0, struct: 0, alive: 0, total: 0 };
    const g = Math.max(t.gain || 0, 0);
    /* 对数刻度：+50% 与 +300% 都要能分辨，线性刻度会让后者把前者压成 0 */
    const gainScore = 20 * Math.min(Math.log(1 + g) / Math.log(1 + TREND_FULL_GAIN), 1);
    const daysScore = 10 * Math.min((t.days || 0) / TREND_FULL_DAYS, 1);
    /* 结构 = 站上 20 日线（趋势没走坏）+ 创 60 日新高（趋势还在推进）+ 阳线占比 */
    const structScore = (t.aboveMa20 ? 4 : 0) + (t.newHigh ? 3 : 0) +
      3 * Math.max(0, Math.min(1, t.upRatio20 || 0));
    const p = isFinite(pct) ? pct : 0;
    const alive = p >= 9.8 ? 2 : p > 0 ? 1 : 0;
    return {
      gain: gainScore, days: daysScore, struct: structScore, alive: alive,
      total: gainScore + daysScore + structScore + alive
    };
  }

  /** 东八区的 YYYY-MM-DD（K 线日期口径；不随设备时区漂移） */
  function cstDateStr(ts) {
    const d = new Date((ts == null ? Date.now() : ts) + 8 * 3600 * 1000);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }

  /** 报价时间按东八区核验；接收时刻不能冒充行情时刻。 */
  function quoteStatus(q, context) {
    const c = context || {}, x = q || {};
    const now = c.nowMs == null ? Date.now() : c.nowMs;
    const day = c.asOf || cstDateStr(now);
    const raw = String(x.time || '');
    const t = /^\d{14}$/.test(raw) ? raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' +
      raw.slice(6, 8) + ' ' + raw.slice(8, 10) + ':' + raw.slice(10, 12) + ':' + raw.slice(12, 14) : raw;
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t) || t.slice(0, 10) !== day) {
      return { fresh: false, reason: '报价日期未确认', date: t.slice(0, 10) };
    }
    const at = Date.parse(t.replace(' ', 'T') + '+08:00');
    const clock = new Date(now + 8 * 3600000);
    const minute = clock.getUTCHours() * 60 + clock.getUTCMinutes();
    const qm = +t.slice(11, 13) * 60 + +t.slice(14, 16);
    const age = now - at;
    const lunch = minute >= 690 && minute <= 780 && qm >= 689 && qm <= 690;
    const closed = minute >= 900 && qm >= 900;
    const fresh = isFinite(at) && age >= -60000 && (age <= 120000 || lunch || closed) && !c.stale && !c.preopen;
    return { fresh: fresh, date: day, at: at, reason: fresh ? '' : '报价已过期或市场尚未确认' };
  }

  function limitBounds(q) {
    const x = q || {}, code = String(x.code || '');
    const nominal = /ST/i.test(x.name || '') ? 5 : /^(43|83|87|92)/.test(code) ? 30 : /^(30|68)/.test(code) ? 20 : 10;
    const prev = num(x.prevClose || x.prev);
    return { up: num(x.limitUp) || (prev > 0 ? Math.round(prev * (1 + nominal / 100) * 100) / 100 : null),
      down: num(x.limitDown) || (prev > 0 ? Math.round(prev * (1 - nominal / 100) * 100) / 100 : null), nominal: nominal };
  }

  /** mainSector是地位，不能作为同一题材的证据。 */
  function sameTheme(a, b, nested) {
    const left = themeKeys(a), right = themeKeys(b);
    return left.some(k => right.indexOf(k) >= 0);
  }

  /** 只对事先固定的锚点集合评估即时风险，不改变总龙身份。 */
  function anchorRisk(anchors, quotes, context) {
    const c = context || {};
    const seen = {};
    const rows = (anchors || []).filter(function (a) {
      if (!a || !a.code || seen[a.code]) return false;
      seen[a.code] = true; return true;
    }).map(function (a) {
      const q = (quotes || {})[a.code];
      const valid = q && q.price > 0 && typeof q.pct === 'number' && isFinite(q.pct) && quoteStatus(q, c).fresh;
      const b = limitBounds(Object.assign({}, a, q || {}));
      const severe = !!(valid && ((b.down > 0 && q.price <= b.down + 0.005) || q.pct <= -b.nominal * 0.9));
      const warning = !!(valid && q.pct <= -b.nominal * 0.5);
      return Object.assign({}, a, { pct: valid ? q.pct : null, price: valid ? q.price : null,
        time: valid ? q.time : '', valid: !!valid, level: severe ? 'severe' : warning ? 'warning' : valid ? 'normal' : 'unknown' });
    });
    const damaged = rows.filter(function (r) { return r.level === 'severe'; });
    const unknown = rows.some(function (r) { return !r.valid; });
    return { level: damaged.length ? 'severe' : rows.some(function (r) { return r.level === 'warning'; })
      ? 'warning' : unknown || !rows.length ? 'unknown' : 'normal',
      globalPause: damaged.length >= 2, anchors: rows, affected: damaged, asOf: c.asOf || cstDateStr(),
      text: damaged.length ? damaged.map(function (r) { return (r.name || r.code) + ' ' + r.pct.toFixed(2) + '%'; }).join('、') +
        (damaged.length >= 2 ? '：旧核心同步受损，短线暂停新增' : '：核心严重受损，相关标的暂停新增')
        : unknown || !rows.length ? '核心报价待确认' : '未见异常' };
  }

  /** 分时确认只记录已观察到的承接，不从日线推造回封，不假定排队成交。 */
  function executionProof(minutes, quote, context) {
    const q = quote || {}, c = context || {}, b = limitBounds(q);
    if (!quoteStatus(q, c).fresh || !minutes || minutes.date !== (c.asOf || cstDateStr()) || !(b.up > 0)) return null;
    const a = minutes.filter(function (m) { return m.t >= 570 && m.price > 0 && m.avg > 0; });
    if (a.length < 6) return null;
    if (a.some(function (m, i) { return i > 0 && m.t <= a[i - 1].t; }) ||
      a.slice(-6).some(function (m, i, tail) { return i > 0 && m.t - tail[i - 1].t > 2; })) return null;
    const last = a[a.length - 1], qs = quoteStatus(q, c), qm = new Date(qs.at + 8 * 3600000);
    if (Math.abs(last.t - (qm.getUTCHours() * 60 + qm.getUTCMinutes())) > 2 || Math.abs(last.price - q.price) > 0.011) return null;
    const held = a.slice(-3).every(function (m) { return m.price >= m.avg && m.price < b.up - 0.005; });
    const stop = Math.floor((Math.min.apply(null, a.slice(-6).map(function (m) { return m.price; })) - 0.01) * 100) / 100;
    const risk = q.price > stop ? (q.price - stop) / q.price * 100 : 0;
    if (!held || !(risk > 0 && risk <= num(c.stopPct, 6))) return null;
    return { code: q.code, date: minutes.date, quoteTime: q.time, price: q.price, stopPrice: stop, riskPct: risk };
  }

  function executionState(quote, context) {
    const q = quote || {}, c = context || {};
    const result = function (state, text) { return { state: state, text: text, time: q.time || '' }; };
    if (!quoteStatus(q, c).fresh || ![q.price, q.open, q.high, q.low].every(function (v) { return typeof v === 'number' && isFinite(v) && v > 0; })) {
      return result('unknown', '报价时点或日内价格范围未确认');
    }
    if (q.high < q.low || Math.max(q.price, q.open) > q.high + 0.005 || Math.min(q.price, q.open) < q.low - 0.005) return result('unknown', '日内价格范围异常');
    const b = limitBounds(q);
    if (!(b.up > 0 && b.down > 0)) return result('unknown', '涨跌停边界未确认');
    if (q.price <= b.down + 0.005) return result('locked', '跌停，成交不作保证');
    const touched = q.high >= b.up - 0.005;
    if (q.price >= b.up - 0.005) return result(q.high - q.low <= 0.005 ? 'locked' : 'opened-unconfirmed',
      q.high - q.low <= 0.005 ? '一字涨停，等开板' : '封板中，等开板');
    if (touched) {
      const p = c.proof;
      if (!(p && p.code === q.code && p.date === (c.asOf || cstDateStr()) && p.quoteTime === q.time &&
          Math.abs(p.price - q.price) <= 0.005 && p.riskPct > 0 && p.riskPct <= num(c.stopPct, 6))) {
        return result('opened-unconfirmed', '开板，承接待确认');
      }
    }
    return result('confirmed', touched ? '分时承接已观察到，仍需按现价与额度执行' : '当前价格未封死，实际买点仍需核验');
  }

  function premiumState(stats, context) {
    const p = stats;
    if (!p || !p.complete || p.count < 20 || p.weekend || p.date !== ((context || {}).asOf || cstDateStr())) return { state: 'unknown', pause: false, text: '覆盖不足，仅作观察' };
    const weak = p.median < 0 && p.redRate < 0.5;
    const split = p.avg > 0 && p.median <= 0 && p.redRate < 0.5;
    return { state: split ? 'split' : weak ? 'weak' : 'normal', pause: split || weak,
      text: split ? '均值被少数强股抬高，中位与翻红不足' : weak
        ? '中位为负、翻红不足一半，等待修复' : '未见异常',
      down5: p.down5, count: p.count, date: p.date };
  }

  /** 研究仅为同日条件描述，不给当前算法伴生套用历史胜率。 */
  function companionEvidence(e, date) {
    return e && e.date === date && e.source === 'crowd-2017-2026' && e.complete === true &&
      e.leaderProxy === 'previousHighestBoard' && e.companionProxy === 'previousSecondBoard' &&
      typeof e.leaderPct === 'number' && e.leaderPct <= -3 &&
      typeof e.marketEqualPct === 'number' && e.marketEqualPct >= 1
      ? '历史条件样本：昨日最高板与第二高标，龙头跌≥3%且市场等权涨≥1%的同日表现，第二高标均值+3.3%、上涨67%；不代表后续买入收益' : '';
  }

  /**
   * 趋势是否被破坏（总龙卸任的唯一判据，2026-11-26）
   *
   * 口径（三条同时满足才算破）：
   *   ① 连续下跌 ≥ 3 个交易日（逐日收盘价递减）
   *   ② 这 3 天里出现过 ≥5% 的修复阳线 → 视为「修复过」，不算破
   *   ③ 收盘同时跌破 MA10 与 MA20（仍在其中一条之上，说明只是回踩）
   *
   * 为什么要求三条同时满足：总龙的日常波动本来就大，单日大跌、回踩 10 日线
   * 都是常态。只有「连跌几天 + 没有任何修复 + 均线结构走坏」才是周期结束。
   *
   * 关键实现细节：**只用已收盘的交易日**。盘中今天那根还在变，
   * 拿它判生死就等于让分时决定身份——这正是「一天走得差就掉下来」的病根。
   */
  function trendBroken(bars) {
    if (!bars || bars.length < 21) return { broken: false, why: '日线不足' };
    /* 必须按东八区算「今天」：K 线日期是交易所口径（CST）。
       设备在别的时区时用本地日期会算错，导致盘中那根没被剔除、
       当日波动又参与判定——正是「一天走得差就掉下来」的老问题。 */
    const todayStr = cstDateStr();
    /* 盘中：最后一根是今天，剔除；收盘后（最后一根日期早于今天）也剔除不了就照用 */
    const src = bars[bars.length - 1].date === todayStr ? bars.slice(0, -1) : bars;
    if (src.length < 21) return { broken: false, why: '已收盘日线不足' };

    const c = src.map(function (b) { return b.close; });
    const n = c.length;
    const last = n - 1;

    let down = 0;
    for (let i = last; i > 0; i--) {
      if (c[i] < c[i - 1]) down++; else break;
    }

    let repaired = false;
    for (let i = last; i > last - 3 && i > 0; i--) {
      if (c[i - 1] > 0 && c[i] / c[i - 1] - 1 >= 0.05) { repaired = true; break; }
    }

    const ma = function (k) {
      let s = 0;
      for (let i = last - k + 1; i <= last; i++) s += c[i];
      return s / k;
    };
    const ma10 = ma(10), ma20 = ma(20);
    const below = c[last] < ma10 && c[last] < ma20;

    const broken = down >= 3 && !repaired && below;
    let why;
    if (broken) why = '连跌 ' + down + ' 日、无修复、且跌破 MA10/MA20';
    else if (down < 3) why = '连跌 ' + down + ' 日（不足 3 日）';
    else if (repaired) why = '期间有 ≥5% 修复阳线';
    else why = '仍在 MA10/MA20 之一上方';

    return { broken: broken, down: down, repaired: repaired,
      ma10: ma10, ma20: ma20, below: below, why: why };
  }

  /**
   * 总龙的选定口径：**趋势决定身份，当日分数只做兜底**（2026-11-26）
   *
   * 之前的 pickLeader 取「当日综合分最高」——趋势拿不到分时（接口被拦、
   * 数据缺失），它就退化成「谁成交额大谁上」，于是出现「冰山冷热 46 分当了总龙」
   * 这种结果。而交易员认定的总龙是「趋势没破、涨幅最长的那个」，
   * 与今天成交额多大无关。
   *
   * 所以：只从未破位且有趋势数据的票里，取趋势分最高的一只；
   * 没有合格者才退回综合分（并由上层标注「趋势不可用」）。
   */
  function pickByTrend(cands) {
    const good = (cands || []).filter(function (c) {
      if (!c || !c.trend || !c.bars) return false;
      return !trendBroken(c.bars).broken;
    });
    if (!good.length) return null;
    /* trendOfBars 返回的是事实（days/gain/aboveMa20/...），**没有 total**；
       趋势分要经 trendParts 才算得出来。之前这里直接读 trend.total，
       全是 undefined，排序等于没做——于是"趋势定身份"退化成"取数组第一个"，
       也正是"修完之后还是冰山"的原因。 */
    good.sort(function (a, b) {
      /* 与 pickLeader 的 tr 口径完全一致：带当日 pct（涨停 +2 分），
         否则排序分与界面显示的「总龙度·趋势」对不上 */
      const ta = trendParts(a.trend, a.pct).total;
      const tb = trendParts(b.trend, b.pct).total;
      return (tb - ta) || ((b.leaderScore || 0) - (a.leaderScore || 0));
    });
    return good[0];
  }

  /** 涨停判定涨幅（对齐交易所规则：主板 10% / 创业·科创 20% / 北交 30% / ST 5%）
   *  阈值取比名义值低 0.2 个百分点的判定带（9.98→0.098），与主流复盘工具一致 */
  function limitChg(code, isST) {
    const c = String(code || '');
    if (isST) return 0.045;
    if (/^(43|83|87|92)/.test(c)) return 0.298;   // 北交所
    if (/^(30|68)/.test(c)) return 0.198;          // 创业板 / 科创板
    return 0.098;                                   // 主板
  }

  /**
   * 第一次连板的首日（2026-11-29，启动日战法口径）。
   * 启动日 = 最早的「今日涨停 ∧ 明日也涨停」的那天——第一段连续涨停的起点。
   * 用户口径明确：启动日不是趋势起点（冰山趋势起点 7 月下旬，首次连板却是
   * 10-13，差着三个月）——伴生/同期的判定必须用连板口径。
   * 涨停判定带复用 limitChg（主板 9.8% / 创科 19.8% / 北交 29.8%，与
   * limitUpFollowCount 同源同参）。整段日线无连板（只有零星首板）返回 null。
   */
  function firstLianbanStart(bars, code) {
    const arr = bars || [];
    const band = limitChg(code || (arr[0] && arr[0].code) || '');
    for (let i = 1; i < arr.length - 1; i++) {
      const prev = arr[i - 1].close, cur = arr[i].close, next = arr[i + 1].close;
      if (!(prev > 0) || !(cur > 0) || !(next > 0)) continue;
      if (cur / prev - 1 >= band && next / cur - 1 >= band) {
        return { idx: i, date: arr[i].date };
      }
    }
    return null;
  }

  /**
   * 昨停溢价统计（2026-11-27，口径对齐 Vibe-Astock 的赚钱效应/晋级率）
   *
   * 参考开源口径（github simonlin1212/vibe-astock，Apache-2.0）：
   *   · 赚钱效应 = 昨日涨停股今日的 均值/中位数/翻红率/再涨停率
   *     （中位数代表多数人体感，均值会被少数大涨拉高）
   *   · 晋级率按昨日档位分档：1进2 / 2进3 / 3板以上 分开算
   *   · 亏钱效应 = 昨日涨停股今日 跌超5% / 跌超7% / 跌停 的占比
   */
  function premiumStats(rows, context) {
    const c = context || {};
    const seen = {};
    const arr = (rows || []).filter(function (r) {
      if (!r || typeof r.pct !== 'number' || !isFinite(r.pct) || (c.asOf && !quoteStatus(r, c).fresh)) return false;
      if (r.code && seen[r.code]) return false;
      if (r.code) seen[r.code] = true;
      return true;
    });
    const n = arr.length;
    if (n < 5) return null;
    const pcts = arr.map(function (r) { return r.pct; }).slice().sort(function (a, b) { return a - b; });
    const median = n % 2 ? pcts[(n - 1) / 2] : (pcts[n / 2 - 1] + pcts[n / 2]) / 2;
    const avg = pcts.reduce(function (s2, x) { return s2 + x; }, 0) / n;
    const isPromoted = function (r) { return r.limitUp > 0 && r.price >= r.limitUp - 0.005; };
    const promoted = arr.filter(isPromoted);
    const red = arr.filter(function (r) { return r.pct > 0; });
    const bucket = function (lo, hi, label) {
      const sub = arr.filter(function (r) {
        const b = r.boards || 1;
        return b >= lo && (hi == null || b <= hi);
      });
      return {
        label: label, total: sub.length,
        promoted: sub.filter(isPromoted).length,
        rate: sub.length ? sub.filter(isPromoted).length / sub.length : null
      };
    };
    return {
      avg: avg, avgPct: avg, median: median, count: n,
      expected: c.expected || null, complete: c.expected > 0 && n === c.expected && c.poolComplete !== false,
      date: c.asOf || null,
      redRate: red.length / n,
      reLimit: promoted.length / n,
      down5: arr.filter(function (r) { return r.pct <= -5; }).length / n,
      down7: arr.filter(function (r) { return r.pct <= -7; }).length / n,
      dtRate: arr.filter(function (r) { return r.pct <= -9.5; }).length / n,
      advanceRate: promoted.length / n,          // 兼容旧字段（整体晋级率）
      promoted: promoted.length,
      promotion: [
        bucket(1, 1, '1进2'),
        bucket(2, 2, '2进3'),
        bucket(3, null, '3板以上')
      ]
    };
  }

  /**
   * 涨停跟随配对（2026-11-27，伴生共振的最终口径）
   *
   * 交易员说冰山是九阳的伴生，但日收益相关系数不支持（20/60/120 日
   * 分别 0.10/0.03/0.16，全部远低于 0.45），同日涨停重叠也只有 1 天。
   * 翻真实涨停日历才发现正确口径：**冰山的每个涨停都紧贴九阳的涨停
   * 前后 1 个交易日**（11-20↔19、11-23↔23、11-26↔25，共 3 次跟随）——
   * 伴生的本义是「总龙每次表态，伴生跟着表态」，是节奏跟随，不是形态复制。
   *
   * 度量：candidate 的每个涨停日，若总龙在该日前/当日/后 1 个交易日
   * 也有涨停，记一次跟随；跟随 ≥2 次 = 共振成立。
   */
  function limitUpFollowCount(barsC, barsL, days, codeC, codeL) {
    const arrC = (barsC || []).slice(-days);
    const arrL = (barsL || []).slice(-days);
    if (arrC.length < 3 || arrL.length < 3) return 0;
    /* 2026-11-28 修复:阈值按板块(code)取——20cm 票 +10% 的普通大阳不该判涨停,
       伴生共振此前被高估。优先用显式入参,缺省回退 bars 自带 code(兼容旧调用)。 */
    const bandC = limitChg(codeC || (arrC[0] && arrC[0].code) || '');
    const bandL = limitChg(codeL || (arrL[0] && arrL[0].code) || codeC || '');
    const isLimit = (prevClose, close, band) => {
      if (!(prevClose > 0)) return false;
      return close / prevClose - 1 >= band;
    };
    /* 总龙：日期 → 索引；以及每个索引是否涨停 */
    const idxOf = {};
    const luL = [];
    arrL.forEach(function (b, i) {
      idxOf[b.date] = i;
      luL[i] = i > 0 && isLimit(arrL[i - 1].close, b.close, bandL);
    });
    let follows = 0;
    for (let i = 1; i < arrC.length; i++) {
      if (!(arrC[i - 1].close > 0)) continue;
      if (arrC[i].close / arrC[i - 1].close - 1 < bandC) continue;
      const j = idxOf[arrC[i].date];
      if (j == null) continue;
      if ((luL[j - 1] || false) || luL[j] || (luL[j + 1] || false)) follows++;
    }
    return follows;
  }

  /**
   * 收益相关性（2026-11-26）：判断「伴生」靠的是共振，不是同题材。
   *
   * 圈内对伴生的定义里，同题材只是"强相关"的一种表现；九阳（机器人概念）
   * 与冰山冷热（制冷设备）分属两个行业，但同期启动、同涨同跌，
   * 交易员仍会称后者为伴生。所以判据用近 n 日收益的皮尔逊相关系数，
   * 同题材退化为「拿不到日线时的替代证据」。
   */
  function returnCorr(a, b, n) {
    if (!a || !b || a.length < 8 || b.length < 8) return null;
    const k = Math.min(n || 20, a.length - 1, b.length - 1);
    /* 以日期对齐，取共同的最近 k 个交易日 */
    const map = {};
    b.forEach(function (x) { map[x.date] = x.close; });
    const pairs = [];
    for (let i = a.length - 1; i > 0 && pairs.length < k; i--) {
      const d0 = a[i - 1], d1 = a[i];
      const c1 = map[d1.date], c0 = map[d0.date];
      if (!(d0.close > 0 && d1.close > 0 && c1 > 0 && c0 > 0)) continue;
      pairs.push([d1.close / d0.close - 1, c1 / c0 - 1]);
    }
    if (pairs.length < 8) return null;
    let sx = 0, sy = 0;
    pairs.forEach(function (p) { sx += p[0]; sy += p[1]; });
    const mx = sx / pairs.length, my = sy / pairs.length;
    let cov = 0, vx = 0, vy = 0;
    pairs.forEach(function (p) {
      const dx = p[0] - mx, dy = p[1] - my;
      cov += dx * dy; vx += dx * dx; vy += dy * dy;
    });
    if (vx <= 0 || vy <= 0) return null;
    return cov / Math.sqrt(vx * vy);
  }

  /**
   * 日线聚合周线 / 月线（2026-11-26）
   *
   * 为什么需要：腾讯两家与东财的 K 线都可能同时不可用，而唯一能用的
   * 独立源（同花顺 d.10jqka.com.cn）只提供日线，周线/月线路径返回 502。
   * 与其等上游补周线，不如把日线聚合成周线——聚合规则是确定的，
   * 不依赖任何一家的口径。
   *
   * 规则（与各家周线口径一致）：
   *   - 周：以周一为界（周一~周五归一根），跨年也按自然周
   *   - 月：按自然月
   *   - open 取首日开盘，close 取末日收盘，high/low 取区间极值，vol 累加
   *   - 日期标签用该周期**最后一个交易日**（图表 X 轴口径一致）
   */
  function aggregateBars(bars, unit) {
    if (!bars || !bars.length) return [];
    if (unit !== 'week' && unit !== 'month') return bars.slice();

    function keyOf(dateStr) {
      const d = new Date(dateStr + 'T00:00:00Z');
      if (isNaN(d.getTime())) return dateStr;
      if (unit === 'month') return dateStr.slice(0, 7);
      const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000);
      return monday.toISOString().slice(0, 10);
    }

    const out = [];
    const idx = {};
    bars.forEach(function (b) {
      const k = keyOf(b.date);
      let g = idx[k];
      if (!g) {
        g = idx[k] = { date: b.date, open: b.open, high: b.high, low: b.low,
          close: b.close, vol: b.vol || 0 };
        out.push(g);
        return;
      }
      g.high = Math.max(g.high, b.high);
      g.low = Math.min(g.low, b.low);
      g.close = b.close;
      g.date = b.date;
      g.vol += (b.vol || 0);
    });
    return out;
  }

  /**
   * 家数对账：主源与备用源同一天给出的涨停家数不会完全相等
   * （北交所、ST、曾涨停回封的计入规则各家不同）。差几只属常态，
   * 差得离谱说明其中一方数据不完整——这时候必须让人知道，
   * 而不是静默采纳一个可能缺了三分之一的池子。
   *
   * 容忍度取「5% 与 2 只的较大值」：小样本日（20 只涨停）容 2 只，
   * 大样本日（100 只）容 5 只，避免阈值把正常口径差判成故障。
   */
  function reconcileCounts(eastN, thsN) {
    const a = Number(eastN) || 0;
    const b = Number(thsN) || 0;
    if (!a || !b) return null;
    const diff = b - a;
    const tol = Math.max(2, Math.round(a * 0.05));
    return {
      east: a, ths: b, diff: diff, tol: tol,
      flag: Math.abs(diff) > tol,
      text: '东财 ' + a + ' / 同花顺 ' + b +
        (diff ? '（差 ' + (diff > 0 ? '+' : '') + diff + '）' : '（一致）')
    };
  }

  /**
   * 封板画像：首封、开板次数、回封时间（2026-11-26）
   *
   * 现有字段只记「炸板几次」，但交易员看的是**几点回封**：
   * 10:30 前回封是强势换手，14:50 才回封是资金勉强抬回去（烂板）。
   * 两者在「炸板 1 次」这个字段上完全一样。
   *
   * 用分时算：以当日最高价为涨停价（炸板股必到过板），
   * 跌破一分钱算开板，重新回到板上算回封。
   */
  function sealProfile(minutes) {
    if (!minutes || minutes.length < 30) return null;
    let hi = 0;
    minutes.forEach(function (m) { if (m.price > hi) hi = m.price; });
    if (!(hi > 0)) return null;

    const eps = 0.005;                 // 一分钱以内算仍在板上
    let firstSeal = null, breaks = 0, reseals = 0, lastReseal = null;
    let onBoard = false, everSealed = false;

    minutes.forEach(function (m) {
      const atLimit = m.price >= hi - eps;
      if (atLimit && !onBoard) {
        if (!everSealed) { firstSeal = m.t; everSealed = true; }
        else { reseals++; lastReseal = m.t; }
        onBoard = true;
      } else if (!atLimit && onBoard) {
        breaks++;
        onBoard = false;
      }
    });

    if (!everSealed) return null;
    /* 14:30 = 870 */
    const late = lastReseal != null ? lastReseal >= 870 : null;
    return {
      firstSeal: firstSeal, breaks: breaks, reseals: reseals,
      lastReseal: lastReseal, late: late, atClose: onBoard
    };
  }

  /** 分钟序号 → HH:MM，给界面用 */
  function hhmm(t) {
    if (t == null || !isFinite(t)) return '';
    const h = Math.floor(t / 60), m = Math.round(t % 60);
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  /**
   * 尾盘强度 + 卡异动识别（2026-11-24）
   *
   * 为什么需要：现有「主动性」只看封板时间与炸板次数，把三种完全不同的
   * 盘口记成同一件事：
   *   ① 被动炸板   封单被吃、反复开板         → 弱，该扣分
   *   ② 近线回落   偏离估算靠近参考线且尾盘回落，只描述共现现象
   *   ③ 尾盘急跌   14:30 后回落、收在均价下，不推断资金意图
   *
   * 输入是分时（S.minuteData：[{t 分钟序号, price, avg 当日均价}]），
   * 加上 3 日累计涨幅（贴线判断要用），输出可直接打标签的结论。
   */
  function tailStats(minutes, ctx) {
    if (!minutes || minutes.length < 20) return null;
    const last = minutes[minutes.length - 1];
    const close = last.price;
    if (!(close > 0)) return null;
    const vwap = last.avg > 0 ? last.avg : close;

    let high = -Infinity;
    minutes.forEach(function (m) { if (m.price > high) high = m.price; });

    // 14:30以前还没有尾盘证据，不能把早盘最后30点改名为尾盘。
    if (!(last.t >= 870)) return null;
    let base = null;
    for (let i = 0; i < minutes.length; i++) {
      if (minutes[i].t >= 870) { base = minutes[i].price; break; }
    }
    if (base == null) return null;

    const tail = base > 0 ? (close / base - 1) * 100 : 0;
    const vsHigh = high > 0 ? (close / high - 1) * 100 : 0;
    const aboveVwap = close >= vwap * 0.999;

    let kind = '平稳';
    let text = '尾盘 ' + (tail >= 0 ? '+' : '') + tail.toFixed(1) + '%';

    /* 偏离估算与回落同时出现，不解释为主动控盘。 */
    const dev3 = ctx && ctx.dev3 != null ? ctx.dev3 : null;
    const line3 = ctx && ctx.line3 ? ctx.line3 : 0.20;
    const nearLine = !!(ctx && ctx.state === 'estimate' && dev3 != null && dev3 >= line3 - 0.015 && dev3 <= line3 + 0.02);
    if (nearLine && tail <= -1.0) {
      kind = '近线回落';
      text = '偏离估算近参考线（3日 ' + (dev3 * 100).toFixed(1) + '%），尾盘回落 ' + tail.toFixed(1) + '%；原因待核';
    } else if (tail <= -1.5) {
      kind = '投河';
      text = '尾盘急跌 ' + tail.toFixed(1) + '%' + (aboveVwap ? '' : '，收在均价下');
    } else if (tail >= 0.5 && aboveVwap) {
      kind = '走强';
      text = '尾盘走强 ' + (tail >= 0 ? '+' : '') + tail.toFixed(1) + '%，均价上方';
    }

    return {
      kind: kind, text: text, tail: tail, vsHigh: vsHigh,
      aboveVwap: aboveVwap, vwap: vwap, dev3: dev3, nearLine: nearLine
    };
  }

  // 沪深交易规则2026版：区间涨幅之差。这里只提供滚动估算，不代替公告及重算周期。
  function alertRule(code) {
    const c = String(code || '').replace(/^(sh|sz|bj)/i,'');
    if (/^68\d{4}$/.test(c)) return { board:'科创板', line3:.30, benchmarkCode:'sh000688', benchmarkName:'科创50' };
    if (/^30\d{4}$/.test(c)) return { board:'创业板', line3:.30, benchmarkCode:'sz399102', benchmarkName:'创业板综' };
    if (/^60\d{4}$/.test(c)) return { board:'沪市主板', line3:.20, benchmarkCode:'sh000002', benchmarkName:'上证A股' };
    if (/^00\d{4}$/.test(c)) return { board:'深市主板', line3:.20, benchmarkCode:'sz399107', benchmarkName:'深证A股' };
    return null;
  }
  function alertRoom(bars, code, context) {
    if (!Array.isArray(bars) || bars.length < 4) return null;
    const c = context || {}, rule = alertRule(code), end = bars[bars.length-1];
    const date = value => String(value || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    const gain = n => bars.length > n && bars[bars.length-1-n].close > 0 && end.close > 0
      ? end.close / bars[bars.length-1-n].close - 1 : null;
    const r = { state:'unknown', asOf:date(end.date), gain3:gain(3), gain10:gain(10), gain30:gain(30),
      dev3:null, dev10:null, dev30:null, line3:rule ? rule.line3 : null, line10:1, line30:2,
      room3:null, room10:null, room30:null, near3:false, severe:null, benchmark:rule,
      source:c.source || bars.source || 'unrecorded', adjustment:c.adjustment || 'unverified',
      observedAt:c.observedAt || null, quoteTime:c.quoteTime || '', provisional:!!(c.quoteTime && String(c.quoteTime).slice(11,16)<'15:00'),
      reason:'缺对应基准指数', caveat:'滚动估算；未核公告重算、无涨跌幅限制日及异动次数；以交易所公告为准' };
    if (!rule) { r.reason='该市场暂未覆盖监管口径'; return r; }
    if (r.asOf<'2026-07-06') { r.reason='该历史日期未覆盖对应规则版本'; return r; }
    if (/ST|退/i.test(c.name || '') || c.noPriceLimit || c.corporateAction) {
      r.reason='特殊证券状态需核验，暂不套用普通股参考线'; return r;
    }
    if (c.adjustment !== 'qfq' && c.adjustment !== 'hfq' && c.adjustment !== 'verified-adjusted') {
      r.reason='复权口径未确认'; return r;
    }
    if (c.asOf && date(c.asOf) !== r.asOf) { r.reason='股票K线日期滞后'; return r; }
    if (c.benchmarkCode !== rule.benchmarkCode || !Array.isArray(c.benchmarkBars)) return r;
    const idx=c.benchmarkBars, imap={}, seen=new Set();
    let badDates=false;
    bars.forEach((v,i) => {
      const d=date(v.date);
      if (!/^\d{4}-\d\d-\d\d$/.test(d) || seen.has(d) || i>0 && d<=date(bars[i-1].date)) badDates=true;
      seen.add(d);
    });
    if (badDates) { r.reason='股票日期重复或乱序'; return r; }
    let invalid=false;
    idx.forEach((v,i)=>{ const d=date(v.date); if (!/^\d{4}-\d\d-\d\d$/.test(d) || imap[d] ||
      i>0 && d<=date(idx[i-1].date) || !Number.isFinite(v.close) || !(v.close>0)) invalid=true; imap[d]=v; });
    if (invalid || !idx.length || date(idx[idx.length-1].date)!==r.asOf) { r.reason='基准指数日期未对齐'; return r; }
    const deviation = n => {
      if (bars.length<=n) return null;
      const sample=bars.slice(-n-1), first=date(sample[0].date), last=r.asOf;
      if (first<'2026-07-06') return null;
      const window=idx.filter(v=>date(v.date)>=first && date(v.date)<=last);
      if (window.length!==sample.length || sample.some((v,i)=>date(v.date)!==date(window[i].date) || !Number.isFinite(v.close) || !(v.close>0))) return null;
      return gain(n) - (window[window.length-1].close/window[0].close-1);
    };
    r.dev3=deviation(3); r.dev10=deviation(10); r.dev30=deviation(30);
    if (r.dev3==null) { r.reason='交易日期不连续或基准缺失（可能停牌）'; return r; }
    r.state='estimate'; r.reason='';
    r.room3=(r.line3-r.dev3)*100; r.room10=r.dev10==null?null:(1-r.dev10)*100;
    r.room30=r.dev30==null?null:(2-r.dev30)*100;
    r.near3=r.dev3>=r.line3-.015 && r.dev3<=r.line3+.02;
    const severeHit=r.dev10!=null && r.dev10>=1-1e-10 || r.dev30!=null && r.dev30>=2-1e-10;
    r.severe=severeHit ? true : r.dev10!=null && r.dev30!=null ? false : null;
    r.upperCrossed=r.dev3>=r.line3-1e-10;
    r.lowerCrossed=r.dev3<=-r.line3+1e-10 || r.dev10!=null && r.dev10<=-.5+1e-10 || r.dev30!=null && r.dev30<=-.7+1e-10;
    return r;
  }

  /**
   * 主动性 0~6：封板越早、封单越厚、越不开板，越说明是它在带动。
   *
   * 这一项替换了原来的「活跃 6（换手率）」。换手对总龙是反向指标：
   * 大票总龙天然换手低（九阳 11-23 只换手 10.6%），而尾盘回封的伴生票
   * 换手 37% 反而拿满分。11-23 的对照很直接——
   *   九阳 09:44 封死、0 次炸板、封单 2.40 亿（0.99% 流通）
   *   冰山 13:59 才封、炸 4 次、封单 0.56 亿（0.69% 流通）
   * 复盘把前者称总龙、后者称伴生龙，差别正是主动性，不是换手。
   */
  function initiativeScore(c) {
    if (!(c.boards > 0)) return 0;                 // 没涨停就谈不上封板质量
    const t = c.firstSeal || 0;
    const mins = Math.floor(t / 10000) * 60 + Math.floor((t % 10000) / 100);
    let s = (mins && mins <= 600) ? 4                 // 10:00 前封板
      : (mins && mins <= 690) ? 2.5                  // 11:30 前
      : (mins && mins <= 840) ? 1                    // 14:00 前
      : 0.5;
    const seal = (c.floatCap > 0 && c.sealAmount > 0) ? c.sealAmount / c.floatCap : 0;
    s += seal >= 0.008 ? 2 : seal >= 0.003 ? 1 : 0;
    /* 开板次数的唯一真源是 breakTimes：东财池直接给（zbc）；
       同花顺池没有该字段，由分时画像 sealProfile.breaks 在 enrichTails 里回填。
       旧的「炸板池只知炸没炸过 → 拍脑袋扣 1.5」推断已删除。 */
    s -= Math.min((c.breakTimes || 0) * 0.5, 2);      // 开一次板扣 0.5，最多扣 2
    return Math.max(0, s);
  }

  /**
   * 人气口径 = 成交额 + 封单额。
   *
   * 成交额衡量的是「被满足的需求」，不是需求本身。封死的票买不到，
   * 成交额会被涨停板截断：九阳 11-23 09:44 封死、全天 0 炸板，成交 25.19 亿；
   * 当天成交额最大的宇树是 13:44 才封的 46.77 亿。拿成交额横比，等于因为
   * 「太强所以买不到」给人气打折——这正是「情绪太高被特意按下去」的那类失真：
   * 无论是被涨停板锁住，还是被外力压着不让成交，成交额都会失真，
   * 而涨停板上的封单是真实挂单，只是没成交。
   *
   * 所以人气取「成交额 + 封单额」：封单越厚，说明没被满足的需求越大。
   * 注意这只能修正「封住/压住导致成交额失真」的部分；真正的监管性限制
   * （停牌核查、限制交易）在行情数据里看不出来，只能靠公告，这里不做臆测。
   */
  function popAmount(c) {
    return Math.max(c.amount || 0, 0) + Math.max(c.sealAmount || 0, 0);
  }

  /**
   * 封死锁筹：早盘封板、几乎不开板、封单占流通 ≥0.5%。
   * 这类票的成交额天然偏小（买不到），人气要用封单补齐；反向的
   * 「反复开板、尾盘才回封」则说明分歧大，不享受这个解释。
   */
  function sealedLocked(c) {
    if (!(c.boards > 0)) return false;
    const t = c.firstSeal || 0;
    const mins = Math.floor(t / 10000) * 60 + Math.floor((t % 10000) / 100);
    const sealRatio = (c.floatCap > 0 && c.sealAmount > 0) ? c.sealAmount / c.floatCap : 0;
    return mins > 0 && mins <= 600 && (c.breakTimes || 0) <= 1 && sealRatio >= 0.005;
  }

  function leaderParts(c, ctx) {
    const tr = trendParts(c.trend, c.pct);
    const pop = Math.sqrt(popAmount(c) / (ctx.maxAmount || 1)) * 24;
    const str = Math.min(Math.max(c.pct || 0, 0) / 10, 1) * 14;
    const init = initiativeScore(c);
    const pos = ctx.heightCap > 0
      ? Math.min((c.boards || 0) / ctx.heightCap, 1) * 6 : 0;
    const arr = ctx.bySector[primarySector(c)] || [];
    const sec = c.industry && c.industry!=='其他' && arr.length && arr[0] === c ? 4 : 1.5;
    /* 审美·题材地位：主线板块的票加 4/3 分/特征，封顶 4 分。
       没传主线数据时为 0。 */
    const ml = ctx.mainlineMap && c.industry ? ctx.mainlineMap[primarySector(c)] : null;
    const main = ml ? Math.min(3, ml.featureCount) * 4 / 3 : 0;
    return {
      tr: tr.total, pop: pop, str: str, init: init, pos: pos, sec: sec, main: main,
      trend: tr
    };
  }

  function pickLeader(candidates, opts) {
    if (!candidates || !candidates.length) return null;
    const o = opts || {};
    const heightCap = o.heightCap || 0;

    /* 人气分母同样用「成交额 + 封单额」，口径必须和分子一致，
       否则封单厚的票会凭空多出一截分数 */
    let maxAmount = 0;
    candidates.forEach(function (c) { if (popAmount(c) > maxAmount) maxAmount = popAmount(c); });
    if (maxAmount <= 0) maxAmount = 1;

    // 板块内按成交额排序，用于判断「板块第一」
    const bySector = {};
    candidates.forEach(c => sectorNames(c).forEach(k => {
      if (!(bySector[k] || []).some(x=>x.code===c.code)) (bySector[k] = bySector[k] || []).push(c);
    }));
    Object.keys(bySector).forEach(function (k) {
      bySector[k].sort(function (a, b) { return (b.amount || 0) - (a.amount || 0); });
    });

    const ctx = {
      maxAmount: maxAmount, heightCap: heightCap, bySector: bySector,
      mainlineMap: o.mainlineMap || null
    };

    let best = null;
    candidates.forEach(function (c) {
      /* 二次评选（补齐趋势后重跑）必须清掉上一轮的标记，
         否则旧的总龙会一直挂着 isLeader */
      c.isLeader = false;
      const p = leaderParts(c, ctx);
      c.leaderScore = Math.round(p.tr + p.pop + p.str + p.init + p.pos + p.sec + p.main);
      c.leaderParts = p;
      /* 同分时趋势更长的胜出——总龙是穿越周期的那只 */
      if (!best || c.leaderScore > best.leaderScore ||
        (c.leaderScore === best.leaderScore && p.tr > best.leaderParts.tr)) best = c;
    });

    /* 近似平手看趋势：总龙是穿越周期的那只，几个点的差距通常来自
       当日成交额波动（九阳缩量封死 11 亿、东方海洋放量 25 亿），
       不该让冠军在这些噪声上换人。11-24 收盘九阳 79 / 东方 76，
       分差 3 而趋势 39.6 vs 31.1 —— 按趋势判，九阳仍是总龙。 */
    const margin = typeof o.tieMargin === 'number' ? o.tieMargin : 4;
    if (best) {
      const near = candidates.filter(function (c) {
        return best.leaderScore - c.leaderScore <= margin;
      });
      let pick = best;
      near.forEach(function (c) {
        if (c.leaderParts.tr > pick.leaderParts.tr) pick = c;
      });
      if (pick !== best) {
        best.isLeader = false;
        best = pick;
      }
    }

    if (!best) return null;
    best.isLeader = true;
    return best;
  }

  /** 池内总龙度（全局总龙缺失时的回退方案） */
  function leaderScore(x, maxAmount, heightCap) {
    const p = leaderParts(x, { maxAmount: maxAmount, heightCap: heightCap, bySector: {} });
    return Math.round(p.tr + p.pop + p.str + p.init + p.pos + 1.5);
  }

  /**
   * 板块内审美排序（文档 5.1 第 3 步「审美」）
   *
   * 板块内比的不只是分数，而是「辨识度」——同一板块里资金最先想到谁。
   * 五个维度都在板块内做相对比较，避免跨板块失真：
   *   身位 30  连板数 / 板块内最高板（板块内高标天然是焦点）
   *   人气 25  成交额，sqrt 压缩（板块内钱最多的地方）
   *   封单 20  封单额 / 流通市值（抢筹强度）
   *   时间 15  首封时间越早越强（9:30 前 15 分，收盘前只 3 分）
   *   换手 10  换手率 20% 封顶
   */
  function aesthetic(x, ctx) {
    const pos = ctx.maxBoards > 0
      ? Math.min((x.boards || 0) / ctx.maxBoards, 1) * 30 : 0;
    const pop = ctx.maxAmount > 0
      ? Math.sqrt(Math.max(x.amount || 0, 0) / ctx.maxAmount) * 25 : 0;
    const seal = Math.min(Math.max(x.sealRatio || 0, 0) / 0.06, 1) * 20;
    const turn = Math.min(Math.max(x.turnover || 0, 0) / 20, 1) * 10;

    const t = x.firstSeal || 0;
    const mins = Math.floor(t / 10000) * 60 + Math.floor((t % 10000) / 100);
    const time = (mins && mins <= 570) ? 15
      : (mins && mins <= 600) ? 11
      : (mins && mins <= 690) ? 7 : 3;

    return {
      total: Math.round(pos + pop + seal + turn + time),
      parts: { pos: pos, pop: pop, seal: seal, time: time, turn: turn }
    };
  }

  /** 审美等级 */
  function aestheticGrade(v) {
    if (v >= 80) return 'S';
    if (v >= 65) return 'A';
    if (v >= 50) return 'B';
    return 'C';
  }

  /**
   * 某个板块的成员明细，按审美分降序。
   * @param {String} name 板块名
   * @param {Array}  pool 已评分的短线池（含 sealRatio / boards / amount）
   */
  function sectorDetail(name, pool, extra) {
    const seen = {};
    const arr = [];
    (pool || []).forEach(function (x) {
      if (sectorNames(x).indexOf(name) < 0 || seen[x.code]) return;
      seen[x.code] = 1;
      arr.push(x);
    });

    // 补充当日强势但未涨停的同板块个股。
    // 板块的强势不该只由涨停的那几只代表，没封板但放量大涨的同样是资金焦点，
    // 只是审美分里身位、封单两项为 0，自然排在涨停股后面。
    (extra || []).forEach(function (x) {
      if (!x || !x.code || seen[x.code]) return;
      if (sectorNames(x).indexOf(name) < 0) return;
      if (!(x.pct > 0)) return;
      seen[x.code] = 1;
      arr.push(Object.assign({}, x, {
        boards: 0, breakTimes: 0, sealAmount: 0, sealRatio: 0,
        firstSeal: 0, inPool: false
      }));
    });

    if (!arr.length) return null;

    let maxBoards = 0, maxAmount = 0;
    arr.forEach(function (x) {
      if ((x.boards || 0) > maxBoards) maxBoards = x.boards;
      if ((x.amount || 0) > maxAmount) maxAmount = x.amount;
    });
    const ctx = { maxBoards: maxBoards, maxAmount: maxAmount || 1 };

    const list = arr.map(function (x) {
      const a = aesthetic(x, ctx);
      return Object.assign({}, x, {
        aes: a.total, aesParts: a.parts, aesGrade: aestheticGrade(a.total)
      });
    }).sort(function (p, q) { return q.aes - p.aes; });

    return {
      name: name,
      count: arr.length,
      limitUpCount: arr.filter(function (x) { return (x.boards || 0) > 0; }).length,
      maxBoards: maxBoards,
      amount: arr.reduce(function (s, x) { return s + (x.amount || 0); }, 0),
      sealTotal: arr.reduce(function (s, x) { return s + (x.sealAmount || 0); }, 0),
      list: list
    };
  }

  /** 整个短线池 */
  /**
   * 补涨龙接力上下文（文档「弱转强」补涨龙接力链的量化落地）。
   *
   * 每个板块回答两件事：
   *   龙头（昨日最高连板）今天是晋级还是断板？
   *   断板 → 今天是该板块的标准补涨节点（视频口径：海王式首板卡在龙头断板日）。
   *
   * 回测依据（tools/validate-relay.js，11/02-11/20 东财池 596 首板事件）：
   *   断板日同题材首板：r3 中位 +4.3%、胜率 77.1%（海王式标准节点）
   *   晋级日同题材首板：r1 中位 -1.3%、r3 中位 -2.1%（百洋式跟风掩护）
   *   两个分布几乎不重叠——「同题材」相同，差的只是「龙头断没断」，这是
   *   补涨逻辑里最重要的一条时间线规则。
   *
   * 高度预期带（H×60%~80%）在回测窗口内无法验证（当时市场高度被压在
   * 2~4 板，无大周期样本），只作提示性标注，不参与否决。
   */
  function buildRelayContext(pool, prevPool) {
    if (!prevPool || !prevPool.length) return {};
    const prevBy = {};
    prevPool.forEach(x => sectorNames(x).forEach(k => {
      if (!(prevBy[k] || []).some(p => p.code === x.code)) (prevBy[k] = prevBy[k] || []).push(x);
    }));
    const todayCodes = new Set(pool.map((x) => x.code));
    const relay = {};
    Object.keys(prevBy).forEach((k) => {
      const arr = prevBy[k].slice().sort((a, b) =>
        (b.boards - a.boards) || ((b.sealAmount || 0) - (a.sealAmount || 0)));
      const L = arr[0];
      if (!L || L.boards < 2) return;           // 只有 ≥2 板的算龙头
      relay[k] = {
        h: L.boards,                            // 龙头高度
        leaderCode: L.code,
        broke: !todayCodes.has(L.code),         // 断板 = 昨日龙头今日不在涨停池
        // 昨日封单强度（抱团临界判定用：封单占比大幅衰减 = 承接变弱）
        prevSealRatio: L.floatCap > 0 ? (L.sealAmount || 0) / L.floatCap : 0,
        // 补涨预期高度带（视频口径 60%~80%，提示性）
        expectedLo: Math.max(2, Math.round(L.boards * 0.6)),
        expectedHi: Math.max(2, Math.round(L.boards * 0.8))
      };
    });
    return relay;
  }

  function shortPool(pool, opts) {
    if (!pool || !pool.length) {
      return { list: [], sectors: [], heightCap: 0, leader: null, focusOnly: false };
    }
    const o = opts || {};
    const heightCap = o.heightCap != null ? o.heightCap
      : pool.reduce(function (m, x) { return Math.max(m, x.boards); }, 0);

    const sectors = buildSectors(pool);
    const sectorMax = {}, sectorMaxFloat = {};
    Object.keys(sectors).forEach(function (k) {
      sectorMax[k] = sectors[k].reduce(function (m, x) { return Math.max(m, x.boards); }, 0);
      sectorMaxFloat[k] = sectors[k].reduce(function (m, x) { return Math.max(m, x.floatCap); }, 0);
    });
    const ctx = {
      sectors: sectors, sectorMax: sectorMax, sectorMaxFloat: sectorMaxFloat,
      emotion: o.emotion || null,
      mainline: o.mainline || null,
      relay: buildRelayContext(pool, o.prevPool || [])
    };

    const list = pool.map(function (x) { return scoreLimitUpStock(x, ctx, heightCap); });

    /* 审美·题材地位与容量：只做标记不改分。
       评分里的「板块地位」维度已承担主线权重，这里叠加标签避免双计；
       支线板块、容量不足的票标出来，供「只看核心」过滤使用。 */
    if (o.mainline) {
      list.forEach(function (x) {
        /* 2026-11-28 修复:「其他」/缺失行业不挂主线/支线标签(伪板块无审美意义) */
        if (!x.industry || x.industry === '其他') return;
        const m = o.mainline[primarySector(x)];
        if (!m) return;
        x.sectorBreadth = m.breadth || null;
        x.mainlineCount = m.featureCount;
        x.mainSector = m.isMainline;
        x.tags.push(m.isMainline ? '主线' : '支线');
        if (x.amount != null && x.amount < 2e8) {
          x.flags.push('容量不足：成交额 < 2 亿，大资金进出困难');
        }
      });
    }

    list.sort(function (a, b) {
      return (Number(a.veto) - Number(b.veto)) || (b.score - a.score);
    });

    /* 龙头：优先用全局识别结果（它可能根本不在涨停池里）。
       2026-11-28 修复（总龙身份唯一性）：全局总龙存在但未入池时，不得在池内
       另立「总龙」——旧逻辑的兜底会给池内评分最高者盖 isLeader+「总龙」，
       与首页总龙打架（两只不同股票同时带总龙描述，个股页都会说「当前总龙」）。
       池内兜底仅在「根本没有全局身份」时生效（此时池内总龙就是全局身份）。 */
    let leader = null;
    if (o.leader) {
      list.forEach(function (x) {
        if (x.code === o.leader.code) {
          x.isLeader = true;
          x.leaderScore = o.leader.leaderScore;
          x.tags.unshift('总龙');
          leader = x;
        }
      });
    }
    if (!leader && !o.leader) {
      let maxAmount = 0;
      list.forEach(function (x) { if (popAmount(x) > maxAmount) maxAmount = popAmount(x); });
      list.forEach(function (x) { x.leaderScore = leaderScore(x, maxAmount, heightCap); });
      list.forEach(function (x) {
        if (!x.veto && (!leader || x.leaderScore > leader.leaderScore)) leader = x;
      });
      if (leader) {
        leader.isLeader = true;
        leader.tags.unshift('总龙');
      }
    }

    /* 龙头豁免：龙头是全局识别的，不该被池内的封板质量规则否决。
       文档 6.1-3 把「烂板 → 次日弱转强 → 再度回封」列为买点，
       所以烂板龙头保留在视野里，只是把风险标出来。 */
    if (leader && leader.veto) {
      leader.veto = false;
      leader.score = leader.rawScore;
      leader.flags.push('封板质量差，但为当前龙头，按回封/弱转强逻辑跟踪');
    }

    /* 总龙不挂「跟风 / 孤军 / 并列龙一」：
       这三者是「板块内相对位次」，和「全局总龙」放在同一行会自相矛盾。
       11-24 的实例：九阳是市场总龙，但在机器人概念 30 只里排第 7，
       标签行于是同时出现「总龙」和「跟风」——用户第一反应是"到底哪个"。
       位次信息没有丢，个股详情里有「题材地位 机器人概念 #7」。 */
    if (leader) {
      /* 2026-11-28:「龙一」也移除——总龙是全局身份,龙一是板块内位次,
         同挂让身份读起来像两个(与下方「跟风/孤军/并列龙一」同一修法);
         位次信息不丢,个股详情有「题材地位 板块 #N」 */
      leader.tags = leader.tags.filter(function (t) {
        return t !== '跟风' && t !== '孤军' && t !== '孤板' && t !== '并列龙一' && t !== '龙一';
      });
    }

    /* 黑名单同样豁免龙头：④⑤⑥⑦判的都是「可买到的跟风票」，
       总龙是全局识别的焦点，不该同时顶着「总龙」和「黑名单」
       两个标签。摘牌并留一条豁免说明，个股页按龙头节奏给判定。 */
    if (leader) {
      const blTag = leader.tags.indexOf('黑名单');
      if (blTag >= 0) leader.tags.splice(blTag, 1);
      if (leader.flags.some((f) => /黑名单/.test(f))) {
        leader.flags = leader.flags.filter((f) => !/黑名单/.test(f));
        leader.flags.push('黑名单判定豁免：总龙按龙头节奏跟踪');
      }
    }

    // 龙头排最前，其次按评分
    list.sort(function (a, b) {
      return (Number(a.veto) - Number(b.veto)) ||
        (Number(!!b.isLeader) - Number(!!a.isLeader)) ||
        (b.score - a.score);
    });

    // 高度压制时，除龙头外一律降级为「只观察」
    const focusOnly = heightCap <= 3;
    if (focusOnly) {
      list.forEach(function (x) {
        if (x !== leader && !x.veto) {
          x.focusOnly = true;
          x.flags.push('非龙头，当前高度下策略限制新增接力');
        }
      });
    }

    return {
      list: list, sectors: sectorRank(pool, 100),
      heightCap: heightCap, leader: leader, focusOnly: focusOnly
    };
  }

  /* ==========================================================
   * L3-B · 波段资金池（文档 5.2 / 4.10 月线选股法）
   * ========================================================== */

  /**
   * 月线：连续 4-5 个月放量（红量柱），累计涨幅 ≤ 50%
   * 周线：上升趋势
   * 日线：前有涨停 → 缩量到极致 → 买阴线
   */
  function analyzeSwing(bars, code) {
    if (!bars || bars.length < 120) return null;

    const months = aggregate(bars, 'month');
    const weeks = aggregate(bars, 'week');

    /* --- 月线堆量 ---
     * 关键：用「月均日成交量」而不是「月总成交量」做比较。
     * 当月是不完整月份，总成交量天然只有零头，直接比总量会永远判为缩量。
     */
    const avgDaily = (m) => (m.days > 0 ? m.vol / m.days : 0);
    const mMeta = months.map((m, i) => {
      const hist = months.slice(Math.max(0, i - 12), i);
      const avgHist = hist.length
        ? hist.reduce((s, x) => s + avgDaily(x), 0) / hist.length
        : avgDaily(m);
      return {
        volRatio: avgHist > 0 ? avgDaily(m) / avgHist : 1,
        red: m.close >= m.open,
        close: m.close
      };
    });
    // 从最近月份往前数，连续满足「放量 + 红柱」的月数
    // 当月常常只有几个交易日（甚至只有今天一根），若今天是阴线会把整个当月判成绿柱，
    // 导致堆量永远数不出来。样本不足 12 个交易日时，从上一个完整月开始数。
    let endIdx = mMeta.length - 1;
    if (months[endIdx] && months[endIdx].days < 12 && endIdx > 0) endIdx--;
    let heapMonths = 0;
    for (let i = endIdx; i >= Math.max(0, endIdx - 5); i--) {
      if (mMeta[i].volRatio >= 1.15 && mMeta[i].red) heapMonths++;
      else break;
    }
    const monthSpan = months.slice(-6);
    const gather = monthSpan.length >= 2
      ? (monthSpan[monthSpan.length - 1].close / monthSpan[0].close - 1) * 100 : 0;

    // 「翻倍的不看」：光看 6 个月会漏掉 18 个月涨了 3 倍的老票，补一条 250 日涨幅上限
    const gain250 = bars.length > 250
      ? (bars[bars.length - 1].close / bars[bars.length - 251].close - 1) * 100
      : (bars.length > 2 ? (bars[bars.length - 1].close / bars[0].close - 1) * 100 : 0);

    /* --- 周线趋势 --- */
    const wc = weeks.map((w) => w.close);
    const wMA = (n) => {
      if (wc.length < n) return 0;
      return wc.slice(-n).reduce((a, b) => a + b, 0) / n;
    };
    const w5 = wMA(5), w10 = wMA(10), w20 = wMA(20);
    const w5prev = wc.length >= 6 ? wc.slice(-6, -1).reduce((a, b) => a + b, 0) / 5 : w5;
    const weekUp = w5 > w10 && w5 > w5prev * 0.995 && (w20 === 0 || wc[wc.length - 1] > w20 * 0.97);

    /* --- 日线 --- */
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2] || last;
    const todayPct = prev.close > 0 ? (last.close / prev.close - 1) * 100 : 0;
    const ma5 = ma(bars, 5), ma10 = ma(bars, 10), ma20 = ma(bars, 20), ma60 = ma(bars, 60);
    const ma20prev = bars.length >= 23
      ? bars.slice(0, -3).slice(-20).reduce((s, b) => s + b.close, 0) / 20 : ma20;
    const ma20Up = ma20 > ma20prev;                       // 20日线拐头向上（文档 6.2 条件③）
    const v5 = volMA(bars, 5), v10 = volMA(bars, 10);
    const volShrink = v5 > 0 ? last.vol / v5 : 1;         // 今日量 / 5日均量
    const isYin = last.close < last.open;

    // 近20日涨停按板块判定，不能用9.5%把创业板普通长阳当涨停。
    let limitUpDays = 0, lastLimitIdx = -1;
    for (let i = Math.max(1, bars.length - 20); i < bars.length; i++) {
      const chg = (bars[i].close / bars[i - 1].close - 1) * 100;
      if (chg >= limitThreshold(code || '')) { limitUpDays++; lastLimitIdx = i; }
    }

    // 近 60 日是否放量突破过
    const pos60 = position(bars, 60);
    const pos250 = position(bars, 250);

    /* --- 综合判定 --- */
    const conditions = {
      heap: heapMonths >= 4 && gather <= 50 && gain250 <= 100,  // 连续放量 + 涨幅未翻倍
      weekUp: weekUp,                                // 周线上升
      ma20Up: ma20Up,                                // 20日线拐头
      bull: ma5 > ma10 && ma10 > ma20,               // 多头排列
      hasLimitUp: limitUpDays > 0,                   // 前有涨停
      shrink: volShrink <= 0.75,                     // 缩量到极致
      yin: isYin,                                    // 买阴不买阳
      // 文档要求「必须在底部，不能是高位」。但价格若已连涨 4-5 个月，
      // 250 日分位天然接近 1，用分位会跟「周线上升」自相矛盾。
      // 改成：6 个月涨幅≤50% 且离 60 日线不超过 35%（涨太多就不是买点了）。
      notHigh: gather <= 50 && (ma60 > 0 ? last.close / ma60 - 1 : 0) < 0.35,
      // 对大幅回落保留风险限制；成交量无法证明是否无人承接。
      // 回踩当天跌幅过大说明是破位而非洗盘，必须排除。
      steady: todayPct > -5,                         // 回踩当日不能是大阴破位
      aboveMa20: last.close > ma20 * 0.985           // 踩到20日线附近但不破
    };

    let score = 0;
    if (conditions.heap) score += 26;
    else if (heapMonths >= 3) score += 14;
    if (conditions.weekUp) score += 18;
    if (conditions.ma20Up) score += 14;
    if (conditions.bull) score += 10;
    if (conditions.hasLimitUp) score += 12;
    if (conditions.shrink) score += 10;
    if (conditions.yin) score += 6;
    if (conditions.notHigh) score += 8;
    else score -= 12;
    if (gather > 50) score -= 14;                     // 翻倍的不看
    if (!conditions.steady) score -= 18;              // 破位大阴，直接压分

    const buyReady = conditions.shrink && conditions.yin && conditions.hasLimitUp &&
      conditions.ma20Up && conditions.steady && conditions.aboveMa20 && conditions.notHigh;

    // 共享形态判定；旧缓存存在OHLC错位，旧精确收益数字已撤下，见标签审查报告。
    const pb = swingPatterns(bars, code);


    return {
      months, weeks, bars,
      heapMonths, gather, gain250, ma5, ma10, ma20, ma60, ma20Up,
      volShrink, isYin, limitUpDays, pos60, pos250, weekUp, todayPct,
      conditions, buyReady,
      pb: pb, pbBuyReady: pb.buyReady, pbTags: pb.tags,
      score: clamp(Math.round(score), 0, 100),
      grade: score >= 70 && buyReady ? 'A' : score >= 60 ? 'B' : score >= 45 ? 'C' : 'D'
    };
  }

  /** 形态事实，不代表买点成立。研究与App共用，禁止另写近似判定。 */
  function swingPatterns(bars, code) {
    const empty = { pullback: false, breakout: false, weeklyPullback: false, limitBase: false,
      tags: [], buyReady: false, historyComplete: false };
    if (!bars || bars.length < 120) return empty;
    const w = bars.slice(-180), n = w.length, i = n - 1, last = w[i], c = last.close;
    const avg = (end, k, key) => w.slice(end-k+1,end+1).reduce((s,b) => s+b[key],0)/k;
    const ma20 = avg(i,20,'close'), ma20p = avg(i-5,20,'close'), ma5 = avg(i,5,'close');
    const v5 = avg(i,5,'vol'), v5p = avg(i-1,5,'vol');
    const high60 = Math.max.apply(null,w.slice(-60).map(b=>b.close));
    const previous = w.slice(-61,-1).map(b=>b.close);
    const hi = Math.max.apply(null,previous), lo = Math.min.apply(null,previous);
    const dd = 1-c/high60, today = c/w[i-1].close-1;
    let made = false;
    // 60个观察点各需120日历史，完整口径至少179根。
    const complete = n >= 179;
    const queue = [];
    for (let j=0;j<n;j++) {
      while(queue.length && queue[0]<j-119) queue.shift();
      while(queue.length && w[queue[queue.length-1]].close<=w[j].close) queue.pop();
      queue.push(j);
      if(j>=119 && j>=n-60 && w[j].close>=w[queue[0]].close*0.999) made=true;
    }
    const pullback = complete && made && ma20>ma20p && dd>=0.005 && dd<=0.12 &&
      c>=ma20*0.97 && last.vol<v5*0.75 && !(c>last.open && c/last.open-1>0.03);
    const breakout = lo>0 && (hi-lo)/lo<=0.25 && c>hi && last.vol>=v5p*2 && today>=0.03;
    const dd3 = 1-c/Math.max(w[i-1].close,w[i-2].close,w[i-3].close);
    const weeklyPullback = c>=ma20 && w[i-1].close<w[i-2].close && dd3>=0.02 && dd3<=0.08 &&
      last.vol<w[i-1].vol && w[i-1].vol<w[i-2].vol && ma20>ma20p && ma5>ma20;
    let lu=-1;
    for(let j=i;j>=n-20;j--) if(w[j-1].close>0 && w[j].close/w[j-1].close-1>=limitChg(code||'')) { lu=j;break; }
    const seg=lu>=0 ? w.slice(lu).map(b=>b.close):[];
    const limitBase = lu>=0 && i-lu>=2 && Math.min.apply(null,seg)>=w[lu].close*0.97 &&
      (Math.max.apply(null,seg)-Math.min.apply(null,seg))/w[lu].close<=0.08 && last.vol<v5*0.8 && today>-0.05;
    const tags=[];
    if(weeklyPullback) tags.push('周线多头回踩');
    if(pullback) tags.push('强趋势回踩');
    if(limitBase) tags.push('涨停后横盘');
    if(breakout) tags.push('平台突破(仅观察)');
    return { pullback,breakout,weeklyPullback,limitBase,tags,
      buyReady:pullback||weeklyPullback||limitBase,historyComplete:complete };
  }

  /* 2026-12-01审查证据：1509只活跃股、复权日线、次日开盘入场、t+5退出、成本30bp。
   * 日均超额采用HAC(5)区间；为探索性事件研究，不是收益保证。
   * 由 reports/label-evidence.json 生成，复现入口 tools/audit-labels.js。 */
  var SIGNAL_EVIDENCE = {
    generated: '2026-12-01',
    window: ['2023-01-03','2026-11-27'],
    regimeBounds: {ztP60:55,ztP40:48},
    sig: {
      "低位放量涨停": {"n":2855,"days":804,"net":-0.009969,"lift":4.6e-05,"t":0.017252,"ci":[-0.005127,0.005218],"status":"未确认稳定优势","regimes":{"强":{"n":1365,"days":364,"win":0.377289},"中性":{"n":1212,"days":350,"win":0.391089},"弱":{"n":278,"days":90,"win":0.323741}}},
      "老龙反抽": {"n":190,"days":32,"net":0.120449,"lift":0.010259,"t":0.591826,"ci":[-0.023716,0.044233],"status":"未确认稳定优势","regimes":{"强":{"n":175,"days":26,"win":0.811429},"中性":{"n":14,"days":5,"win":0.857143},"弱":{"n":1,"days":1,"win":0}}},
      "主力洗盘": {"n":1539,"days":640,"net":0.000956,"lift":0.006515,"t":2.943151,"ci":[0.002176,0.010854],"status":"未确认稳定优势","regimes":{"强":{"n":742,"days":297,"win":0.45283},"中性":{"n":683,"days":287,"win":0.42899},"弱":{"n":114,"days":56,"win":0.412281}}},
      "突破回踩": {"n":1549,"days":638,"net":0.003609,"lift":0.006038,"t":2.788637,"ci":[0.001794,0.010282],"status":"未确认稳定优势","regimes":{"强":{"n":761,"days":285,"win":0.477004},"中性":{"n":617,"days":285,"win":0.429498},"弱":{"n":171,"days":68,"win":0.473684}}},
      "二波低吸": {"n":2676,"days":623,"net":-0.003031,"lift":0.006621,"t":1.810939,"ci":[-0.000545,0.013787],"status":"未确认稳定优势","regimes":{"强":{"n":1959,"days":330,"win":0.446146},"中性":{"n":614,"days":241,"win":0.403909},"弱":{"n":103,"days":52,"win":0.427184}}},
      "分歧转一致": {"n":3254,"days":777,"net":-0.000732,"lift":0.002882,"t":1.049668,"ci":[-0.002499,0.008263],"status":"未确认稳定优势","regimes":{"强":{"n":1671,"days":362,"win":0.485338},"中性":{"n":1427,"days":348,"win":0.430273},"弱":{"n":156,"days":67,"win":0.442308}}},
      "龙头首阴": {"n":1555,"days":565,"net":-0.020074,"lift":-0.009382,"t":-1.893557,"ci":[-0.019092,0.000329],"status":"未确认稳定优势","regimes":{"强":{"n":958,"days":286,"win":0.35595},"中性":{"n":473,"days":218,"win":0.443975},"弱":{"n":124,"days":61,"win":0.266129}}},
      "缩量回踩阴线": {"n":16079,"days":908,"net":-0.000186,"lift":0.005798,"t":4.693232,"ci":[0.003377,0.00822],"status":"未确认稳定优势","regimes":{"强":{"n":6536,"days":391,"win":0.456854},"中性":{"n":7345,"days":414,"win":0.429544},"弱":{"n":2198,"days":103,"win":0.466333}}},
      "高位放量滞涨": {"n":441,"days":306,"net":-0.004832,"lift":0.00742,"t":1.347114,"ci":[-0.003376,0.018216],"status":"未确认稳定优势","regimes":{"强":{"n":233,"days":154,"win":0.484979},"中性":{"n":182,"days":133,"win":0.379121},"弱":{"n":26,"days":19,"win":0.461538}}},
      "跌破20日线": {"n":131456,"days":938,"net":-5e-06,"lift":0.008014,"t":10.886226,"ci":[0.006571,0.009457],"status":"未确认稳定优势","regimes":{"强":{"n":47657,"days":414,"win":0.47418},"中性":{"n":63725,"days":417,"win":0.444206},"弱":{"n":20074,"days":107,"win":0.487945}}},
      "断板首日": {"n":19438,"days":940,"net":-0.002598,"lift":0.001248,"t":0.780732,"ci":[-0.001886,0.004383],"status":"未确认稳定优势","regimes":{"强":{"n":10303,"days":416,"win":0.461322},"中性":{"n":7049,"days":417,"win":0.413676},"弱":{"n":2086,"days":107,"win":0.422819}}},
      "断板次日大幅高开": {"n":331,"days":222,"net":0.001306,"lift":0.008585,"t":0.861507,"ci":[-0.010946,0.028115],"status":"未确认稳定优势","regimes":{"强":{"n":221,"days":141,"win":0.447964},"中性":{"n":95,"days":66,"win":0.515789},"弱":{"n":15,"days":15,"win":0.2}}}
    }
  };

  /**
   * 实盘环境分类：与回测分桶同一公式（涨停家数分位 × 昨停溢价符号）。
   * snapshot = loadMarket 的市场快照（含 zt / premium）。
   */
  function regimeOf(snapshot, bounds) {
    const s = snapshot || {};
    const b = (bounds || SIGNAL_EVIDENCE.regimeBounds);
    const zt = num(s.zt);
    const prem = s.premium;
    if (zt >= b.ztP60 && (prem == null || prem > 0)) return '强';
    if (zt <= b.ztP40 && prem != null && prem < 0) return '弱';
    return '中性';
  }

  /* 信号证据 → 决策卡可读文本 */
  function evidenceText(type, regime) {
    const e = SIGNAL_EVIDENCE.sig[type];
    if (!e) return '';
    const parts = ['活跃股事件研究 n=' + e.n + '，' + e.days + '日，次日开盘至t+5收盘，成本30bp，净均值 ' +
      (e.net >= 0 ? '+' : '') + (e.net * 100).toFixed(2) + '%，日均超额 ' +
      (e.lift >= 0 ? '+' : '') + (e.lift * 100).toFixed(2) + '%，' + e.status];
    const r = regime && e.regimes && e.regimes[regime];
    if (r && r.days >= 30) parts.push('历史' + regime + '环境净胜率 ' + Math.round(r.win * 100) + '%（' + r.n + '次/' + r.days + '日）');
    return '（' + parts.join('，') + '）';
  }

  /* ==========================================================
   * 买点识别（文档第六章）
   * ========================================================== */

  function detectSignals(bars, ctx) {
    const out = [];
    if (!bars || bars.length < 30) return out;
    /* 2026-11-28:指数详情页复用本函数——指数没有涨停/连板/龙头概念,
       涨停触发类信号(低位放量涨停/龙头首阴/老龙反抽/断板系)全部跳过,
       量价与趋势类(分歧转一致/缩量回踩/洗盘/突破回踩/二波/滞涨/破线)保留 */
    const isIdx = !!(ctx && ctx.isIndex);
    const n = bars.length;
    const last = bars[n - 1], prev = bars[n - 2], prev2 = bars[n - 3];
    const pct = (a, b) => (b > 0 ? (a / b - 1) * 100 : 0);
    const v5 = volMA(bars, 5), v5prev = volMA(bars, 5, 1);
    const ma20 = ma(bars, 20);
    const pos60 = position(bars, 60);

    /* 1) 分歧转一致（文档 6.1-2，首选买点）
     * 分歧日放巨量 → 次日缩量到一半以下转一致 */
    if (prev2 && prev2.vol > 0 && prev.vol > v5prev * 1.6 && last.vol < prev.vol * 0.55 &&
        last.close > prev.close) {
      const ratio = last.vol / prev.vol;
      out.push({
        type: '分歧转一致', level: 'buy', stars: 3,
        desc: '前日放量后，今日成交量为前日 ' + (ratio * 100).toFixed(0) + '%且收盘上涨',
        note: '仅记录量价组合，不能据此确认参与者已达成一致'
      });
    }

    /* 2) 低位首个放量涨停（文档 4.3 / 4.8）
     * 「低位」用 250 日分位判断：用 60 日会把「涨停把价格顶到 60 日新高」误判成高位。 */
    const chgLast = pct(last.close, prev.close);
    const pos250 = position(bars, 250);
    /* 涨停阈值随板块变：创业板/科创板 20%、北交所 30%。
       写死 9.5 会把 20cm 票的 +10% 普通大阳当成涨停，也会漏掉它们的真涨停。 */
    const sigLimit = limitThreshold((ctx && ctx.code) || '');
    if (!isIdx && chgLast >= sigLimit && last.vol > v5 * 2 && pos250 < 0.6) {
      out.push({
        type: '低位放量涨停', level: 'buy', stars: 3,
        desc: '低位放量涨停，量能为5日均量 ' + (last.vol / v5).toFixed(1) + ' 倍，资金异动',
        note: '放量涨停是形态事实；扣成本后的收益与环境适用性需另行验证'
      });
    }

    /* 3) 缩量回踩不破（文档 4.8 / 6.2 第二买点） */
    if (last.vol < v5 * 0.7 && last.close < last.open &&
        last.close > ma20 * 0.97 && ctx && ctx.hasLimitUp20) {
      out.push({
        type: '缩量回踩阴线', level: 'buy', stars: 2,
        desc: '缩量至5日均量 ' + (last.vol / v5 * 100).toFixed(0) + '%，收阴不破20日线',
        note: '价格与量能满足回踩条件，后续方向仍需确认'
      });
    }

    /* 4) 龙头首阴（文档 6.1-5）——指数无龙头,跳过 */
    const gain20 = bars.length > 21 ? pct(last.close, bars[n - 21].close) : 0;
    if (!isIdx && gain20 > 40 && last.close < last.open && prev.close > prev.open && last.vol > v5 * 1.2) {
      out.push({
        type: '龙头首阴', level: 'buy', stars: 2,
        desc: '20日涨幅 ' + gain20.toFixed(0) + '% 后首根放量阴线',
        note: '只描述强涨后的放量阴线，不自动确认龙头身份或次日反弹'
      });
    }

    /* 5) 放量滞涨 / 破位（卖出，文档 4.3 / 七） */
    if (pos60 > 0.9 && last.vol > v5 * 1.8 && Math.abs(chgLast) < 2.5) {
      out.push({
        type: '高位放量滞涨', level: 'risk', stars: 3,
        desc: '接近60日高点且放巨量不涨，量能 ' + (last.vol / v5).toFixed(1) + ' 倍',
        note: '量价背离风险提示，退出按预设止损与持仓计划执行'
      });
    }
    if (last.close < ma20 && ma20 < (bars.slice(0, -3).slice(-20).reduce((s, b) => s + b.close, 0) / 20)) {
      out.push({
        type: '跌破20日线', level: 'risk', stars: 2,
        desc: '价格跌破且20日线走平向下',
        note: '均线条件转弱，按预设止损管理；均线跌破不等于后续必跌'
      });
    }

    /* 7) 主力洗盘 / 缩量震荡（拉升后的缩量回调或横盘收敛） */
    const shk = detectShakeout(bars);
    if (shk) out.push(shk.signal);

    /* 8) 突破回踩低吸（回测：次日胜率 61.5% vs 基线 47.7%，tools/validate-lowbuy.js）
     *    涨停突破 20 日平台 → 6 根内回踩至平台顶（压力转支撑）且缩量 */
    const brkBack = detectBreakPullback(bars, (ctx && ctx.code) || '');
    if (brkBack) out.push(brkBack);

    /* 9) 二波低吸（回测：3日 +2.67% vs 基线 +0.25%，84 事件）
     *    大涨打开空间 → 回踩 20 日线止跌 → 连续 3 阳 */
    const wave2 = detectSecondWave(bars);
    if (wave2) out.push(wave2);

    /* 10) 老龙超跌反抽（四方向复盘"遣散费"的量化版，回测 tools/validate-directions.js）
     *    数据修正视频口径：深跌（20日≥30%）老龙的涨停反抽是 3~5 日修复行情
     *    （r3 +10.2% 胜率 80%），不是一天行情；浅跌组（22%~30%）次日胜率
     *    28.6% = 接飞刀，明确排除。 */
    if (!isIdx) {
      const bounce = detectOldDragonBounce(bars, (ctx && ctx.code) || '');
      if (bounce) out.push(bounce);
    }

    /* 11) 断板首日——不接飞刀(2026-11-28,tools/validate-fanbao.js 26 年回测,
     *     LOGIC.md R-L3C-13)。昨日涨停今日断板,当日收盘买入 r1 均 −2.42%
     *     (相对市场超额 −0.45%,t=−8.15),同一批事件等到次日开盘买入 +0.47%。
     *     断板股阴线收盘买得到,口径干净——只提示等明天,不构成买点。 */
    const thBreak = limitThreshold((ctx && ctx.code) || '');
    if (isIdx) return out.map(decorateSignal);
    const prevLimit = bars.length >= 3 && prev.close > 0 && bars[n - 3].close > 0 &&
      (prev.close / bars[n - 3].close - 1) * 100 >= thBreak;
    const todayLimit = prev.close > 0 && (last.close / prev.close - 1) * 100 >= thBreak;
    if (prevLimit && !todayLimit) {
      out.push({
        type: '断板首日', level: 'risk', stars: 1,
        desc: '昨日涨停今日断板,断板日不接飞刀',
        note: '按策略等待后续承接；旧研究含连板龙头与止损条件，不能套到所有单板断板事件'
      });
    }

    /* 12) 断板次日大幅高开——回避(同上回测:高开>4% 超额 −1.08%/日 t=−2.52,
     *     大幅低开反而是修复盘 +1.19%)。追断板后的高开是数据里唯一稳定为负的条件。 */
    const breakDay = bars.length >= 4 && bars[n - 4].close > 0 && prev2.close > 0 &&
      (prev2.close / bars[n - 4].close - 1) * 100 >= thBreak &&
      prev.close > 0 && (prev.close / prev2.close - 1) * 100 < thBreak;
    const gapUp = prev.close > 0 && last.open > 0 ? last.open / prev.close - 1 : 0;
    if (breakDay && gapUp >= 0.04) {
      out.push({
        type: '断板次日大幅高开', level: 'risk', stars: 2,
        desc: '断板后次日高开 +' + (gapUp * 100).toFixed(1) + '%,追高回避',
        note: '高开与后续收益需分开评估；按策略等待承接，不把历史组均值当作个股预测'
      });
    }

    return out.map(decorateSignal);
  }

  // Internal keys stay stable for saved records; labels describe observed facts.
  const SIGNAL_NAMES = { '龙头首阴': '强涨后放量阴线', '主力洗盘': '拉升后缩量回撤',
    '二波低吸': '回踩后连续回升', '分歧转一致': '放量后缩量上涨', '老龙反抽': '连板股深跌反弹',
    '周线多头回踩': '多头结构缩量回踩', '跌破20日线': '20日线下方且均线走弱' };
  function decorateSignal(signal) {
    return Object.assign({}, signal, { label: SIGNAL_NAMES[signal.type] || signal.type,
      level: signal.level === 'risk' ? 'risk' : 'observe' });
  }
  function prioritizedSignals(signals) {
    return (signals || []).slice().sort((a,b) => Number(b.level === 'risk')-Number(a.level === 'risk') || b.stars-a.stars);
  }

  /**
   * 老龙超跌反抽（"玄学遣散费"的量化版）。
   * 条件全部来自 tools/validate-directions.js 回测：
   *   老龙基因（120 日内有过连续 2 板段）+ 20 日跌幅 ≥30%（深跌组才有效）
   *   + 当日涨停形式大阳 + 收盘仍在 MA20 下方（趋势未反转）。
   * 样本 6 个（小样本如实标注）；浅跌组已被回测排除。
   */
  function detectOldDragonBounce(bars, code) {
    if (!bars || bars.length < 130) return null;
    const n = bars.length;
    const last = bars[n - 1];
    const pct = (a, b) => (b > 0 ? (a / b - 1) * 100 : 0);
    const th = limitThreshold(code);
    /* 当日涨停形式的大阳 */
    if (pct(last.close, bars[n - 2].close) < th - 0.4) return null;
    /* 老龙基因：近 120 日内出现过连续 2 板段（pct 是百分数口径，与 th 一致） */
    let wasDragon = false;
    for (let j = Math.max(2, n - 120); j < n; j++) {
      if (pct(bars[j].close, bars[j - 1].close) >= th &&
          pct(bars[j - 1].close, bars[j - 2].close) >= th) { wasDragon = true; break; }
    }
    if (!wasDragon) return null;
    /* 深跌 ≥30%：回测分界——浅跌组（22%~30%）次日胜率 28.6% 不做 */
    if (n < 21) return null;
    const d20 = last.close / bars[n - 21].close - 1;
    if (d20 > -0.30) return null;
    /* 趋势仍空头：收盘在 MA20 下方（站上 MA20 就是反转修复，另论） */
    const m20 = bars.slice(-20).reduce((s, b) => s + b.close, 0) / 20;
    if (last.close >= m20) return null;
    return {
      type: '老龙反抽', level: 'buy', stars: 2,
      desc: '有连板记录，20日深跌 ' + Math.round(-d20 * 100) + '% 后出现涨停反弹',
      note: '历史事件集中于少数日期，不能用小样本高胜率预测当前反弹'
    };
  }

  /**
   * 突破回踩低吸（低吸五法 P2，阈值来自 tools/validate-lowbuy.js 回测）。
   * 涨停突破 20 日平台 → 8 日内出现 → 6 根内回踩至平台顶 ±5% 且未破，
   * 近 3 日均量缩到突破日量的 55% 以下（缩量回踩才是洗，放量回踩是出）。
   */
  function detectBreakPullback(bars, code) {
    if (!bars || bars.length < 40) return null;
    const n = bars.length;
    const last = bars[n - 1];
    const pct = (a, b) => (b > 0 ? (a / b - 1) * 100 : 0);
    const th = limitThreshold(code);
    /* 突破日：近 8 日内放量大阳（≈涨停），收盘创前 20 日新高 */
    /* 从最近一天往回找：先找到的才是「这一次」突破。旧实现从 8 天前
       往前扫，遇到最老的那次就停——它的距离通常是 7，随后又被 dist>6
       丢掉，于是 1~6 天前的有效突破永远轮不到。 */
    let brk = -1;
    for (let j = n - 1; j >= n - 8; j--) {
      if (j < 21) continue;
      const chg = pct(bars[j].close, bars[j - 1].close);
      let prevTop = -Infinity;
      for (let k = j - 20; k < j; k++) prevTop = Math.max(prevTop, bars[k].close);
      if (chg >= th - 0.4 && bars[j].close > prevTop) { brk = j; break; }
    }
    if (brk < 0) return null;
    const dist = n - 1 - brk;
    if (dist < 1 || dist > 6) return null;
    /* 突破后未再显著新高（仍处回踩段） */
    for (let j = brk + 1; j < n; j++) {
      if (bars[j].close > bars[brk].close * 1.02) return null;
    }
    /* 平台顶 = 突破日前 20 日最高收盘（压力位 → 回踩后的支撑位） */
    let platTop = -Infinity;
    for (let k = brk - 20; k < brk; k++) platTop = Math.max(platTop, bars[k].close);
    if (!(last.close <= platTop * 1.05 && last.close >= platTop * 0.95)) return null;
    /* 缩量：近 3 日均量 < 突破日量 × 0.55 */
    const v3 = (bars[n - 1].vol + bars[n - 2].vol + bars[n - 3].vol) / 3;
    if (!(v3 < bars[brk].vol * 0.55)) return null;
    return {
      type: '突破回踩', level: 'buy', stars: 2,
      desc: '涨停突破 ' + platTop.toFixed(2) + ' 平台后回到参考区间，量缩至突破日 ' +
        Math.round(v3 / Math.max(bars[brk].vol, 1) * 100) + '%',
      note: '平台顶 ' + platTop.toFixed(2) + ' 为观察位；承接与实际买点需另行确认'
    };
  }

  /**
   * 二波低吸（低吸五法 P5，回测 84 事件 r3 +2.67% vs 基线 +0.25%）。
   * 30 日涨幅 ≥30% 打开空间 → 近 12 日回踩过 20 日线附近且未深破 →
   * 连续 3 阳（累计 <12%，二波未走完）。
   */
  function detectSecondWave(bars) {
    if (!bars || bars.length < 50) return null;
    const n = bars.length;
    const last = bars[n - 1];
    const gain = last.close / bars[n - 31].close - 1;
    if (gain < 0.3) return null;
    let touched = false;
    for (let j = n - 12; j < n; j++) {
      const m20 = bars.slice(j - 19, j + 1).reduce((s, b) => s + b.close, 0) / 20;
      if (bars[j].low <= m20 * 1.03) touched = true;
      if (bars[j].close < m20 * 0.93) return null;   // 深破 = 不是二波是反转
    }
    if (!touched) return null;
    for (let j = n - 3; j < n; j++) {
      if (!(bars[j].close > bars[j - 1].close)) return null;
    }
    const run = last.close / bars[n - 4].close - 1;
    if (run >= 0.12) return null;
    return {
      type: '二波低吸', level: 'buy', stars: 2,
      desc: '30日涨 ' + Math.round(gain * 100) + '% 后回踩20日线附近，最近3日收盘连续回升',
      note: '连续回升是形态事实，尚不能确认第二轮主升'
    };
  }

  /**
   * 主力洗盘判定（纯函数，回测脚本 tools/validate-shakeout.js 直接复用）。
   *
   * 洗盘与出货在盘面上的分水岭是「量」：
   *   洗盘——拉升后浅回踩，量温和萎缩，价格守住主力启动成本区；
   *   出货——回调还放量，或放量跌破启动位。
   * 因此判定围绕三件事：有没有拉升（启动阳线）、回调缩没缩量、结构破没破。
   *
   * 阈值全部由历史回测定（112 只 × 600 日，tools/validate-shakeout.js）：
   *   回撤 2~4% 桶 r3 +0.94%（胜率 56.7%）最优，4~6% 桶降至 47%，6% 以上转负；
   *   缩量 30% 以下桶胜率 41.7%——量缩过头是无承接阴跌不是洗盘；
   *   缩量 37.5~45% 桶最优（胜率 57.7%）；
   *   两条同时满足的强信号（旧 3 星档）：r1 +0.60% 胜率 58.1%，
   *   r3 +0.95% 胜率 58.1%（基线 48.7%）——而放宽到 2 星档次日反而跑输基线，
   *   故只上线强信号一档，宁缺毋滥。
   * 横盘震荡分型（距高点 <2%）回测 r3 跑输基线，已删除，不做。
   *
   * @param {Array} bars 日 K 升序，最后一根视为「今天」
   * @returns {Object|null} { signal, metrics } 或 null（不构成洗盘）
   */
  function detectShakeout(bars) {
    if (!bars || bars.length < 45) return null;
    const n = bars.length;
    const pct = (a, b) => (b > 0 ? (a / b - 1) * 100 : 0);
    const last = bars[n - 1];

    /* 平均量：截至 idx（含）的 n 日均量 */
    const avgVolAt = function (idx, k) {
      let s = 0;
      for (let i = idx - k + 1; i <= idx; i++) s += bars[i].vol;
      return s / k;
    };

    /* ---- 1) 启动阳线：近 12 日内放量大阳，取最近一次 ---- */
    let legIdx = -1;
    for (let i = n - 12; i <= n - 2; i++) {
      if (i < 5) continue;
      const chg = pct(bars[i].close, bars[i - 1].close);
      const vr = bars[i].vol / avgVolAt(i - 1, 5);
      if (chg >= 6 && vr >= 1.8) legIdx = i;
    }
    if (legIdx < 0) return null;

    /* ---- 2) 启动后的最高收盘与回撤：浅回踩（2%~4%）才算洗盘 ---- */
    let hiClose = bars[legIdx].close;
    for (let i = legIdx; i < n; i++) {
      if (bars[i].close > hiClose) hiClose = bars[i].close;
    }
    const drawdown = 1 - last.close / hiClose;      // 0 ~ 1
    const legGain = hiClose / bars[legIdx - 1].close - 1;
    if (!(legGain >= 0.05)) return null;            // 拉升幅度太小，谈不上洗盘
    if (drawdown > legGain * 0.5) return null;      // 回撤过半：出货不是洗盘
    if (drawdown < 0.02 || drawdown > 0.04) return null;

    /* ---- 3) 回调缩量：温和缩量（35%~45%）。
         量没缩够（>45%）分歧未尽；缩过头（<35%）是无承接阴跌 ---- */
    const legVol = Math.max(bars[legIdx].vol, 1);
    const v3 = (bars[n - 1].vol + bars[n - 2].vol + bars[n - 3].vol) / 3;
    const shrinkRatio = v3 / legVol;
    if (shrinkRatio < 0.35 || shrinkRatio >= 0.45) return null;
    const v5now = avgVolAt(n - 1, 5);
    if (!(last.vol > 0 && last.vol < v5now * 0.9)) return null;

    /* ---- 4) 结构不破：收盘守住启动成本区，20 日线向上 ---- */
    const legBase = bars[legIdx - 1].close;
    if (!(last.close > legBase * 0.99)) return null;
    const ma20 = bars.slice(-20).reduce((s, b) => s + b.close, 0) / 20;
    const ma20prev = bars.slice(-21, -1).reduce((s, b) => s + b.close, 0) / 20;
    if (!(ma20 > ma20prev)) return null;

    /* ---- 5) 回调期间无大阴破位 ---- */
    for (let i = legIdx + 1; i < n; i++) {
      if (pct(bars[i].close, bars[i - 1].close) < -7) return null;
    }

    const signal = {
      type: '主力洗盘', level: 'buy', stars: 3,
      desc: '拉升 ' + Math.round(legGain * 100) + '% 后浅回踩 ' +
        (drawdown * 100).toFixed(1) + '%，回调量温和缩至启动日 ' +
        Math.round(shrinkRatio * 100) + '%',
      note: '启动参考位 ' + legBase.toFixed(2) + '；缩量回撤无法识别主力洗盘或出货意图'
    };

    return {
      signal: signal,
      metrics: {
        kind: '回调洗盘',
        legIdx: legIdx, legGain: legGain,
        drawdown: drawdown, shrinkRatio: shrinkRatio,
        legBase: legBase, hiClose: hiClose
      }
    };
  }

  /* ==========================================================
   * 筹码分布
   *
   * 原理：每日成交的筹码按价格区间铺开，历史筹码按换手率逐日衰减。
   * 换手越充分，旧筹码被替换得越快，分布越集中在近期成交区。
   *
   * 局限（必须说清楚）：腾讯日 K 不提供历史换手率，这里用「当日量 ÷ 20 日均量」
   * 估计相对活跃度，再映射到 0.5%~12% 的换手区间。因此绝对数值仅供参照，
   * 形状（峰在哪、获利盘多少、集中度）是可信的。
   * ========================================================== */

  /**
   * @param {Array}  bars  日 K（升序）
   * @param {Object} opts  { bins, price, window, maxTurnover }
   */
  function computeChips(bars, opts) {
    const o = opts || {};
    if (!bars || bars.length < 20) return null;

    const win = Math.min(o.window || 150, bars.length);
    const seg = bars.slice(-win);
    const bins = o.bins || 96;

    let lo = Infinity, hi = -Infinity;
    seg.forEach(function (b) {
      if (b.low < lo) lo = b.low;
      if (b.high > hi) hi = b.high;
    });
    if (!(hi > lo)) return null;

    // 上下各留 3% 余量，避免峰贴着边缘
    const pad = (hi - lo) * 0.03;
    lo -= pad; hi += pad;

    const step = (hi - lo) / bins;
    const chips = new Float64Array(bins);
    const idxOf = function (p) {
      const i = Math.floor((p - lo) / step);
      return Math.max(0, Math.min(bins - 1, i));
    };

    // 流通股本（股），用于把成交量换算成换手率；拿不到则退回相对估算
    const floatShares = o.floatShares > 0 ? o.floatShares : 0;

    // 相对活跃度基准（仅在没有流通股本时使用）
    const vol20 = seg.slice(-20).reduce(function (s2, b) { return s2 + (b.vol || 0); }, 0) / 20 || 1;

    seg.forEach(function (b) {
      const vol = b.vol || 0;
      if (vol <= 0) return;

      /* 换手率：优先用「成交量 ÷ 流通股本」真实计算。
         这点很关键——用「相对 20 日均量 × 3%」估出来的换手率会系统性偏低：
         九阳近期日换手实际 20%，相对估算法只给 3%，导致半年低位的筹码
         衰减不掉，平均成本和集中度全错。
         拿不到流通股本时才退回相对估算。 */
      let tr;
      if (floatShares > 0) {
        tr = Math.min(45, Math.max(0.05, (vol * 100) / floatShares * 100)) / 100;
      } else {
        const rel = vol / vol20;
        tr = Math.min(12, Math.max(1.5, rel * 3)) / 100;
      }

      // 旧筹码衰减
      const decay = 1 - tr;
      for (let i = 0; i < bins; i++) chips[i] *= decay;

      /* 新增筹码：在 [low, high] 内按三角形分布，峰值在当日均价附近。
         通达信等软件的通行做法——成交密集在中间价位，两端稀少。 */
      const peak = (b.high + b.low + 2 * b.close) / 4;
      const halfSpan = Math.max((b.high - b.low) / 2, hi - lo <= 0 ? 0.01 : step * 0.5);
      const iLo = idxOf(b.low), iHi = idxOf(b.high);

      let wSum = 0;
      const w = [];
      for (let i = iLo; i <= iHi; i++) {
        const priceC = lo + (i + 0.5) * step;
        const d = Math.abs(priceC - peak) / halfSpan;
        const weight = Math.max(0, 1 - d);
        w.push(weight);
        wSum += weight;
      }
      if (wSum <= 0) {
        // 一字板等极端情况：全部堆在收盘价
        chips[idxOf(b.close)] += vol;
      } else {
        for (let k = 0; k < w.length; k++) {
          chips[iLo + k] += vol * (w[k] / wSum);
        }
      }
    });

    const total = chips.reduce(function (a, b) { return a + b; }, 0);
    if (!(total > 0)) return null;

    const price = o.price > 0 ? o.price : seg[seg.length - 1].close;

    /* 获利比例：成本低于现价的筹码占比 */
    let below = 0;
    for (let i = 0; i < bins; i++) {
      const pc = lo + (i + 0.5) * step;
      if (pc <= price) below += chips[i];
    }
    const profitRatio = below / total;

    /* 平均成本 */
    let wsum = 0;
    for (let i = 0; i < bins; i++) wsum += (lo + (i + 0.5) * step) * chips[i];
    const avgCost = wsum / total;

    /* 90% 成本区间（5% 与 95% 分位） */
    const target5 = total * 0.05, target95 = total * 0.95;
    let cum = 0, p5 = null, p95 = null;
    for (let i = 0; i < bins; i++) {
      cum += chips[i];
      if (p5 == null && cum >= target5) p5 = lo + (i + 0.5) * step;
      if (p95 == null && cum >= target95) { p95 = lo + (i + 0.5) * step; break; }
    }
    if (p5 == null) p5 = lo;
    if (p95 == null) p95 = hi;

    /* 集中度：(上-下)/(上+下)，越小越集中 */
    const concentration = (p95 + p5) > 0 ? (p95 - p5) / (p95 + p5) * 100 : null;

    /* 筹码峰：密度最高的价位 */
    let peakIdx = 0;
    for (let i = 1; i < bins; i++) if (chips[i] > chips[peakIdx]) peakIdx = i;
    const peakPrice = lo + (peakIdx + 0.5) * step;

    const dist = [];
    for (let i = 0; i < bins; i++) {
      dist.push({
        price: +(lo + (i + 0.5) * step).toFixed(2),
        qty: chips[i],
        ratio: chips[i] / total
      });
    }

    return {
      dist: dist,
      lo: lo, hi: hi, step: step,
      price: price,
      profitRatio: profitRatio,
      avgCost: avgCost,
      p5: p5, p95: p95,
      concentration: concentration,
      peakPrice: peakPrice,
      window: win,
      // 现价相对平均成本的位置，与「偏离成本」口径一致
      devFromAvg: (price / avgCost - 1) * 100
    };
  }

  /* ==========================================================
   * 个股深度分析
   *
   * 个股页的价值不在「把图放大」，而在回答四个问题：
   *   能不能买 / 买多少 / 亏在哪 / 凭什么
   * 下面每个字段都必须能直接落到某个动作上，不做纯展示性指标。
   * ========================================================== */

  /** 名义涨停幅度（%）：主板 10 / 创业板科创板 20 / 北交所 30 */
  function limitPct(code) {
    const c = String(code || '').replace(/\D/g, '');
    if (/^(30|688)/.test(c)) return 20;
    if (/^(8|4|920)/.test(c)) return 30;
    return 10;
  }

  /** 判定阈值（%）：留 0.5 的容差，避免 9.98% 这类收盘价舍入误差漏判 */
  function limitThreshold(code) {
    return limitPct(code) - 0.5;
  }

  /**
   * 涨停基因：这只票历史上被资金认可的程度。
   *
   * 接力交易的本质是赌次日溢价，而「次日溢价」在个股层面差异极大——
   * 有的票涨停后次日平均 +3%，有的 -2%。这个差异比任何技术形态都重要，
   * 却是通用行情软件不会直接给你的。
   *
   * 统计窗口默认 250 根日线（约一年）。
   */
  function limitUpGene(bars, code, window) {
    const n = bars.length;
    const win = Math.min(window || 250, n - 2);
    if (win < 20) return null;

    const th = limitThreshold(code);
    const start = n - win;
    let count = 0;
    let nextSum = 0, nextCnt = 0, nextUp = 0, nextLimit = 0;
    let lastIdx = -1;

    // 最后一根也要计入「涨停次数」与「最近涨停」——今天涨停是既成事实；
    // 但它没有次日，所以不参与次日溢价的统计。
    for (let i = Math.max(1, start); i < n; i++) {
      const prev = bars[i - 1].close;
      if (prev <= 0) continue;
      const p = (bars[i].close / prev - 1) * 100;
      if (p < th) continue;

      count++;
      lastIdx = i;

      if (i >= n - 1) continue;   // 今天涨停，次日数据尚未产生

      const nNext = (bars[i + 1].close / bars[i].close - 1) * 100;
      nextSum += nNext;
      nextCnt++;
      if (nNext > 0) nextUp++;
      if (nNext >= th) nextLimit++;
    }

    if (!count) {
      return {
        count: 0, window: win, threshold: th,
        avgNext: null, premiumRate: null, continueRate: null,
        lastDaysAgo: null,
        verdict: '一年内没有涨停，资金不认可，不适合接力'
      };
    }

    const avgNext = nextCnt ? nextSum / nextCnt : null;
    const premiumRate = nextCnt ? nextUp / nextCnt : null;
    const continueRate = nextCnt ? nextLimit / nextCnt : null;
    const lastDaysAgo = n - 1 - lastIdx;

    // 结论：把两个最关键的数（次日均值、溢价率）折成一句可执行的话
    let verdict;
    if (avgNext >= 2 && premiumRate >= 0.6) {
      verdict = '接力成功率高：隔夜溢价稳定（排板口径），开盘追高无优势';
    } else if (avgNext >= 0 && premiumRate >= 0.45) {
      verdict = '中性，接力看当天盘口，不能盲打';
    } else {
      verdict = '涨停后次日普遍不给溢价，接力性价比差';
    }

    return {
      count: count, window: win, threshold: th,
      avgNext: avgNext, premiumRate: premiumRate, continueRate: continueRate,
      lastDaysAgo: lastDaysAgo, verdict: verdict
    };
  }

  /** 成交量加权典型价，近n根；不识别真实持有人或其成本。 */
  function vwap(bars, n) {
    const seg = bars.slice(-n);
    let pv = 0, v = 0;
    seg.forEach(function (b) {
      const vol = b.vol || 0;
      pv += b.close * vol;
      v += vol;
    });
    return v > 0 ? pv / v : null;
  }

  /**
   * 技术位：压力与支撑。
   * 短线只在「离压力远、离支撑近」的位置介入，其余都是接刀子。
   */
  function techLevels(bars, price) {
    const n = bars.length;
    if (n < 20) return null;
    const p = price > 0 ? price : bars[n - 1].close;

    const seg20 = bars.slice(-20), seg60 = bars.slice(-60);
    const hi60 = Math.max.apply(null, seg60.map(function (b) { return b.high; }));
    const lo20 = Math.min.apply(null, seg20.map(function (b) { return b.low; }));
    const ma5 = ma(bars, 5), ma10 = ma(bars, 10), ma20 = ma(bars, 20), ma60 = ma(bars, 60);

    // 压力取「前高」与「上方最近的均线」中较近的
    const resCandidates = [];
    if (hi60 > p) resCandidates.push(hi60);
    [ma5, ma10, ma20, ma60].forEach(function (m) {
      if (m && m > p) resCandidates.push(m);
    });
    const resistance = resCandidates.length ? Math.min.apply(null, resCandidates) : null;

    // 支撑取「近 20 日低点」与「下方最近的均线」中较近的
    const supCandidates = [];
    if (lo20 < p) supCandidates.push(lo20);
    [ma5, ma10, ma20, ma60].forEach(function (m) {
      if (m && m < p) supCandidates.push(m);
    });
    const support = supCandidates.length ? Math.max.apply(null, supCandidates) : null;

    let align = '纠缠';
    if (ma5 && ma10 && ma20) {
      if (ma5 > ma10 && ma10 > ma20) align = '多头排列';
      else if (ma5 < ma10 && ma10 < ma20) align = '空头排列';
    }

    return {
      ma5: ma5, ma10: ma10, ma20: ma20, ma60: ma60,
      align: align,
      resistance: resistance,
      support: support,
      toResistance: resistance ? (resistance / p - 1) * 100 : null,
      toSupport: support ? (support / p - 1) * 100 : null,
      aboveMa20: ma20 ? (p / ma20 - 1) * 100 : null
    };
  }

  /** 相对强弱：个股近 N 日涨幅 vs 指数同期涨幅 */
  function relStrength(bars, indexBars, n) {
    const win = n || 20;
    if (!bars || !indexBars || bars.length <= win || indexBars.length <= win) return null;
    const s0 = bars[bars.length - 1 - win].close;
    const s1 = bars[bars.length - 1].close;
    const i0 = indexBars[indexBars.length - 1 - win].close;
    const i1 = indexBars[indexBars.length - 1].close;
    if (!(s0 > 0) || !(i0 > 0)) return null;
    const sr = (s1 / s0 - 1) * 100;
    const ir = (i1 / i0 - 1) * 100;
    const rs = (1 + sr / 100) / (1 + ir / 100);
    return {
      stockReturn: sr, indexReturn: ir, rs: rs,
      label: rs >= 1.05 ? '强于大盘' : rs <= 0.95 ? '弱于大盘' : '与大盘同步'
    };
  }

  /**
   * 个股综合评估。纯函数，不依赖网络，便于单测。
   *
   * @param {Array}  bars   日 K（升序，最后一根是当日）
   * @param {Object} quote  实时报价（可空）
   * @param {Object} ctx    { code, indexBars, emotion, poolItem, sectorInfo, isLeader,
   *                          capital, stopPct, phaseKey }
   */
  function analyzeStock(bars, quote, ctx) {
    const c = ctx || {};
    const q = quote || {};
    if (!bars || bars.length < 20) return null;
    /* 实盘环境分类（与回测分桶同一公式），供证据标注 */
    const regime = c.snapshot ? regimeOf(c.snapshot) : null;
    const snapshot = c.snapshot || null;

    const last = bars[bars.length - 1];
    const price = q.price > 0 ? q.price : last.close;
    const n = bars.length;

    /* ---- 位置 ---- */
    const v60 = vwap(bars, 60);
    const v20 = vwap(bars, 20);
    const pos60 = position(bars, 60);
    const pos250 = position(bars, 250);
    const vol5 = bars.slice(-5).reduce(function (s, b) { return s + (b.vol || 0); }, 0) / 5;
    const vol20 = bars.slice(-20).reduce(function (s, b) { return s + (b.vol || 0); }, 0) / 20;
    const vol60 = bars.slice(-60).reduce(function (s, b) { return s + (b.vol || 0); }, 0) / 60;
    const volTrend = vol20 > 0 ? vol5 / vol20 : 1;

    /* 个股量能要按长周期看才准：只比 5 日均量会被单日脉冲骗。
       同时给出「今日 ÷ 20 日均」「今日 ÷ 60 日均」和「在近 120 日的分位」。 */
    const todayVol = last.vol || 0;
    const v120 = bars.slice(-120).map(function (b) { return b.vol || 0; });
    const below120 = v120.length > 3
      ? v120.filter(function (v) { return v <= todayVol; }).length / v120.length : null;

    /* ---- 涨停基因 ----（指数无涨停概念，跳过） */
    const gene = c.isIndex ? null : limitUpGene(bars, c.code || (q.code || ''), 250);

    /* ---- 技术位 ---- */
    const tech = techLevels(bars, price);

    /* ---- 相对强弱 ----（指数相对自己是常数 1，无意义） */
    const rs = (c.isIndex || !c.indexBars) ? null : relStrength(bars, c.indexBars, 20);

    /* ---- 盘口审美（K线&盘口偏好：分歧转一致 / 弱转强 / 缩量回踩 / 滞涨破位）---- */
    let hasLimitUp20 = false;
    const th20 = limitThreshold(c.code || q.code || '');
    for (let i = Math.max(1, n - 20); i < n; i++) {
      const pc = bars[i - 1].close;
      if (pc > 0 && (bars[i].close / pc - 1) * 100 >= th20) { hasLimitUp20 = true; break; }
    }
    const signals = detectSignals(bars, { hasLimitUp20: hasLimitUp20, code: c.code || (q.code || ''), isIndex: c.isIndex });

    /* ---- 决策 ---- */
    const poolItem = c.poolItem || null;
    const em = c.emotion || null;

    const reasons = [];
    let verdict = 'watch';       // buy / watch / avoid
    let verdictText = '观察';

    const execution = executionState(Object.assign({}, poolItem || {}, q, { code: c.code || q.code }), {
      stale: c.stale, preopen: c.preopen, asOf: c.asOf, proof: c.executionProof || (poolItem && poolItem.executionProof), stopPct: c.stopPct
    });
    const entry = entryDecision(poolItem, em, Object.assign({}, c, { quote: q, execution: execution }));
    if (poolItem) {
      verdict = entry.verdict;
      verdictText = entry.text;
      reasons.push(entry.reason);
      if (poolItem.relay === 'ceiling') reasons.push('已在天花板，需破局才可参与');
      else if (poolItem.relay === 'thin') reasons.push('距天花板仅 1 板，性价比下降');
      if (poolItem.breakTimes >= 5) reasons.push('炸板 ' + poolItem.breakTimes + ' 次，封板质量差');
    } else {
      /* 不在涨停池：按位置与技术状态判断。
       * 这里的顺序有讲究——先排除不可逆的，再看位置，最后才是机会。
       */
      const todayPct = q.pct != null ? q.pct
        : (n > 1 ? (last.close / bars[n - 2].close - 1) * 100 : 0);
      const a20 = tech ? tech.aboveMa20 : null;

      if (tech && tech.align === '空头排列') {
        verdict = 'avoid';
        verdictText = '回避';
        reasons.push('均线空头排列，按趋势纪律回避新增；不代表每次反弹都会失败');
        // 当日走势是更紧迫的信息，不能被均线结论吞掉
        if (todayPct <= -5 && volTrend > 1.2) {
          reasons.push('且今日放量大跌 ' + todayPct.toFixed(1) + '%、近期量能放大，需关注下行风险');
        } else if (todayPct <= -5) {
          reasons.push('且今日缩量下跌 ' + todayPct.toFixed(1) + '%，承接强弱需另行确认');
        }
      } else if (todayPct <= -5 && volTrend > 1.2) {
        verdict = 'avoid';
        verdictText = '回避';
        reasons.push('今日放量大跌 ' + todayPct.toFixed(1) + '%、近期量能放大，需关注下行风险');
      } else if (todayPct <= -5) {
        verdict = 'watch';
        verdictText = '不接下跌';
        reasons.push('今日跌 ' + todayPct.toFixed(1) +
          '%且量能收缩，等待价格与承接企稳');
      } else if (a20 != null && a20 > 15) {
        verdict = 'watch';
        verdictText = '等回踩';
        reasons.push('偏离 20 日线 ' + a20.toFixed(0) + '%，回撤风险较高，等待更合适的位置');
      } else if (a20 != null && a20 > 8) {
        verdict = 'watch';
        verdictText = '偏离偏大';
        reasons.push('高于 20 日线 ' + a20.toFixed(0) + '%，等回踩到均线附近才有位置优势');
      } else if (a20 != null && a20 >= -2 && pos60 < 0.8) {
        verdict = 'watch';
        verdictText = '可观察买点';
        reasons.push('贴着 20 日线（' + (a20 >= 0 ? '+' : '') + a20.toFixed(1) +
          '%）且不在高位，符合缩量回踩的位置条件');
      } else if (a20 != null && a20 < -2 && a20 > -6) {
        verdict = 'watch';
        verdictText = '等企稳';
        reasons.push('跌破 20 日线 ' + a20.toFixed(1) + '%，等重新站上再看');
      } else {
        reasons.push('不在涨停池，按波段逻辑跟踪');
      }
    }

    /* ---- 审美叠加：盘口与筹码。只补充理由，不改既有判定分支；
         唯一的例外是「可参与」撞上风险信号时降为「只观察」——
         盘口审美明确不喜欢每次拉升都被砸、冲高回落的票 ---- */
    if (signals.length) {
      const top = prioritizedSignals(signals)[0];
      const evTxt = evidenceText(top.type, regime);
      reasons.push((top.level === 'risk' ? '风险信号 ' : '盘口审美 ') +
        (top.label || top.type) + '：' + top.desc + (evTxt ? ' ' + evTxt : ''));
      if (top.level === 'risk' && verdict === 'buy') {
        verdict = 'watch';
        verdictText = '只观察';
        reasons.unshift('风险信号 ' + top.type + '，等待风险解除后再确认买点');
      }
    }
    if (c.chips && c.chips.dist && c.chips.profitRatio != null) {
      const ch = c.chips;
      if (ch.profitRatio <= 0.3) {
        reasons.push('筹码模型估计获利比例 ' + Math.round(ch.profitRatio * 100) +
          '%，上方估算成本密集；该模型不能识别真实持有人');
      } else if (ch.profitRatio >= 0.65 && (ch.concentration == null || ch.concentration <= 30)) {
        reasons.push('筹码模型估计获利比例 ' + Math.round(ch.profitRatio * 100) +
          '%、估算成本较集中，承接仍需观察' +
          (ch.devFromAvg != null ? '，现价偏离平均成本 ' +
            (ch.devFromAvg >= 0 ? '+' : '') + ch.devFromAvg.toFixed(1) + '%' : ''));
      }
    }
    if (em && em.maxPosition <= 10) {
      reasons.push('当前情绪阶段仓位上限仅 ' + em.maxPosition + '%，不宜开新仓');
    }
    if (rs && rs.rs <= 0.95) reasons.push('近20日价格表现弱于大盘，无法据此推断资金意图');
    if (gene && gene.count === 0) reasons.push('一年内无涨停记录');
    /* 市场环境上下文：信号有效性随环境变化（SIGNAL_EVIDENCE 分桶口径） */
    if (regime && snapshot) {
      reasons.push('市场环境' + regime + '：涨停 ' + (snapshot.zt || 0) + ' 家' +
        (snapshot.premium != null
          ? '，昨停溢价 ' + (snapshot.premium >= 0 ? '+' : '') + snapshot.premium.toFixed(1) + '%'
          : ''));
    }

    /* ---- 补涨节点 / 高度预期（身份信息补充，不改判定） ---- */
    const poolTags = poolItem ? (poolItem.tags || []) : [];
    if (poolItem && poolItem.relayNode && poolTags.indexOf('补涨节点') >= 0 &&
        verdict !== 'avoid') {
      reasons.push('补涨节点：板块龙头 ' + poolItem.relayNode.h +
        ' 板今日断板，同题材首板形成观察事件；经验高度参考带 ' +
        poolItem.relayNode.expectedLo + '~' + poolItem.relayNode.expectedHi + ' 板，不代表目标价或断板预测');
    }
    if (poolItem) {
      const hiFlag = (poolItem.flags || []).filter((f) => /已达补涨预期/.test(f))[0];
      if (hiFlag && verdict !== 'avoid') reasons.push(hiFlag);
    }

    /* ---- 价位与仓位 ---- */
    const stopPct = c.stopPct == null ? 6 : c.stopPct;
    // 技术止损优先：若支撑位比固定百分比更近，用支撑位下方 1%，止损更省
    let stopPrice = price * (1 - stopPct / 100);
    let stopBasis = '固定 ' + stopPct + '%';
    if (tech && tech.support && tech.support < price) {
      const techStop = tech.support * 0.99;
      if (techStop > stopPrice && (price - techStop) / price < stopPct / 100) {
        stopPrice = techStop;
        stopBasis = '跌破支撑 ' + tech.support.toFixed(2);
      }
    }
    stopPrice = +stopPrice.toFixed(2);
    const entryProof = c.executionProof || (poolItem && poolItem.executionProof);
    if (execution.state === 'confirmed' && entryProof && entryProof.code === (c.code || q.code) &&
        entryProof.quoteTime === q.time && entryProof.stopPrice > 0 && entryProof.stopPrice < price &&
        entryProof.riskPct <= stopPct) {
      stopPrice = entryProof.stopPrice;
      stopBasis = '开板分时近6点低点下1分';
    }

    /* 止损锚点与固定预算不一致时必须说明——决策卡只给价位不给依据，
       用户会拿 -6% 的预算去套一个 5.4% 的实际止损 */
    if (stopBasis !== '固定 ' + stopPct + '%') {
      reasons.push('技术止损：' + stopBasis + '（跌破即离场，仓位仍按 ' + stopPct + '% 预算）');
    }

    if (c.anchorRisk && c.anchorRisk.level === 'severe') reasons.unshift('核心风险：' + c.anchorRisk.text);
    // 观察结论不产生开仓金额；数据与市场约束也不能被个股身份覆盖。
    const planRes = plan({
      capital: c.capital == null ? 100000 : c.capital,
      phaseKey: c.phaseKey || (em ? em.phaseKey : 'trial'),
      emotion: em,
      currentWeight: c.currentWeight,
      stockWeight: c.stockWeight,
      currentPlannedRisk: c.currentPlannedRisk,
      exposureIncomplete: c.exposureIncomplete,
      stopPct: stopPct,
      score: poolItem ? poolItem.score : 50,
      veto: verdict !== 'buy',
      blockedReason: verdict !== 'buy' ? (entry.reason || verdictText) : ''
    });
    if (verdict === 'buy' && planRes.suggested === 0) {
      verdict = 'watch';
      verdictText = '暂不开仓';
      reasons.unshift(planRes.note);
    }

    return {
      code: c.code || q.code || '',
      name: q.name || c.name || '',
      price: price,
      pct: q.pct != null ? q.pct : (n > 1 ? (last.close / bars[n - 2].close - 1) * 100 : 0),

      verdict: verdict,
      verdictText: verdictText,
      reasons: reasons,
      execution: execution,

      position: {
        vwap60: v60, vwap20: v20,
        devFromCost: v60 ? (price / v60 - 1) * 100 : null,
        pos60: pos60, pos250: pos250,
        volTrend: volTrend,
        vol: {
          today: todayVol,
          ma20: vol20, ma60: vol60,
          r20: vol20 > 0 ? todayVol / vol20 : null,
          r60: vol60 > 0 ? todayVol / vol60 : null,
          pct120: below120
        },
        turnover: q.turnover != null ? q.turnover : null,
        volRatio: q.volRatio != null ? q.volRatio : null
      },
      gene: gene,
      tech: tech,
      rs: rs,
      signals: signals,

      plan: {
        stopPrice: stopPrice,
        stopBasis: stopBasis,
        stopPct: +(((price - stopPrice) / price) * 100).toFixed(1),
        target1: +(price * (1 + limitPct(c.code || q.code || '') / 100)).toFixed(2),
        target2: +(price * 1.3).toFixed(2),
        suggested: planRes.suggested,
        firstEntry: planRes.firstEntry,
        amount: planRes.amount,
        firstAmount: planRes.firstAmount,
        phaseCap: planRes.phaseCap,
        remainingCap: planRes.remainingCap,
        note: planRes.note
      },

      // 已有字段（行情条用）
      floatCap: q.floatCap || null,
      totalCap: q.totalCap || null,
      pe: q.pe || null,
      pb: q.pb || null,
      amount: q.amount || null,
      open: q.open || null,
      high: q.high || null,
      low: q.low || null
    };
  }

  /* ==========================================================
   * L4 · 风控与仓位（文档第七、八章）
   * ========================================================== */

  /** 共享参与门槛。身份、评分只描述候选，是否允许新增风险由这里统一裁决。 */
  function entryDecision(item, emotion, context) {
    const x = item || {}, em = emotion, c = context || {};
    const result = (verdict, text, reason) => ({ verdict, text, reason });
    if (x.veto) return result('avoid', '回避', '已被涨停池评分否决：' +
      ((x.flags || [])[0] || '不符合条件'));
    if (x.relay === 'none') return result('avoid', '回避', x.relayText || '超出高度天花板，无接力价值');
    if ((x.tags || []).indexOf('黑名单') >= 0) return result('watch', '只观察',
      '触发黑名单标注，不做接力');
    if (c.stale || c.preopen || !em) return result('watch', '等待更新',
      c.preopen ? '盘前或集合竞价，等待开盘后确认' : '市场数据尚未确认，暂不开仓');
    if (em.dataIncomplete) return result('watch', '等待数据', '市场关键数据缺失，评分仅供参考，暂不开仓');
    if (c.quoteMissing) return result('watch', '等待行情', '当前报价不可用，历史收盘价仅供观察');
    if (c.exposureIncomplete) return result('watch', '等待持仓行情', '持仓报价未齐，可用仓位待确认');
    if (c.anchorRisk && c.anchorRisk.globalPause) return result('watch', '暂停新增', c.anchorRisk.text);
    if (c.premiumState && c.premiumState.pause) return result('watch', '等待赚钱效应', c.premiumState.text);
    if (!c.marketOnly) {
      const ar = c.anchorRisk;
      if (ar && (ar.affected || []).some(function (a) {
        return a.code === (x.code || c.code) || sameTheme(a, x, c.nested) ||
          ((c.relatedCodes || []).indexOf(x.code || c.code) >= 0);
      })) return result('watch', '核心受损', ar.text);
      if (ar && (ar.anchors || []).some(function (a) {
        return (!a.valid || !quoteStatus(a, c).fresh) && (a.code === (x.code || c.code) || sameTheme(a, x, c.nested) ||
          (c.relatedCodes || []).indexOf(x.code || c.code) >= 0);
      })) return result('watch', '等待核心行情', '相关核心报价待确认，暂不增加同组风险');
      if (x.sectorBreadth && x.sectorBreadth.pause) return result('watch', '等待扩散', x.sectorBreadth.text);
      if (x.sectorBreadth && x.sectorBreadth.state === 'unknown') return result('watch', '等待板块数据', x.sectorBreadth.text);
      const ex = c.execution || executionState(Object.assign({}, x, c.quote || x.executionQuote || {}), {
        stale: c.stale, preopen: c.preopen, asOf: c.asOf, proof: x.executionProof, stopPct: c.stopPct
      });
      if (ex.state !== 'confirmed') return result('watch', ex.state === 'locked' ? '等待成交机会' : '等待成交确认', ex.text);
    }
    if (em.phaseKey === 'peak') return result('watch', '只减不加', '高潮期按纪律只减不加，暂不开仓');
    if (em.maxPosition <= 10 || em.firstPosition === 0) return result('watch', '暂不开仓',
      '当前市场仓位上限 ' + em.maxPosition + '%，不宜开新仓');
    if (x.focusOnly || (em.heightSuppressed && !x.isLeader)) return result('watch', '只观察',
      '近5日高度参考为 ' + em.heightCap + ' 板，按当前策略限制非龙头新增接力');
    if (x.relay === 'ceiling') return result('watch', x.isLeader ? '只做回封' : '等待破局',
      '已在天花板，需破局才可参与');
    if (!item) return result('watch', '观察', '不在短线候选池，等待买点确认');
    if (x.isLeader) return result('buy', '观察条件通过', '当前总龙身份通过策略筛选，尚未验证成本后收益优势');
    return num(x.score) >= 65 ? result('buy', '观察条件通过', '接力分达标，允许进入模拟验证；实际买点与收益优势未确认')
      : result('watch', '观察', '接力分不足，等待更明确的买点');
  }

  /**
   * 仓位 = min(情绪阶段上限, 单笔风险预算 / 止损幅度)
   * 文档：单笔止损 -5%~-7%，可以不挣钱但不能亏本金。
   */
  function plan(opts) {
    const o = Object.assign({
      capital: 100000,
      phaseKey: 'trial',
      stopPct: 6,
      riskBudgetPct: 2,
      score: 60,
      veto: false
    }, opts || {});

    const table = POSITION_TABLE[o.phaseKey] || POSITION_TABLE.trial;
    const em = o.emotion;
    const finite = (v) => v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v));
    const phaseCap = em && finite(em.maxPosition)
      ? Math.min(table.max, clamp(Number(em.maxPosition), 0, 100)) : table.max;
    const firstCap = em && finite(em.firstPosition)
      ? Math.min(table.first, clamp(Number(em.firstPosition), 0, 100)) : table.first;
    const valid = finite(o.capital) && o.capital > 0 && finite(o.stopPct) && o.stopPct > 0 &&
      o.stopPct < 100 && finite(o.riskBudgetPct) && o.riskBudgetPct >= 0;
    const riskCap = valid ? (o.riskBudgetPct / o.stopPct) * 100 : 0;
    const currentWeight = Math.max(0, num(o.currentWeight));
    const stockWeight = Math.max(0, num(o.stockWeight));
    const remainingCap = Math.max(0, phaseCap - currentWeight);
    const singleCap = Math.min(phaseCap, firstCap * 2);

    // 个股评分对仓位的修正：A/B/C/D
    const scoreAdj = o.score >= 78 ? 1.0 : o.score >= 62 ? 0.8 : o.score >= 45 ? 0.5 : 0.25;

    const stockTarget = Math.min(phaseCap, riskCap, singleCap) * scoreAdj;
    const riskRemaining = finite(o.currentPlannedRisk)
      ? Math.max(0, num(o.capital) * .03 - Number(o.currentPlannedRisk)) : null;
    const accountRiskCap = riskRemaining == null ? 100
      : valid ? riskRemaining / o.capital / (o.stopPct / 100) * 100 : 0;
    let suggested = Math.min(Math.max(0, stockTarget - stockWeight), remainingCap, accountRiskCap);
    if (o.veto || !valid || o.phaseKey === 'peak' || o.exposureIncomplete) suggested = 0;
    // 向下取整：33.33% 的风险上限不能四舍五入成更大的风险。
    suggested = Math.floor(clamp(suggested, 0, 100) + 1e-9);

    const firstEntry = Math.min(firstCap, suggested);
    const amount = valid ? Math.floor(o.capital * suggested / 100) : 0;
    const firstAmount = valid ? Math.floor(o.capital * firstEntry / 100) : 0;
    const blocked = o.blockedReason || (!valid ? '资金或风险参数无效，请先检查设置'
      : o.exposureIncomplete ? '持仓报价未齐，可用仓位待确认'
      : o.phaseKey === 'peak' ? '高潮期只减不加，暂不开仓'
      : remainingCap <= 0 ? '现有持仓已达到市场仓位上限，暂无新增额度'
      : riskRemaining === 0 ? '账户计划止损风险已达总资金3%的模拟预算，暂无新增额度'
      : stockWeight >= singleCap && singleCap > 0 ? '该股已达到单只仓位上限，暂不加仓'
      : '当前阶段与风险预算下不建议开仓');

    return {
      phaseCap, firstCap, singleCap, remainingCap, riskCap, scoreAdj, riskRemaining,
      suggested, firstEntry, amount, firstAmount,
      stopPct: o.stopPct,
      singleRisk: valid ? Math.floor(o.capital * o.riskBudgetPct / 100) : 0,
      note: suggested === 0 ? blocked
        : '首仓 ' + firstEntry + '%（' + firstAmount.toLocaleString('zh-CN') + ' 元），'
          + '本次新增不超过 ' + suggested + '%'
    };
  }

  /** 止损/止盈价位 */
  function exits(price, opts) {
    const o = Object.assign({ stopPct: 6, mode: 'short', code: '' }, opts || {});
    const p = num(price);
    if (p <= 0) return null;
    /* 第一目标是「一个板」，幅度随板块：主板 10%、创业/科创 20%、北交所 30%。
       写死 +10% 会让 20cm 票在第一目标就减仓，把主升段砍掉一半。 */
    const first = (limitPct(o.code) / 100);
    return {
      stop: +(p * (1 - o.stopPct / 100)).toFixed(2),
      breakeven: +(p * 1.002).toFixed(2),         // 冲高回落时把止损放到成本线上方
      target1: +(p * (1 + first)).toFixed(2),     // 第一个板
      target2: +(p * 1.3).toFixed(2)              // 波段涨30%减一次仓
    };
  }

  /** 黑名单自查（文档第十章） */
  const BLACKLIST = [
    { k: '补涨龙', v: '低位补涨存在分化风险；该标签不能识别高位资金出货意图', auto: '选股自动标注' },
    { k: '高切低', v: '按策略限制低位跟随，不代表所有低位切换都会失败', auto: '选股自动标注' },
    { k: '跟风候选', v: '板块内相对位次靠后，独立收益优势未确认', auto: '选股自动标注' },
    { k: '首板', v: '除题材爆发日打龙一，其余不做', auto: '选股自动标注' },
    { k: '一进二/二进三', v: '跟风晋级按纪律限制新增，核心晋级仍需成交确认', auto: '选股自动标注' },
    { k: '穿越龙', v: '独苗高标且环境受限；当前样本不足，不给成功或失败概率', auto: '选股自动标注' },
    { k: '鱼尾/监管末期', v: '不吃鱼尾', auto: '选股自动标注' },
    { k: '下跌加仓', v: '按既定风险预算和止损执行，不因亏损临时放宽额度', auto: '持仓纪律' },
    { k: '集中持仓', v: '单只和账户总仓分别受上限约束，避免风险过度集中', auto: '持仓纪律' }
  ];

  /** Display taxonomy; internal tags remain compatible with filters and ledgers. */
  function labelInfo(text) {
    const key=String(text), risk=/黑名单|高位|炸板|抱团临界/.test(key);
    const identity=/龙一|总龙|中军|跟风|孤军|孤板|位次未知|伴生|卡位|主线|支线/.test(key);
    const pattern=/首板|节点|横盘|回踩|突破|堆量|周线|缩量|洗盘|反抽|二波|首阴/.test(key);
    const name=SIGNAL_NAMES[key] || (key==='黑名单'?'策略限制':key==='跟风'?'板块跟随':
      key==='极致缩量'?'明显缩量':key==='主动压盘'?'尾盘回落':key==='尾盘投河'?'尾盘急跌':key);
    return {key,label:name,group:risk?'risk':identity?'identity':pattern?'pattern':'fact',
      title:risk?'策略风险约束，不代表后续必跌':identity?'当前候选池内的相对身份，不代表收益排名':
        pattern?'价格与成交量形态，需另行确认执行条件':'行情或统计事实'};
  }

  YB.engine = {
    // L1
    emotion, EMOTION_ITEMS, POSITION_TABLE, PHASE_ADVICE, HEIGHT_ADVICE,
    volumeRegime, VOLUME_LEVELS, VOLUME_BASE_CAP,
    // L2
    volMA, ma, position, aggregate,
    // L3
    shortPool, sectorRank, buildSectors, conceptsOf, originalIndustry, industrySector, primarySector, sectorNames, themeKeys, membershipFields, pickLeader, leaderScore,
    trendOfBars, trendParts, popAmount, sealedLocked, tailStats, alertRule, alertRoom, sealProfile, hhmm, reconcileCounts, initiativeScore, aggregateBars, returnCorr, limitUpFollowCount, limitChg, firstLianbanStart, premiumStats, trendBroken, pickByTrend, stabilizePhase, PHASE_ORDER, cstDateStr,
    rankMainlines,
    sectorDetail, aesthetic, aestheticGrade,
    analyzeSwing, swingPatterns, detectSignals, detectShakeout, prioritizedSignals, evidenceText,
    analyzeStock, limitUpGene, relStrength, techLevels, vwap, limitThreshold, limitPct, computeChips,
    regimeOf, SIGNAL_EVIDENCE,
    // L4
    plan, entryDecision, exits, BLACKLIST, labelInfo,
    quoteStatus, limitBounds, sameTheme, anchorRisk, executionState, executionProof, premiumState, companionEvidence
  };
})(window.YB);
