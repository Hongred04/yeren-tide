/* ============================================================
 * 野人量化 · 应用主控
 * 负责：视图切换、数据编排、事件分发、自动刷新
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("app",["util","net","src","engine","pf","kline","ui","update","ledger","shadow","backup"]);

  const U = YB.util, S = YB.src, E = YB.engine, UI = YB.ui;
  const { $, $$ } = U;

  /* 安卓壳（Android 11+）推送的系统栏留白（状态栏/小白条/刘海）：
     转成 CSS 变量 --safe-top / --safe-bottom，全局避让统一走这两个变量。
     浏览器环境没有壳，回退到 CSS 里的 env()。 */
  window.__ybSafeArea = function (top, bottom) {
    var de = document.documentElement;
    de.style.setProperty('--safe-top', (parseInt(top, 10) || 0) + 'px');
    de.style.setProperty('--safe-bottom', (parseInt(bottom, 10) || 0) + 'px');
  };

  /* 四个 tab：风控归入「我的」，市场/选股/持仓是每日动线 */
  const TABS = [
    { k: 'market', n: '市场', icon: UI.ICON.market },
    { k: 'picks', n: '选股', icon: UI.ICON.picks },
    { k: 'portfolio', n: '持仓', icon: UI.ICON.portfolio },
    { k: 'mine', n: '我的', icon: UI.ICON.person }
  ];

  /** 设置二级页标题 */
  const NAV_TITLES = {
    risk: '风控与纪律',
    sectors: '题材榜',
    datasource: '行情与数据源',
    advanced: '高级',
    update: '软件更新',
    about: '关于'
  };

  const state = U.createState({
    tab: 'market',
    pickTab: 'short',
    pfTab: 'hold',         // 持仓页的两个分段：持仓 / 自选观察
    pfSort: 'mv',          // 持仓明细排序：市值 / 今日 / 盈亏 / 风险
    closedAll: false,      // 交割单是否展开全部
    watchSort: 'pct',      // 自选排序：涨幅 / 入池 / 新加入 / 名称
    watchManage: false,    // 自选多选管理态
    watchSel: null,        // Set<code>，管理态下已选
    watchFold: {},         // 自选分组折叠：{core:true, rest:false}
    watchDraft: '',        // 自选输入框草稿，重绘后不丢
    watch: { list: [], quotes: {}, rows: [], loaded: false },
    market: null,
    short: null,
    ztPool: null,          // 原始涨停池（重算评分时用）
    hotList: null,         // 当日强势股（板块页补全未涨停成员）
    hotBridged: null,      // 口径桥映射后的强势股副本（推理层专用，R-D0-08）
    conceptBlocks: [],     // 整体概念涨幅；stock_list不是全体成分，不能冒充上涨占比
    conceptBridge: null,   // 东财行业 → 同花顺概念 映射表
    conceptNested: null,   // 母题嵌套表 {子概念: 母题}（block_top 成分算出）
    industryMemo: null,    // code → 板块归属 memo（off-pool 候选用，R-D0-08）
    swing: null,
    swingScanning: false,
    swingProgress: 0,
    loading: false,
    lastMarketLoad: 0,
    // 设置二级页面栈：[{ name }]
    stack: [],
    // K 线页状态
    kline: null,
    klineDetach: null,
    // 市场首次加载失败（断网/限流）：空态给出重试入口，而不是骨架屏无限转
    marketLoadError: false,
    // 盘前/集合竞价：涨停池天然为空，属于正常盘面，不是加载失败
    preopen: false,
    // 涨跌家数条：默认只给两个数字与比例条，点箭头展开涨停/跌停/平盘细项
    breadthOpen: false,
    // 持仓快照
    pf: null,
    pfQuotes: null,
    pfLoading: false
  });
  const st=state.value;

  /* ---------------------------------------------------------
   * 盘中成交量进度曲线
   * A 股日内成交量分布呈 U 型，用锚点插值估算「此刻应完成
   * 全天成交量的百分之几」，用于把盘中成交量还原成全天口径，
   * 否则早上 9:50 的「量能环比」会严重偏低。
   * ------------------------------------------------------- */
  const VOL_CURVE = [
    [9 * 60 + 30, 0], [10 * 60, 18], [10 * 60 + 30, 30], [11 * 60, 40],
    [11 * 60 + 30, 48], [13 * 60, 48], [13 * 60 + 30, 57],
    [14 * 60, 67], [14 * 60 + 30, 80], [15 * 60, 100]
  ];

  /* 首屏耗时埋点（供诊断页读取，正常使用无副作用） */
  const PERF = { t0: Date.now(), marks: {} };
  window.__ybPerf = PERF;
  function perfMark(k) {
    try { PERF.marks[k] = Date.now() - PERF.t0; } catch (e) {}
  }

  function intradayFraction(now) {
    const d = now || new Date();
    const m = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
    if (m <= VOL_CURVE[0][0]) return 0.02;
    if (m >= 15 * 60) return 1;
    // 午休归到 11:30
    const mm = (m > 11 * 60 + 30 && m < 13 * 60) ? 11 * 60 + 30 : m;
    for (let i = 0; i < VOL_CURVE.length - 1; i++) {
      const a = VOL_CURVE[i], b = VOL_CURVE[i + 1];
      if (mm >= a[0] && mm <= b[0]) {
        const t = (mm - a[0]) / (b[0] - a[0]);
        return Math.max(0.02, (a[1] + (b[1] - a[1]) * t) / 100);
      }
    }
    return 1;
  }

  /* ---------------------------------------------------------
   * 市场数据编排
   * ------------------------------------------------------- */
  /* ---------------------------------------------------------
   * 首屏加载
   *
   * 早期是所有请求串成一条链（池子 → 昨日报价 → 量能K线 → 强势股榜），
   * 冷启动要 4 秒以上。实测各环节耗时：
   *   腾讯指数 0.5s / 东财四池 0.6s / 昨日报价 0.5s / 量能K线 1.5s / 强势股榜 2.5s
   * 全部串行相加就是 4.5s。现在拆成三层：
   *   ① 核心盘面：全部并行发，彼此不依赖 → ~0.7s 出首屏
   *   ② 量能趋势：日线走本地磁盘缓存，通常毫秒级，已并入①
   *   ③ 强势股榜：只影响龙头，用上次缓存兜底，后台刷新后补一次渲染
   * ------------------------------------------------------- */
  async function loadMarket(force) {
    if (st.loading) return;
    if (!force && st.market && Date.now() - st.lastMarketLoad < 15000) return;
    st.loading = true;
    const current=state.begin('market');
    setRefreshSpin(true);

    try {
      captureRiskAnchors();
      const prevDay = U.prevTradingDay(1);
      const prev2Day = U.prevTradingDay(2);

      // 昨日涨停池（历史名单，本地命中）→ 再拉今日报价。
      // 这条链与今日四池完全并行，不再串在它们后面。
      const prevInfoP = S.limitUpPool(prevDay)
        .then(function (prev) {
          if (!prev || !prev.length) return { prev: [], quotes: {} };
          return S.quotes(prev.map(function (x) { return x.code; }))
            .then(function (q) { return { prev: prev, quotes: q }; })
            .catch(function () { return { prev: prev, quotes: {} }; });
        })
        .catch(function () { return { prev: [], quotes: {} }; });

      /* 前日池（prev2）：周末/节假日实时快照过期时，昨停溢价的正确口径是
         「前日池 × 最近交易日收盘」——腾讯对前日池成员返回的快照恰好
         给出最近交易日的真实涨幅。与今日链并行，大概率命中本地缓存。 */
      const prev2InfoP = S.limitUpPool(prev2Day)
        .then(function (p2) {
          if (!p2 || !p2.length) return { prev: [], quotes: {} };
          return S.quotes(p2.map(function (x) { return x.code; }))
            .then(function (q2) { return { prev: p2, quotes: q2 }; })
            .catch(function () { return { prev: p2, quotes: {} }; });
        })
        .catch(function () { return { prev: [], quotes: {} }; });

      /* 题材口径：同花顺概念板块（今日 + 上一交易日）。
         与四池并行发，拿到就把涨停股的「行业」换成「题材」——
         板块榜、主线判定、板块内审美全部按题材算；
         拿不到（无网络/接口变更）就保持东财行业，不影响主流程。 */
      const bkStartedAt = Date.now();     // 迟到补挂延迟的自测起点
      /* 炸板池集合曾是 bkP 第三元素（assignConcepts 推断炸板次数用），
         该推断已改由分时画像回填，这里不再请求 */
      const bkP = (S.thsBlocks)
        ? Promise.all([S.thsBlocks(), S.thsBlocks(prevDay)]).catch(function () { return null; })
        : Promise.resolve(null);

      /* 盘前/集合竞价守卫（2026-11-27）：有的源在这个时段会把昨日池
         原样返回（涨停价、昨收全齐）——拿它跑全流程，等于把昨天当今天。
         这个时段一律按盘前处理：保留旧盘面 + 弱身份翻正。 */

      const preState = U.marketState();
      if (preState === 'pre' || preState === 'auction') {
          st.preopen = true;
        if (st.market) st.market.anchorRisk = { level: 'unknown', anchors: [], affected: [],
          text: '盘前核心风险待报价确认', globalPause: false };
        st.marketLoadError = false;
        if (!st.short || !st.short.list.length) {
          st.short = { list: [], sectors: [], heightCap: 0, leader: null, focusOnly: false };
        }
        fixWeakLeader().catch(function () {});
        return;   // finally 会 render
      }

      // 量能趋势（日线有磁盘缓存，通常毫秒级）
      const volP = computeMarketVolume().catch(function () { return null; });

      const [indexes, ztPool, dtPool, zbPool, breadth, prevInfo, prev2Info, volStat] =
        await Promise.all([
          S.indexQuotes().catch(function () { return []; }),
          S.limitUpPool().catch(function () { return []; }),
          S.limitDownPool().catch(function () { return []; }),
          S.brokenPool().catch(function () { return []; }),
          S.zdfenbu().catch(function () { return { up: 0, down: 0, flat: 0 }; }),
          prevInfoP,
          prev2InfoP,
          volP
        ]);

      perfMark('core');
      /* 昨日涨停池的行情陈旧检测：周末/节假日/盘前，腾讯返回的是
         「涨停当天」的收盘快照，昨池成员全部 ≈ +10%——用它算出来的
         溢价、晋级率、老龙异动全是假数据。85% 以上仍挂在涨停价
         就判定为陈旧，相关特征一律不用（交易日盘中/收盘后不受影响）。 */
      const prevRows = prevInfo.prev
        .map(function (x) {
          const q2 = prevInfo.quotes[x.code];
          return q2 ? Object.assign({ boards: x.boards || 1 }, q2) : null;
        })
        .filter(Boolean);
      const prevQuotesStale = prevRows.length >= 5 &&
        prevRows.filter(function (r) { return r.pct >= 8.5; }).length /
          prevRows.length >= 0.85;
      const prevQuotesValid = !prevQuotesStale;

      // 昨日涨停今日表现（溢价 / 晋级率）
      // 周末/节假日实时快照过期（prevQuotesStale）时，退回「前日池 × 最近
      // 交易日快照」口径——腾讯对前日池成员返回的恰好是最近交易日的真实涨幅
      /* 溢价统计统一走 E.premiumStats（口径对齐 Vibe-Astock：
         均值/中位数/翻红率/再涨停率/亏钱效应分布/分档晋级率） */
      let premium = null;
      if (prevInfo.prev.length && prevQuotesValid) {
        premium = E.premiumStats(prevRows, { asOf: E.cstDateStr(), expected: prevInfo.prev.length,
          poolComplete: !prevInfo.prev.some(function (x) { return x.poolComplete === false; }) });
      } else if (prev2Info && prev2Info.prev.length) {
        const rows2 = prev2Info.prev.map(function (x) { return prev2Info.quotes[x.code]; })
          .filter(Boolean);
        const valid2 = rows2.length >= 5 &&
          rows2.filter(function (r) { return r.pct >= 8.5; }).length / rows2.length < 0.85;
        if (valid2) {
          premium = E.premiumStats(rows2);
          if (premium) premium.weekend = true;
        }
      }

      /* 涨停池为空有三种原因，处理方式完全不同：
         ① 断网/限流：指数与涨跌分布也拿不到 → 失败态（有旧数据就先用旧的）；
         ② 盘前/集合竞价/开盘头几分钟：一只涨停都没有，是正常盘面；
         ③ 盘中接口抽风：保留上一份池子，避免界面闪成空表。
         早期把 ② 也当成 ①/③：市场页报"加载失败"（或弹"东财限流"），
         同时 st.short 一直是 null，选股页骨架屏无限转——11-24 早上
         盘前打开 App 撞上的就是这个。
         现在先看「网络活着没有」（指数或涨跌家数拿到即算活着），再分流。 */
      if (!ztPool.length) {
        const netAlive = indexes.length > 0 ||
          (breadth && (breadth.up + breadth.down + breadth.flat) > 0);
        st.lastMarketLoad = Date.now();

          if (!netAlive) {
          if (st.market) {
            st.market.stale = true;
            st.market.refreshFailed = true;
                  UI.toast('行情接口异常，暂用上一份数据');
            return;   // finally 会 render，旧盘面继续显示
          }
          st.marketLoadError = true;
              UI.toast('行情加载失败，请检查网络后重试');
          return;
        }

        /* 网络通、今天确实还没有涨停：给空池而不是 null，
           否则选股页会一直停在骨架屏 */
          st.preopen = true;
        st.marketLoadError = false;
        if (!st.short || !st.short.list.length) {
          st.short = { list: [], sectors: [], heightCap: 0, leader: null, focusOnly: false };
        }
        /* 旧盘面的总龙若是弱身份（昨日趋势不可用会话按人气选的），
           盘前网络空闲，正好当场按趋势翻正——不能让错误身份挂一上午 */
        fixWeakLeader().catch(function () {});
        return;   // finally 会 render：有快照继续显示上一交易日，没有就走盘前空态
      }
      st.marketLoadError = false;
      st.preopen = false;

      const maxBoard = ztPool.reduce(function (m, x) { return Math.max(m, x.boards); }, 0);
      const volRatio = volStat ? volStat.volRatio : 1;

      /* 近5日峰值：前两个交易日直接用已经拉到的涨停池算（真实数据，
         不依赖你打没打开过 App），更早的三天读本地历史，缺了就跳过。
         早期只读本地历史，窗口会滑到上周（11-23 因此把 11-12 的 5 板
         算成「近5日峰值」，而近 5 日实际只有 4 板）。 */
      const skipHist = {};
      skipHist[prevDay] = 1;
      skipHist[prev2Day] = 1;
      const height5 = Math.max(
        peakBoards(prevInfo.prev),
        peakBoards(prev2Info.prev),
        recentHeightPeak(skipHist)
      );

      const snapshot = {
        zt: ztPool.length || breadth.limitUp || 0,
        dt: dtPool.length || breadth.limitDown || 0,
        /* 备用源模式下跌停池/炸板池接口也是东财的，家数由同花信封提供 */
        zb: zbPool.length || breadth.zb || 0,
        maxBoard: maxBoard,
        up: breadth.up,
        down: breadth.down,
        flat: breadth.flat || 0,
        dataIncomplete: !indexes.length || !(breadth.up + breadth.down > 0),
        volRatio: volRatio,
        premium: premium ? premium.avgPct : null,
        advanceRate: premium ? premium.advanceRate : null,
        height5: height5
      };

      /* 题材归属：一只票可能同时属于多个概念（机器人概念 67 / 人形机器人 51 /
         新能源汽车 50），按「成分最大的板块」归一个，避免同一只票在榜上出现两次。 */
      let conceptHit = 0;
      let conceptLanded = false;    // 概念是否赶上了首屏预算（自测用）
      try {
        /* 同花顺 block_top 单次 0.4~0.9s（212KB gzip），今日+昨日两个请求并行；
           预算 1600ms 是为了不把首屏拖太久——超时就先按行业口径出图，
           下一次刷新（30s）大概率命中 5 分钟缓存，题材口径自然补上。 */
        /* 同花顺概念接口冷启动实测 2.0~2.1s（之后 5 分钟缓存命中），
           单次 1.6s 超时会让这一轮直接退回行业口径——用户看到的就是
           「同花顺明明加了却没生效」。先等 800ms，没到再等 1.7s，
           最长 2.5s；仍拿不到就先按行业出图，下次刷新（缓存已热）自然补上。 */
        const sticky = stickyMap();
        let bks = await raceTimeout(bkP, 800, null);
        if (!bks) bks = await raceTimeout(bkP, 1700, null);
        if (bks && bks[0]) {
          st.conceptBlocks = bks[0].map(function (b) { return Object.assign({}, b, { stale: !!bks[0].stale }); });
          conceptLanded = true;
          conceptHit += assignConcepts(ztPool, bks[0], sticky);
          /* 昨日池也按当日粘滞归属——同一只票全天同一概念,主线/溢价特征才连贯 */
          assignConcepts(prevInfo.prev, bks[1], sticky);
          /* 母题嵌套（机器人概念 ⊇ 人形机器人）：从今日成分算，主线判定用。
             必须在 saveSticky 之前——嵌套随粘滞一起落盘 */
          st.conceptNested = nestedFromBlocks(bks[0]);
          saveSticky(sticky);
        } else if (Object.keys(sticky).length) {
          /* 2026-11-28 修复(「题材榜单一直在变」的口径来回切):概念接口本次超时,
             但当日已拿到过概念归属 → 用当日粘滞归属,不再退回东财行业口径。
             旧行为:这次退行业、下次概念回来又切题材,板块榜整块跳变 */
          ztPool.forEach(function (x) {
            const k = sticky[x.code];
            if (k) {
              if (!x.hybk) x.hybk = x.industry;
              x.industry = k.name;
              x.conceptDays = k.days;
              conceptHit++;
            }
          });
        }
      } catch (e) { /* 走行业口径 */ }

      /* 题材管线自测（R-D0-08 配套）：预算内没赶上、迟到补挂耗时、覆盖率。
         没有这三个数，「同花顺优先生效了没」永远只是感觉，不是测量。 */
      const conceptStats = {
        at: Date.now(),
        coverage: ztPool.length ? conceptHit / ztPool.length : 0,
        budgetMiss: !conceptLanded,
        lateMs: null
      };

      /* 板块数据同花顺优先（2026-11-28）：概念接口「慢」不等于「失败」。
         上面 800/1700ms 预算没等到 → 先按东财行业出图（只是过渡态），
         bkP 继续在后台跑；一旦到达立即把今日/昨日池补挂题材、重算主线与
         板块榜，不等下一次 30s 刷新。东财行业仅在同花顺真失败（报错/空）时
         才是终态口径。 */
      if (bkP && typeof bkP.then === 'function') {
        bkP.then(function (bks2) {
          if (!bks2 || !bks2[0]) return;
          if (!st.market || st.market.conceptMode) return;   // 首屏已赶上，无需补
          if (!st.ztPool || !st.ztPool.length) return;
          const sticky2 = stickyMap();
          const hit = assignConcepts(st.ztPool, bks2[0], sticky2);
          if (st.prevPool && st.prevPool.length && bks2[1]) {
            assignConcepts(st.prevPool, bks2[1], sticky2);
          }
          if (!hit) return;
          st.conceptBlocks = bks2[0].map(function (b) { return Object.assign({}, b, { stale: !!bks2[0].stale }); });
          st.conceptNested = nestedFromBlocks(bks2[0]);
          saveSticky(sticky2);
          st.market.conceptMode = true;
          /* 迟到补挂本身也要可测量：延迟与补挂后的覆盖率 */
          st.market.conceptStats = {
            at: Date.now(),
            coverage: st.ztPool.length ? hit / st.ztPool.length : 0,
            budgetMiss: true,
            lateMs: Date.now() - bkStartedAt
          };
          recomputeAfterConcepts();
        }).catch(function () { /* 同花顺真失败：保持东财行业口径 */ });
      }

      st.zbPool = zbPool;            // 尾盘分析要用（冰山这类炸板股不在涨停池里）

      /* 情绪相位：转坏立刻、转好两日确认（见 E.stabilizePhase）。
         盘中分数抖动不再一天改三次仓位上限。 */
      const emRaw = E.emotion(snapshot);
      const previousLock = (st.market && st.market.emotion && st.market.emotion.phaseLock) ||
        U.store.get('phase.lock', null);
      const stab = E.stabilizePhase(previousLock, emRaw, U.todayStr());
      const emotion = (stab.key && stab.key !== emRaw.phaseKey)
        ? E.emotion(snapshot, { phaseKey: stab.key })
        : emRaw;
      emotion.phaseLock = {
        key: stab.key, since: stab.since,
        pending: stab.pending ? { key: stab.pendingKey, date: stab.pendingDate } : null
      };
      emotion.phaseFlipped = stab.flipped;
      emotion.phaseRaw = emRaw.phaseKey;
      emotion.phasePrevious = previousLock ? previousLock.key : null;
      // 行为状态独立保存，不能随 12 小时首屏缓存一起失效。
      U.store.set('phase.lock', emotion.phaseLock);

      // 总龙：先用本地缓存的强势股榜（通常 15 分钟内），保证首屏就有结论；
      // 后台刷新到新数据后，再由 refreshLeader() 补一次。
      const hotList = S.hotPoolStale() || [];
      st.hotList = hotList;

      /* 板块口径桥：强势股东财行业 → 今日概念。共振/主线分/板块地位分/
         板块内审美都靠它才能在题材口径下看到未涨停的强势成员（R-D0-08） */
      rebuildConceptBridge(ztPool);
      st.hotBridged = bridgedExtras(hotList, st.conceptBridge);
      rebuildIndustryMemo(ztPool);   // off-pool 候选的板块归属（总龙评选公平性）

      // 审美·主线判定（题材地位六特征），总龙评选与短线池标记都基于它
      const mainline = E.rankMainlines(ztPool, {
        prevPool: prevInfo.prev,
        prevQuotes: prevInfo.quotes,
        prevQuotesValid: prevQuotesValid,
        extras: st.hotBridged,
        nested: st.conceptNested || {},
        blocks: st.conceptBlocks,
        indexPct: (indexes[0] && isFinite(indexes[0].pct)) ? indexes[0].pct : 0
      });

      const cands = buildLeaderCandidates(ztPool, st.hotBridged);
      const leader = await pickTotalLeader(cands, {
        heightCap: emotion.heightCap,
        mainlineMap: mainline.map,
        keepCode: (st.market && st.market.leader && st.market.leader.code) || ''
      });
      if(!current())return;
      const pool = E.shortPool(ztPool, {
        heightCap: emotion.heightCap,
        leader: leader,
        mainline: mainline.map,
        emotion: emotion,
        prevPool: prevInfo.prev
      });

      const turnover = (indexes[0] && indexes[1])
        ? indexes[0].amount + indexes[1].amount : 0;

      // 专家读数 · 资金去向：涨停/跌停两池的成交额对比 = 真金白银的多空投票
      const funds = {
        ztAmount: ztPool.reduce(function (s2, x) { return s2 + (x.amount || 0); }, 0),
        dtAmount: dtPool.reduce(function (s2, x) { return s2 + (x.amount || 0); }, 0)
      };
      const vol = E.volumeRegime(turnover, volStat || volRatio);
      if (vol) {
        vol.funds = funds;
        if (volStat && volStat.expert) vol.expert = volStat.expert;
      }

      /* 备用源模式：涨停池来自同花顺（没有行业/封单/首封时间）。
         界面要显式降级，否则用户会以为板块榜"消失了是 bug"。 */
      const degraded = ztPool.length > 0 && ztPool[0].src === 'ths';

      st.prevPool = prevInfo.prev;   // 昨日池:refreshLeader 重算短线池时要用(补涨节点/relay 上下文)
      /* 昨日池行情与有效性：recomputeAfterConcepts（概念迟到补挂后的重算）
         要用它重跑主线判定的溢价/老龙异动特征，不能丢。 */
      st.prevQuotes = prevInfo.quotes;
      st.prevQuotesValid = prevQuotesValid;
      st.market = {
        indexes: indexes,
        emotion: emotion,
        degraded: degraded,
        quoteSrc: S.quoteSrc ? S.quoteSrc() : '',
        conceptMode: conceptHit > 0,
        conceptStats: conceptStats,   // 题材管线自测：覆盖率/预算miss/迟到延迟
        snapshot: snapshot,          // 原始快照：个股页环境分类（regimeOf）用
        volume: vol,
        premium: premium,
        sectors: pool.sectors,
        mainline: mainline.list,
        mainlineMap: mainline.map,
        leader: leader || pool.leader,
        focusOnly: pool.focusOnly,
        ladder: buildLadder(ztPool),
        turnover: turnover,
        updatedAt: Date.now(),
        stale: false,
        counts: { zt: ztPool.length, dt: dtPool.length, zb: zbPool.length }
      };
      st.short = pool;
      st.ztPool = ztPool;
      st.lastMarketLoad = Date.now();

      await refreshDecisionContext();

      recomputePf();
      saveSnapshot();

      if (U.marketState() === 'closed') {
        const rec = U.store.get('closeRefresh', {}) || {};
        rec.done = U.dateStr();
        rec.date = U.dateStr();
        U.store.set('closeRefresh', rec);
      }

      saveHistory(emotion, snapshot);
    } finally {
      st.loading = false;
      setRefreshSpin(false);
      if(!current())return;
      render();
      perfMark('loaded');
      /* 首屏出来后再补尾盘强度，避免为了分时把首屏拖长 */
      stampIdentityTags();
      recordLedger();
      fixWeakLeader().catch(function () {});
      setTimeout(function () { enrichTails(); }, 30);
      /* 只在自选页、或自选列表里已有数据需要保鲜时才拉——
         否则每 30 秒的刷新会多打一次 quotes（用户在市场页根本看不到它） */
      if (st.pfTab === 'watch' || (st.watch && st.watch.rows.length)) {
        loadWatch().then(function () { if (st.pfTab === 'watch') render(); }).catch(function () {});
      }
      setTimeout(function () { shadowCheck(); }, 1200);
    }

    // 后台补总龙：强势股榜回来后再算一次，可能把未涨停的人气票顶上来
    refreshLeader();
  }

  /* ---------------------------------------------------------
   * 总龙评选
   *
   * 总龙不能只看当天谁最热闹：2026-11-23 瑞芯微 29 亿、中京电子 25 亿
   * 都比九阳股份的 24 亿更大，但九阳自 6 月底起连涨 98 个交易日、+305%，
   * 是穿越了整轮周期的总龙。趋势要日线才算得出来，全池拉日线不现实
   * （几十只、几十个请求），所以分两轮：
   *   ① 决赛圈 = 涨停池按成交额前 10 + 强势股榜前 3 + 上一任总龙（保送）
   *   ② 只给决赛圈补日线趋势，再评一次
   * 决赛圈之外本来就不可能是总龙（容量与注意力都不够），不必浪费请求。
   * 注意决赛圈按「成交额」取，不是按「人气分」取——后者没有趋势，
   * 用它来筛"靠趋势取胜"的票是循环论证，会把真正的总龙挡在门外。
   * 2026-11-24 又踩了一次反面：两个池子混在一起排，强势股榜里 30~40 亿的
   * 未涨停票把缩量封死的九阳（11.4 亿）挤到第 11，没有趋势分直接失去资格。
   * 所以现在两拨分开取，且卫冕者强制保送（opts.keepCode）。
   * ------------------------------------------------------- */
  const TREND_TTL = 5 * 60 * 1000;     // 趋势事实 5 分钟内复用（盘中价格会变，不宜太久）
  /* 等待上限 800 → 3000（2026-11-26）：趋势在首屏之后异步算，多等不影响首屏；
     800ms 杀掉的是同花顺兜底链——腾讯被 WAF 时每只票要走 2~3 个 script 加载，
     800ms 根本跑不完，全部返回 null，总龙退化成"当日分数第一"（冰山事件）。 */
  const TREND_BUDGET = 3000;
  const TREND_NULL_TTL = 30 * 1000;    // 取不到趋势时，null 只缓存 30 秒就允许重试
  const TREND_FINALISTS = 10;          // 成交额前 10 补趋势（11-23 第 10 名约 20 亿）
  const trendMemo = {};

  /** 谁先到用谁：超时返回 fallback，不阻塞、不抛错 */
  function raceTimeout(p, ms, fallback) {
    return new Promise(function (resolve) {
      let done = false;
      const timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve(fallback);
      }, ms);
      p.then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      }, function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(fallback);
      });
    });
  }

  /**
   * 单只股票的趋势事实（带内存缓存 + 在飞去重）。
   * 失败也记 5 分钟：断网时不要让每只票都反复重试把首屏拖死。
   */
  function trendOf(code) {
    /* 有趋势（含 bundle 种子）且新鲜：直接复用——bundle 种子绝不能被
       在飞请求的超时 null 顶掉 */
    let rec = trendMemo[code];
    if (rec && rec.t != null && Date.now() - rec.at < TREND_TTL) {
      return Promise.resolve(rec.t);
    }
    if (rec && rec.p) {
      /* 在飞的在线请求：超时回退到已有趋势（bundle 种子），不再是 null */
      return raceTimeout(rec.p, TREND_BUDGET, rec.t);
    }

    /* bundle 立即可用：不等网络，先把身份算对（第一屏就对）。
       在线数据随后补充 bundle 之后的新交易日，完成后覆盖 memo。 */
    /* bundleBars 定义在 sources 层——这里必须走 S，否则 ReferenceError
       会让整条趋势管线崩掉（1.2.35 真机仍显示新华传媒的最后一环） */
    const bun = S.bundleBars(code);
    if (bun && bun.length >= 20) {
      const tB = E.trendOfBars(bun);
      if (tB) {
        trendMemo[code] = { at: Date.now(), t: tB, bars: bun, p: null };
        const p = S.dayKline(code, 130, 120).then(function (bars) {
          const cur = trendMemo[code];
          if (bars && bars.length >= (cur.bars ? cur.bars.length : 0)) {
            const t2 = E.trendOfBars(bars);
            if (t2) {
              trendMemo[code] = { at: Date.now(), t: t2, bars: bars, p: null };
              return t2;
            }
          }
          return cur.t;
        }, function () {
          return trendMemo[code] ? trendMemo[code].t : null;
        });
        return Promise.resolve(tB);   // 立即返回：身份第一屏就正确
      }
    }

    /* bundle 也没有（新股/次新）：走在线，失败 null 只缓存 30 秒（TREND_NULL_TTL）。
       2026-11-28 修复:原本的「null 只缓存 30 秒」调整写在 raceTimeout.then 里
       且条件恒假(彼时 memo.p 仍是在飞 promise),是死代码;现在把回拨放在
       失败处理器里——失败即把 at 倒退到「30 秒后过期」的位置。 */
    const p = S.dayKline(code, 130, 120).then(function (bars) {
      const t = E.trendOfBars(bars);
      trendMemo[code] = { at: Date.now(), t: t, bars: bars, p: null };
      return t;
    }, function () {
      trendMemo[code] = { at: Date.now() - (TREND_TTL - TREND_NULL_TTL), t: null, bars: null, p: null };
      return null;
    });
    trendMemo[code] = { at: 0, t: null, p: p };
    return raceTimeout(p, TREND_BUDGET, null);
  }

  function pruneTrendMemo() {
    const keys = Object.keys(trendMemo);
    if (keys.length <= 240) return;
    keys.slice(0, keys.length - 160).forEach(function (k) {
      if (!trendMemo[k].p) delete trendMemo[k];
    });
  }

  /**
   * 两轮评选：成交额定决赛圈 → 趋势定总龙
   *
   * 决赛圈原来按「人气分」取前 6，是个循环论证：人气分里没有趋势，
   * 而总龙恰恰靠趋势取胜。11-23 九阳成交额第 6、但换手只有 10.6%、
   * 身位 1 板，人气分掉到第 7，直接被截断线切掉——总龙根本没参赛，
   * 引擎于是把尾盘回封的冰山冷热评成了总龙。
   *
   * 改成按成交额取前 10：成交额是「注意力」的原始度量，不含任何
   * 需要趋势才能算出来的权重，对总龙不构成循环；前 10 名的门槛
   * 在 11-23 是 20 亿以上，总龙不可能落在这个集合之外。
   */
  /* ============================================================
   * 总龙卫冕（2026-11-26）
   *
   * 用户的原话：「只是一天走势没那么好就从总龙掉下来了，时时刻刻都在变」。
   * 问题在于把「总龙」当成当日排行榜——它其实是**一段周期的身份**：
   * 交易员认定九阳是总龙之后，不会因为它今天缩量、涨得少就改口。
   *
   * 规则（2026-11-26 二改）：身份跨交易日延续，
   * 只有「连跌≥3 日 + 期间无 ≥5% 修复 + 收盘跌破 MA10 与 MA20」同时成立才换人。
   * 单日跌停、断板、缩量回调都不换——那是常态波动。
   * 身份持久化到 yb.leaderLock，冷启动读回；丢失时从判定账本最近一日回填。
   * ============================================================ */
  let leaderLock = null;   // { code, name, date, companion:{code,name} }

  /**
   * 总龙的去留只由**趋势**决定，不由当日名次决定。
   *
   *   · 有在位者 → 只要趋势没破（连跌≥3 日 + 无修复 + 跌破 MA10/MA20 三条同时成立才叫破），
   *     就继续是总龙，哪怕今天别人分数更高、哪怕它今天没涨停。
   *   · 趋势真破了 → 才重新在当日候选里选。
   *   · 没有在位者 → 选当日最高分。
   *
   * 这样「一天走得差就掉下来」不会发生；同时也不会出现"死扛不退"——
   * 均线结构走坏、连跌几天还不修复，就该换了。
   */
  /**
   * 身份延续规则（2026-11-26 三改，推翻 1.2.25 的锁语义）：
   *
   * 1.2.25 的锁有个致命漏洞：它是在「趋势数据拿不到」的会话里创建的——
   * 那时候按综合分选出的冰山被写进了 yb.leaderLock 并持久化。
   * 之后哪怕趋势恢复了、九阳按趋势明明应该当选，锁也把它压住——
   * **错误的身份被永久保护**。这就是装了新版还是冰山的最后一个堵点。
   *
   * 新规则：
   *   · 趋势可用 → **每次都按趋势重新确认**（pickByTrend 的结果就是身份），
   *     锁只做记录与冷启动回填，不构成任何保护
   *   · 趋势拿不到 → 延续在位者（若其趋势未破位），并在身份上标 weak
   *   · 换人时把原因写进 tookOver，界面与账本都能看到
   *
   * 趋势分本身变化很慢（以天计），所以「每天按趋势重新确认」不会回到
   * 「时时刻刻在变」的老问题——那个问题是当日综合分造成的，不是趋势。
   */
  async function holdLeader(cands, leader, trendAvailable) {
    const version=state.version();
    const today = U.dateStr();

    /* 冷启动：先读持久化的身份，再退到账本里最近一日（今天之前的）的总龙 */
    if (!leaderLock) leaderLock = U.store.get('leaderLock', null);
    if (!leaderLock && YB.ledger) {
      const prevDays = YB.ledger.dates().filter(function (d) { return d < today; });
      const rec = prevDays.length ? YB.ledger.get(prevDays[prevDays.length - 1]) : null;
      if (rec && rec.leader && rec.leader.code) {
        leaderLock = { code: rec.leader.code, name: rec.leader.name,
          date: rec.date, score: rec.leader.score, companion: null };
      }
    }

    if (trendAvailable && leader) {
      /* 趋势可用：按趋势确认。若与锁不同（比如锁是在趋势缺失会话里锁错的），
         记一次身份修正，让人看得到发生了什么。 */
      if (leaderLock && leaderLock.code !== leader.code) {
        leader.tookOver = { from: leaderLock.name || leaderLock.code,
          why: '按趋势确认（此前趋势数据缺失，锁定的身份不可信）' };
      }
      leaderLock = { code: leader.code, name: leader.name, date: today,
        score: leader.leaderScore, companion: leaderLock && leaderLock.companion || null,
        weak: false };
      U.store.set('leaderLock', leaderLock);
      leader.lockHeld = true;
      return leader;
    }

    /* 趋势拿不到：延续在位者——但只延续「未破位」的。 */
    let inc = null;          // 函数级作用域：末尾 fallback 的 prev 引用要用
    let incBars = null;
    if (leaderLock) {
      inc = cands.filter(function (c) { return c.code === leaderLock.code; })[0];
      if (inc) {
        incBars = inc.bars || await barsOf(inc.code);
      } else {
        let q = {};
        try { q = await S.quotes([leaderLock.code]); } catch (e) { q = {}; }
        const quote = q[leaderLock.code];
        if (quote) {
          const bars = await barsOf(leaderLock.code);
          inc = {
            code: leaderLock.code, name: quote.name || leaderLock.name,
            price: quote.price, pct: quote.pct, amount: quote.amount,
            /* 腾讯报价无行业字段：从归属 memo 取（恒落「其他」会压掉
               卫冕者的主线/板块地位分，见 industryMemoFrom） */
            boards: 0,
            industry: (st.industryMemo && st.industryMemo[leaderLock.code]) || '其他',
            inPool: false,
            trend: bars ? E.trendOfBars(bars) : null, bars: bars,
            leaderParts: { tr: 0, pop: 0, str: 0, init: 0, pos: 0, sec: 0, main: 0 },
            leaderScore: leaderLock.score || 0, offPool: true
          };
          incBars = bars;
        }
      }
      if(version!==state.version())return null;
      if (inc) {
        const tb = incBars ? E.trendBroken(incBars) : { broken: false, why: '无日线' };
        if (!tb.broken) {
          if (leader && leader.code !== inc.code) leader.isLeader = false;
          inc.isLeader = true;
          inc.lockHeld = true;
          inc.holdWhy = tb.why;
          inc.heldAgainst = (leader && leader.code !== inc.code)
            ? { name: leader.name, score: leader.leaderScore } : null;
          leaderLock = Object.assign({}, leaderLock, { date: today, name: inc.name, weak: true });
          U.store.set('leaderLock', leaderLock);
          return inc;
        }
        if (leader) leader.tookOver = { from: inc.name, why: tb.why };
      }
    }

    if (!leader || version!==state.version()) return null;
    leaderLock = { code: leader.code, name: leader.name, date: today,
      score: leader.leaderScore, companion: null, weak: true, prev: inc ? inc.name : '' };
    U.store.set('leaderLock', leaderLock);
    leader.lockHeld = true;
    return leader;
  }

  /** 决赛圈入选（2026-11-29，总龙漏选修复）：按龙头特征多入口，去重保序。
   *  旧口径只按成交额取前 10——「缩量封死的总龙」是战法核心形态
   *  （九阳 11-24 以 11.4 亿排第 11 被挤掉，当时只加了卫冕保送，
   *  保得住旧龙、漏得了新龙），高度龙（连板高但成交额不在前列）同样进不来。
   *  龙头特征不止「钱多」，三个入口：成交额前 10 / 连板高度前 5 /
   *  主线板块高标（按连板高度）前 4；强势股榜（未涨停）仍只给前 3。 */
  const HEIGHT_FINALISTS = 5;
  const MAINLINE_FINALISTS = 4;
  function finalistEntries(inPool, notPool, mainlineMap) {    const byAmt = function (a, b) { return (b.amount || 0) - (a.amount || 0); };
    const byBoards = function (a, b) { return (b.boards || 0) - (a.boards || 0); };
    const out = [];
    const seen = {};
    const push = function (arr) {
      (arr || []).forEach(function (c) {
        if (!c || seen[c.code]) return;
        seen[c.code] = 1;
        out.push(c);
      });
    };
    push(inPool.slice().sort(byAmt).slice(0, TREND_FINALISTS));
    push(inPool.slice().sort(byBoards).slice(0, HEIGHT_FINALISTS));
    if (mainlineMap) {
      /* 主线板块的高标/龙一保送（按连板高度取）：主线龙一可打是战法口径；
         按「额」取会让主线内低额票永远轮不到，按「高度」取的票自带身位 */
      push(inPool.filter(function (c) {
        const m = c.industry && mainlineMap[c.industry];
        return !!(m && m.isMainline);
      }).sort(byAmt).slice(0, MAINLINE_FINALISTS));
    }
    push(notPool.slice().sort(byAmt).slice(0, 3));
    return out;
  }

  /* ============================================================
   * 趋势门（2026-11-29，总龙漏选第二层修复）
   *
   * 涨停池/近5日/强势榜三个入口全都依赖「本地池子缓存恰好覆盖到」：
   * 实测新开会话只有 2 天池子（11-26/27），九阳 11-24 的涨停记录不在——
   * 它 102 日 +336% 趋势未破、趋势分 38 全场最高，却连参评资格都没有，
   * 趋势分 29 的天圣制药"合法"当选。用户一句话点破：累计涨幅最高的才是总龙。
   *
   * 趋势门不依赖涨停池历史：对本地 bundle（活跃股快照，874 只）全量算
   * 趋势——实测全扫 34ms——高分（≥20，R-L3A-12 趋势桶下限）且未破位者
   * 保送决赛圈。「身份由趋势决定」从此不依赖池子缓存的有无。
   * ============================================================ */
  const TREND_GATE_MIN = 20;
  const TREND_GATE_N = 6;
  let trendGateMemo = null;   // {at, list} 5 分钟：全扫 34ms 不贵，quotes 是网络

  /** 纯函数：{code: bars} → 高分未破位的前 topN（排除已在候选里的） */
  function trendGatePick(barsMap, excludeCodes, minTotal, topN) {
    const exclude = {};
    (excludeCodes || []).forEach(function (c) { exclude[c] = 1; });
    const min = minTotal != null ? minTotal : TREND_GATE_MIN;
    const n = topN != null ? topN : TREND_GATE_N;
    const scored = [];
    Object.keys(barsMap || {}).forEach(function (code) {
      if (exclude[code]) return;
      const bars = barsMap[code];
      if (!bars || bars.length < 20) return;
      if (E.trendBroken(bars).broken) return;
      const tr = E.trendOfBars(bars);
      if (!tr) return;
      const total = E.trendParts(tr, 0).total;
      if (total >= min) scored.push({ code: code, total: total, trend: tr, bars: bars });
    });
    scored.sort(function (a, b) { return b.total - a.total; });
    return scored.slice(0, n);
  }

  /** 趋势门候选行：bundle 无名称/行情，quotes 批量补（一次请求） */
  async function trendGateCandidates(excludeCodes) {
    const excl = excludeCodes || [];
    if (trendGateMemo && Date.now() - trendGateMemo.at < 5 * 60 * 1000) {
      return trendGateMemo.list.filter(function (c) { return excl.indexOf(c.code) < 0; });
    }
    const codes = S.bundleCodes ? S.bundleCodes() : [];
    if (!codes.length) return [];
    const barsMap = {};
    codes.forEach(function (code) {
      const bars = S.bundleBars(code);
      if (bars && bars.length >= 20) barsMap[code] = bars;
    });
    const picks = trendGatePick(barsMap, excl);
    if (!picks.length) { trendGateMemo = { at: Date.now(), list: [] }; return []; }
    let qs = {};
    try { qs = await S.quotes(picks.map(function (p) { return p.code; })); } catch (e) { qs = {}; }
    const list = picks.map(function (p) {
      const q = qs[p.code] || {};
      return {
        code: p.code, name: q.name || p.code,
        price: q.price || 0, pct: q.pct || 0,
        amount: q.amount || 0, floatCap: q.floatCap || 0,
        turnover: q.turnover || 0,
        boards: 0, industry: '其他',
        inPool: false, trendGate: true,
        trend: p.trend, bars: p.bars
      };
    });
    trendGateMemo = { at: Date.now(), list: list };
    return list;
  }

  async function pickTotalLeader(cands, opts) {
    if (!cands || !cands.length) return null;
    /* 决赛圈分两拨取：涨停池按龙头特征多入口（见 finalistEntries），
     * 强势股榜只给前 3 个名额。原来混在一起排，强势股榜里那些成交额
     * 30~40 亿的未涨停票会把九阳这种「缩量封死」的票挤出去
     * （11-24 它 11.4 亿排到第 11），挤出去就没有趋势分，等于直接
     * 失去竞争资格——用户看到的就是「总龙莫名其妙换人了」。 */
    const inPool = cands.filter(function (c) { return c.inPool; });
    const notPool = cands.filter(function (c) { return !c.inPool; });
    const finalists = finalistEntries(inPool, notPool, opts && opts.mainlineMap);

    /* 卫冕者必须在决赛圈里：第二轮评选（带强势股榜）会把成交额更大的票塞进来，
       上一任总龙可能被挤出前 10 → 没有趋势分 → 直接掉出竞争，看起来就像
       「总龙莫名其妙换人了」。11-24 九阳就是被这样挤掉的（11.4 亿排到圈外）。 */
    const keep = opts && opts.keepCode;
    if (keep) {
      const inc = cands.filter(function (c) { return c.code === keep; })[0];
      if (inc && finalists.indexOf(inc) < 0) finalists.push(inc);
    }

    /* 近 5 个交易日涨停过、今天没涨停的票，也要有资格参评（2026-11-26）
       否则「今天没涨停」就等于「不是总龙」，九阳这种歇一天的强势股
       连门都进不了——它几个月的趋势数据等于白存。 */
    if (S.recentZtCodes) {
      const have = {};
      cands.forEach(function (c) { have[c.code] = 1; });
      const recent = S.recentZtCodes(5).filter(function (x) { return !have[x.code]; })
        .sort(function (a, b) { return (b.amount || 0) - (a.amount || 0); }).slice(0, 12);
      if (recent.length) {
        let qs = {};
        try { qs = await S.quotes(recent.map(function (x) { return x.code; })); } catch (e) { qs = {}; }
        await Promise.all(recent.map(async function (r) {
          const quote = qs[r.code];
          if (!quote) return;
          const bars = await barsOf(r.code);
          const c = {
            code: r.code, name: quote.name || r.name,
            price: quote.price, pct: quote.pct,
            amount: quote.amount || r.amount || 0,
            /* 当前未涨停=0板；最近高度独立保存，不能冒充当前连板。 */
            boards: 0, currentBoards: 0, recentBoards: r.boards || 0,
            /* 腾讯报价无行业字段：从归属 memo 取，歇一天的强势股不吃
               「其他」伪板块的分数歧视（industryMemoFrom） */
            industry: (st.industryMemo && st.industryMemo[r.code]) || '其他',
            inPool: false, recent: true,
            trend: bars ? E.trendOfBars(bars) : null, bars: bars
          };
          cands.push(c);
          finalists.push(c);
        }));
      }
    }

    /* 趋势门（2026-11-29）：三个池类入口都依赖本地池子缓存恰好覆盖，
       新装/清缓存/隔几天没开的设备上历史残缺——歇了几天没涨停的趋势龙
       （九阳 102 日 +336%，趋势分 38 全场最高）连参评资格都没有。
       bundle 全量趋势扫描（实测 34ms）直接保送高分未破位者。 */
    if (S.bundleCodes) {
      const gate = await trendGateCandidates(cands.map(function (c) { return c.code; }));
      gate.forEach(function (c) { cands.push(c); finalists.push(c); });
    }

    /* 锁定的总龙今天可能没涨停、也没进强势榜——它仍然要参加评选。
       否则就变成「没涨停就不是总龙」，与「身份由趋势决定」直接矛盾：
       九阳 11-26 没涨停，却仍是交易员认定的总龙。 */
    if (leaderLock && !cands.some(function (c) { return c.code === leaderLock.code; })) {
      let q = {};
      try { q = await S.quotes([leaderLock.code]); } catch (e) { q = {}; }
      const quote = q[leaderLock.code];
      if (quote) {
        const bars = await barsOf(leaderLock.code);
        const inc = {
          code: leaderLock.code, name: quote.name || leaderLock.name,
          price: quote.price, pct: quote.pct, amount: quote.amount,
          boards: 0,
          industry: (st.industryMemo && st.industryMemo[leaderLock.code]) || '其他',
          inPool: false,
          trend: bars ? E.trendOfBars(bars) : null, bars: bars, src: 'offpool'
        };
        cands.push(inc);
        if (finalists.indexOf(inc) < 0) finalists.push(inc);
      }
    }

    pruneTrendMemo();
    await Promise.all(finalists.map(async function (c) {
      c.trend = await trendOf(c.code);
      const rec = trendMemo[c.code];
      c.bars = (rec && rec.bars) || null;
    }));

    /* 趋势决定身份：未破位且趋势最长的那只才是总龙。
       只有「一个合格的都没有」时才退回综合分，并打上 weakBasis，
       让界面明说「趋势数据不可用」，而不是悄悄把成交额第一抬上去。 */
    /* 先让 pickLeader 给所有候选打一遍分（它同时算 leaderParts/leaderScore），
       再按趋势挑身份——顺序反了会让被挑中的票没有分项，伴生判定会崩。 */
    const scored = E.pickLeader(cands, opts);
    const byTrend = E.pickByTrend(cands);
    if (byTrend && scored && byTrend !== scored) {
      scored.isLeader = false;
      byTrend.isLeader = true;
    }
    /* 身份延续只在「趋势拿不到」时生效：趋势可用时每次都按趋势重新确认，
       错误锁定的身份（1.2.25 在趋势缺失会话里锁了冰山）会被自动纠正。 */
    const leader = await holdLeader(cands, byTrend || scored, !!byTrend);
    if (leader && !byTrend) leader.weakBasis = true;
    if (leader) {
      /* 判定依据上屏：趋势分/来源/决赛圈覆盖率/版本——
         出问题时用户报这一行，就不再是黑盒。
         2026-11-29 语义修正：旧字段 trendMissing 把「按设计未进决赛圈」
         的 400+ 只写成「缺 407」，用户读成「漏扫全市场」（实际是漏斗口径）。
         真正要暴露的是决赛圈的趋势覆盖率——覆盖率不足才代表评选可能漏。 */
      const trendedFinalists = finalists.filter(function (c) { return c.trend; }).length;
      let verName = '';
      try { verName = (YB.update && YB.update.current && YB.update.current().name) || ''; }
      catch (e) { /* 无 update 模块就空着 */ }
      leader.verdict = {
        trendTotal: byTrend ? +E.trendParts(byTrend.trend, byTrend.pct).total.toFixed(1) : null,
        trendSource: (byTrend && byTrend.bars && byTrend.bars.source) || null,
        cands: cands.length,
        finalists: finalists.length,
        trendedFinalists: trendedFinalists,
        covLow: finalists.length > 0 && trendedFinalists / finalists.length < 0.6,
        ver: verName
      };
    }
    if (leader) {
      leader.companion = await pickCompanion(cands, leader);
      leader.siege = pickSiege(cands, leader);
      if (leader.lockHeld && leaderLock && leaderLock.companion && leader.companion &&
          leaderLock.companion.code !== leader.companion.code) {
        /* 卫冕期内，伴生也保持稳定：除非它自己破位，否则不因为一次刷新换人。
           2026-11-29 让位条款：本轮评选产出了「真伴生龙」（同期+共振全成立、
           无 miss 理由）时不再保旧——实测金牛化工靠卫冕粘住，把同期启动、
           规模跟得上的冰山冷热压在身后。真证据 > 在位惯性。 */
        const genuine = leader.companion.kind === '伴生龙' && !leader.companion.why;
        const keep = cands.filter(function (c) { return c.code === leaderLock.companion.code; })[0];
        if (!genuine && keep && (keep.pct || 0) > -7 && keep.boards > 0) {
          leader.companion = {
            code: keep.code, name: keep.name, score: keep.leaderScore,
            boards: keep.boards || 0, trend: keep.trend,
            kind: leader.companion.kind === '伴生龙' ? '伴生龙' : '次龙',
            why: '卫冕期内保持'
          };
          leader.companion.held = true;
        }
      }
      if (leader.companion) {
        leaderLock = leaderLock && leaderLock.code === leader.code
          ? Object.assign({}, leaderLock, { companion: { code: leader.companion.code, name: leader.companion.name } })
          : leaderLock;
      }
    }
    return leader;
  }

  /**
   * 伴生龙：同一轮周期里跟着总龙一起走、但起涨更晚/涨幅更小的那只。
   * 11-23 的复盘中「总龙九阳、伴生龙冰山」就是这个结构——两只都创新高，
   * 但九阳 6/30 起涨 +305%、冰山 8 月初起涨 +200%。
   * 判据只要两条：趋势够（趋势分 ≥ 20）且总分不塌（≥ 总龙 75%）。
   */
  /**
   * 伴生龙 / 次龙 / 卡位龙（2026-11-26 按游资口径校正）
   *
   * 圈内对「伴生龙」有硬条件，不是「分数第二」就算：
   *   ① 同期启动：与总龙确立辨识度的时点相差 1~3 个交易日（这里放宽到 5）
   *   ② 上限受压制：板数不超过总龙（超过就是「抢高度」，属于卡位）
   *   ③ 关系证据：同题材或可验证共振；同为主线不等于同题材
   *   ④ 历史跟随只说明关系，不能推出当前同步下跌或未来接管
   *
   * 只满足分数与趋势、不满足上面三条的，只能叫「次龙」——把两者混称，
   * 就会把「补涨/卡位」当成「伴生」。身份不构成持仓或离场指令。
   */
  /** 取日线（走 N.cached，60 秒内复用；趋势计算刚刚拉过，这里基本是命中缓存） */
  async function barsOf(code) {
    try { return await S.dayKline(code, 130, 120); } catch (e) { return null; }
  }

  /**
   * 伴生龙 / 次龙 / 卡位龙（2026-11-26 二改）
   *
   * 一改时我用了「同题材或同主线」当第三条硬条件，这是错的：
   * 九阳（机器人概念）与冰山冷热（制冷设备）不在同一个行业，交易员仍称后者伴生，
   * 因为伴生的本质是**共振**——同期启动、同涨同跌、高度被压制。
   * 所以判据改成「近 20 日收益相关系数 ≥ 0.45」，同题材只作为拿不到日线时的替代证据。
   */
  /**
   * 涨停日历重叠（2026-11-27，伴生共振的新证据）
   *
   * 日收益相关系数实测不成立：九阳×冰山 20 日 corr=0.102、60 日 0.03、
   * 120 日 0.16——任何窗口都远低于 0.45。但交易员认定冰山是伴生的依据
   * 是「同一波行情里反复一起出现在涨停梯队」——这用**涨停日历重叠**度量：
   * 近 10 个交易日两者都涨停的天数。重叠 ≥2 天 = 周期共振。
   */
  async function pickCompanion(cands, leader) {
    /* 2026-11-29（用户口径「同期启动的只有冰山跟得上九阳」）伴生候选池三处修正：
       ①趋势门候选豁免综合分门槛——gate 候选 boards=0/行业未知，高度/板块分
         天然缺失，leaderScore≥75% 门槛会把真正的同期伴生挡在池外
         （实测冰山趋势分 30.7 被挡，趋势分 29 的票反而当选伴生）；
       ②池内排序改按趋势共振（tr）优先——伴生的第一属性是趋势同期，不是综合分；
       ③共振证据加第三层「同期共振」：corr 对同期慢牛无区分度（实测 0.06/0.04，
         60 日也救不了），跟随次数会平手（实测冰山=东方=4），唯一能区分
         「谁跟得上」的是趋势规模——累计涨幅 ≥ 总龙的 60% 视为同期共振。 */
    const gainRatio = function (c) {
      return (c.trend && leader.trend && leader.trend.gain > 0)
        ? c.trend.gain / leader.trend.gain : 0;
    };
    const pool = cands.filter(function (c) {
      if (c === leader || !c.trend) return false;
      if (!(c.leaderParts && c.leaderParts.tr >= 20)) return false;
      if (c.trendGate) return true;   // ① 趋势门候选：趋势分已达标，豁免综合分门槛
      return c.leaderScore >= leader.leaderScore * 0.75;
    }).sort(function (a, b) {
      /* ② 趋势共振优先，综合分只作平手裁决 */
      return (b.leaderParts.tr || 0) - (a.leaderParts.tr || 0) ||
        (b.leaderScore || 0) - (a.leaderScore || 0);
    }).slice(0, 3);
    if (!pool.length) return null;

    const lb = leader.bars || await barsOf(leader.code);
    /* 启动日 = 第一次连板的首日（2026-11-29 战法口径，用户纠错「启动日是
       第一次连板涨停日才是」）。旧口径用趋势天数差判同期——冰山趋势起点
       7 月下旬、首次连板却要到 10-13，差着三个月，天数差 ≤20 会把
       「晚一个波段的票」误判成同期。两边都有连板记录时按启动日距离
       （总龙日线窗口内的交易日距离）判；任一边无连板记录（数据残缺/
       从未连板）才退回趋势天数差兜底。 */
    const lStart = (lb && E.firstLianbanStart) ? E.firstLianbanStart(lb, leader.code) : null;
    const lIdx = {};
    (lb || []).forEach(function (b, i) { lIdx[b.date] = i; });
    const lDays = leader.trend && leader.trend.days;
    let fallback = null;
    const companions = [];   // 全部共振成立的候选：按跟随次数排序后取第一

    for (let i = 0; i < pool.length; i++) {
      const c = pool[i];
      const cb = c.bars || await barsOf(c.code);
      const cStart = (cb && E.firstLianbanStart) ? E.firstLianbanStart(cb, c.code) : null;
      let sameStart, startMiss;
      if (lStart && cStart && lIdx[cStart.date] != null && lIdx[lStart.date] != null) {
        const dist = Math.abs(lIdx[lStart.date] - lIdx[cStart.date]);
        sameStart = dist <= 20;
        startMiss = '启动相差 ' + dist + ' 个交易日（' + cStart.date +
          ' vs ' + lStart.date + '）';
      } else if (lStart && cStart) {
        sameStart = false;
        startMiss = '启动日 ' + cStart.date + ' 不在总龙日线窗口内';
      } else {
        sameStart = isFinite(lDays) && isFinite(c.trend && c.trend.days) &&
          Math.abs(lDays - c.trend.days) <= 20;
        startMiss = '启动相差 ' + (isFinite(lDays) && isFinite(c.trend && c.trend.days)
          ? Math.abs(lDays - c.trend.days) + ' 天' : '未知');
      }
      const capped = !(leader.boards > 0) || (c.boards || 0) <= (leader.boards || 0);
      const corr = E.returnCorr(lb, cb, 20);
      const sameLine = E.sameTheme(c, leader, st.conceptNested);
      /* 共振四选一（2026-11-29 加第三层同期共振）：
         ① 日收益相关 ≥0.45（形态强共振——实测对同期慢牛组合恒不成立）
         ② 涨停日历重叠 ≥2 天（同一波行情反复一起在涨停梯队）
         ③ 同期共振：启动相差 ≤20 日 且 累计涨幅 ≥ 总龙 50%（用户口径
            「跟得上」——实测冰山 56% vs 东方 38%，是唯一有区分度的维度）
         ④ 相关性拿不到时退回同题材/同主线 */
      const follow = (lb && cb) ? E.limitUpFollowCount(lb, cb, 10, leader.code, c.code) : 0;
      const calSync = follow >= 2;
      const paceSync = sameStart && gainRatio(c) >= 0.5;
      const sync = (corr != null && corr >= 0.45) || calSync || paceSync ||
        (corr == null && sameLine);

      const miss = [];
      if (!sameStart) miss.push(startMiss);
      if (!capped) miss.push('板数已超总龙（' + (c.boards || 0) + ' vs ' + (leader.boards || 0) + '）');
      if (!sync) miss.push(corr != null
        ? '走势不同步（相关 ' + corr.toFixed(2) + '、跟随 ' + follow + ' 次、规模 ' +
          Math.round(gainRatio(c) * 100) + '%，均未达标）'
        : '不在同一条线');
      const item = {
        code: c.code, name: c.name, score: c.leaderScore,
        industry: c.industry, pct: c.pct,
        boards: c.boards || 0, trend: c.trend, corr: corr, follow: follow,
        pace: +gainRatio(c).toFixed(2),
        kind: (sameStart && capped && sync) ? '伴生龙' : '次龙',
        why: (sameStart && capped && sync) ? '' : miss.join('、')
      };
      if (item.kind === '伴生龙') companions.push(item);
      if (!fallback) fallback = item;
    }
    /* 多个伴生成立时：跟随次数最多者优先（跟着总龙表态最多 = 关系最近），
       平手按趋势规模比——同期启动的伴生里，「跟得上」的那只才是真伴生
       （实测冰山 56% vs 东方 38%，跟随 4:4 平手，规模是唯一区分维度）；
       再按相关系数、最后综合分。其余数量记进 others，界面注明。 */
    if (companions.length) {
      companions.sort(function (a, b) {
        return (b.follow || 0) - (a.follow || 0) ||
          (b.pace || 0) - (a.pace || 0) ||
          ((b.corr || 0) - (a.corr || 0)) || (b.score - a.score);
      });
      companions[0].others = companions.length - 1;
      return companions[0];
    }
    return fallback;
  }

  /**
   * 卡位龙：同一条线上，中途把高度抢到总龙之上。
   * 圈内的「卡位」是抢身份——它不跟着总龙死，而是试图取而代之，
   * 所以不能混进「伴生」里按同步兑现处理。
   */
  function pickSiege(cands, leader) {
    if (!leader) return null;
    const current = leader.inPool === false ? 0 : (leader.boards || 0);
    const recent = leader.recentBoards || (leader.inPool === false ? leader.boards : current) || 0;
    let best = null;
    cands.forEach(function (c) {
      if (c === leader) return;
      if ((c.boards || 0) < Math.max(2, current + 1)) return;
      if (!c.trend || c.leaderParts.tr < 20) return;
      const sameLine = E.sameTheme(c, leader, st.conceptNested);
      if (!sameLine) return;
      if (current === 0 && !(typeof leader.pct === 'number' && leader.pct <= 0 && c.pct > leader.pct)) return;
      if (!best || (c.boards || 0) > (best.boards || 0)) best = c;
    });
    if (!best) return null;
    return { code: best.code, name: best.name, boards: best.boards || 0,
      score: best.leaderScore, gap: (best.boards || 0) - current,
      status: 'candidate', currentBoards: current, recentBoards: recent,
      text: '同题材高度或相对强度领先，卡位候选；有效换手与后续延续尚待确认' };
  }

  /**
   * 异步补总龙。强势股榜是最容易被东财限流的接口，
   * 所以它不参与首屏，回来后只在「总龙真的变了」时才重绘，避免无谓跳变。
   */
  async function refreshLeader() {
    if (!st.market || !st.short || !st.short.list.length) return;
    const market=st.market,current=state.begin('leader');
    let hot = [];
    try {
      hot = await S.hotPool(100);
    } catch (e) {
      return;
    }
    if (!hot || !hot.length || !current() || st.market!==market) return;

    // 用原始池子重算，不能用已评分对象——二次评分会让 tags/flags 重复累积
    const ztPool = st.ztPool || [];
    if (!ztPool.length) return;
    const leader = await pickTotalLeader(
      buildLeaderCandidates(ztPool, bridgedExtras(hot, st.conceptBridge)), {
      heightCap: st.market.emotion.heightCap,
      mainlineMap: st.market.mainlineMap || null,
      keepCode: (st.market.leader && st.market.leader.code) || ''
    });
    if (!leader || !current() || st.market!==market) return;

    /* 总龙没变也要看一眼趋势：首屏可能因为日线没回来而只算出人气分，
       等趋势补齐后把那张卡刷新一次（分数与「涨了多久」都会变）。 */
    if (st.market.leader && st.market.leader.code === leader.code) {
      st.market.leader = leader;
      await refreshDecisionContext();
      stampIdentityTags();
      saveSnapshot();
      if (st.tab === 'market' || st.tab === 'picks') scheduleRender();
      return;
    }

    st.market.leader = leader;
    st.short = E.shortPool(ztPool, {
      heightCap: st.market.emotion.heightCap,
      leader: leader,
      mainline: st.market.mainlineMap || null,
      emotion: st.market.emotion || null,
      /* 2026-11-28 修复:重算必须带上昨日池,否则 relay 上下文丢失,
         「补涨节点」类旗标在强势股榜回来重算后就消失 */
      prevPool: st.prevPool || []
    });
    /* 身份章(伴生/卡位/次龙)也要重盖——shortPool 只盖「总龙」,其余靠这里 */
    stampIdentityTags();
    await refreshDecisionContext();
    saveSnapshot();
    perfMark('leader');
    if (st.tab === 'market' || st.tab === 'picks') scheduleRender();
  }

  /** 风险锚点按上一交易日身份固定；新换出的强票不能覆盖旧核心的风险。 */
  function captureRiskAnchors() {
    const date = E.cstDateStr();
    let rec = U.store.get('risk.anchors', null);
    if (rec && rec.date === date && rec.items && rec.items.length) return rec.items;
    const previousDates = YB.ledger ? YB.ledger.dates().filter(function (d) { return d.replace(/-/g, '') < date.replace(/-/g, ''); }) : [];
    const lastDate = previousDates.length ? previousDates[previousDates.length - 1].replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : '';
    const recent = lastDate && Date.parse(date + 'T00:00:00Z') - Date.parse(lastDate + 'T00:00:00Z') <= 10 * 86400000;
    const previous = recent ? YB.ledger.get(previousDates[previousDates.length - 1]) : null;
    const l = previous && previous.leader ? Object.assign({}, previous.leader, { companion: previous.companion })
      : st.market && st.market.leader;
    if (!l) return [];
    const items = [l].concat(l.companion ? [l.companion] : []).map(function (x) {
      return { code: x.code, name: x.name, industry: x.industry || (st.industryMemo || {})[x.code] ||
        (x.code === l.code ? l.industry : '') || '', role: x.code === l.code ? '总龙' : '伴生' };
    });
    rec = { date: date, items: items, basis: previous ? 'previous-ledger' : 'first-observed' };
    U.store.set('risk.anchors', rec);
    return items;
  }

  /** 同一轮报价供锚点、候选与列表共用；缺字段时不恢复新增。 */
  async function refreshDecisionContext() {
    const market = st.market;
    if (!market) return;
    const anchors = captureRiskAnchors();
    const rows = (st.short && st.short.list || []).slice(0, 60);
    const shadow = YB.shadow && YB.shadow.read(U.store);
    const paperCodes = shadow && YB.shadow.verify(shadow).ok ? shadow.positions.map(p => p.code).concat(shadow.orders.map(o => o.code)) : [];
    const codes = Array.from(new Set(anchors.map(function (x) { return x.code; }).concat(rows.map(function (x) { return x.code; }), paperCodes)));
    let qs = {};
    try { qs = await S.quotes(codes); } catch (e) { qs = {}; }
    if (market !== st.market) return;
    st.decisionQuotes = qs;
    market.anchorRisk = E.anchorRisk(anchors, qs, { asOf: E.cstDateStr(), stale: market.stale, preopen: st.preopen });
    market.premiumState = E.premiumState(market.premium);
    rows.forEach(function (x) { x.executionQuote = qs[x.code] || null; });
    await syncShadow();
  }

  let shadowBusy = false;
  const SHADOW_MODEL_BUILD = ''; // Build replaces with the source-tree digest before obfuscation.
  function shadowModelHash() {
    if (!YB.shadow) return '';
    if (SHADOW_MODEL_BUILD) return SHADOW_MODEL_BUILD;
    return YB.shadow.hash([Object.keys(E).sort().map(k => [k, typeof E[k] === 'function' ? E[k].toString() : E[k]]),
      Object.keys(S).sort().filter(k=>typeof S[k]==='function').map(k=>[k,S[k].toString()]),
      syncShadow.toString(), decisionContext.toString(), captureRiskAnchors.toString(), buildLeaderCandidates.toString(), pickTotalLeader.toString()]);
  }
  /** No backfill of decisions: freeze only observations actually obtained in this session. */
  async function syncShadow() {
    if (!YB.shadow || shadowBusy) return;
    const original = YB.shadow.read(U.store), m = st.market;
    if (!original || original.status !== 'running' || !m || !m.emotion) return;
    const frozenModel = shadowModelHash();
    if (original.modelHash !== frozenModel || original.simulatorHash !== YB.shadow.fingerprint()) {
      YB.shadow.save(U.store, YB.shadow.step(original, { at: Date.now(), modelHash: frozenModel })); return;
    }
    // Keep the closing observation: otherwise cross-session equity cannot be reconciled.
    const closing = (m.indexes || []).some(q => String(q.time || '').slice(11, 16) >= '15:00') &&
      (original.positions || []).some(p => !original.marks[p.code]?.closeConfirmed);
    if (!closing && original.lastAt && Date.now() - original.lastAt < 180000) return;
    shadowBusy = true;
    try {
      const rows = (st.short && st.short.list || []).slice(0, 20);
      const quotes = Object.assign({}, st.decisionQuotes || {});
      const day = E.cstDateStr(), clock = new Date(Date.now() + 8 * 3600000);
      const minute = clock.getUTCHours() * 60 + clock.getUTCMinutes();
      const trading = (minute >= 570 && minute < 690) || (minute >= 780 && minute < 900);
      const sessionVerified = (m.indexes || []).some(q => String(q.time || '').replace(/-/g, '').slice(0, 8) === day.replace(/-/g, ''));
      if (!sessionVerified) { st.shadowNotice = '指数没有当日交易时间，暂不推进影子账户'; return; }
      let calendar = original.sessionCalendar || [];
      if (original.calendarAt !== day) {
        try {
          const bars = await S.dayKline('sh000001', 320);
          calendar = bars.map(b => { const d = String(b.date); return d.length === 8 ? d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6) : d; }).filter(d => d <= day);
        } catch (e) { calendar = []; }
      }
      if (m !== st.market || YB.shadow.read(U.store)?.seal !== original.seal) return;
      const snaps = rows.map(x => {
        const q = quotes[x.code] || x.executionQuote || {};
        const ctx = Object.assign({}, decisionContext(x.code), { quote: q,
          stale: m.stale, preopen: st.preopen, stopPct: original.rules.stopPct });
        const gate = E.entryDecision(x, m.emotion, ctx);
        const plan = E.plan({ capital: original.rules.initialCash, phaseKey: m.emotion.phaseKey,
          emotion: m.emotion, score: x.score, stopPct: original.rules.stopPct, veto: gate.verdict !== 'buy' });
        let theme=x.industry||'未分类';const seen=new Set();
        while(st.conceptNested && st.conceptNested[theme] && !seen.has(theme)){seen.add(theme);theme=st.conceptNested[theme];}
        return { code: x.code, name: x.name, theme, originalTheme:x.industry||'', score: x.score,
          tags: (x.tags || []).slice(), flags: (x.flags || []).slice(), eligible: gate.verdict === 'buy',
          weight: plan.firstEntry, reason: gate.reason, quoteTime: q.time || '',
          execution: E.executionState(Object.assign({}, x, q), ctx), breadth: x.sectorBreadth || null };
      });
      const frame = { date: day, at: Date.now(), trading, sessionVerified, sessionCalendar: calendar,
        modelHash: frozenModel, allowNew: !m.stale && !st.preopen && !m.emotion.dataIncomplete,
        marketCap: m.emotion.maxPosition, quotes, decisions: snaps,
        market: { updatedAt: m.updatedAt, source: m.quoteSrc, snapshot: m.snapshot,
          emotion: m.emotion, anchorRisk: m.anchorRisk || null, premiumState: m.premiumState || null } };
      const updated = YB.shadow.step(original, frame);
      st.shadowNotice = YB.shadow.save(U.store, updated) ? '' : '影子账户写盘失败，本次结果只在当前会话中；请导出后再关闭应用';
    } catch (e) { st.shadowNotice = '影子验证暂停：' + (e.message || '数据异常'); }
    finally { shadowBusy = false; }
  }

  function decisionContext(code) {
    const m = st.market || {}, l = m.leader;
    const anchors = (m.anchorRisk && m.anchorRisk.anchors || []);
    const related = anchors.map(function (x) { return x.code; });
    if (l && l.companion) related.push(l.companion.code);
    return { anchorRisk: m.anchorRisk, premiumState: m.premiumState,
      relatedCodes: related, nested: st.conceptNested, asOf: E.cstDateStr(),
      quote: (st.decisionQuotes || {})[code] || null };
  }

  /* ---------------------------------------------------------
   * 界面快照
   *
   * 收盘后数据是定稿的，下次打开没必要再等 1 秒。
   * 启动时先把上次的快照铺上去（标注数据时间），再静默刷新。
   * ------------------------------------------------------- */
  const SNAP_TTL = 12 * 3600 * 1000;   // 超过 12 小时的快照不铺，避免展示过期盘面

  function saveSnapshot() {
    if (!st.market) return;
    try {
      const m = st.market;
      const payload = {
        v: 3,
        at: Date.now(),
        market: {
          indexes: m.indexes,
          emotion: m.emotion,
          snapshot: m.snapshot,        // 涨跌家数条要用（up/down/flat）
          volume: m.volume,
          premium: m.premium,
          anchorRisk: m.anchorRisk,
          premiumState: m.premiumState,
          sectors: m.sectors,
          mainline: m.mainline,
          mainlineMap: m.mainlineMap,
          leader: m.leader,
          focusOnly: m.focusOnly,
          /* 数据来路要与数值一起存：事后复盘才知道那天是不是降级数据，
             也才知道两源对账有没有报过警 */
          leaderLock: leaderLock || null,
          phaseLock: m.emotion.phaseLock || null,
          degraded: !!m.degraded,
          conceptMode: !!m.conceptMode,
          xcheck: m.xcheck || null,
          // 梯队只保留渲染需要的字段，控制体积
          ladder: (m.ladder || []).map(function (l) {
            return {
              boards: l.boards, count: l.count,
              list: (l.list || []).map(function (x) {
                return {
                  code: x.code, name: x.name, price: x.price, pct: x.pct,
                  sealAmount: x.sealAmount, industry: x.industry
                };
              })
            };
          }),
          turnover: m.turnover,
          updatedAt: m.updatedAt,
          counts: m.counts
        }
      };
      // 体积保护：快照只服务首屏，没必要为它冒配额风险
      if (JSON.stringify(payload).length > 900000) return;
      U.store.set('snap.market', payload);
    } catch (e) { /* 配额满就放弃快照，不影响功能 */ }
  }

  function restoreSnapshot() {
    try {
      const rec = U.store.get('snap.market', null);
      if (!rec || !rec.market || !rec.market.emotion) return false;
      if (rec.v !== 3) return false;   // 结构变了就作废旧快照
      if (Date.now() - (rec.at || 0) > SNAP_TTL) return false;
      st.market = rec.market;
      st.market.stale = true;
      st.market.cachedAt = rec.at;
      /* 卫冕记录必须跟着快照一起恢复，否则冷启动第一屏又会重新评一次，
         用户看到的总龙在重启前后不是一个——这正是"总在变"的来源之一 */
      leaderLock = rec.market.leaderLock || null;
      return true;
    } catch (e) {
      return false;
    }
  }

  async function computeMarketVolume(indexes) {
    const idx = indexes || [];
    const [sh, sz] = await Promise.all([
      S.dayKline('sh000001', 160),
      S.dayKline('sz399001', 160)
    ]);
    if (!sh.length || !sz.length) return null;

    const today = U.dateStr();
    const map = {};
    sh.forEach(function (b) {
      map[b.date] = { vol: b.vol || 0, close: b.close || 0 };
    });
    sz.forEach(function (b) {
      if (!map[b.date]) map[b.date] = { vol: 0, close: 0 };
      map[b.date].vol += (b.vol || 0);
    });

    // K 线最后一根就是最新交易日；若与本地日期不一致（跨节假日、盘前未生成当日 K 线），
    // 以最后一根为准，避免整块量能算不出来。
    let todayKey = today;
    if (!map[today]) {
      const lastDate = Object.keys(map).sort().pop();
      if (lastDate) todayKey = lastDate;
    }
    if (!map[todayKey]) return null;

    const days = Object.keys(map).filter(function (d) { return d !== todayKey; }).sort();
    if (days.length < 20) return null;

    // 盘中把当日成交量还原成全天口径再参与比较
    const frac = U.isTrading() ? intradayFraction() : 1;
    const todayVol = map[todayKey].vol / frac;

    const prev = days.map(function (d) { return map[d].vol; });   // 不含今日，升序
    const seq = prev.concat([todayVol]);                          // 含今日
    const n = seq.length;
    const todayVal = seq[n - 1];

    const mean = function (arr) {
      if (!arr.length) return 0;
      return arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
    };
    const avgOf = function (k) { return mean(seq.slice(-k)); };

    const ma = { d5: avgOf(5), d10: avgOf(10), d20: avgOf(20), d60: avgOf(60), d120: avgOf(120) };

    /* 分位：今日量在近 N 日中的位置。比「量比」更能说明现在是不是地量 */
    const pctOf = function (k) {
      const arr = seq.slice(-k);
      if (arr.length < 3) return null;
      const below = arr.filter(function (x) { return x <= todayVal; }).length;
      return below / arr.length;
    };
    const pct = { p20: pctOf(20), p60: pctOf(60), p120: pctOf(120) };

    /* 中枢斜率：60 日均量相对「20 日前的 60 日均量」的变化。
       这是「量能台阶在上移还是下移」的量化——日频噪声看不出来，必须拉长。 */
    let centerSlope = null;
    if (n >= 80) {
      const cur60 = mean(seq.slice(-60));
      const old60 = mean(seq.slice(-80, -20));
      if (old60 > 0) centerSlope = cur60 / old60 - 1;
    }

    // 连续递减天数（从今日往前数）
    let downDays = 0;
    for (let i = n - 1; i > 0; i--) {
      if (seq[i] < seq[i - 1]) downDays++;
      else break;
    }

    // 近 10 日峰值回撤
    const win = seq.slice(-10);
    const peak = win.reduce(function (a, b) { return Math.max(a, b); }, 0);
    const peakDrawdown = peak > 0 ? todayVal / peak - 1 : 0;

    // 近5日均 ÷ 前5日均（环比方向）
    const avgLast5 = mean(seq.slice(-5));
    const prev5 = seq.slice(-10, -5);
    const avgPrev5b = prev5.length ? mean(prev5) : avgLast5;

    /* 量价配合：指数涨跌 × 量能增减，四个象限对应四种市场性质 */
    const closeSeq = days.map(function (d) { return map[d].close; });
    const closeNow = map[todayKey].close || closeSeq[closeSeq.length - 1];
    const chgOf = function (k) {
      if (closeSeq.length < k + 1) return null;
      const c0 = closeSeq[closeSeq.length - k];
      return c0 > 0 ? (closeNow / c0 - 1) * 100 : null;
    };

    /* 月度均量序列：复盘用，能一眼看出台阶。
       当日必须并入「当月」而不是单独成柱——否则当月会出现两根柱子，
       还会把最早的那个月挤出去。 */
    const byMonth = {};
    days.forEach(function (d, i2) {
      const m = d.slice(0, 7);
      (byMonth[m] = byMonth[m] || []).push(prev[i2]);
    });
    const curMonth = todayKey.slice(0, 7);
    (byMonth[curMonth] = byMonth[curMonth] || []).push(todayVal);

    const monthly = Object.keys(byMonth).sort().map(function (m) {
      return { month: m, avg: mean(byMonth[m]), partial: m === curMonth };
    });

    /* ---- 专家读数：近 60/20 日的结构化事实（盘面微观，界面直接引用） ----
       口径统一用成交量（手）：腾讯日 K 的成交量序列自身完全可比，
       分水岭（1.5万亿）是成交额口径，与手数不可混比，故不在此出现。 */
    const days60 = days.slice(-59).map(function (d) {
      return { v: map[d].vol, c: map[d].close };
    });
    days60.push({ v: todayVal, c: map[todayKey].close });

    // 地量持续：近 20 日量的 20% 分位为阈值，从今日往前连续踩在阈值下的天数
    const last20 = days60.slice(-20).map(function (x) { return x.v; });
    const q20 = (function () {
      const sorted = last20.slice().sort(function (a, b) { return a - b; });
      return sorted[Math.max(0, Math.floor(sorted.length * 0.2) - 1)] || 0;
    })();
    let dryStreak = 0;
    for (let i = days60.length - 1; i >= 0; i--) {
      if (days60[i].v > 0 && days60[i].v <= q20) dryStreak++;
      else break;
    }

    // 短期中枢 vs 前段中枢：近 20 日均量较之前更早日子的均量
    // （成交额口径的 1.5 万亿分水岭天数控不到手数序列，用相对事实替代）
    const prevSeg = days60.slice(-60, -20);
    const meanOf = function (arr) {
      return arr.length ? arr.reduce(function (a, b) { return a + b.v; }, 0) / arr.length : 0;
    };
    const cur20Mean = meanOf(days60.slice(-20));
    const prev40Mean = meanOf(prevSeg);
    const center20v40 = prev40Mean > 0 ? cur20Mean / prev40Mean - 1 : null;

    // 日级量价四象限计数：背离（价升量缩）、阴跌确认（价跌量缩）、恐慌（价跌量增）
    const seg = days60.slice(-20);
    const patterns = { upShrink: 0, upExpand: 0, downShrink: 0, downExpand: 0 };
    for (let i = 1; i < seg.length; i++) {
      const up = seg[i].c > seg[i - 1].c;
      const volUp = seg[i].v > seg[i - 1].v;
      if (up && volUp) patterns.upExpand++;
      else if (up) patterns.upShrink++;
      else if (volUp) patterns.downExpand++;
      else patterns.downShrink++;
    }

    return {
      volRatio: ma.d5 > 0 ? todayVal / ma.d5 : 1,
      downDays: downDays,
      peakDrawdown: peakDrawdown,
      trend5: avgPrev5b > 0 ? avgLast5 / avgPrev5b : 1,
      todayVol: todayVal,
      peakVol: peak,
      seq: seq.slice(-20).map(function (v) { return Math.round(v); }),
      ma: ma,
      pct: pct,
      centerSlope: centerSlope,
      priceChg20: chgOf(20),
      priceChg60: chgOf(60),
      monthly: monthly,
      expert: {
        days20: last20,
        days20Close: seg.map(function (x) { return x.c; }),
        center20v40: center20v40,
        dryStreak: dryStreak,
        patterns: patterns
      }
    };
  }

  /**
   * 龙头候选池 = 涨停股 + 当日强势股
   * 龙头不一定涨停：行业龙头可能只涨 6%，但成交额、换手远高于连板杂毛。
   */
  /**
   * 把涨停股的「行业」换成「题材」。
   * blocks 来自同花顺 block_top（每块带完整涨停成分）。一只票可能同时在
   * 机器人概念 / 人形机器人 / 新能源汽车里，取成分最大的那个作为主归属——
   * 否则同一只票会在板块榜上出现三次，涨停家数也被重复计算。
   */
  /** unix 秒 → HHMMSS（强制按东八区，避免设备时区不同算错封板时间） */
  function hhmmss(ts) {
    if (!ts) return 0;
    const d = new Date((ts + 8 * 3600) * 1000);
    return d.getUTCHours() * 10000 + d.getUTCMinutes() * 100 + d.getUTCSeconds();
  }

  /**
   * 涨停股 → 题材归属 + 备用源缺失字段。
   *
   * 除了归板块，这里还补首封时间：block_top 的 first_limit_up_time（unix 秒）。
   * 不补的话，走同花顺备用源时「主动性」对所有票都等于 0.5，这项等于作废，
   * 总龙判定会退化成「趋势 + 成交额」——九阳这种缩量封死的大票会吃亏。
   * （炸板次数原从炸板池名单推断，已改由分时画像 sealProfile 回填，
   * brokenSet 参数随之删除——调用方不再需要传炸板池。）
   */
  /**
   * 当日粘滞归属的存取（R-L3A-22 的跨会话延伸，2026-11-28）。
   * 盘中 WebView 被杀重启后，若无落盘，首轮会按「成分最大」重新归属，
   * 板块榜与重启前对不上——落盘一份（单键、按日期失效），重启后接着用。
   */
  let lastStickyJson = '';    // 内容没变不重写（30s 轮询的写放大的闸）
  function stickyMap() {
    if (st.conceptSticky && st.conceptSticky.date === U.dateStr()) return st.conceptSticky.map;
    const saved = U.store.get('conceptSticky', null);
    if (saved && saved.date === U.dateStr() && saved.map) {
      st.conceptSticky = saved;
      /* 母题嵌套随粘滞一起落盘：归属和嵌套是同一个归属事实的两半——
         只恢复归属不恢复嵌套，重启后概念接口一旦再失败，
         双主线（机器人概念+人形机器人双金标）会在本次会话回归 */
      if (!st.conceptNested && saved.nested) st.conceptNested = saved.nested;
      return saved.map;
    }
    return {};
  }
  function saveSticky(map) {
    st.conceptSticky = { date: U.dateStr(), map: map };
    try {
      const payload = {
        date: st.conceptSticky.date, map: map, nested: st.conceptNested || {}
      };
      const json = JSON.stringify(payload);
      if (json !== lastStickyJson) {
        U.store.set('conceptSticky', payload);
        lastStickyJson = json;
      }
    } catch (e) { /* 配额满就算了 */ }
  }

  /* ============================================================
   * 板块口径桥（R-D0-08，2026-11-28）
   *
   * 题材成为主口径（R-D0-07）后暴露的推理层缺口：涨停池的板块名是
   * 同花顺概念，强势股榜/总龙候选的行业是东财 f100——两套名字对不上，
   * 四处消费点全部系统性失效：
   *   ① rankMainlines 指数共振：extras 按名字匹配 map，匹配不上即弃
   *      → 题材模式下共振特征几乎恒 false；
   *   ② leaderParts 主线分 mainlineMap[东财行业] → 未涨停强势股恒 0 分；
   *   ③ pickLeader bySector 把强势股隔离进行业名分组 → 板块地位分失效；
   *   ④ sectorDetail 板块内审美丢掉强势未涨停成员。
   * 桥的构成：已归属概念的涨停股按其东财行业（hybk）投票——某行业
   * ≥2 票且 ≥50% 指向同一概念时，该行业的强势股桥接进概念。
   * 只影响推理/评分用的副本，不改行情行自身 industry（个股页仍显示
   * 原行业，用户看到的数据来路不变）。
   * ============================================================ */
  function conceptBridgeFrom(pool) {
    const votes = {};
    (pool || []).forEach(function (x) {
      if (!x || !x.hybk || !x.industry || x.industry === '其他') return;
      if (x.industry === x.hybk) return;            // 未命中概念的票不投票
      const v = votes[x.hybk] || (votes[x.hybk] = {});
      v[x.industry] = (v[x.industry] || 0) + 1;
    });
    const bridge = {};
    Object.keys(votes).forEach(function (ind) {
      let best = null, bestN = 0, total = 0;
      Object.keys(votes[ind]).forEach(function (c) {
        total += votes[ind][c];
        if (votes[ind][c] > bestN) { best = c; bestN = votes[ind][c]; }
      });
      if (best && bestN >= 2 && bestN / total >= 0.5) bridge[ind] = best;
    });
    return bridge;
  }

  function rebuildConceptBridge(pool) {
    /* 参数优先：loadMarket 里本轮池要到最后才赋给 st.ztPool，
       传局部池；重算路径（recomputeAfterConcepts）传 st.ztPool。 */
    st.conceptBridge = conceptBridgeFrom(pool || st.ztPool);
    return st.conceptBridge;
  }

  /**
   * 母题嵌套判定（R-D0-08 配套）：从 block_top 成分算概念间包含关系。
   * 小概念 ≥70% 成分出现在某个更大概念里 → 视为母题的子标签
   * （机器人概念 ⊇ 人形机器人），主线判定时让位，板块榜不再双金标。
   * 引擎做不了这件事：池内归属一对一、板块成员集合天然不相交，
   * 比不出重叠——只有这里拿得到概念成分全集。
   */
  function nestedFromBlocks(blocks) {
    const arr = (blocks || []).filter(function (b) {
      return b && b.name && Array.isArray(b.codes) && b.codes.length;
    }).map(function (b) {
      const set = {};
      b.codes.forEach(function (c) { set[c] = 1; });
      return { name: b.name, n: b.codes.length, set: set };
    });
    arr.sort(function (a, b) { return b.n - a.n; });
    const nested = {};
    arr.forEach(function (small, i) {
      for (let j = 0; j < i && !nested[small.name]; j++) {
        const big = arr[j];
        let overlap = 0;
        Object.keys(small.set).forEach(function (code) {
          if (big.set[code]) overlap++;
        });
        if (overlap / small.n >= 0.7) nested[small.name] = big.name;
      }
    });
    return nested;
  }

  /** 给强势股列表套上桥（原数组不动，映射成副本）；无桥时原样返回 */
  function bridgedExtras(hotList, bridge) {
    if (!hotList || !hotList.length || !bridge || !Object.keys(bridge).length) {
      return hotList || [];
    }
    return hotList.map(function (x) {
      const c = x && bridge[x.industry];
      return c ? Object.assign({}, x, { industry: c, bridged: true }) : x;
    });
  }

  /**
   * code → 板块归属 memo（R-D0-08 补全，2026-11-28）。
   *
   * 总龙评选的 off-pool 候选（近5日涨停候选 / 卫冕总龙延续 / 盘前弱身份
   * 翻正）都来自腾讯报价——报价根本不带行业字段，`quote.industry || '其他'`
   * 恒落「其他」：题材口径下主线分、板块地位分对这类票恒为 0，「身份由
   * 趋势决定」的评选被系统性压分。口径桥修好了强势榜候选，这里把剩下的
   * 路径也接上：归属事实在本地都有（池/粘滞/强势股缓存），
   * 推断不该比本地事实的总和更弱。
   * 解析优先级：今日池（已归属概念）→ 昨日池 → 当日粘滞（概念）→
   * 强势股榜东财行业（套口径桥）→ 本地强势股缓存（跨会话）。
   */
  function industryMemoFrom(pool, prevPool, sticky, hotList, bridge, diskHot) {
    const memo = {};
    const put = function (code, ind) {
      if (code && ind && ind !== '其他' && ind !== '' && !memo[code]) memo[code] = ind;
    };
    (pool || []).forEach(function (x) { if (x) put(x.code, x.industry); });
    (prevPool || []).forEach(function (x) { if (x) put(x.code, x.industry); });
    Object.keys(sticky || {}).forEach(function (code) {
      put(code, sticky[code] && sticky[code].name);
    });
    const applyBridge = function (x) {
      return (bridge && bridge[x.industry]) || x.industry;
    };
    (hotList || []).forEach(function (x) { if (x) put(x.code, applyBridge(x)); });
    (diskHot || []).forEach(function (x) { if (x) put(x.code, applyBridge(x)); });
    return memo;
  }

  function rebuildIndustryMemo(pool) {
    /* 参数优先：loadMarket 里本轮池要到最后才赋给 st.ztPool（同口径桥） */
    let diskHot = [];
    try {
      const disk = U.store.get('hot.disk', null);
      if (disk && Array.isArray(disk.list)) diskHot = disk.list;
    } catch (e) { /* 无缓存就算了 */ }
    st.industryMemo = industryMemoFrom(pool || st.ztPool, st.prevPool,
      stickyMap(), st.hotList, st.conceptBridge, diskHot);
    return st.industryMemo;
  }

  /* 2026-11-28(用户报障「题材榜单一直在变」):加第 4 参 sticky——当日已归属的
     概念若今天仍在榜上就保持不换。旧逻辑每次刷新都按「成分最大的概念」重选,
     两个概念成分数接近时,盘中排名一翻转归属就跳,板块榜跟着一直变。 */
  function assignConcepts(pool, blocks, sticky) {
    if (!pool || !pool.length) return 0;
    const best = {};
    const seal = {};
    const blocksByName = {};
    (blocks || []).forEach(function (b) {
      blocksByName[b.name] = b;
      (b.codes || []).forEach(function (c) {
        const cur = best[c];
        if (!cur || b.ztNum > cur.ztNum) best[c] = b;
      });
      (b.stocks || []).forEach(function (x) {
        const cur = seal[x.code];
        if (!cur || (x.first && (!cur.first || x.first < cur.first))) seal[x.code] = x;
      });
    });
    let hit = 0;
    pool.forEach(function (x) {
      let b = best[x.code];
      const keep = sticky && sticky[x.code];
      if (keep && keep.name !== (b && b.name) && blocksByName[keep.name]) {
        b = blocksByName[keep.name];   // 当日粘滞:已归属概念仍在榜,保持
      }
      if (b) {
        if (!x.hybk) x.hybk = x.industry;   // 留一份东财行业，逐只票还能看出原口径
        x.industry = b.name;
        x.conceptDays = b.days;
        if (sticky) sticky[x.code] = { name: b.name, days: b.days };
        hit++;
      }
      const s = seal[x.code];
      if (s && s.first && !x.firstSeal) {
        x.firstSeal = hhmmss(s.first);
        x.lastSeal = hhmmss(s.last || s.first);
        x.sealFromThs = true;
      }
      /* 炸板次数不再从炸板池推断（旧 brokeBoard 标志已删）：
         东财池直接给 breakTimes；同花顺池由分时画像 sealProfile.breaks
         在 enrichTails 里回填。炸板池信息保留给尾盘/弱转强逻辑使用。 */
    });
    return hit;
  }

  /**
   * 题材补挂后的本地重算（2026-11-28，板块数据同花顺优先的迟到路径）。
   *
   * 只用已到位的数据重跑 主线 → 短线池（板块榜/relay 上下文随池重建）→ 落快照。
   * 不动总龙：总龙身份由趋势口径决定，下一轮 refreshLeader/loadMarket
   * 自然带上新口径；这里抢着换人反而会造成盘中身份抖动。
   */
  function recomputeAfterConcepts() {
    if (!st.market || !st.ztPool || !st.ztPool.length) return;
    /* 归属变了，口径桥跟着重建（强势股的桥接目标可能换概念） */
    rebuildConceptBridge();
    st.hotBridged = bridgedExtras(st.hotList || [], st.conceptBridge);
    rebuildIndustryMemo();
    const mainline = E.rankMainlines(st.ztPool, {
      prevPool: st.prevPool || [],
      prevQuotes: st.prevQuotes || {},
      prevQuotesValid: st.prevQuotesValid,
      extras: st.hotBridged,
      nested: st.conceptNested || {},
      blocks: st.conceptBlocks,
      indexPct: (st.market.indexes && st.market.indexes[0] && isFinite(st.market.indexes[0].pct))
        ? st.market.indexes[0].pct : 0
    });
    st.market.mainline = mainline.list;
    st.market.mainlineMap = mainline.map;
    st.short = E.shortPool(st.ztPool, {
      heightCap: st.market.emotion ? st.market.emotion.heightCap : undefined,
      leader: st.market.leader || null,
      mainline: mainline.map,
      emotion: st.market.emotion || null,
      prevPool: st.prevPool || []
    });
    st.market.sectors = st.short.sectors;
    st.market.ladder = buildLadder(st.ztPool);   // 梯队行的板块名跟着换
    stampIdentityTags();
    saveSnapshot();
    if (st.tab === 'market' || st.tab === 'picks') scheduleRender();
  }

  /**
   * 弱身份自动翻正（2026-11-27）
   *
   * 「总龙是东方海洋」不是幻觉，是**昨天盘中趋势不可用会话的快照残留**：
   * 那一轮按综合分选出了东方海洋（46 分），并写进了快照与锁；
   * 今晨盘前打开 App，走的是「保留旧盘面」分支——不重算，错误身份挂一上午。
   *
   * 修法：当前总龙是弱身份（weakBasis，或身上没有趋势）时，
   * 用近 5 日涨停候选 + 现在能拉到的日线，按趋势当场重判一次。
   * 盘前报价是昨收口径（人人 0%），alive 项对所有人一致，排序公平。
   */
  /* 身份标签的固定集合：换人时旧章必须摘掉——
     之前只盖章不摘章，总龙换人后「榜首挂着前任的章」就是这里漏的 */
  const IDENTITY_TAGS = ['总龙', '伴生龙', '次龙', '卡位', '卡位候选'];

  /** 把身份标签盖到短线池行上：先清上一轮的章，再盖当前的 */
  function stampIdentityTags() {
    const L = st.market && st.market.leader;
    if (!L || !st.short || !st.short.list) return;
    /* 弱身份（趋势缺失回退的榜首）不盖章：它没有趋势背书，
       盖上「总龙」就是误导。只摘旧章。 */
    if (L.weakBasis) {
      st.short.list.forEach(function (x) {
        x.tags = (x.tags || []).filter(function (t) {
          return IDENTITY_TAGS.indexOf(t) < 0;
        });
        /* 2026-11-28:旗标与标签一并归一——shortPool 兜底可能给别的票盖过
           isLeader,只清标签不清旗标会让个股页仍说「当前总龙」 */
        x.isLeader = x.code === L.code;
      });
      return;
    }
    st.short.list.forEach(function (x) {
      x.tags = (x.tags || []).filter(function (t) {
        return IDENTITY_TAGS.indexOf(t) < 0;
      });
      x.isLeader = x.code === L.code;
      const names = [];
      if (x.code === L.code) names.push('总龙');
      const cp = L.companion;
      if (cp && cp.code === x.code) {
        names.push(cp.kind === '次龙' ? '次龙' : '伴生龙');
      }
      const sg = L.siege;
      if (sg && sg.code === x.code) names.push('卡位候选');
      const q = (st.decisionQuotes || {})[x.code];
      if (q) x.executionQuote = q;
      names.forEach(function (nm) { x.tags.unshift(nm); });
    });
  }

  let leaderFixing = false;
  async function fixWeakLeader() {
    const m = st.market;
    const L = m && m.leader;
    if (!L) return;
    if (!L.weakBasis && L.trend) return;            // 身份可信（趋势在身）
    if (leaderFixing) return;
    leaderFixing = true;
    try {
      const recent = (S.recentZtCodes ? S.recentZtCodes(5) : []).slice(0, 12);
      if (!recent.length) return;
      let qs = {};
      try { qs = await S.quotes(recent.map(function (x) { return x.code; })); } catch (e) { qs = {}; }
      const cands = [];
      for (let i = 0; i < recent.length; i++) {
        const r = recent[i];
        const quote = qs[r.code];
        if (!quote) continue;
        const bars = await barsOf(r.code);
        const t = bars ? E.trendOfBars(bars) : null;
        if (!t || !bars) continue;
        cands.push({
          code: r.code, name: quote.name || r.name,
          price: quote.price, pct: quote.pct,
          amount: quote.amount || r.amount || 0,
          boards: r.boards || 0,
          industry: (st.industryMemo && st.industryMemo[r.code]) || '其他',
          inPool: false, trend: t, bars: bars
        });
      }
      const pick = E.pickByTrend(cands);
      if (!pick || pick.code === L.code) return;     // 趋势也同意现任——不用修

      /* 翻正：弱身份退位，趋势最强者上位 */
      pick.leaderScore = E.trendParts(pick.trend, pick.pct).total;
      pick.isLeader = true;
      pick.tookOver = { from: L.name,
        why: '按趋势确认（昨日快照在趋势缺失时按人气排序，身份不可信）' };
      pick.preopenFix = true;
      L.isLeader = false;
      m.leader = pick;
      leaderLock = { code: pick.code, name: pick.name, date: U.dateStr(),
        score: pick.leaderScore, companion: null, weak: false };
      U.store.set('leaderLock', leaderLock);
      stampIdentityTags();
      render();
    } finally {
      leaderFixing = false;
    }
  }

  /**
   * 影子对账（shadow reconciliation）
   *
   * 主源正常时，备用源根本不会被调用，也就无从知道它还能不能用、
   * 两边的数对不对得上。等主源真挂了才发现备用源早就坏了，是这类系统
   * 最常见的死法。这里每 10 分钟向备用源要一次「家数」这一个字段
   * （limit=1 的轻请求），和主源池子长度对账：差得离谱就亮出来。
   *
   * 为什么只对「家数」：一个数字就能判断两边覆盖范围是否一致，
   * 拉全量名单来对账会把备用源的配额提前耗掉——备用源要留到真需要时用。
   */
  let xAt = 0;
  async function shadowCheck() {
    if (!st.market || st.market.degraded) return;
    const market=st.market;
    if (Date.now() - xAt < 10 * 60 * 1000) return;
    xAt = Date.now();
    let meta = null;
    try { meta = await S.thsCounts(); } catch (e) { meta = null; }
    if (!meta || !meta.zt || st.market!==market) return;
    const east = (st.ztPool || []).length;
    const r = E.reconcileCounts(east, meta.zt);
    if (!r) return;
    st.market.xcheck = r;
    saveSnapshot();
    if (r.flag) scheduleRender();
  }

  /**
   * 尾盘强度 / 卡异动：分时一只一份，只补「会被讨论的票」——
   * 总龙、伴生龙、评分前 8。补完重绘一次，不阻塞首屏。
   */
  let tailBusy = false;
  let tailsAt = 0;                 // 上一轮整池补数的时刻
  let lastTailRender = 0;
  /* 流式补尾盘的渲染节流（2026-11-28，界面闪烁修复②）：
     整池要 15~30 秒，旧逻辑每补 10 只就整页重建一次 innerHTML——叠加
     首屏/总龙/对账的渲染，一个刷新周期最多 5-10 次全页替换，canvas
     重建+文本重排，用户看到的就是连续闪烁。尾盘字段晚几秒可见没有代价：
     8 秒合并一次；二级页（K线/板块详情）上看不到尾盘字段，中途干脆不渲染。 */
  function tailRenderThrottled() {
    if (Date.now() - lastTailRender < 8000) return;
    lastTailRender = Date.now();
    if (st.stack.length) return;
    scheduleRender();
  }

  async function enrichTails() {
    if (tailBusy || !st.short || !st.short.list || !st.short.list.length) return;
    const market=st.market,short=st.short;
    /* 整池 55 只要 15 秒左右，30 秒的自动刷新不该每轮都重拉一遍：
       5 分钟内只补「还没补过」的票（盘中陆续封板的新票仍要补），
       超过 5 分钟才整池重算一次（封板状态会变，得跟上）。 */
    const fullPass = Date.now() - tailsAt >= 5 * 60 * 1000;
    tailBusy = true;
    try {
      /* 整池都补：分时一只一份，串行拉（并发会被腾讯限流），
         每补 10 只重绘一次，边补边看，不用等全部跑完。 */
      const targets = st.short.list.slice(0, 60);
      let changed = 0;
      for (let i = 0; i < targets.length; i++) {
        const x = targets[i];
        if (!fullPass && x.tailDone) continue;   // 增量轮只补没补过的票
        if (x.veto) continue;
        let min = null;
        try { min = await S.minuteData(x.code); } catch (e) { min = null; }
        if(st.market!==market||st.short!==short)return;
        if (!min) continue;
        let room = null;
        try {
          const bars = await S.dayKline(x.code, 130, 120);
          room = E.alertRoom(bars, x.code);
        } catch (e) { room = null; }
        if(st.market!==market||st.short!==short)return;
        x.alertRoom = room;
        x.tail = E.tailStats(min, room ? { dev3: room.dev3, line3: room.line3 } : null);
        /* 封板画像：炸板几次不够，还要看几点回封 */
        x.seal = E.sealProfile(min);
        const q = (st.decisionQuotes || {})[x.code];
        x.executionProof = q ? E.executionProof(min, q, { asOf: E.cstDateStr(), stopPct: U.store.get('stopPct', 6) }) : null;
        /* 分时算出的开板次数是事实——同花顺池没有炸板次数字段（恒为 0），
           这里回填，让主动性扣分与「封死锁筹」判定读到真值 */
        if (x.seal && x.seal.breaks != null && !x.breakTimes) x.breakTimes = x.seal.breaks;
        x.tailDone = true;
        if (x.tail) { changed++; tailRenderThrottled(); }
      }
      /* 炸板股不在涨停池里，但「尾盘投河」恰恰多发生在它们身上
         （11-24 的冰山冷热：尾盘 -2.9%、收在均价下、高点回落 8%）。
         取成交额前三看一眼，结果挂到市场页。 */
      /* 炸板池挑「最弱的」三只：涨幅最低的那几个才是情绪转弱的证据。
         price<=0 的行是报价没取到的（备用源兜底时可能出现），pct 里的 0
         是缺失不是事实——把它们当「最弱」会冤枉真在跌的票。 */
      const zb = (st.zbPool || []).filter(function (x) { return x && x.price > 0; })
        .slice().sort(function (a, b) {
          return (a.pct || 0) - (b.pct || 0);
        }).slice(0, 3);
      const zbTails = [];
      for (let i = 0; i < zb.length; i++) {
        const x = zb[i];
        let min = null;
        try { min = await S.minuteData(x.code); } catch (e) { min = null; }
        if (!min) continue;
        const t = E.tailStats(min, null);
        if (t && t.kind !== '平稳') {
          zbTails.push({ code: x.code, name: x.name, kind: t.kind, text: t.text,
            tail: t.tail, pct: x.pct });
        }
      }
      if(st.market!==market||st.short!==short)return;
      if (st.market) st.market.zbTails = zbTails;

      /* 只有整池跑完才重置计时；增量轮重置会让「5 分钟一次的全量重算」永远到不了 */
      if (fullPass) tailsAt = Date.now();
      if (changed || zbTails.length) scheduleRender();
    } finally {
      tailBusy = false;
    }
  }

  function buildLeaderCandidates(ztPool, hotList) {
    const seen = {};
    const out = [];

    ztPool.forEach(function (x) {
      seen[x.code] = 1;
      out.push({
        code: x.code, name: x.name, price: x.price, pct: x.pct,
        amount: x.amount, floatCap: x.floatCap, turnover: x.turnover,
        boards: x.boards, currentBoards: x.boards, recentBoards: x.boards, industry: x.industry || '其他', inPool: true,
        /* 主动性（封板时间 / 封单 / 炸板）要用，缺了总龙会被尾盘回封的票顶掉 */
        firstSeal: x.firstSeal || 0, sealAmount: x.sealAmount || 0,
        breakTimes: x.breakTimes || 0
      });
    });

    (hotList || []).forEach(function (x) {
      if (seen[x.code]) return;
      if (!(x.pct >= 5)) return;                    // 当日要有热度
      if (!(x.amount >= 2e8)) return;               // 成交额门槛，过滤噪音
      if (!(x.floatCap >= 20e8 && x.floatCap <= 800e8)) return;  // 排除杂毛与超级权重
      if (!(x.turnover >= 2)) return;
      seen[x.code] = 1;
      out.push({
        code: x.code, name: x.name, price: x.price, pct: x.pct,
        amount: x.amount, floatCap: x.floatCap, turnover: x.turnover,
        boards: 0, industry: x.industry || '其他', inPool: false
      });
    });
    return out;
  }

  /** 池内最高连板（池子可能为空） */
  function peakBoards(pool) {
    return (pool || []).reduce(function (m, x) {
      const b = x && x.boards;
      return (isFinite(b) && b > m) ? b : m;
    }, 0);
  }

  /**
   * 近 5 个交易日的最高板峰值（不含今天，前两日另由涨停池直算）
   *
   * 早期实现取「本地历史里最近 5 条记录」，两个坑：
   *   ① 只记你打开过的日子 —— 中间几天没开，窗口就滑到上周甚至上上周
   *      （11-23 因此把 11-12 的 5 板算进「近5日」，实际近5日是 4 板）；
   *   ② 周末打开也写一条，白占一个名额。
   * 现在按「最近 5 个交易日」的日期键取，缺哪天就跳过：宁可低估，
   * 不可把半个月前的旧高度当成现在的天花板。
   */
  function recentHeightPeak(skip) {
    try {
      const all = U.store.get('hist', {}) || {};
      const skipMap = skip || {};
      let peak = 0;
      for (let i = 1; i <= 5; i++) {
        const d = U.prevTradingDay(i);
        if (skipMap[d]) continue;
        const v = all[d] && all[d].maxBoard;
        if (isFinite(v) && v > peak) peak = v;
      }
      return peak;
    } catch (e) {
      return 0;
    }
  }

  function buildLadder(pool) {
    const map = {};
    pool.forEach((x) => {
      (map[x.boards] = map[x.boards] || []).push(x);
    });
    return Object.keys(map).map(Number).sort((a, b) => b - a).map((k) => {
      // 同档内按封单额降序、封板时间升序，最强的排前面
      const list = map[k].slice().sort((a, b) =>
        (b.sealAmount || 0) - (a.sealAmount || 0) ||
        (a.firstSeal || 999999) - (b.firstSeal || 999999));
      return { boards: k, count: list.length, list: list };
    });
  }

  /** 每日情绪快照，用于长期回看（只存 60 天） */
  /* ---------------- 判定账本 ----------------
   * 每天把「系统给出的结论」落一份，供日后对账。
   * 盘中会多次刷新，所以写入要节流：换日必写、收盘后补写一次、其余每 3 分钟一次。
   */
  let ledgerDate = '';
  let ledgerAt = 0;
  let ledgerClosedDone = false;

  function buildLedgerRecord() {
    const m = st.market;
    if (!m || !m.emotion) return null;
    const em = m.emotion;
    const L = m.leader || null;
    const pool = (st.short && st.short.list) || [];
    const top = pool.slice(0, 10).map(function (x) {
      return {
        code: x.code, name: x.name, boards: x.boards || 0,
        score: x.score, tags: (x.tags || []).slice(0, 4)
      };
    });
    return {
      date: U.dateStr(),
      leader: L ? {
        code: L.code, name: L.name, score: L.leaderScore, boards: L.boards || 0, industry: L.industry || '',
        held: !!L.lockHeld,
        why: L.holdWhy || (L.tookOver ? '换人：' + L.tookOver.why : '')
      } : null,
      companion: (L && L.companion) ? {
        code: L.companion.code, name: L.companion.name, score: L.companion.score, industry: L.companion.industry || '',
        kind: L.companion.kind, corr: L.companion.corr == null ? null : +L.companion.corr.toFixed(2),
        boards: L.companion.boards || 0, why: L.companion.why || ''
      } : null,
      siege: (L && L.siege) ? {
        code: L.siege.code, name: L.siege.name, boards: L.siege.boards, gap: L.siege.gap
      } : null,
      top: top,
      market: {
        anchorRisk: m.anchorRisk || null,
        premiumState: m.premiumState || null,
        mes: em.mes, phase: em.phase, phaseKey: em.phaseKey,
        phasePending: (em.phaseLock && em.phaseLock.pending) ? em.phaseLock.pending.key : '',
        todayBoard: em.todayBoard,
        heightPeak5: em.heightPeak5 == null ? null : em.heightPeak5,
        zt: (m.snapshot && m.snapshot.zt) || 0,
        dt: (m.snapshot && m.snapshot.dt) || 0,
        zb: (m.snapshot && m.snapshot.zb) || 0,
        premium: m.premium ? +m.premium.avgPct.toFixed(2) : null,
        degraded: !!m.degraded,
        xcheck: m.xcheck ? { east: m.xcheck.east, ths: m.xcheck.ths, flag: m.xcheck.flag } : null
      }
    };
  }

  function recordLedger() {
    if (!YB.ledger) return;
    const rec = buildLedgerRecord();
    if (!rec) return;
    const now = Date.now();
    const sameDay = ledgerDate === rec.date;
    const closed = U.marketState() === 'closed';
    if (sameDay && closed && ledgerClosedDone) return;          // 收盘后补写完就不再动
    if (sameDay && !closed && now - ledgerAt < 3 * 60 * 1000) return;
    if (YB.ledger.append(rec)) {
      ledgerDate = rec.date;
      ledgerAt = now;
      if (closed) ledgerClosedDone = true;
    }
  }

  function saveHistory(emotion, snap) {
    try {
      /* 周末打开会把「上一交易日的盘面」写成当天的记录，白占近5日的名额。
         优先在源头就不记（节假日那条读的时候也读不到，见 recentHeightPeak）。 */
      const dow = new Date().getDay();
      if (dow === 0 || dow === 6) return;

      const all = U.store.get('hist', {});
      all[U.dateStr()] = {
        mes: emotion.mes,
        phase: emotion.phase,
        zt: snap.zt, dt: snap.dt,
        volRatio: +snap.volRatio.toFixed(2),
        maxBoard: snap.maxBoard,
        premium: snap.premium == null ? null : +snap.premium.toFixed(2)
      };
      const keys = Object.keys(all).sort();
      while (keys.length > 60) delete all[keys.shift()];
      U.store.set('hist', all);
    } catch (e) {}
  }

  /* ---------------------------------------------------------
   * 波段扫描
   * ------------------------------------------------------- */
  async function scanSwing() {
    if (st.swingScanning) return;
    const current=state.begin('swing');
    st.swingScanning = true;
    st.swingProgress = 0;
    st.swing = null;
    render();

    try {
      // 1) 候选池：优先东财成交额榜（1 页 100 只，尽量少打扰东财）；
      //    若被限流，退回「涨停池 + 炸板池」——这两个接口在 push2ex 上，
      //    压力小得多，而且「资金已进场」本身也符合月线法的资金前置逻辑。
      let pool = [];
      try {
        pool = await S.emRank({ fid: 'f6', pn: 1, pz: 100, po: 1 });
      } catch (e) {
        pool = [];
      }

      if (!pool.length) {
        const [zt, zb] = await Promise.all([
          S.limitUpPool().catch(() => []),
          S.brokenPool().catch(() => [])
        ]);
        const seen = {};
        pool = zt.concat(zb).filter((x) => {
          if (seen[x.code]) return false;
          seen[x.code] = 1;
          return true;   // 遍历
        });
        st.swingFallback = true;
      } else {
        st.swingFallback = false;
      }
      if (!pool.length) throw new Error('候选池为空');

      // 2) 粗筛：涨幅不高、市值合适、成交活跃
      const cand = pool.filter((x) => {
        if (!x.price || x.price <= 0) return false;
        const cap = x.floatCap;
        if (!(cap >= 20e8 && cap <= 800e8)) return false;
        if (isFinite(x.pct60) && x.pct60 > 60) return false;
        return true;
      }).slice(0, 70);

      if (!cand.length) throw new Error('没有符合条件的候选');

      // 3) 逐只拉日线（380 根 ≈ 18 个月，可聚合出周线、月线）
      const tasks = cand.map((c) => async () => {
        const bars = await S.dayKline(c.code, 380);
        if (!bars || bars.length < 120) return null;
        const a = E.analyzeSwing(bars, c.code);   // 传 code：pbLimitBase 用板块判定带判涨停
        if (!a) return null;
        return Object.assign({}, c, a);
      });

      const results = await YB.net.pool(tasks, 6, (done, total) => {
        st.swingProgress = Math.round(done / total * 100);
        const bar = document.getElementById('swingProg');
        if (bar) bar.style.width = st.swingProgress + '%';
      });

      // 保留最多70只候选，按共享形态触发优先；旧观察评分仅作组内排序。
      const items = results
        .filter((r) => r && !r.__error)
        .sort((a, b) => (Number(!!b.pbBuyReady) - Number(!!a.pbBuyReady)) || (b.score - a.score));

      if(!current())return;
      st.swing = { items, filter: 'ready', scannedAt: Date.now(), scanned: cand.length };
      /* 当日缓存：波段结果次日自动重扫（月线状态以月为单位缓变） */
      try {
        U.store.set('swing.cache', { version: 3, date: U.dateStr(), items: items,
          filter: 'ready', scannedAt: Date.now(), scanned: cand.length });
      } catch (e2) { /* 配额满就算了 */ }
    } catch (e) {
      if(!current())return;
      UI.toast('扫描失败：' + (e && e.message || '网络异常'));
      st.swing = null;
    } finally {
      st.swingScanning = false;
      if(current())render();
    }
  }

  /* ---------------------------------------------------------
   * 持仓数据编排
   * ------------------------------------------------------- */
  /** 用当前行情和情绪阶段重算持仓快照 */
  /**
   * 自选观察：只存代码，行情每次现拉。
   * 同时把「身份」搭上——自选里最想知道的不是涨跌，而是
   * 「它现在是不是总龙 / 伴生 / 卡位 / 补涨」，这些只有短线池里才有。
   */
  async function loadWatch() {
    const current=state.begin('watch');
    const list = YB.pf.watchList();
    if (!list.length) { st.watch = { list: [], quotes: {}, rows: [], loaded: true }; return; }
    /* 2026-11-28:15 秒复用窗口,与 loadPortfolio 同理(切 tab 不重复拉+重复渲染) */
    if (st.watch && st.watch.loaded && Date.now() - (st.watchAt || 0) < 15000) return;
    let quotes = {};
    try {
      quotes = await S.quotes(list.map(function (x) { return x.code; }));
    } catch (e) { quotes = {}; }
    if(!current() || JSON.stringify(YB.pf.watchList())!==JSON.stringify(list))return;

    const byCode = {};
    ((st.short && st.short.list) || []).forEach(function (x) { byCode[x.code] = x; });
    const leader = st.market && st.market.leader;
    const comp = leader && leader.companion;
    const siege = leader && leader.siege;

    const rows = list.map(function (w) {
      const q = quotes[w.code] || {};
      const inPool = byCode[w.code] || null;
      const tags = [];
      if (leader && leader.code === w.code) tags.push('总龙');
      if (comp && comp.code === w.code) tags.push(comp.kind || '伴生龙');
      if (siege && siege.code === w.code) tags.push('卡位候选');
      (inPool && inPool.tags ? inPool.tags : []).forEach(function (t) {
        if (tags.indexOf(t) < 0) tags.push(t);
      });
      /* 入池价：老记录没有 base，第一次拿到行情就按当时价补一笔，
         从今天开始算「入池以来」；有 base 就一直用当初那个价，不随刷新漂移。 */
      let base = U.num(w.base) > 0 ? U.num(w.base) : 0;
      if (!base && q.price > 0) {
        base = q.price;
        YB.pf.watchSetBase(w.code, base);
      }
      const price = q.price || (inPool && inPool.price) || 0;
      return {
        code: w.code, name: q.name || w.name || w.code,
        price: price,
        pct: q.pct != null ? q.pct : (inPool && inPool.pct) || 0,
        turnover: q.turnover || 0,
        volRatio: q.volRatio || 0,
        base: base,
        sincePct: base > 0 && price > 0 ? (price / base - 1) * 100 : null,
        boards: (inPool && inPool.boards) || 0,
        inPool: !!inPool,
        tail: inPool && inPool.tail, seal: inPool && inPool.seal,
        alertRoom: inPool && inPool.alertRoom,
        tags: tags.slice(0, 4), at: w.at
      };
    });
    st.watch = { list: list, quotes: quotes, rows: rows, loaded: true };
    st.watchAt = Date.now();
  }

  /** 自选页直接加一只：只校验代码格式，名称等行情回来再补 */
  function addWatchFromInput() {
    const el = document.getElementById('wAddInput');
    const code = String((el && el.value) || st.watchDraft || '').replace(/\D/g, '');
    if (code.length !== 6) { UI.toast('请输入 6 位股票代码'); return; }
    if (YB.pf.watchHas(code)) { UI.toast('已在自选里'); return; }
    if (YB.pf.watchList().length >= 30) { UI.toast('自选上限 30 只，先移出几只'); return; }
    YB.pf.watchAdd(code, '', null);
    st.watchDraft = '';
    UI.toast('已加入自选 ' + code);
    render();
    loadWatch().then(render).catch(function () {});
  }

  async function loadPortfolio(force) {
    const current=state.begin('portfolio');
    const arr = YB.pf.list();
    const capital = U.store.get('capital', 100000);
    const stopPct = U.store.get('stopPct', 6);
    const phase = (st.market && st.market.emotion) || null;

    // 先用成本价铺一版，避免切页时闪空
    if (!st.pf || force || !arr.length) {
      st.pf = YB.pf.snapshot({}, capital, stopPct, phase);
    }

    if (!arr.length) {
      st.pfLoading = false;
      render();
      return;
    }

    /* 2026-11-28(用户报障「下方菜单切换卡顿」):15 秒内复用已拉过的行情——
       旧行为每次切到持仓都重新拉 quotes 再整页重建一次,配合 loadWatch 的
       第三次重建,一次切 tab 最多全页 innerHTML 重建三回,低端机上就是肉眼卡顿。
       复用窗口内同一份 st.pfQuotes 算出的快照与已有渲染完全一致,不再重渲染 */
    if (!force && st.pfQuotes && Date.now() - (st.pfQuotesAt || 0) < 15000) {
      st.pf = YB.pf.snapshot(st.pfQuotes, capital, stopPct, phase);
      st.pfLoading = false;
      return;
    }

    st.pfLoading = true;
    try {
      const quotes = await S.quotes(arr.map((x) => x.code));
      if(!current())return;
      st.pfQuotes = quotes;
      st.pfQuotesAt = Date.now();
      st.pf = YB.pf.snapshot(quotes,U.store.get('capital',100000),U.store.get('stopPct',6),(st.market&&st.market.emotion)||null);
    } catch (e) {
      // 拉不到行情就按成本价，不打断界面
      if(current())st.pf = YB.pf.snapshot({},U.store.get('capital',100000),U.store.get('stopPct',6),(st.market&&st.market.emotion)||null);
    } finally {
      if(!current())return;
      st.pfLoading = false;
      const top = st.stack[st.stack.length - 1];
      if (st.tab === 'portfolio' || (top && top.name === 'kline')) scheduleRender();
    }
  }

  /** 行情/参数变化后按已缓存的行情重算，不额外发请求 */
  function recomputePf() {
    if (!st.pf) return;
    st.pf = YB.pf.snapshot(
      st.pfQuotes || {},
      U.store.get('capital', 100000),
      U.store.get('stopPct', 6),
      (st.market && st.market.emotion) || null
    );
  }

  /* ---------------------------------------------------------
   * 收盘补拉
   *
   * 盘中按间隔刷新；15:00 之后只补一次最终数据（此时涨停池才是定稿的），
   * 拉成功就标记当天已完成，之后不再自动请求。
   * 加节流与重试上限，避免拉失败时每秒重试把接口打爆。
   * ------------------------------------------------------- */
  let lastCloseCheck = 0;

  function maybeCloseRefresh() {
    // tick 每秒触发，这里每 30 秒才真正判断一次，避免频繁读 localStorage
    if (Date.now() - lastCloseCheck < 30000) return false;
    lastCloseCheck = Date.now();

    const now = new Date();
    const day = now.getDay();
    if (day === 0 || day === 6) return false;
    if (now.getHours() < 15) return false;

    const today = U.dateStr();
    const rec = U.store.get('closeRefresh', {}) || {};
    if (rec.done === today) return false;                       // 今天已经成功拉过
    if (rec.date === today && (rec.tries || 0) >= 3) return false;  // 连续失败，今天不再试
    if (rec.at && Date.now() - rec.at < 60000) return false;     // 失败后 1 分钟内不重试

    U.store.set('closeRefresh', {
      date: today,
      at: Date.now(),
      tries: (rec.date === today ? (rec.tries || 0) : 0) + 1
    });

    YB.net.clearCache();
    loadMarket(true);
    if (st.pf) loadPortfolio(true);
    return true;
  }

  /* ---------------------------------------------------------
   * 板块二级页
   * ------------------------------------------------------- */
  function openSector(name) {
    if (!name) return;
    st.stack.push({ name: 'sector', key: name });
    render();
  }

  /* ---------------------------------------------------------
   * 涨停梯队二级页：某一档连板的个股列表
   * code 存档位数字串，供 routeKey 区分不同档位的滚动位置
   * ------------------------------------------------------- */
  function openLadder(boards) {
    st.stack.push({ name: 'ladder', boards: boards, code: String(boards) });
    render();
  }

  /* ---------------------------------------------------------
   * K 线页
   * ------------------------------------------------------- */
  /** 在涨停池里找这只票的评分结果（不在池里返回 null） */
  function findPoolItem(code) {
    const list = (st.short && st.short.list) || [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].code === code) return list[i];
    }
    return null;
  }

  /** 指数行情（返回按代码键控的 map，与 S.quotes 同构，复用 loadKline 取数链） */
  function indexQuoteFor(code) {
    return S.indexQuotes().then(function (list) {
      const hit = list.filter(function (x) { return code.indexOf(x.code) >= 0; })[0];
      if (!hit || !(hit.price > 0)) return {};
      const q = {
        code: code, name: hit.name, price: hit.price, pct: hit.pct,
        prev: hit.price / (1 + hit.pct / 100)   // 分时图的昨收基准
      };
      const out = {}; out[code] = q;
      return out;
    });
  }

  /** 这只票在所属板块内的审美排名 */
  function sectorRankOf(code, industry) {
    if (!industry || !st.short) return null;
    const d = YB.engine.sectorDetail(industry, st.short.list, st.hotBridged || st.hotList || []);
    if (!d) return null;
    let rank = 0;
    for (let i = 0; i < d.list.length; i++) {
      if (d.list[i].code === code) { rank = i + 1; break; }
    }
    if (!rank) return null;
    return { name: d.name, rank: rank, total: d.count, limitUp: d.limitUpCount };
  }

  async function openKline(code, name) {
    /* 指数代码带市场前缀（sh000001 等）必须保留原样：
       plainCode 会剥成 6 位数字，撞上同数字的股票（000001=平安银行） */
    const raw = String(code);
    const c = /^(sh|sz|bj)\d{6}$/i.test(raw) ? raw.toLowerCase() : S.plainCode(code);
    if (!c) return;
    const isIndex = /^(sh000001|sz399001|sz399006)$/.test(c);
    // 已在该个股页（页内「重新加载」按钮会再次走到这里）：不重复压栈，
    // 否则返回键要按两次才能出去
    const top = st.stack[st.stack.length - 1];
    if (!(top && top.name === 'kline' && top.code === c)) {
      st.stack.push({ name: 'kline', code: c });
    }
    const ref = {
      code: c, name: name || c, period: 'day',
      loading: true, bars: {}, view: null, quote: null, analysis: null,
      isIndex: isIndex
    };
    st.kline = ref;
    render();

    try {
      // 指数 K 线（算相对强弱）与分时并行拉，分时失败不影响主流程
      // 指数行情走 indexQuotes 专用通道——quotes 会剥前缀撞同数字股票
      const res = await Promise.all([
        S.kline(c, 'day', 320),
        ref.isIndex
          ? indexQuoteFor(c).catch(function () { return {}; })
          : S.quotes([c]).catch(function () { return {}; }),
        ref.isIndex ? Promise.resolve(null)
          : S.kline('sh000001', 'day', 320).catch(function () { return null; }),
        S.minuteData(c).catch(function () { return null; })
      ]);
      if (st.kline !== ref) return;   // 用户已经切走

      const bars = res[0];
      const quote = res[1][c] || null;
      const idxBars = res[2];
      ref.minute = res[3];

      ref.bars.day = bars;
      ref.view = bars;
      ref.quote = quote;
      if (quote) {
        st.decisionQuotes = Object.assign({}, st.decisionQuotes || {}, { [c]: quote });
        const row = findPoolItem(c);
        if (row) {
          row.executionQuote = quote;
          row.executionProof = ref.minute ? E.executionProof(ref.minute, quote, { asOf: E.cstDateStr(), stopPct: U.store.get('stopPct', 6) }) : null;
        }
      }
      if (quote && quote.name) ref.name = quote.name;

      /* 筹码分布：流通股本 = 流通市值 ÷ 现价。
         用真实股本才能算出真实换手率，否则筹码衰减会严重失真。
         先算筹码，供下面的深度分析做「筹码干净」判定。 */
      try {
        const fcap = quote && quote.floatCap > 0 ? quote.floatCap : 0;
        const px = quote && quote.price > 0 ? quote.price : bars[bars.length - 1].close;
        ref.chips = YB.engine.computeChips(bars, {
          price: px,
          bins: 96,
          floatShares: fcap > 0 && px > 0 ? fcap / px : 0
        });
      } catch (e2) {
        ref.chips = null;
      }

      ref.indexBars = idxBars;

      ref.loading = false;
    } catch (e) {
      if (st.kline !== ref) return;
      ref.loading = false;
      ref.error = '获取K线失败：' + ((e && e.message) || '网络异常');
    }
    render();
  }

  /** 市场或持仓更新时同步决策，避免停留在个股页时继续显示旧额度。 */
  function refreshKlineAnalysis() {
    const ref = st.kline;
    if (!ref || !ref.bars || !ref.bars.day || ref.bars.day.length < 20) return;
    const c = ref.code;
    const poolItem = findPoolItem(c);
    const em = (st.market && st.market.emotion) || null;
    const cap = U.store.get('capital', 100000);
    const pf = YB.pf.snapshot(st.pfQuotes || {}, cap, U.store.get('stopPct', 6), em);
    const held = pf.rows.find(function (r) { return r.code === c; });
    const A = YB.engine.analyzeStock(ref.bars.day, ref.quote || {}, Object.assign({}, decisionContext(c), {
      code: c,
      name: ref.name,
      isIndex: ref.isIndex,
      indexBars: ref.indexBars,
      emotion: em,
      poolItem: poolItem,
      chips: ref.chips,
      capital: cap,
      currentWeight: pf.totalWeight,
      stockWeight: held ? held.weight : 0,
      currentPlannedRisk: pf.plannedRisk,
      exposureIncomplete: pf.quoted < pf.count,
      stale: !st.market || !!st.market.stale,
      preopen: !!st.preopen,
      quoteMissing: !(ref.quote && ref.quote.price > 0),
      stopPct: U.store.get('stopPct', 6),
      phaseKey: em ? em.phaseKey : null,
      snapshot: (st.market && st.market.snapshot) || null,
      asOf: E.cstDateStr(),
      executionProof: ref.minute && ref.quote ? E.executionProof(ref.minute, ref.quote, { asOf: E.cstDateStr(), stopPct: U.store.get('stopPct', 6) }) : null
    }));
    if (A && poolItem && poolItem.industry) A.sector = sectorRankOf(c, poolItem.industry);
    if (A) A.period = 'day';
    ref.analysis = A;
  }

  /* 周期切换（周K/月K）的 UI 已按极简设计移除，仅保留分时/日K；
     本函数与 data-period 处理器一并清理。 */
  function mountKline() {
    const k = st.kline;
    if (!k || !k.view || k.view.length < 2) return;

    // canvas 的 id 是 mainChart（renderKline 里渲染的），查错了 id 会直接 return，
    // 图表区域就一直是空的——K 线「加载不出来」就是这行引起的。
    if (st.klineDetach) { st.klineDetach(); st.klineDetach = null; }

    const bars = k.view;
    // 筹码分布已独立成卡片，主图恢复全宽，可见根数按周期给足
    const base = k.period === 'month' ? 24
      : k.period === 'week' ? 40   // 周线看半年到一年的趋势，默认多给些根数
      : 30;
    const zoom = k.zoom || 1;
    const visible = Math.max(12, Math.min(240, Math.round(base / zoom)));

    // innerHTML 刚写入时布局尚未完成，clientWidth 可能是 0 或旧值，
    // 直接绘制会把右侧价格轴与日期轴画到画布外。等一帧再画。
    const swapFade = function (target) {
      target.classList.remove('chart-in');
      void target.offsetWidth;
      target.classList.add('chart-in');
    };
    const paint = function () {
      const target = document.getElementById('mainChart');
      if (!target || st.kline !== k) return;

      const mode = k.chart || 'day';

      // 换图淡入：只在 分时↔周期、周期互切 时播一次；缩放/主题等重绘不播
      const paintKey = mode + ':' + (mode === 'minute' ? '' : k.period);
      const animate = k._paintKey !== paintKey;
      k._paintKey = paintKey;

      if (mode === 'minute') {
        YB.kline.drawMinute(target, k.minute, {
          prevClose: k.quote && k.quote.prev > 0 ? k.quote.prev : 0
        });
        if (animate) swapFade(target);
        return;
      }

      // 蜡烛图。十字光标的数据直接画在画布内，不再回写 DOM
      YB.kline.draw(target, bars, {
        cross: null, axisFormat: k.period, visible: visible
      });
      // paint 由 rAF 调度，快速连续 render 会同时到达两次：
      // 不先解绑旧的，第一次 attach 的监听会叠在画布上泄漏
      if (st.klineDetach) { st.klineDetach(); st.klineDetach = null; }
      st.klineDetach = YB.kline.attach(target, bars, null, {
        visible: visible, axisFormat: k.period
      });
      if (animate) swapFade(target);

      // 筹码分布：独立卡片，随主图一起挂载（分时没有这张卡）
      const chipTarget = document.getElementById('chipChart');
      if (chipTarget) {
        try {
          YB.kline.drawChips(chipTarget, k.chips, {
            price: k.quote && k.quote.price > 0 ? k.quote.price : 0
          });
        } catch (e) { /* 筹码画失败不影响主图 */ }
      }
    };

    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(paint);
    else setTimeout(paint, 0);
  }

  /**
   * 主图切换（分时 / 日K / 周K / 月K）。
   * 分时即时切换；周期已缓存的即时换图；未缓存的先亮按钮、图表变暗，
   * 数据到达后再整体重绘淡入——不给用户「闪白页」的感觉。
   */
  async function switchChart(next) {
    const k = st.kline;
    if (!k || k.chartPending) return;

    if (next === 'minute') {
      if (k.chart !== 'minute') { k.chart = 'minute'; render(); }
      return;
    }

    // 周期数据已就位（bars 缓存）：直接换，不等网络
    if (k.bars[next] && k.bars[next].length >= 2) {
      k.period = next;
      k.chart = next;
      k.view = k.bars[next];
      k.error = null;
      render();
      return;
    }

    // 需要拉数据：按钮先亮、当前图变暗，成功后换图淡入，失败回落旧图
    k.chartPending = next;
    render();
    const count = next === 'week' ? 160 : 84;
    try {
      const bars = await S.kline(k.code, next, count);
      if (st.kline !== k) return;
      k.bars[next] = bars;
      k.period = next;
      k.chart = next;
      k.view = bars;
      k.chartPending = null;
      k.error = null;
    } catch (e) {
      if (st.kline !== k) return;
      k.chartPending = null;
      UI.toast('获取' + (next === 'week' ? '周' : '月') + 'K失败：' +
        ((e && e.message) || '网络异常'));
    }
    if (st.kline === k) render();
  }

  /** 个股/持仓详情展开收起：精确测高动画。
   *  max-height 空转预算（大预算跑小内容）+ 前重缓动会让展开「哐一下卡一下」；
   *  按 scrollHeight 走满全程，过渡完把 height 交还给 auto。
   *  展开状态记在 st.openRows：自动刷新会整页重建 innerHTML，
   *  不补回去的话，正看着的卡片每 30 秒被弹回去一次。 */
  function rowKey(stock) {
    if (stock.dataset.pos) return 'pos:' + stock.dataset.pos;
    if (stock.dataset.stock) return 'stock:' + (stock.dataset.kind || '') + ':' + stock.dataset.stock;
    return null;
  }

  function toggleStockDetail(stock) {
    const d = stock.querySelector('.stock-detail');
    if (!d) return;
    const open = !stock.classList.contains('open');      // 目标状态
    const key = rowKey(stock);
    if (key) {
      if (!st.openRows) st.openRows = new Set();
      if (open) st.openRows.add(key); else st.openRows.delete(key);
    }
    if (open) {
      stock.classList.add('open');
      /* 目标高度必须取「终态」的小数精确值：
         过渡不关就直接量，margin/padding 的过渡刚起步，量到的是起始值，
         px→auto 交接时会差出整整一个 padding——这就是「最后一下卡顿」。 */
      d.style.transition = 'none';
      d.style.height = 'auto';
      const target = d.getBoundingClientRect().height;
      d.style.height = '0px';
      void d.offsetHeight;                               // 提交起点
      d.style.transition = '';
      d.style.height = target + 'px';                    // 0 → 精确终值
      const done = function (e) {
        if (e.propertyName !== 'height') return;
        d.style.height = 'auto';                         // 与精确终值一致，零跳变
        d.removeEventListener('transitionend', done);
      };
      d.addEventListener('transitionend', done);
    } else {
      const start = d.getBoundingClientRect().height;    // 收起前实际高度
      stock.classList.remove('open');
      d.style.transition = 'none';
      d.style.height = start + 'px';                     // 锁定起点
      void d.offsetHeight;
      d.style.transition = '';
      d.style.height = '0px';                            // 高度滑落
    }
  }

  /* ---------------------------------------------------------
   * 渲染
   * ------------------------------------------------------- */

  /* 2026-11-28(用户报障「菜单栏卡卡」):异步路径的渲染突发合并——
     enrichTails 每补 10 只就 render 一次、loadPortfolio/loadWatch 各一次,
     一次切 tab 的窗口里可能叠加多次全页 innerHTML 重建。rAF 合并成一帧一次。 */
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    const fire = function () { renderQueued = false; render(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fire);
    else setTimeout(fire, 16);
  }

  function render() {
    try {
      if(st.tab==='picks'&&st.pickTab==='swing')prepareSwing();
      renderView();
    }
    catch(error){
      U.reportError('页面渲染',error);
      const view=$('#view');
      if(view && !document.getElementById('renderError'))view.insertAdjacentHTML('afterbegin',
        '<div id="renderError" class="notice" role="alert">当前页面更新失败，已保留原内容。'+
        '<button class="btn" data-act="retryview">重试</button><button class="btn" data-nav="advanced">备份数据</button></div>');
    }
  }
  function prepareSwing(){
    if(st.swing||st.swingScanning)return;
    const cached=U.store.get('swing.cache',null);
    if(cached&&cached.version===3&&cached.date===U.dateStr()&&Array.isArray(cached.items)){
      st.swing={items:cached.items,filter:cached.filter||'ready',scannedAt:cached.scannedAt,scanned:cached.scanned,fromCache:true};return;
    }
    if(st.swingAuto===U.dateStr())return;
    st.swingAuto=U.dateStr();setTimeout(()=>{if(st.tab==='picks'&&st.pickTab==='swing')scanSwing();},400);
  }
  function renderView() {
    const view = $('#view');
    if (!view) return;
    const sub = st.stack[st.stack.length - 1];
    let html = '';
    if (sub && sub.name === 'kline') {
      refreshKlineAnalysis();
      html = UI.renderKline(st);
    } else if (sub && sub.name === 'sector') {
      html = UI.renderSector(st);
    } else if (sub && sub.name === 'ladder') {
      html = UI.renderLadderPage(st);
    } else if (sub) {
      html = UI.renderSettingsSub(st);
    } else if (st.tab === 'market') {
      html = UI.renderMarket(st);
    } else if (st.tab === 'picks') {
      html = UI.renderPicks(st);
    } else if (st.tab === 'portfolio') {
      html = UI.renderPortfolio(st);
    } else if (st.tab === 'risk') {
      html = UI.renderRisk(st);
    } else {
      html = UI.renderSettings(st);
    }
    if (U.store.quota().pending > 0) {
      html = '<div class="notice" role="status"><b>本地保存失败</b>：本次更改仅保存在当前会话，' +
        '关闭应用后可能丢失。请先记录持仓与设置，再释放设备存储空间。</div>' + html;
    }
    // 记住离开时各页面的滚动位置：切到别的 tab 再回来，不该又回到顶部
    const rk = routeKey();
    const routeChanged = rk !== lastRouteKey;
    let routeDir = '';
    if (routeChanged) {
      // 方向感知：进二级页 fwd，返回/切 tab 退栈 back，供高档转场用
      if (st.stack.length > lastStackLen) routeDir = 'route-fwd';
      else if (st.stack.length < lastStackLen) routeDir = 'route-back';
      if (lastRouteKey) scrollMemo[lastRouteKey] = window.scrollY || 0;
    }

    /* 重绘会重建整棵子树：正在输入的控件（目前只有自选页的代码框）
       必须把值与光标位置带回去，否则盘中每 30 秒刷新一次就断一次输入。 */
    const active = document.activeElement;
    const isField = active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName || '');
    const keepId = (isField && active.id && view.contains(active)) ? active.id : '';
    const keepVal = keepId ? active.value : '';
    const keepPos = (keepId && typeof active.selectionStart === 'number') ? active.selectionStart : null;

    /* canvas 保活（2026-11-28，界面闪烁修复①）：innerHTML 重建把图表
       canvas 一并销毁，重绘管线是异步 rAF——中间 1-2 帧图表区空白，
       个股页每次自动刷新都闪一下图。替换前留住旧 canvas 元素，替换后把
       旧位图同步 drawImage 回新 canvas（drawImage 收 canvas 是同步调用，
       没有空白帧），随后的 paint() 再把新数据画上去。 */
    const prevCanvases = {};
    Array.prototype.forEach.call(view.querySelectorAll('canvas'), function (c) {
      if (c && c.id && c.width && c.height) prevCanvases[c.id] = c;
    });

    view.innerHTML = html;
    view.scrollTop = 0;

    Object.keys(prevCanvases).forEach(function (id) {
      const next = document.getElementById(id);
      if (!next || !next.getContext || !next.width || !next.height) return;
      try { next.getContext('2d').drawImage(prevCanvases[id], 0, 0, next.width, next.height); }
      catch (e) { /* 保活失败就走正常重绘，不至于白屏 */ }
    });

    if (keepId) {
      const again = view.querySelector('#' + keepId);
      if (again && 'value' in again) {
        if (keepVal !== again.value) again.value = keepVal;
        try {
          again.focus();
          if (keepPos != null) again.setSelectionRange(keepPos, keepPos);
        } catch (e) {}
      }
    }

    /* 恢复展开状态：行情刷新整页重建后，把之前展开的详情原样补回
       （height 直接置 auto，auto 不可插值，不会重播动画） */
    if (st.openRows && st.openRows.size) {
      Array.prototype.forEach.call(view.querySelectorAll('.stock'), function (el) {
        const key = rowKey(el);
        if (!key || !st.openRows.has(key)) return;
        el.classList.add('open');
        const d = el.querySelector('.stock-detail');
        if (d) d.style.height = 'auto';
      });
    }

    /* 路由切换入场：淡入 + 轻微上移。只在路由变化时播一次，
       盘中自动刷新等数据级重绘不播，避免闪动。 */
    /* 2026-11-28(用户报障「菜单栏还是卡卡」):tab 切换(栈空→栈空)跳过入场
       动画与逐项 stagger——原生 App 的 tab 切换是瞬时替换,动画只会把
       innerHTML 重建的耗时叠进过渡里。二级页 push/pop 仍保留转场。 */
    /* lastStackLen 必须在每次路由变化时都更新——放在动画块外面,
       否则 tab 切换的跳过会让栈长度停在与真实栈不符的旧值上 */
    const tabSwitch = routeChanged && st.stack.length === 0 && lastStackLen === 0;
    if (routeChanged) lastStackLen = st.stack.length;
    if (routeChanged && !tabSwitch) {
      view.classList.remove('route-in', 'route-fwd', 'route-back');
      void view.offsetWidth;                 // 重置动画
      view.classList.add('route-in');
      if (routeDir) view.classList.add(routeDir);
      /* 2026-11-28:逐项入场 stagger(动画中/高档)已随档位系统移除——
         它最高给页面叠 360ms 延迟,是切页「卡」的直接来源 */
    }

    if (rk !== lastRouteKey) {
      lastRouteKey = rk;
      const y = scrollMemo[rk];
      // 等布局完成再滚，否则新内容还没撑开高度，滚动位置会被夹到 0
      const apply = function () {
        try { window.scrollTo(0, y == null ? 0 : y); } catch (e) {}
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
      else setTimeout(apply, 0);
    }
    syncTabs();
    // K 线是 canvas，必须在 DOM 就位后挂载
    if (sub && sub.name === 'kline') mountKline();
    else if (st.klineDetach) { st.klineDetach(); st.klineDetach = null; }
  }

  /** 路由指纹：tab + 二级页 + 栈深度，用来判断是不是换了页面 */
  let lastRouteKey = '';
  let lastStackLen = 0;
  /** 各路由的滚动位置记忆 */
  const scrollMemo = {};
  function routeKey() {
    const sub = st.stack[st.stack.length - 1];
    return st.tab + '|' + st.stack.length + '|' +
      (sub ? sub.name + ':' + (sub.code || '') : '');
  }

  function syncTabs() {
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === st.tab));
  }

  function setRefreshSpin(on) {
    const b = $('#btnRefresh');
    if (b) b.classList.toggle('spinning', !!on);
  }

  /* ---------------------------------------------------------
   * 简易弹窗（WebView 下 prompt 不可靠，自己实现）
   * ------------------------------------------------------- */
  function askNumber(title, def, onOk) {
    const mask = document.createElement('div');
    mask.style.cssText = 'position:fixed;inset:0;z-index:200;background:rgba(0,0,0,.5);' +
      'display:flex;align-items:center;justify-content:center;padding:24px';
    mask.innerHTML = '<div style="background:var(--surface);border:1px solid var(--border);' +
      'border-radius:16px;padding:18px;width:100%;max-width:300px;box-shadow:0 20px 60px rgba(0,0,0,.5)">' +
      '<div style="font-size:14px;font-weight:650;margin-bottom:12px">' + U.escapeHtml(title) + '</div>' +
      '<input class="input" type="number" inputmode="decimal" value="' + def + '" ' +
      'style="margin-bottom:14px" />' +
      '<div style="display:flex;gap:8px">' +
      '<button class="btn" style="flex:1" data-x="c">取消</button>' +
      '<button class="btn btn-primary" style="flex:1" data-x="o">确定</button>' +
      '</div></div>';
    document.body.appendChild(mask);
    const input = mask.querySelector('input');
    setTimeout(() => input.focus(), 60);
    mask.addEventListener('click', (ev) => {
      const act = ev.target.dataset && ev.target.dataset.x;
      if (act === 'c') document.body.removeChild(mask);
      if (act === 'o') {
        const v = parseFloat(input.value);
        if (isFinite(v) && v > 0) { onOk(v); document.body.removeChild(mask); }
        else UI.toast('请输入有效数字');
      }
    });
  }

  /* ---------------------------------------------------------
   * 通用弹窗 / 持仓表单
   * ------------------------------------------------------- */
  function modal(opt) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML =
      '<div class="modal">' +
        '<div class="modal-title">' + U.escapeHtml(opt.title || '') + '</div>' +
        (opt.desc ? '<div class="modal-desc">' + U.escapeHtml(opt.desc) + '</div>' : '') +
        '<div class="modal-body">' + (opt.body || '') + '</div>' +
        (opt.extraText ? '<button class="modal-extra" data-x="e">' + opt.extraText + '</button>' : '') +
        '<div class="modal-actions">' +
          '<button class="btn" data-x="c">' + (opt.cancelText || '取消') + '</button>' +
          '<button class="btn ' + (opt.danger ? 'danger-outline' : 'btn-primary') + '" data-x="o">' +
            (opt.okText || '确定') + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);

    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      if (mask.parentNode) mask.parentNode.removeChild(mask);
    }

    if (opt.onMount) opt.onMount(mask.querySelector('.modal'), close);

    mask.addEventListener('click', (ev) => {
      if (ev.target === mask) { close(); return; }
      const act = ev.target.dataset && ev.target.dataset.x;
      if (act === 'c') { close(); return; }
      if (act === 'e') {
        const keep = opt.onExtra ? opt.onExtra(mask.querySelector('.modal'), close) : true;
        if (keep !== false) close();
        return;
      }
      if (act === 'o') {
        const keep = opt.onOk ? opt.onOk(mask.querySelector('.modal'), close) : true;
        if (keep !== false) close();
      }
    });
    return { el: mask, close };
  }

  function confirmModal(title, desc, onOk) {
    modal({ title: title, desc: desc, okText: '确定', danger: true, onOk: function () { onOk(); return true; } });
  }

  function openBackup(action){
    const importing=action==='import';let prepared=null,generated='',busy=false;
    const dialog=modal({title:importing?'恢复本地备份':'导出全部个人数据',
      desc:importing?'先校验预览，再确认替换本机持仓、自选、设置和验证日志；行情缓存不导入。':
        '包含持仓、交割单、自选、设置、复盘、判定账本及影子账户。可设至少8位口令加密；留空导出明文，请妥善保管。',
      body:(importing?'<input class="input" id="backupFile" type="file" accept=".json,application/json">':'')+
        '<textarea class="input" id="backupText" rows="5" placeholder="'+(importing?'可选择文件或粘贴备份JSON':'生成后可复制完整备份')+'"></textarea>'+
        '<input class="input" id="backupPassword" type="password" autocomplete="new-password" placeholder="加密口令（可留空）">'+
        '<div class="notice" id="backupStatus" role="status">'+(importing?'尚未校验':'备份仅生成到本机，不上传')+'</div>',
      okText:importing?'校验备份':'生成并下载',extraText:importing?'':'复制已生成备份',
      onMount(el){const file=el.querySelector('#backupFile');if(file)file.addEventListener('change',()=>{
        prepared=null;const f=file.files&&file.files[0];if(!f)return;
        if(f.size>12*1024*1024){el.querySelector('#backupStatus').textContent='备份文件超过12MB';return;}
        const reader=new FileReader();reader.onload=()=>{el.querySelector('#backupText').value=reader.result;};reader.onerror=()=>{el.querySelector('#backupStatus').textContent='文件读取失败';};reader.readAsText(f);
      });},
      onExtra(el){const ta=el.querySelector('#backupText');if(!generated){el.querySelector('#backupStatus').textContent='请先生成备份';return false;}
        ta.value=generated;ta.select();try{document.execCommand('copy');UI.toast('已发起复制，请核对备份内容');}catch(e){}return false;},
      onOk(el){
        if(busy)return false;
        const text=el.querySelector('#backupText').value,password=el.querySelector('#backupPassword').value,status=el.querySelector('#backupStatus');
        if(importing&&prepared&&prepared.text===text&&prepared.password===password){
          try{YB.backup.restore(prepared.data);state.invalidate();leaderLock=null;st.pf=null;st.pfQuotes=null;st.watchAt=0;st.kline=null;st.stack=[];st.market=null;st.short=null;st.lastMarketLoad=0;st.watch={list:[],quotes:{},rows:[],loaded:false};
            U.Theme.apply();dialog.close();loadPortfolio(true);loadWatch().then(render);loadMarket(true);UI.toast('备份已完整恢复');}
          catch(error){status.textContent=error.message;}return false;
        }
        busy=true;
        (importing?YB.backup.decode(text,password):YB.backup.encode(password)).then(result=>{
          if(importing){const counts=YB.backup.inspect(result);prepared={data:result,text,password};
            status.textContent='校验通过：持仓'+counts.positions+'只，交割单'+counts.closed+'笔，自选'+counts.watch+'只，判定账本'+counts.ledgers+'天。再次点击确认替换。';
            el.querySelector('[data-x="o"]').textContent='确认替换本机数据';
          }else{generated=result;el.querySelector('#backupText').value=result;
            try{YB.backup.download(result,'yeren-backup-'+U.dateStr()+'.json');status.textContent='已发起下载；请核对文件，未保存时可复制JSON。';}
            catch(e){status.textContent='下载不可用，可复制下方完整JSON。';}
          }
        }).catch(error=>{status.textContent=error.message;}).finally(()=>{busy=false;});return false;
      }});
  }

  /** 添加 / 编辑持仓表单。prefill 用于「自选建仓」「持仓加仓」带出代码与现价 */
  function openPosForm(existing, prefill) {
    const isEdit = !!existing;
    const v = (x) => U.escapeHtml(x == null ? '' : String(x));
    const pf = prefill || {};
    const seed = {
      code: (existing && existing.code) || pf.code || '',
      name: (existing && existing.name) || pf.name || '',
      shares: (existing && existing.shares) || '',
      cost: existing && existing.cost ? Number(existing.cost).toFixed(3)
        : (pf.price ? Number(pf.price).toFixed(2) : ''),
      note: (existing && existing.note) || ''
    };
    const isBuy = !isEdit && !!seed.code;
    const body =
      '<div class="field"><div class="field-label">股票代码</div>' +
        '<input class="input num" id="fCode" inputmode="numeric" maxlength="6" ' +
          'placeholder="6 位数字" value="' + v(seed.code) + '"' +
          (isEdit ? ' disabled' : '') + '></div>' +
      '<div class="field"><div class="field-label">名称</div>' +
        '<input class="input" id="fName" placeholder="输入代码后自动带出" value="' +
          v(seed.name) + '"></div>' +
      '<div class="field-row">' +
        '<div class="field"><div class="field-label">' + (isBuy ? '买入数量（股）' : '持仓数量（股）') + '</div>' +
          '<input class="input num" id="fShares" inputmode="numeric" value="' +
            v(seed.shares) + '"></div>' +
        '<div class="field"><div class="field-label">' + (isBuy ? '买入价' : '成本价') + '</div>' +
          '<input class="input num" id="fCost" inputmode="decimal" value="' +
            v(seed.cost) + '"></div>' +
      '</div>' +
      '<div class="field"><div class="field-label">备注（可选）</div>' +
        '<input class="input" id="fNote" placeholder="如：分歧转一致买入" value="' +
          v(seed.note) + '"></div>';

    modal({
      title: isEdit ? '编辑持仓' : (isBuy ? '买入 ' + (seed.name || seed.code) : '添加持仓'),
      okText: isEdit ? '保存' : (isBuy ? '买入' : '添加'),
      body: body,
      onMount: function (root) {
        const codeEl = root.querySelector('#fCode');
        const nameEl = root.querySelector('#fName');
        const costEl = root.querySelector('#fCost');

        if (!isEdit && codeEl) {
          // 输满 6 位自动查一次名称与现价，省得手填
          const probe = U.debounce(async function () {
            const code = codeEl.value.replace(/\D/g, '');
            if (code.length !== 6) return;
            try {
              const q = await S.quotes([code]);
              const item = q[code];
              if (!item) return;
              if (!nameEl.value) nameEl.value = item.name;
              if (!costEl.value && item.price > 0) costEl.value = item.price.toFixed(2);
            } catch (e) {}
          }, 350);
          codeEl.addEventListener('input', probe);
        }
        setTimeout(function () {
          // 已带出代码就直接填数量，不用再点一次输入框
          ((seed.code || isEdit) ? root.querySelector('#fShares') : codeEl).focus();
        }, 80);
      },
      onOk: function (root) {
        const code = (root.querySelector('#fCode').value || '').replace(/\D/g, '');
        const name = root.querySelector('#fName').value.trim();
        const shares = parseInt(root.querySelector('#fShares').value, 10);
        const cost = parseFloat(root.querySelector('#fCost').value);
        const note = root.querySelector('#fNote').value.trim();

        if (!isEdit && code.length !== 6) { UI.toast('请输入 6 位股票代码'); return false; }
        if (!isFinite(shares) || shares <= 0) { UI.toast('请输入持仓数量'); return false; }
        if (!isFinite(cost) || cost <= 0) { UI.toast('请输入成本价'); return false; }

        if (isEdit) {
          YB.pf.update(existing.id, { shares: shares, cost: cost, name: name || existing.name, note: note });
          UI.toast('已保存');
        } else {
          const saved = YB.pf.add({ code: code, name: name, shares: shares, cost: cost, note: note });
          if (!saved) { UI.toast('添加失败'); return false; }
          UI.toast('已添加 ' + (saved.name || saved.code));
        }
        loadPortfolio(true);
        return true;
      }
    });
  }

  /** 清仓：输入卖出价，转入交割单 */
  function closePos(id) {
    const p = YB.pf.list().filter((x) => x.id === id)[0];
    if (!p) return;
    const row = st.pf && st.pf.rows.filter((r) => r.id === id)[0];
    const def = row && row.hasQuote ? row.price.toFixed(2) : Number(p.cost).toFixed(2);

    modal({
      title: '清仓 ' + p.name,
      desc: '卖出后转入交割单，计入已实现盈亏',
      body: '<div class="field"><div class="field-label">卖出价</div>' +
        '<input class="input num" id="fExit" inputmode="decimal" value="' + def + '"></div>' +
        '<div class="pv-hint num">成本 ' + Number(p.cost).toFixed(2) +
        ' × ' + p.shares + ' 股 = ' + UI.money(p.cost * p.shares) + '</div>',
      okText: '确认清仓',
      onMount: function (root) {
        setTimeout(function () {
          const el = root.querySelector('#fExit');
          el.focus(); el.select();
        }, 80);
      },
      onOk: function (root) {
        const ep = parseFloat(root.querySelector('#fExit').value);
        if (!isFinite(ep) || ep <= 0) { UI.toast('请输入卖出价'); return false; }
        const rec = YB.pf.close(id, ep);
        if (rec) UI.toast('已清仓 · ' + U.fmtPct(rec.pnlPct));
        loadPortfolio(true);
        return true;
      }
    });
  }

  /**
   * 减仓：卖出部分，已实现盈亏进交割单，剩余仓位成本不变。
   * 这是「编辑股数」的正确替代——后者改完账面，交割单里什么都没有。
   */
  function reducePos(id) {
    const p = YB.pf.list().filter((x) => x.id === id)[0];
    if (!p) return;
    const row = st.pf && st.pf.rows.filter((r) => r.id === id)[0];
    const defPrice = row && row.hasQuote ? row.price.toFixed(2) : Number(p.cost).toFixed(2);
    // 默认卖一半，按 100 股取整（A 股最小交易单位）
    const half = Math.floor((p.shares / 2) / 100) * 100;
    const defQty = Math.max(100, Math.min(p.shares - 1, half || 100));

    modal({
      title: '减仓 ' + p.name,
      desc: '卖出部分计入交割单，剩余仓位成本不变',
      body: '<div class="field-row">' +
          '<div class="field"><div class="field-label">卖出数量（股）</div>' +
            '<input class="input num" id="fQty" inputmode="numeric" value="' + defQty + '"></div>' +
          '<div class="field"><div class="field-label">卖出价</div>' +
            '<input class="input num" id="fExit" inputmode="decimal" value="' + defPrice + '"></div>' +
        '</div>' +
        '<div class="pv-hint num">持仓 ' + p.shares + ' 股 · 成本 ' + Number(p.cost).toFixed(2) +
        ' · 卖出后剩 ' + (p.shares - defQty) + ' 股</div>',
      okText: '确认减仓',
      onMount: function (root) {
        const qty = root.querySelector('#fQty');
        const hint = root.querySelector('.pv-hint');
        const sync = function () {
          const q = parseInt(qty.value, 10);
          const ok = isFinite(q) && q > 0 && q < p.shares;
          hint.textContent = ok
            ? '持仓 ' + p.shares + ' 股 · 成本 ' + Number(p.cost).toFixed(2) + ' · 卖出后剩 ' + (p.shares - q) + ' 股'
            : '数量需在 1 ~ ' + (p.shares - 1) + ' 股之间；整笔卖出请用「清仓」';
        };
        qty.addEventListener('input', sync);
        setTimeout(function () { qty.focus(); qty.select(); }, 80);
      },
      onOk: function (root) {
        const q = parseInt(root.querySelector('#fQty').value, 10);
        const ep = parseFloat(root.querySelector('#fExit').value);
        if (!isFinite(q) || q <= 0) { UI.toast('请输入卖出数量'); return false; }
        if (q >= p.shares) { UI.toast('数量已达全部持仓，请用清仓'); return false; }
        if (!isFinite(ep) || ep <= 0) { UI.toast('请输入卖出价'); return false; }
        const rec = YB.pf.reduce(id, q, ep);
        if (rec) UI.toast('已减仓 ' + q + ' 股 · ' + U.fmtPct(rec.pnlPct));
        loadPortfolio(true);
        return true;
      }
    });
  }

  /* ---------------------------------------------------------
   * 事件
   * ------------------------------------------------------- */
  function bind() {
    document.addEventListener('click', (ev) => {
      const t = ev.target;
      if(t.closest('[data-act="retryview"]')){render();return;}
      const backupAction=t.closest('[data-backup]');
      if(backupAction && YB.backup){openBackup(backupAction.dataset.backup);return;}
      const moreList=t.closest('[data-list-more]');
      if(moreList){const key=moreList.dataset.listMore;if(['swingLimit','holdLimit','closedLimit'].includes(key))st[key]=(st[key]||40)+40;render();return;}

      // 底部 tab
      const tabEl = t.closest('.tab');
      if (tabEl) { switchTab(tabEl.dataset.tab); return; }

      /* 榜外区「展开其余 N 只」：增量插入，不整页重绘（2026-11-28 卡顿修复）。
         行 HTML 由 ui.excludedRestHtml 用同一套分区谓词重建，
         窗口内外口径一致；document 级委托对插入的行天然生效 */
      const moreEl = t.closest('[data-more]');
      if (moreEl) {
        const box = document.getElementById('excludedRows');
        if (box) {
          const from=Number(moreEl.dataset.offset)||20;
          box.insertAdjacentHTML('beforeend', UI.excludedRestHtml(st, from,20));
          moreEl.dataset.offset=from+20;
          if(!UI.excludedRestHtml(st,from+20,1))moreEl.remove();else moreEl.textContent='继续显示20只';
        }
        return;
      }

      // 设置二级页导航
      const navEl = t.closest('[data-nav]');
      if (navEl) {
        const name = navEl.dataset.nav;
        if (name === 'back') st.stack.pop();
        else if (NAV_TITLES[name]) st.stack.push({ name: name });
        render();
        return;
      }

      /* 持仓 / 自选 分段切换 */
      const pfTab = t.closest('[data-pftab]');
      if (pfTab) {
        st.pfTab = pfTab.dataset.pftab;
        render();
        if (st.pfTab === 'watch') loadWatch().then(function () { render(); }).catch(function () {});
        return;
      }

      /* 持仓明细排序 / 交割单展开 */
      const pfSortEl = t.closest('[data-pfsort]');
      if (pfSortEl) { st.pfSort = pfSortEl.dataset.pfsort; render(); return; }

      if (t.closest('[data-closedall]')) {
        st.closedAll = !st.closedAll;
        st.closedLimit=40;
        render();
        return;
      }

      /* 自选：排序 / 管理态 / 分组折叠 */
      const wSortEl = t.closest('[data-wsort]');
      if (wSortEl) { st.watchSort = wSortEl.dataset.wsort; render(); return; }

      const wManageEl = t.closest('[data-wmanage]');
      if (wManageEl) {
        st.watchManage = !st.watchManage;
        st.watchSel = new Set();
        render();
        if (st.watchManage) UI.toast('勾选要移出的标的');
        return;
      }

      const wFoldEl = t.closest('[data-wfold]');
      if (wFoldEl) {
        const k = wFoldEl.dataset.wfold;
        st.watchFold = Object.assign({}, st.watchFold);
        st.watchFold[k] = !st.watchFold[k];
        render();
        return;
      }

      const wSelEl = t.closest('[data-wsel]');
      if (wSelEl) {
        const code = wSelEl.dataset.wsel;
        if (!st.watchSel) st.watchSel = new Set();
        if (st.watchSel.has(code)) st.watchSel.delete(code); else st.watchSel.add(code);
        render();
        return;
      }

      if (t.closest('[data-wselall]')) {
        const all = (st.watch && st.watch.rows) || [];
        const cur = st.watchSel || new Set();
        st.watchSel = cur.size >= all.length
          ? new Set() : new Set(all.map(function (x) { return x.code; }));
        render();
        return;
      }

      const wDelSel = t.closest('[data-wdelsel]');
      if (wDelSel) {
        const codes = Array.from(st.watchSel || []);
        if (!codes.length) return;
        confirmModal('移出 ' + codes.length + ' 只自选？', '只影响自选列表，不影响持仓。', function () {
          YB.pf.watchRemoveMany(codes);
          st.watchSel = new Set();
          st.watchManage = false;
          UI.toast('已移出 ' + codes.length + ' 只');
          loadWatch().then(render).catch(function () {});
        });
        return;
      }

      /* 自选：输入代码直接添加 */
      if (t.closest('[data-wadd]')) {
        addWatchFromInput();
        return;
      }

      /* 自选：一键建仓（带出代码、名称与现价） */
      const wPos = t.closest('[data-wpos]');
      if (wPos) {
        const code = wPos.dataset.wpos;
        const row = ((st.watch && st.watch.rows) || []).filter((x) => x.code === code)[0];
        openPosForm(null, {
          code: code,
          name: (row && row.name) || wPos.dataset.name || '',
          price: row && row.price ? row.price : 0
        });
        return;
      }

      /* 自选：加 / 移出 */
      const wToggle = t.closest('[data-watch-toggle]');
      if (wToggle) {
        const code = wToggle.dataset.watchToggle;
        const name = wToggle.dataset.name;
        const added = !YB.pf.watchHas(code);
        /* 个股页手上就有现价，顺手记成入池价，比等下一次刷新再补更准 */
        const kl = st.kline;
        const price = kl && kl.quote && kl.code === code && kl.quote.price > 0
          ? kl.quote.price : 0;
        YB.pf.watchToggle(code, name, price);
        UI.toast(added ? '已加入自选：' + name : '已移出自选');
        render();   // 先让按钮状态立刻变
        loadWatch().then(function () { render(); }).catch(function () {});
        return;
      }

      const wDel = t.closest('[data-watch-del]');
      if (wDel) {
        YB.pf.watchRemove(wDel.dataset.watchDel);
        UI.toast('已移出自选');
        loadWatch().then(function () { render(); }).catch(function () {});
        render();
        return;
      }

      /* 判定账本：复制最近一日，便于贴出来核对 */
      const paperButton = t.closest('[data-shadow]');
      if (paperButton && YB.shadow) {
        const action = paperButton.dataset.shadow;
        let account = YB.shadow.read(U.store);
        let payload = { type: 'yeren-paper-export', exportedAt: Date.now(), account: account };
        if (paperButton.dataset.shadowId) {
          payload = YB.shadow.archived(U.store, paperButton.dataset.shadowId);
          if (!payload) { UI.toast('未找到归档，请检查浏览器存储'); return; }
          account = payload.account;
        }
        if (action === 'start' && !account) {
          account = YB.shadow.create({ initialCash: U.store.get('capital', 100000), stopPct: U.store.get('stopPct', 6) },
            { modelHash: shadowModelHash(), at: Date.now() });
          if (!YB.shadow.save(U.store, account)) { UI.toast('影子账户保存失败，未开始持久记录'); return; }
          UI.toast('影子验证已启用，仅模拟资金；请在交易时段保持应用打开');
          loadMarket(true);
        } else if (action === 'restart' && account) {
          modal({ title: '归档当前实验并另启？', desc: '完整保留当前日志；未退出持仓按待核对状态截止，不假定卖出。新实验用独立模拟现金，收益不拼接。',
            okText: '归档并另启', onOk: function () {
              if (shadowBusy) { UI.toast('正在记录观察，请稍后再试'); return false; }
              const result = YB.shadow.restart(U.store,
                { initialCash: U.store.get('capital', 100000), stopPct: U.store.get('stopPct', 6) },
                { modelHash: shadowModelHash(), at: Date.now() });
              UI.toast(result.reason); render();
              if (result.ok) loadMarket(true);
              return result.ok;
            } }); return;
        } else if (action === 'sync' && account) {
          refreshDecisionContext().then(render).catch(() => UI.toast('影子报价更新失败'));
        } else if (action === 'export' && account) {
          const text = JSON.stringify(payload, null, 2);
          try {
            const blob = new Blob([text], { type: 'application/json' });
            const url = URL.createObjectURL(blob), a = document.createElement('a');
            a.href = url; a.download = account.id + '.json'; document.body.appendChild(a); a.click();
            document.body.removeChild(a); setTimeout(() => URL.revokeObjectURL(url), 1000);
            UI.toast('已发起影子日志下载；若WebView未保存，可复制JSON');
          } catch (e) { UI.toast('下载不可用，请点复制JSON'); }
        } else if (action === 'copy' && account) {
          let done = false;
          try { const ta = document.createElement('textarea'); ta.value = JSON.stringify(payload);
            document.body.appendChild(ta); ta.select(); done = document.execCommand('copy'); document.body.removeChild(ta); } catch (e) {}
          UI.toast(done ? '已复制完整影子日志JSON' : '复制未成功，请使用浏览器下载');
        }
        render(); return;
      }
      const lgrEl = t.closest('[data-ledger-copy]');
      if (lgrEl && YB.ledger) {
        const rec = YB.ledger.latest();
        if (!rec) { UI.toast('还没有账本记录'); return; }
        const txt = YB.ledger.toText(rec);
        let ok = false;
        try {
          const ta = document.createElement('textarea');
          ta.value = txt;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          ok = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch (e) { ok = false; }
        UI.toast(ok ? '已复制 ' + rec.date + ' 的账本' : '复制失败，可到「高级」导出');
        return;
      }

      /* 软件更新：检查 / 下载 / 打开发布页 */
      const upEl = t.closest('[data-up]');
      if (upEl && YB.update) {
        const act = upEl.dataset.up;

        if (act === 'check') {
          YB.update.check(true).then(function () {
            render();
            const sm = YB.update.summary();
            UI.toast(sm.hasUpdate
              ? '发现新版本 v' + sm.latest.versionName
              : '已是最新');
          }, function () {
            render();
            UI.toast(YB.update.state.error || '检查失败');
          });
          render();   // check 已同步置 checking=true，先把「检查中」显示出来
          return;
        }

        if (act === 'install') {
          const r = YB.update.install();
          if (r.ok && r.mode === 'web') UI.toast('已用浏览器打开下载页');
          else if (r.ok) UI.toast('开始下载');
          else UI.toast('无法开始下载，请到发布页手动安装');
          render();
          return;
        }

        if (act === 'page') {
          try { window.open(YB.update.pageUrl(), '_blank'); } catch (e2) {}
          return;
        }
      }

      // 持仓：编辑 / 清仓 / 删除
      const posAct = t.closest('[data-pos-act]');
      if (posAct) {
        const row = posAct.closest('[data-pos]');
        const id = row && row.dataset.pos;
        const p = YB.pf.list().filter((x) => x.id === id)[0];
        if (!p) return;
        const act = posAct.dataset.posAct;
        if (act === 'edit') openPosForm(p);
        else if (act === 'add') {
          const r = st.pf && st.pf.rows.filter((x) => x.id === id)[0];
          openPosForm(null, { code: p.code, name: p.name, price: r && r.hasQuote ? r.price : 0 });
        }
        else if (act === 'reduce') reducePos(id);
        else if (act === 'close') closePos(id);
        else if (act === 'del') {
          confirmModal('删除 ' + p.name + '？', '不会计入交割单，也不会产生已实现盈亏。', function () {
            YB.pf.remove(id);
            loadPortfolio(true);
            UI.toast('已删除');
          });
        }
        return;
      }

      // 添加持仓
      if (t.closest('#btnAddPos')) { openPosForm(null); return; }

      // 刷新间隔
      const rs = t.closest('[data-refresh-sec]');
      if (rs) {
        U.store.set('refreshSec', parseInt(rs.dataset.refreshSec, 10) || 30);
        render();
        return;
      }

      // 更新通道：保存 / 恢复默认
      if (t.closest('[data-act="saveubase"]')) {
        const el = document.getElementById('fUpdateBase');
        const v = el ? el.value.trim() : '';
        if (v && !/^https:\/\/\S+$/i.test(v)) {
          UI.toast('只支持 https 开头的目录地址');
          return;
        }
        if (v) U.store.set('updateBase', v); else U.store.del('updateBase');
        const now = (YB.update && YB.update.reloadSources) ? YB.update.reloadSources() : '';
        UI.toast(now ? '已切到自定义通道' : '已恢复内置通道');
        render();
        return;
      }
      if (t.closest('[data-act="clearubase"]')) {
        U.store.del('updateBase');
        if (YB.update && YB.update.reloadSources) YB.update.reloadSources();
        UI.toast('已恢复内置通道');
        render();
        return;
      }

      // 刷新
      if (t.closest('#btnRefresh')) {
        YB.net.clearCache();
        loadMarket(true);
        if (st.tab === 'picks') UI.toast('已刷新');
        return;
      }

      // 选股子 tab
      const pickTab = t.closest('[data-picktab]');
      if (pickTab) { st.pickTab = pickTab.dataset.picktab; render(); return; }

      // 审美·自选池精简：只在主线里留龙一/中军/龙头
      const coreBtn = t.closest('[data-corefilter]');
      if (coreBtn) { st.shortCore = !st.shortCore; render(); return; }

      // 波段筛选
      const swf = t.closest('[data-swfilter]');
      if (swf && st.swing) { st.swing.filter = swf.dataset.swfilter;st.swingLimit=40;render(); return; }

      // 扫描
      if (t.closest('#btnSwingScan')) { scanSwing(); return; }

      // 板块 → 二级页（板块内个股审美排名）
      const secEl = t.closest('[data-sector]');
      if (secEl) {
        openSector(secEl.dataset.sector);
        return;
      }

      // 涨停梯队：进二级页
      const ladderEl = t.closest('[data-ladder]');
      if (ladderEl) {
        const b = parseInt(ladderEl.dataset.ladder, 10);
        if (!isNaN(b)) openLadder(b);
        return;
      }

      // 打开 K 线
      const klineEl = t.closest('[data-kline]');
      if (klineEl) {
        openKline(klineEl.dataset.kline, klineEl.dataset.name);
        return;
      }

      // 主图切换（分时 / 日K / 周K / 月K）
      const cbtn = t.closest('[data-chart]');
      if (cbtn && st.kline) {
        switchChart(cbtn.dataset.chart);
        return;
      }

      // 决策卡展开更多理由
      const dcm = t.closest('[data-dcard="toggle"]');
      if (dcm && st.kline) {
        st.kline.reasonOpen = !st.kline.reasonOpen;
        render();
        return;
      }

      // K 线缩放
      const zm = t.closest('[data-zoom]');
      if (zm && st.kline) {
        const cur = st.kline.zoom || 1;
        const next = zm.dataset.zoom === 'in' ? cur * 1.5 : cur / 1.5;
        st.kline.zoom = Math.max(0.4, Math.min(3, next));
        render();
        return;
      }

      // 展开个股详情：JS 精确测高（0 ↔ scrollHeight），过渡完置 auto
      const stock = t.closest('.stock');
      if (stock) {
        toggleStockDetail(stock);
        return;
      }

      // 主题
      const tp = t.closest('[data-theme-pref]');
      if (tp) { U.Theme.set(tp.dataset.themePref); render(); return; }

      // 量能卡深度读数展开/收起
      const vd = t.closest('[data-voldeep]');
      if (vd) { st.volumeDeep = !st.volumeDeep; render(); return; }

      // 涨跌家数条：展开/收起细项
      const bd = t.closest('[data-breadth]');
      if (bd) { st.breadthOpen = !st.breadthOpen; render(); return; }

      // 数据源偏好
      /* 交易费率预设 */
      const fr = t.closest('[data-feerate]');
      if (fr) {
        YB.pf.setFeeRate(fr.dataset.feerate);
        UI.toast('费率已切换：' + YB.pf.feeRate().name);
        render();
        return;
      }

      const sp = t.closest('[data-srcpref]');
      if (sp) {
        U.store.set('sourcePref', sp.dataset.srcpref);
        YB.net.clearCache();
        render();
        loadMarket(true);
        return;
      }

      // 开关
      const tg = t.closest('[data-toggle]');
      if (tg) {
        const k = tg.dataset.toggle;
        if (k === 'autoRefresh') U.store.set('autoRefresh', !U.store.get('autoRefresh', true));
        render();
        return;
      }

      // 本地数据操作（缓存 / 复盘 / 持仓 / 资金 / 重置）
      const actEl = t.closest('[data-act]');
      if (actEl) {
        const act = actEl.dataset.act;

        if (act === 'retrymarket') {
          st.marketLoadError = false;
          loadMarket(true);
          return;
        }
        if (act === 'clearcache') {
          YB.net.clearCache();
          U.store.keys().filter(k=>/^(?:pool\.|kline\.|ths\.blocks\.|swing\.cache$|hot\.disk$)/.test(k)).forEach(k=>U.store.del(k));
          UI.toast('行情缓存已清空');
          return;
        }
        if (act === 'clearhist') {
          confirmModal('清空复盘记录？', '会删除全部每日情绪快照，不影响持仓。', function () {
            U.store.del('hist');
            render();
            UI.toast('复盘记录已清空');
          });
          return;
        }
        if (act === 'clearpos') {
          confirmModal('清空持仓与交割单？', '所有持仓记录和已实现盈亏都会被删除，无法恢复。', function () {
            YB.pf.reset();
            state.invalidate();
            st.pf = null;
            st.pfQuotes = null;
            loadPortfolio(true);
            UI.toast('已清空');
          });
          return;
        }
        if (act === 'resetall') {
          confirmModal('重置全部设置与数据？', '主题、参数、持仓、复盘及影子验证日志都会删除，无法撤销。请先导出影子日志。', function () {
            if(!U.clearData()){UI.toast('重置未完成，请先导出备份并检查存储权限');return;}
            state.invalidate();leaderLock=null;st.market=null;st.short=null;st.watchAt=0;st.watch={list:[],quotes:{},rows:[],loaded:false};
            st.stack = [];
            st.pf = null;
            st.pfQuotes = null;
            U.Theme.set('auto');
            render();
            loadPortfolio(true);
            UI.toast('已重置');
          });
          return;
        }
        if (act === 'capital') {
          askNumber('总资金（元）', U.store.get('capital', 100000), function (v) {
            U.store.set('capital', v);
            recomputePf();
            render();
          });
          return;
        }
      }

      // 清单勾选
      const chk = t.closest('[data-check]');
      if (chk) {
        const checks = U.store.get('checks', {});
        const id = chk.dataset.check;
        checks[id] = !checks[id];
        U.store.set('checks', checks);
        chk.classList.toggle('done', !!checks[id]);
        return;
      }

      // 改资金 / 改止损
      if (t.closest('#btnCapital')) {
        askNumber('总资金（元）', U.store.get('capital', 100000), (v) => {
          U.store.set('capital', v); recomputePf(); render();
        });
        return;
      }
      if (t.closest('#btnStop')) {
        askNumber('单笔止损幅度（%）', U.store.get('stopPct', 6), (v) => {
          U.store.set('stopPct', U.clamp(v, 1, 20)); recomputePf(); render();
        });
        return;
      }
    });

    /* 自选输入框：草稿随重绘保留，回车即添加（手机键盘的「前往」也是 Enter） */
    document.addEventListener('input', function (ev) {
      const el = ev.target;
      if (el && el.id === 'wAddInput') st.watchDraft = el.value;
    });
    document.addEventListener('keydown', function (ev) {
      const el = ev.target;
      if (el && el.id === 'wAddInput' && (ev.key === 'Enter' || ev.keyCode === 13)) {
        ev.preventDefault();
        addWatchFromInput();
      }
    });

    // 下拉刷新（仅市场页顶层）
    // 页面滚动发生在 window 上，#view 自身永远 scrollTop=0——
    // 用它判断「在顶部」的话，滚到页面中部一个快速下滑就会误触发刷新。
    const atTop = function () {
      const se = document.scrollingElement || document.documentElement;
      return (window.scrollY || se.scrollTop || 0) <= 0;
    };
    let touchStart = 0;
    const view = $('#view');
    view.addEventListener('touchstart', (e) => {
      touchStart = 0;
      if (st.tab !== 'market' || st.stack.length || !atTop()) return;
      touchStart = e.touches[0].clientY;
    }, { passive: true });
    view.addEventListener('touchend', (e) => {
      if (touchStart && atTop() &&
          e.changedTouches[0].clientY - touchStart > 70) {
        YB.net.clearCache();
        loadMarket(true);
      }
      touchStart = 0;
    }, { passive: true });
  }

  function switchTab(k) {
    if (st.tab === k) {
      // 已在该 tab 却停在二级页（如个股页）：再点一次当前 tab 退回该页顶层，
      // 与常见 App 底部导航的行为一致
      if (st.stack.length) {
        if (st.klineDetach) { st.klineDetach(); st.klineDetach = null; }
        st.stack = [];
        render();
      }
      return;
    }
    st.tab = k;
    st.stack = [];          // 切 tab 时清掉二级页面栈
    render();
    if (k === 'market' && (!st.market || Date.now() - st.lastMarketLoad > 60000)) loadMarket();
    /* 2026-11-28:自选行情回来后,只有正看着自选分段才重渲染(持仓段不受影响,
       消掉一次全页重建) */
    if (k === 'portfolio') {
      loadPortfolio();
      loadWatch().then(function () { if (st.pfTab === 'watch') render(); }).catch(function () {});
    }
  }

  /* ---------------------------------------------------------
  /* ---------------------------------------------------------
   * 更新
   * ------------------------------------------------------- */

  /** 原生下载进度的回调入口：只在用户正看着更新页时才重绘 */
  function refreshUpdateView() {
    const sub = st.stack[st.stack.length - 1];
    if (sub && sub.name === 'update') render();
  }

  /**
   * 新版本提醒弹窗。
   *
   * 一屏内交代三件事：从哪个版本升到哪个版本、多大、这次改了什么。
   * 「立即更新」直接把下载安装交给原生；「稍后」24 小时后再问；
   * 「跳过此版本」写 updateSkip，这个版本以后不再弹（更高的版本仍会弹）。
   */
  function updateDialog() {
    const sm = YB.update.summary();
    const meta = sm.latest;
    if (!meta) return;
    const notes = (meta.notes || []).slice(0, 3);
    const body =
      '<div class="up-notes">' +
        (notes.length
          ? notes.map((n) => '<div class="up-note">· ' + U.escapeHtml(n) + '</div>').join('')
          : '<div class="up-note">修复与优化，详见更新说明。</div>') +
      '</div>' +
      ((meta.notes || []).length > 3
        ? '<div class="up-more">另有 ' + (meta.notes.length - 3) + ' 条，见「设置 → 软件更新」</div>'
        : '');

    modal({
      title: '发现新版本 v' + meta.versionName,
      desc: '当前 v' + YB.update.current().name +
        (meta.size ? ' · ' + (meta.size / 1048576).toFixed(1) + ' MB' : ''),
      body: body,
      okText: '立即更新',
      cancelText: '稍后',
      extraText: '跳过此版本',
      onExtra: function () {
        YB.update.skip(meta.versionCode);
        UI.toast('已跳过 v' + meta.versionName);
        return true;
      },
      onOk: function () {
        const r = YB.update.install();
        if (!r || !r.ok) { UI.toast('无法启动安装，请到「软件更新」重试'); return true; }
        /* 2026-11-28 修复(用户报障「弹窗提醒感觉没用」):弹窗里点更新后直接
           跳到更新页——下载进度/失败原因都在那里可见;旧行为关闭弹窗停在原页,
           下载在后台跑,失败了用户毫无感知 */
        if (!(st.stack.length && st.stack[st.stack.length - 1].name === 'update')) {
          st.stack.push({ name: 'update' });
        }
        render();
        return true;
      }
    });
  }

  /**
   * 静默检查更新（启动 8 秒后跑一次）。
   *
   * 检查失败一声不吭——用户是来看行情的，不该被「更新源连不上」打断。
   * 有更新时弹窗，但只在 shouldNotify 通过时弹：跳过过的版本、24 小时内
   * 提醒过的版本都不再骚扰。别的弹窗正开着就等 20 秒再试，最多三次。
   */
  function silentUpdateCheck(retry) {
    if (!YB.update || !YB.update.check) return;

    YB.update.check(false).then(function () {
      const sm = YB.update.summary();
      if (!sm.hasUpdate || !YB.update.shouldNotify(sm.latest)) return;

      if (document.querySelector('.modal-mask')) {
        if ((retry || 0) < 3) {
          setTimeout(function () { silentUpdateCheck((retry || 0) + 1); }, 20000);
        }
        return;
      }
      YB.update.markNotified();
      updateDialog();
    }, function () { /* 静默 */ });
  }

  /* ---------------------------------------------------------
   * 启动
   * ------------------------------------------------------- */
  function boot() {
    U.store.recover();
    U.Theme.init();
    // 安卓壳的留白：推送丢失时主动拉一次
    try {
      if (window.AndroidBridge && window.AndroidBridge.safeArea) {
        var sa = window.AndroidBridge.safeArea().split(',');
        window.__ybSafeArea(parseInt(sa[0], 10), parseInt(sa[1], 10));
      }
    } catch (e) {}
    const nav = document.createElement('nav');
    nav.className = 'tabbar';
    nav.innerHTML = TABS.map((t) =>
      '<button class="tab" data-tab="' + t.k + '">' + t.icon +
      '<span>' + t.n + '</span><span class="tab-dot"></span></button>').join('');
    document.body.appendChild(nav);

    bind();

    /* 顶栏主题按钮：点按亮/暗切换，长按恢复「跟随系统」。
       原来内联在 index.html，收进 boot 与其它外壳交互统一管理。 */
    (function () {
      const btn = $('#btnTheme');
      if (!btn) return;
      const paint = function () {
        const dark = document.documentElement.getAttribute('data-theme') === 'dark';
        btn.innerHTML = dark ? UI.ICON.sun : UI.ICON.moon;
      };
      let timer = null, longPressed = false;
      btn.addEventListener('touchstart', function () {
        longPressed = false;
        timer = setTimeout(function () {
          longPressed = true;
          U.Theme.set('auto');
          UI.toast('已切换为跟随系统');
        }, 650);
      }, { passive: true });
      btn.addEventListener('touchend', function () { clearTimeout(timer); });
      btn.addEventListener('click', function () {
        if (longPressed) { longPressed = false; return; }
        const dark = document.documentElement.getAttribute('data-theme') === 'dark';
        U.Theme.set(dark ? 'light' : 'dark');
      });
      document.addEventListener('yb:theme', paint);
      paint();
    })();

    // 先把上次的快照铺上去：收盘后数据是定稿的，没必要让用户对着骨架屏等
    if (restoreSnapshot()) { render(); perfMark('snapshotPaint'); }
    perfMark('boot');

    render();
    loadMarket();
    loadPortfolio();

    // 启动后静默查一次更新。放在 8 秒后，不与首屏请求抢带宽；
    // 一天最多提示一次，没有更新就什么也不说。
    setTimeout(silentUpdateCheck, 8000);

    // 自动刷新：间隔可在「设置 → 高级」里改，用 1 秒 tick 判断更灵活
    let lastAuto = 0;
    setInterval(function () {
      // 收盘后补拉一次最终数据（涨停池定稿、收盘价），之后不再刷新
      if (maybeCloseRefresh()) return;

      if (!U.store.get('autoRefresh', true)) return;
      if (!U.isTrading()) return;
      const sec = (U.store.get('refreshSec', 30) || 30) * 1000;
      if (Date.now() - lastAuto < sec) return;
      const paper = YB.shadow && YB.shadow.read(U.store);
      if (paper && paper.status === 'running') { lastAuto = Date.now(); loadMarket(); }
      else if (st.tab === 'market') { lastAuto = Date.now(); loadMarket(); }
      else if (st.tab === 'portfolio') { lastAuto = Date.now(); loadPortfolio(); }
    }, 1000);

    // 主题切换：DOM 颜色靠 CSS 变量自动生效，
    // 但 canvas 的配色是绘制时读的变量，必须重画一次
    document.addEventListener('yb:theme', () => {
      const sub = st.stack[st.stack.length - 1];
      if (sub && sub.name === 'kline') render();
    });

    /* 本地日线包是懒加载的：到位之前自选页没有迷你走势。
       到位后补一次渲染，而不是让用户自己切页刷新。 */
    document.addEventListener('yb:bundle', () => {
      if (st.tab === 'portfolio') render();
    });

    // 供 Android 返回键调用：先退二级页，再回市场页，最后才退出
    window.__ybBack = function () {
      if (st.stack.length) {
        const top = st.stack[st.stack.length - 1];
        if (top.name === 'kline' && st.klineDetach) { st.klineDetach(); st.klineDetach = null; }
        st.stack.pop();
        render();
        return 'handled';
      }
      if (st.tab !== 'market') { switchTab('market'); return 'handled'; }
      return 'exit';
    };

  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  YB.app = { st, stateTrace:state.trace, render, loadPortfolio, loadMarket, scanSwing, switchTab, saveSnapshot, restoreSnapshot, refreshLeader, enrichTails, shadowCheck, loadWatch, recordLedger, buildLedgerRecord, fixWeakLeader, stampIdentityTags, IDENTITY_TAGS, pickCompanion, pickSiege, holdLeader, openSector, openLadder, openKline, refreshUpdateView, conceptBridgeFrom, bridgedExtras, nestedFromBlocks, industryMemoFrom, finalistEntries, trendGatePick, trendGateCandidates, captureRiskAnchors, refreshDecisionContext, decisionContext, shadowModelHash, trendGateMemoReset: function () { trendGateMemo = null; } };
})(window.YB);

/* ============================================================
 * 本地日线快照·懒加载（2026-11-27）
 * 不阻塞首屏解析：boot 后异步注入，加载完成前趋势走在线/磁盘，
 * 加载完成后自动并入（trendOf 与 K 线秒回路径都会用到它）。
 * ============================================================ */
setTimeout(function () {
  const inject = function (i) {
    if (i > 3) return;
    const kbs = document.createElement('script');
    kbs.src = 'js/klines-bundle-' + i + '.js';
    kbs.async = true;
    kbs.onload = function () {
      try { document.dispatchEvent(new CustomEvent('yb:bundle')); } catch (e) {}
      setTimeout(function () { inject(i + 1); }, 400);
    };
    kbs.onerror = function () { setTimeout(function () { inject(i + 1); }, 400); };
    (document.head || document.body).appendChild(kbs);
  };
  inject(1);
}, 1200);
