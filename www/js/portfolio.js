/* ============================================================
 * 野人量化 · 持仓模块
 *
 * 参考 GitHub 上 portfolio tracker 的常见做法：
 *   1. 纯本地持久化（localStorage），不做后端
 *   2. 同一标的多次买入按「加权平均成本」合并
 *   3. 未实现盈亏与已实现盈亏分开统计（清仓后进交割单）
 *   4. 所有派生指标（市值/盈亏/仓位占比）都是现价 × 数量的纯函数
 *
 * 与野人体系打通的地方：仓位占比按「总资金」而不是「持仓总市值」算，
 * 因为他的仓位上限（冰点 0%、试错 20%、主升 50%）分母一直是总资金。
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("portfolio",["util","engine"]);

  const U = YB.util;
  const KEY_POS = 'positions';
  const KEY_FEE = 'feerate';     // 费率：{key, commission, min, stamp, transfer}
  const KEY_WATCH = 'watch';     // 自选观察：只看不买，和持仓分开存
  const KEY_CLOSED = 'closed';

  /* ---------------- 基础读写 ---------------- */

  function list() {
    const arr = U.store.get(KEY_POS, []);
    return Array.isArray(arr) ? arr : [];
  }

  function save(arr) {
    U.store.set(KEY_POS, arr);
    return arr;
  }

  function closedList() {
    const arr = U.store.get(KEY_CLOSED, []);
    return Array.isArray(arr) ? arr : [];
  }

  function uid() {
    return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* ---------------- 增删改 ---------------- */

  function findIndexByCode(arr, code) {
    for (let i = 0; i < arr.length; i++) if (arr[i].code === code) return i;
    return -1;
  }

  /**
   * 新增持仓。同代码已存在时按加权平均成本合并，
   * 这是券商 App 的标准行为，也避免同一只票出现两行。
   */
  function add(p) {
    const arr = list();
    const shares = Math.max(1, Math.round(U.num(p.shares)));
    const cost = U.num(p.cost);
    if (!p.code || shares <= 0 || cost <= 0) return null;

    const idx = findIndexByCode(arr, p.code);
    if (idx >= 0) {
      const old = arr[idx];
      const total = old.shares + shares;
      old.cost = (old.shares * old.cost + shares * cost) / total;
      old.shares = total;
      if (p.name && !old.name) old.name = p.name;
      /* 最近一次买入日：当日盈亏的分界线。今天买的仓位，盈亏按成本算，
         不能按昨收算——否则买入那一刻就"浮亏了昨天的涨幅"。 */
      old.lastBuy = U.dateStr();
      save(arr);
      return old;
    }

    const item = {
      id: uid(),
      code: String(p.code).slice(-6),
      name: p.name || p.code,
      shares: shares,
      cost: cost,
      note: p.note || '',
      openedAt: U.dateStr(),
      lastBuy: U.dateStr(),
      stopPct: p.stopPct || null
    };
    arr.push(item);
    save(arr);
    return item;
  }

  function update(id, patch) {
    const arr = list();
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const p = arr[i];
    if (patch.shares != null) {
      const s = Math.round(U.num(patch.shares));
      if (s <= 0) { arr.splice(i, 1); save(arr); return null; }
      p.shares = s;
    }
    if (patch.cost != null && U.num(patch.cost) > 0) p.cost = U.num(patch.cost);
    if (patch.note != null) p.note = patch.note;
    if (patch.name) p.name = patch.name;
    if (patch.stopPct != null) p.stopPct = U.num(patch.stopPct) || null;
    save(arr);
    return p;
  }

  function remove(id) {
    const arr = list().filter((x) => x.id !== id);
    save(arr);
    return arr;
  }

  /** 清仓：移出持仓，写入交割单 */
  function close(id, exitPrice) {
    const arr = JSON.parse(JSON.stringify(list()));
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const p = arr[i];
    const ep = U.num(exitPrice) || p.cost;
    const fees = feeBreakdown(p.cost * p.shares, ep * p.shares, feeRate());
    const pnl = (ep - p.cost) * p.shares - fees.total;   // 净额：扣双边费用
    const rec = {
      id: 'c' + Date.now().toString(36),
      code: p.code,
      name: p.name,
      shares: p.shares,
      cost: p.cost,
      exitPrice: ep,
      fees: fees.total,
      pnl: pnl,
      pnlPct: p.cost > 0 ? (pnl / (p.cost * p.shares)) * 100 : 0,
      openedAt: p.openedAt,
      exitAt: U.dateStr()
    };
    const cl = closedList().slice();
    cl.unshift(rec);
    // Preserve the full ledger; quota failure must not silently discard older realised PnL.
    arr.splice(i, 1);
    if(!U.store.batch({[KEY_CLOSED]:cl,[KEY_POS]:arr}))throw Error('清仓未能完整保存，持仓未替换');
    return rec;
  }

  /**
   * 减仓（部分卖出）。
   *
   * 为什么必须有：原先只有「编辑股数」，改完持仓变少但交割单里什么都没有，
   * 已实现盈亏凭空消失，胜率与盈亏比跟着失真。券商 App 里减仓和清仓
   * 是同一套记账口径，只是数量小于持仓。成本价保持不变（移动加权平均
   * 在部分卖出时不变），卖出部分的费用按实际成交额单独结算。
   */
  function reduce(id, shares, exitPrice) {
    const arr = JSON.parse(JSON.stringify(list()));
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const p = arr[i];
    const qty = Math.min(p.shares, Math.max(1, Math.round(U.num(shares))));
    const ep = U.num(exitPrice) || p.cost;
    const fees = feeBreakdown(p.cost * qty, ep * qty, feeRate());
    const pnl = (ep - p.cost) * qty - fees.total;
    const rec = {
      id: 'c' + Date.now().toString(36),
      code: p.code,
      name: p.name,
      shares: qty,
      cost: p.cost,
      exitPrice: ep,
      fees: fees.total,
      pnl: pnl,
      pnlPct: p.cost > 0 ? (pnl / (p.cost * qty)) * 100 : 0,
      openedAt: p.openedAt,
      exitAt: U.dateStr(),
      partial: true,
      remain: p.shares - qty
    };
    const cl = closedList().slice();
    cl.unshift(rec);
    p.shares -= qty;
    if (p.shares <= 0) arr.splice(i, 1);
    if(!U.store.batch({[KEY_CLOSED]:cl,[KEY_POS]:arr}))throw Error('减仓未能完整保存，持仓未替换');
    return rec;
  }

  function reset() {
    if(!U.store.batch({[KEY_POS]:[],[KEY_CLOSED]:[]}))throw Error('清空未能完整保存');
  }

  /* ---------------- 计算 ---------------- */

  /**
   * 把持仓与当前行情合成一份可直接渲染的快照。
   * @param {Object} quotes  { code: {price, prev, pct, name} }
   * @param {Number} capital 总资金
   * @param {Number} globalStopPct 全局止损幅度（%）
   * @param {Object} phase  { maxPosition, phase } 当前情绪阶段
   */
  function snapshot(quotes, capital, globalStopPct, phase) {
    const arr = list();
    const cap = U.num(capital) || 100000;
    const gStop = U.num(globalStopPct) || 6;
    const q = quotes || {};

    let totalMV = 0, totalCost = 0, totalTodayHold = 0, quoted = 0;

    const rows = arr.map((p) => {
      const quote = q[p.code] || null;
      const hasQuote = !!(quote && quote.price > 0);
      if (hasQuote) quoted++;

      const price = hasQuote ? quote.price : p.cost;
      const prev = hasQuote && quote.prev > 0 ? quote.prev : price;
      const marketValue = price * p.shares;
      const costValue = p.cost * p.shares;
      const pnl = marketValue - costValue;
      const pnlPct = p.cost > 0 ? (price / p.cost - 1) * 100 : 0;
      /* 当日盈亏：今天买的按成本算，昨天以前买的按昨收算。
         券商 App 的标准口径——今天 14:00 买入成本 13.00，
         现价 13.42，当日盈亏是 +0.42×股数，
         而不是把昨天的涨幅 (13.42-12.20) 也算进来。 */
      const boughtToday = p.lastBuy === U.dateStr();
      const todayPnl = !hasQuote ? 0
        : boughtToday ? (price - p.cost) * p.shares
          : (price - prev) * p.shares;
      const todayPct = !hasQuote ? 0
        : boughtToday ? pnlPct
          : (prev > 0 ? (price / prev - 1) * 100 : 0);

      const rate = feeRate();
      const fees = feeBreakdown(p.cost * p.shares, price * p.shares, rate);
      const netPnl = pnl - fees.total;
      const netPct = costValue > 0 ? netPnl / costValue * 100 : 0;
      const breakeven = breakevenPrice(p.cost, p.shares, rate);

      const stopPct = p.stopPct || gStop;
      const stopPrice = +(p.cost * (1 - stopPct / 100)).toFixed(2);
      const nearLine = p.cost * (1 - stopPct * 0.6 / 100);

      let status = 'ok';
      if (hasQuote && price <= stopPrice) status = 'stop';
      else if (hasQuote && price <= nearLine) status = 'near';

      totalMV += marketValue;
      totalCost += costValue;
      totalTodayHold += todayPnl;

      return {
        id: p.id,
        code: p.code,
        name: (hasQuote && quote.name) || p.name || p.code,
        shares: p.shares,
        cost: p.cost,
        price: price,
        pct: hasQuote ? quote.pct : 0,
        hasQuote: hasQuote,
        marketValue: marketValue,
        costValue: costValue,
        pnl: pnl,
        pnlPct: pnlPct,
        todayPnl: todayPnl,
        todayPct: todayPct,
        fees: fees.total,
        netPnl: netPnl,
        netPct: netPct,
        breakeven: breakeven,
        stopPct: stopPct,
        stopPrice: stopPrice,
        toStopPct: price > 0 ? (price / stopPrice - 1) * 100 : 0,
        weight: cap > 0 ? marketValue / cap * 100 : 0,
        status: status,
        note: p.note,
        openedAt: p.openedAt
      };
    });

    // 按市值降序，大仓位在前
    rows.sort((a, b) => b.marketValue - a.marketValue);

    /* 今日清仓的已实现盈亏也要算进"今日盈亏"——
       交割单有 exitAt，今天的加进来；持仓行里已经没有这只票了。 */
    const todayStr = U.dateStr();
    const cl = closedList();
    let realizedAll = 0, realizedToday = 0;
    cl.forEach(function (x) {
      realizedAll += x.pnl || 0;
      if (x.exitAt === todayStr) realizedToday += x.pnl || 0;
    });

    const totalPnl = totalMV - totalCost;
    const totalPnlPct = totalCost > 0 ? (totalMV / totalCost - 1) * 100 : 0;
    const totalWeight = cap > 0 ? totalMV / cap * 100 : 0;

    /* 今日涨跌幅的分母是「昨天的总资产」，不是总资金——
       用总资金做分母，45% 仓位上的 +1% 会被摊成 +0.45%，
       两个口径混在一起，越看越糊涂。总资产 = 总资金 + 累计盈亏。 */
    const totalToday = totalTodayHold + realizedToday;
    const equity = cap + totalPnl + realizedAll;
    const equityPrev = equity - totalToday;
    const todayPct = equityPrev > 0 ? totalToday / equityPrev * 100 : 0;

    let winCount = 0, loseCount = 0, flatCount = 0, netPnlTotal = 0;
    rows.forEach((r) => {
      /* 半个铜板的浮点残差不算盈亏：成本价没动时该显示「平」，
         否则会出现「0 盈 2 亏」这种自相矛盾的概览 */
      if (r.pnl > 0.5) winCount++;
      else if (r.pnl < -0.5) loseCount++;
      else flatCount++;
      netPnlTotal += r.netPnl;
    });

    // 每只票在持仓内部的占比，用于分布条
    rows.forEach((r) => {
      r.share = totalMV > 0 ? r.marketValue / totalMV * 100 : 0;
    });

    return {
      rows: rows,
      capital: cap,
      totalMV: totalMV,
      totalCost: totalCost,
      totalPnl: totalPnl,
      totalPnlPct: totalPnlPct,
      netPnlTotal: netPnlTotal,
      totalToday: totalToday,
      todayPnlHold: totalTodayHold,
      todayPct: todayPct,
      realizedToday: realizedToday,
      realizedAll: realizedAll,
      equity: equity,
      totalWeight: totalWeight,
      count: rows.length,
      quoted: quoted,
      winCount: winCount,
      loseCount: loseCount,
      flatCount: flatCount,
      cash: Math.max(0, cap - totalMV),
      phaseMax: phase ? phase.maxPosition : null,
      phaseFirst: phase ? phase.firstPosition : null,
      phaseName: phase ? phase.phase : '',
      // Observation risk estimates, not maximum-loss guarantees.
      plannedRisk: rows.reduce((sum, r) => sum + r.shares * Math.max(0, r.price - r.stopPrice) + r.fees, 0),
      stressOneLimit: rows.reduce((sum, r) => sum + r.marketValue * (/ST/i.test(r.name) ? 5 : YB.engine.limitPct(r.code)) / 100, 0),
      stressThreeLimits: rows.reduce((sum, r) => sum + r.marketValue * (1 - Math.pow(1 - (/ST/i.test(r.name) ? 5 : YB.engine.limitPct(r.code)) / 100, 3)), 0)
    };
  }

  /* ---------------- 风控体检 ----------------
   * 把持仓和情绪阶段、止损纪律对一遍，输出可直接展示的问题列表。
   * 这里的每一条都对应文档里的硬约束，不是装饰性的提醒。
   */
  function audit(snap) {
    const out = [];
    if (!snap || !snap.rows.length) return out;

    // 1) 已破止损（文档：短线 -5%~-7% 触发即砍，不眨眼）
    snap.rows.forEach((r) => {
      if (r.status === 'stop') {
        out.push({
          level: 'danger',
          title: r.name + ' 已跌破止损线',
          desc: '现价 ' + r.price.toFixed(2) + ' ≤ 止损价 ' + r.stopPrice.toFixed(2) +
            '（-' + r.stopPct + '%），浮亏 ' + U.fmtPct(r.pnlPct)
        });
      }
    });

    // 2) 接近止损
    snap.rows.forEach((r) => {
      if (r.status === 'near') {
        out.push({
          level: 'warn',
          title: r.name + ' 逼近止损线',
          desc: '距止损价还有 ' + r.toStopPct.toFixed(1) + '%，提前想好预案'
        });
      }
    });

    // 3) 总仓位超过情绪阶段上限（文档第八章：未稳定前用固定仓位）
    if (snap.phaseMax != null && snap.totalWeight > snap.phaseMax + 0.5) {
      out.push({
        level: 'danger',
        title: '总仓位超出阶段上限',
        desc: '当前 ' + snap.totalWeight.toFixed(0) + '%，' + snap.phaseName +
          '建议不超过 ' + snap.phaseMax + '%'
      });
    }

    /* 4) 单只票的上限 = min(阶段总仓, 2 倍首仓)。
       首仓 + 一次加仓就是一只票的合理上限；旧实现直接拿「总仓上限」比，
       主升期一只票占 45% 不会报警——那已经是半仓单吊了。 */
    const singleCap = (snap.phaseMax != null && snap.phaseMax > 0)
      ? Math.min(
          snap.phaseMax,
          (snap.phaseFirst != null && snap.phaseFirst > 0) ? snap.phaseFirst * 2 : snap.phaseMax
        )
      : null;
    if (singleCap != null) {
      snap.rows.forEach((r) => {
        if (r.weight > singleCap + 0.5) {
          out.push({
            level: 'warn',
            title: r.name + ' 单只仓位偏重',
            desc: '占总资金 ' + r.weight.toFixed(0) + '%，超过单只上限 ' + singleCap +
              '%（' + snap.phaseName + '首仓 ' + (snap.phaseFirst == null ? '—' : snap.phaseFirst) +
              '% × 2）'
          });
        }
      });
    }

    // 5) 持仓只数（他自述常态 4 只左右）
    if (snap.count > 5) {
      out.push({
        level: 'warn',
        title: '持仓过于分散',
        desc: '当前 ' + snap.count + ' 只，超过 5 只很难盯住，通常 4 只左右'
      });
    }

    // 6) 黑名单标的（文档第十章）
    snap.rows.forEach((r) => {
      if (/ST/i.test(r.name)) {
        out.push({ level: 'warn', title: r.name + ' 属于 ST 标的', desc: '黑名单：不碰' });
      } else if (/^(8|4|920)/.test(r.code)) {
        out.push({ level: 'warn', title: r.name + ' 属于北交所', desc: '流动性差，非系统内标的' });
      }
    });

    return out;
  }

  /** 已实现盈亏汇总 */
  function realized() {
    const cl = closedList();
    let pnl = 0, win = 0, lose = 0;
    cl.forEach((r) => {
      pnl += r.pnl || 0;
      if ((r.pnl || 0) > 0) win++; else if ((r.pnl || 0) < 0) lose++;
    });
    return {
      list: cl,
      total: pnl,
      count: cl.length,
      win: win,
      lose: lose,
      winRate: cl.length ? win / cl.length * 100 : 0
    };
  }

  /** 持有天数：买入日到卖出日（含首尾） */
  function holdDays(r) {
    if (!r || !r.openedAt || !r.exitAt) return null;
    const a = Date.parse(r.openedAt + 'T00:00:00');
    const b = Date.parse(r.exitAt + 'T00:00:00');
    if (!isFinite(a) || !isFinite(b) || b < a) return null;
    return Math.round((b - a) / 86400000) + 1;
  }

  /**
   * 交割单统计：胜率之外再给盈亏比与平均持有天数。
   * 只报胜率会骗人——胜率 70% 但每次赚 1 块亏 5 块，账户照样往下走。
   */
  function closedStats() {
    const cl = closedList();
    let gain = 0, loss = 0, win = 0, lose = 0, daySum = 0, dayN = 0;
    cl.forEach((r) => {
      const p = r.pnl || 0;
      if (p > 0) { win++; gain += p; } else if (p < 0) { lose++; loss += -p; }
      const d = holdDays(r);
      if (d != null) { daySum += d; dayN++; }
    });
    const count = cl.length;
    return {
      list: cl,
      count: count,
      total: gain - loss,
      win: win,
      lose: lose,
      winRate: count ? win / count * 100 : 0,
      gain: gain,
      loss: loss,
      payoff: loss > 0 ? gain / loss : (gain > 0 ? Infinity : 0),
      avgPnl: count ? (gain - loss) / count : 0,
      avgHold: dayN ? daySum / dayN : 0
    };
  }

  /* ---------------- 手续费 ----------------
   * A 股费用 = 佣金（双边，多数券商有最低 5 元）+ 印花税（卖出 0.05%）
   *           + 过户费（双边 0.001%）。
   * 100 股 20.94 的小单：双边最低佣金 10 元 + 印花 1.05 + 过户 0.04 ≈ 11 元，
   * 毛利 5 元的小打小闹直接被费用吃穿——这就是"涨了还亏"的原因。
   * 费率可配，默认万 2.5 且最低 5 元（最常见的情形）。
   */
  const FEE_PRESETS = {
    'w1-free':  { name: '万1 免五',        commission: 0.0001,  min: 0, stamp: 0.0005, transfer: 0.00001 },
    'w25-free': { name: '万2.5 免五',      commission: 0.00025, min: 0, stamp: 0.0005, transfer: 0.00001 },
    'w25-min5': { name: '万2.5 最低5元',   commission: 0.00025, min: 5, stamp: 0.0005, transfer: 0.00001 }
  };

  function feeRate() {
    const saved = U.store.get(KEY_FEE, null) || {};
    return Object.assign({ key: 'w25-min5', commission: 0.00025, min: 5,
      stamp: 0.0005, transfer: 0.00001, name: '万2.5 最低5元' }, saved);
  }

  function setFeeRate(key) {
    const p = FEE_PRESETS[key];
    if (!p) return feeRate();
    const v = Object.assign({ key: key }, p);
    U.store.set(KEY_FEE, v);
    return v;
  }

  function feeBreakdown(buyAmt, sellAmt, rate) {
    const r = rate || feeRate();
    const buyCommission = Math.max(buyAmt * r.commission, r.min);
    const sellCommission = Math.max(sellAmt * r.commission, r.min);
    const stampTax = sellAmt * r.stamp;
    const transfer = (buyAmt + sellAmt) * r.transfer;
    return {
      buyCommission: buyCommission, sellCommission: sellCommission,
      stampTax: stampTax, transfer: transfer,
      total: buyCommission + sellCommission + stampTax + transfer
    };
  }

  /** 保本卖价：覆盖买入费 + 卖出费后刚好不亏的价格。
   *  两种佣金情形各解一次,取较大者(保守):
   *  - 双边按比例: P = cost(1+佣+过户) / (1−佣−印花−过户)
   *  - 双边吃最低: P = [cost(1+过户) + 2×min/S] / (1−印花−过户)
   *    (2026-11-28 修复:旧 withMin 只加了买入侧 min,漏了卖出侧,
   *     小仓保本价被低估约 min/S) */
  function breakevenPrice(cost, shares, rate) {
    const r = rate || feeRate();
    const S = shares > 0 ? shares : 1;
    const linear = cost * (1 + r.commission + r.transfer) /
      (1 - r.commission - r.stamp - r.transfer);
    const bothMin = (cost * (1 + r.transfer) + 2 * r.min / S) /
      (1 - r.stamp - r.transfer);
    return +Math.max(linear, bothMin).toFixed(3);
  }

  /* ---------------- 自选观察 ----------------
   * 与持仓的区别：自选是"在看"，没有成本、盈亏、仓位概念，
   * 因此只存代码 + 加入时间，行情每次现拉。上限 30 只——
   * 超过就不是"观察"了，是第二个选股池。
   *
   * base 是「入池那天的大致价位」，只用来回答一个问题：
   * 这个自选想法本身对不对（入池以来涨了多少）。它不参与盈亏，
   * 也不该被当成成本价——所以和持仓分开存、分开算。
   */
  function watchList() {
    const arr = U.store.get(KEY_WATCH, []);
    return Array.isArray(arr) ? arr.filter(function (x) { return x && x.code; }) : [];
  }

  function watchHas(code) {
    const c = String(code || '');
    return watchList().some(function (x) { return x.code === c; });
  }

  function watchAdd(code, name, base) {
    const c = String(code || '').trim();
    if (!/^\d{6}$/.test(c)) return watchList();
    const old = watchList().filter(function (x) { return x.code === c; })[0];
    const arr = watchList().filter(function (x) { return x.code !== c; });
    const b = U.num(base) > 0 ? U.num(base) : (old && U.num(old.base) > 0 ? U.num(old.base) : null);
    arr.unshift({ code: c, name: name || (old && old.name) || '', at: Date.now(), base: b });
    const cut = arr.slice(0, 30);
    U.store.set(KEY_WATCH, cut);
    return cut;
  }

  /** 补记入池价：老的记录没有 base，首次拿到行情时按当时价记一笔 */
  function watchSetBase(code, price) {
    const c = String(code || '');
    if (!(U.num(price) > 0)) return;
    const arr = watchList();
    const i = arr.findIndex(function (x) { return x.code === c; });
    if (i < 0 || U.num(arr[i].base) > 0) return;
    arr[i].base = U.num(price);
    U.store.set(KEY_WATCH, arr);
  }

  function watchRemove(code) {
    const c = String(code || '');
    const arr = watchList().filter(function (x) { return x.code !== c; });
    U.store.set(KEY_WATCH, arr);
    return arr;
  }

  function watchRemoveMany(codes) {
    const drop = {};
    (codes || []).forEach(function (c) { drop[String(c)] = 1; });
    const arr = watchList().filter(function (x) { return !drop[x.code]; });
    U.store.set(KEY_WATCH, arr);
    return arr;
  }

  function watchToggle(code, name, base) {
    return watchHas(code) ? watchRemove(code) : watchAdd(code, name, base);
  }

  YB.pf = {
    list, save, closedList, add, update, remove, close, reduce, reset,
    snapshot, audit, realized, closedStats, holdDays,
    feeRate, setFeeRate, FEE_PRESETS, feeBreakdown, breakevenPrice,
    watchList, watchAdd, watchRemove, watchRemoveMany, watchHas, watchToggle, watchSetBase
  };
})(window.YB);
