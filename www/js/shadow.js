/* Frozen paper account. No broker bridge; live observations and historical proxies stay separate. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) { root.YB = root.YB || {}; root.YB.shadow = api; }
})(typeof window === 'undefined' ? null : window, function () {
  'use strict';
  const VERSION = 'shadow-1.0.0';
  const SIMULATOR_BUILD_FINGERPRINT = ''; // tools/obfuscate.js preserves the source simulator identity.
  const DEFAULTS = Object.freeze({ initialCash: 100000, maxWeight: 50, singleWeight: 20,
    themeWeight: 25, portfolioRiskPct: 3, singleRiskPct: 2, stopPct: 6, holdSessions: 5,
    commission: .00025, minCommission: 5, stamp: .0005, transfer: .00001,
    slippageBps: 10, participation: .01, maxPositions: 5, maxEvents: 2400, maxBytes: 1800000 });
  const copy = x => JSON.parse(JSON.stringify(x));
  const money = x => Math.round((x + Number.EPSILON) * 100) / 100;
  const finite = x => typeof x === 'number' && Number.isFinite(x);
  function canonical(x) {
    if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
    if (x && typeof x === 'object') return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
    return JSON.stringify(x);
  }
  // Accidental-corruption detection, not a cryptographic signature or external timestamp.
  function hash(x) { const text = typeof x === 'string' ? x : canonical(x); let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16).padStart(8, '0'); }
  const dayOf = t => new Date(t + 8 * 3600000).toISOString().slice(0, 10);
  function quoteAt(q) { const t = q && String(q.time || '');
    return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(t) ? Date.parse(t.replace(' ', 'T') + '+08:00') : NaN; }
  function band(code, name) { return /ST/i.test(name || '') ? .05 : /^(30|68)/.test(code) ? .20 : /^(8|4|92)/.test(code) ? .30 : .10; }
  function fees(value, sell, r) { return money(Math.max(r.minCommission, value * r.commission) +
    value * r.transfer + (sell ? value * r.stamp : 0)); }
  function checkpoint(a) {
    const c = copy(a); delete c.journal; delete c.seal; delete c.saveFailed; return hash(c);
  }
  function event(a, type, at, data) {
    const prev = a.journal.length ? a.journal[a.journal.length - 1].hash : 'genesis';
    const row = { seq: a.journal.length + 1, type, at, data: copy(data), prev };
    row.hash = hash(row); a.journal.push(row);
  }
  function seal(a) { a.seal = checkpoint(a); return a; }
  function verify(a) {
    try {
    if (!a || a.version !== VERSION || !Array.isArray(a.journal)) return { ok: false, reason: '未知账户版本' };
    let prev = 'genesis';
    for (let i = 0; i < a.journal.length; i++) {
      const e = copy(a.journal[i]), digest = e.hash; delete e.hash;
      if (e.seq !== i + 1 || e.prev !== prev || hash(e) !== digest) return { ok: false, reason: '日志链损坏' };
      prev = digest;
    }
    return checkpoint(a) === a.seal ? { ok: true } : { ok: false, reason: '账户状态与校验值不一致' };
    } catch (e) { return { ok: false, reason: '账户或日志结构损坏' }; }
  }
  function create(config, meta) {
    const r = Object.assign({}, DEFAULTS, config || {}), m = meta || {};
    for (const k of Object.keys(DEFAULTS)) if (!finite(r[k]) || r[k] < 0) throw new Error('无效参数：' + k);
    if (!(r.initialCash > 0 && r.stopPct > 0 && r.stopPct < 100 && r.maxWeight <= 100 &&
        r.participation > 0 && r.participation <= .01 && r.holdSessions >= 1)) throw new Error('参数超出允许范围');
    const at = m.at || Date.now();
    const a = { version: VERSION, id: m.id || 'paper-' + at, mode: m.mode || 'forward', createdAt: at,
      rules: r, ruleHash: hash(r), modelHash: m.modelHash || 'unspecified', simulatorHash: fingerprint(),
      previousExperiment: m.previousExperiment || null,
      status: 'running', cash: money(r.initialCash), positions: [], orders: [], marks: {},
      sessions: [], curve: [], journal: [], lastAt: 0, realized: 0, totalFees: 0,
      counters: { decisions: 0, eligible: 0, rejected: 0, buys: 0, sells: 0, noFill: 0 },
      holds: {}, highWater: r.initialCash, maxDrawdown: 0 };
    event(a, 'START', at, { mode: a.mode, rules: r, modelHash: a.modelHash, simulatorHash: a.simulatorHash,
      previousExperiment: a.previousExperiment });
    return seal(a);
  }
  function validQuote(q, frame) {
    if (!q || ![q.price, q.open, q.high, q.low].every(x => finite(x) && x > 0)) return false;
    const t = quoteAt(q);
    return finite(t) && dayOf(t) === frame.date && t <= frame.at && frame.at - t <= 120000 &&
      q.high >= Math.max(q.open, q.price) - .005 && q.low <= Math.min(q.open, q.price) + .005;
  }
  function boundaries(q, code, name) {
    const pct = band(code, name), prev = q.prevClose || q.prev;
    return { up: q.limitUp > 0 ? q.limitUp : prev > 0 ? money(prev * (1 + pct)) : 0,
      down: q.limitDown > 0 ? q.limitDown : prev > 0 ? money(prev * (1 - pct)) : 0 };
  }
  function metrics(a, date) {
    let mv = 0, risk = 0, stress = 0, stress3 = 0, stale = 0; const themes = {};
    for (const p of a.positions) {
      const m = a.marks[p.code], px = m ? m.price : p.price, value = p.qty * px;
      mv += value; risk += p.qty * Math.max(0, px - p.stop) + fees(value, true, a.rules);
      const b = band(p.code, p.name); stress += value * b; stress3 += value * (1 - Math.pow(1 - b, 3));
      themes[p.theme] = (themes[p.theme] || 0) + value;
      if (!m || m.date !== date || a.lastAt - m.at > 120000 || p.reconcile) stale++;
    }
    const equity = money(a.cash + mv);
    return { cash: a.cash, equity, marketValue: money(mv), weight: equity > 0 ? mv / equity * 100 : 0,
      plannedRisk: money(risk), stressOneLimit: money(stress), stressThreeLimits: money(stress3),
      themes, stale, realized: a.realized, fees: a.totalFees, positions: a.positions.length,
      returnPct: (equity / a.rules.initialCash - 1) * 100, maxDrawdownPct: a.maxDrawdown * 100 };
  }
  function reason(a, type, frame, data) {
    const key = type + ':' + (data.code || '') + ':' + (data.reason || '');
    if (a.holds[key] === frame.date) return;
    a.holds[key] = frame.date; a.counters.noFill++;
    event(a, type, frame.at, data);
  }
  function step(original, input) {
    const check = verify(original);
    if (!check.ok) throw new Error(check.reason);
    const f = copy(input), a = copy(original), r = a.rules;
    if (a.status !== 'running') return a;
    if (a.simulatorHash !== fingerprint() || f.modelHash !== a.modelHash || hash(r) !== a.ruleHash) {
      a.status = 'rules-changed'; event(a, 'PAUSE', f.at, { reason: '规则或检测代码变更；旧实验不得继续拼接', trigger: f }); return seal(a);
    }
    if (!(finite(f.at) && f.at > a.lastAt && /^\d{4}-\d\d-\d\d$/.test(f.date) && dayOf(f.at) === f.date)) return a;
    if (a.journal.length >= r.maxEvents - 30 || JSON.stringify(a).length > r.maxBytes - 25000) {
      a.status = 'capacity'; event(a, 'PAUSE', f.at, { reason: '日志达到容量；先导出，不自动删除实验数据', trigger: f }); return seal(a);
    }
    if (a.sessions.length && f.date < a.sessions[a.sessions.length - 1]) return a;
    if (!a.sessions.includes(f.date)) {
      if (!f.sessionVerified) return a;
      const lastDate = a.sessions[a.sessions.length - 1];
      const missed = (f.sessionCalendar || []).filter(d => lastDate && d > lastDate && d < f.date);
      if (missed.length) {
        a.coverageGaps = (a.coverageGaps || 0) + missed.length;
        event(a, 'COVERAGE_GAP', f.at, { dates: missed, reason: '应用未观察这些交易日，不补造期间成交与止损' });
        missed.forEach(d => a.sessions.push(d));
      }
      a.sessions.push(f.date);
    }
    a.sessionCalendar = (f.sessionCalendar || []).slice(-320); a.calendarAt = f.date;
    f.quotes = f.quotes || {}; f.decisions = (f.decisions || []).slice(0, 20);
    event(a, 'OBSERVATION', f.at, f); // Frozen inputs are committed before any fill calculation.
    a.lastAt = f.at;
    for (const code of Object.keys(f.quotes)) {
      const q = f.quotes[code]; if (!validQuote(q, f)) continue;
      const previous = a.marks[code], position = a.positions.find(p => p.code === code);
      if (position && (q.corporateAction || (previous && previous.date < f.date &&
          (!previous.closeConfirmed || !(q.prevClose > 0) || Math.abs(q.prevClose / previous.price - 1) > .008)))) {
        position.reconcile = true;
        reason(a, 'RECONCILE', f, { code, reason: '收盘未采到、除权或前收盘不一致，暂停估值确认与新增，等待原始权益证据' });
      }
      if (!position || !position.reconcile) a.marks[code] = { price: q.price, at: quoteAt(q), date: f.date,
        amount: q.amount, closeConfirmed: String(q.time).slice(11, 16) >= '15:00' };
    }
    // Exits are sticky. A stop trigger is an intent; a later observation must support a simulated fill.
    for (const p of a.positions) {
      const q = f.quotes[p.code], age = a.sessions.length - 1 - p.session;
      if (!validQuote(q, f) || p.reconcile) continue;
      const exit = p.exit || (q.price <= p.stop ? 'stop' : age >= r.holdSessions ? 'time' : '');
      if (exit) {
        p.exit = exit;
        if (!a.orders.some(o => o.side === 'sell' && o.code === p.code)) {
          a.orders.push({ id: a.id + '-o' + (a.journal.length + 1), side: 'sell', code: p.code,
            qty: p.qty, createdAt: f.at, createdDay: f.date, baselineAmount: q.amount, reason: exit });
          event(a, 'ORDER', f.at, a.orders[a.orders.length - 1]);
        }
      }
    }
    const fillable = o => {
      const q = f.quotes[o.code];
      if (!f.trading || !validQuote(q, f) || quoteAt(q) <= o.createdAt) return null;
      const historical = a.mode === 'historical-proxy';
      if (historical && f.phase !== 'open') return null;
      if (!historical && !(finite(q.amount) && q.amount > 0)) return null;
      const bound = boundaries(q, o.code, o.name);
      if (!(bound.up > 0 && bound.down > 0)) return null;
      if (q.price <= bound.down + .005 || (o.side === 'buy' && q.price >= bound.up - .005)) {
        reason(a, 'NO_FILL', f, { code: o.code, reason: '涨跌停锁定，不假定排队成交' }); return null;
      }
      const base = o.createdDay === f.date ? o.baselineAmount : 0;
      const turnover = historical ? (f.previousTurnover || {})[o.code] : q.amount - base;
      if (!(finite(turnover) && turnover > 0)) return null;
      const px = money(q.price * (1 + (o.side === 'buy' ? 1 : -1) * r.slippageBps / 10000));
      if (px >= bound.up || px <= bound.down) return null;
      return { q, price: px, capacity: turnover * r.participation, historical };
    };
    const kept = [];
    for (const o of a.orders.slice().sort((x,y) => (x.side === 'sell' ? -1 : 1) - (y.side === 'sell' ? -1 : 1))) {
      if (o.side === 'buy' && o.createdDay !== f.date &&
          !(a.mode === 'historical-proxy' && o.session === a.sessions.length - 2 && f.phase === 'open')) {
        event(a, 'EXPIRE', f.at, { order: o.id, code: o.code, reason: '未成交买入只当日有效，不追认次日成交' }); continue;
      }
      const p = a.positions.find(p => p.code === o.code);
      if (o.side === 'sell' && p && p.openedDay === f.date) {
        reason(a, 'NO_FILL', f, { code: o.code, reason: 'T+1当日买入不可卖出' }); kept.push(o); continue;
      }
      const evidence = fillable(o), m = metrics(a, f.date);
      if (!evidence || (p && p.reconcile)) { kept.push(o); continue; }
      const { price, capacity } = evidence;
      if (o.side === 'buy') {
        const latest = a.mode === 'historical-proxy' ? { eligible: true } : f.decisions.find(d => d.code === o.code);
        if (!latest?.eligible || !f.allowNew || m.stale || a.positions.some(p => p.code === o.code)) {
          event(a, 'CANCEL', f.at, { order: o.id, code: o.code, reason: '新观察不再允许新增或账户估值未确认' }); continue;
        }
        const theme = o.theme || '未分类';
        const cap = Math.min(o.weight, r.singleWeight, Math.max(0, Math.min(r.maxWeight, f.marketCap || 0) - m.weight),
          Math.max(0, r.themeWeight - (m.themes[theme] || 0) / m.equity * 100));
        const riskCash = Math.max(0, Math.min(m.equity * r.singleRiskPct / 100,
          m.equity * r.portfolioRiskPct / 100 - m.plannedRisk));
        const budget = Math.min(a.cash, m.equity * cap / 100, riskCash / (r.stopPct / 100), capacity, o.maxCash);
        let qty = Math.floor(budget / price / 100) * 100;
        const minQty = /^688/.test(o.code) ? 200 : 100;
        const withinBudget = n => {
          const value = n * price, fee = fees(value, false, r), mv = n * evidence.q.price;
          const equity = m.equity - fee - n * (price - evidence.q.price);
          return value + fee <= Math.min(a.cash, o.maxCash) && equity > 0 &&
            (m.marketValue + mv) / equity * 100 <= Math.min(r.maxWeight, f.marketCap || 0) &&
            mv / equity * 100 <= r.singleWeight && ((m.themes[theme] || 0) + mv) / equity * 100 <= r.themeWeight &&
            n * Math.max(0, evidence.q.price - money(price * (1 - r.stopPct / 100))) + fees(mv, true, r) + m.plannedRisk <= equity * r.portfolioRiskPct / 100 &&
            value * r.stopPct / 100 + fee + fees(value, true, r) <= riskCash;
        };
        while (qty >= minQty && !withinBudget(qty)) qty -= 100;
        if (qty < minQty || a.positions.length >= r.maxPositions || !(m.equity > 0)) {
          reason(a, 'NO_FILL', f, { code: o.code, reason: '现金、同题材、风险预算、整手或新增成交量不足' }); kept.push(o); continue;
        }
        const cost = money(qty * price), fee = fees(cost, false, r);
        a.cash = money(a.cash - cost - fee); a.totalFees = money(a.totalFees + fee);
        a.positions.push({ code: o.code, name: o.name, theme, qty, price, buyFee: fee,
          stop: money(price * (1 - r.stopPct / 100)), openedDay: f.date, session: a.sessions.length - 1, order: o.id });
        event(a, 'FILL', f.at, { order: o.id, side: 'buy', code: o.code, qty, price, fee,
          quoteTime: evidence.q.time, participationCash: capacity, reason: o.reason,
          evidence: evidence.historical ? 'daily-open-proxy/previous-turnover' : 'later-quote/incremental-turnover' }); a.counters.buys++;
      } else if (p) {
        // A partial exit remains pending, and cannot reuse previously consumed turnover evidence.
        const qty = Math.min(p.qty, Math.floor(capacity / price / 100) * 100);
        if (!qty || (/^688/.test(o.code) && qty < 200 && qty !== p.qty)) { kept.push(o); continue; }
        const value = money(qty * price), fee = fees(value, true, r), buyFee = p.buyFee * qty / p.qty;
        const pnl = money((price - p.price) * qty - fee - buyFee);
        a.cash = money(a.cash + value - fee); a.totalFees = money(a.totalFees + fee); a.realized = money(a.realized + pnl);
        p.qty -= qty; p.buyFee = money(p.buyFee - buyFee);
        event(a, 'FILL', f.at, { order: o.id, side: 'sell', code: o.code, qty, price, fee, pnl,
          quoteTime: evidence.q.time, reason: o.reason }); a.counters.sells++;
        if (p.qty > 0) { o.qty = p.qty; o.baselineAmount = evidence.q.amount; o.createdDay = f.date; o.createdAt = f.at; kept.push(o); }
      }
    }
    a.orders = kept; a.positions = a.positions.filter(p => p.qty > 0);
    const m = metrics(a, f.date), currentCodes = new Set(a.orders.map(o => o.code).concat(a.positions.map(p => p.code)));
    for (const d of f.decisions) {
      a.counters.decisions++;
      if (!d.eligible) { a.counters.rejected++; continue; }
      a.counters.eligible++;
      if (!f.allowNew || (!f.trading && !(a.mode === 'historical-proxy' && f.phase === 'close')) || m.stale || currentCodes.has(d.code) ||
          !/^\d{6}$/.test(d.code) || /^(4|8|92)/.test(d.code) || /ST/i.test(d.name || '')) continue;
      const q = f.quotes[d.code]; if (!validQuote(q, f) || !(d.weight > 0)) continue;
      const o = { id: a.id + '-o' + (a.journal.length + 1), side: 'buy', code: d.code, name: d.name || d.code,
        theme: d.theme || '未分类', weight: Math.min(r.singleWeight, d.weight),
        maxCash: Math.max(0, m.equity * Math.min(r.singleWeight, d.weight) / 100),
        createdAt: f.at, createdDay: f.date, session: a.sessions.length - 1, baselineAmount: q.amount, reason: d.reason || '' };
      a.orders.push(o); currentCodes.add(d.code); event(a, 'ORDER', f.at, o);
    }
    const final = metrics(a, f.date);
    if (!final.stale) {
      a.highWater = Math.max(a.highWater, final.equity);
      a.maxDrawdown = Math.max(a.maxDrawdown, 1 - final.equity / a.highWater);
    }
    const point = { date: f.date, at: f.at, equity: final.equity, cash: a.cash, stale: final.stale,
      plannedRisk: final.plannedRisk, stressOneLimit: final.stressOneLimit, returnPct: final.returnPct };
    // NAV observations remain in the journal even though the small chart shows one latest point per session.
    event(a, 'NAV', f.at, point);
    const last = a.curve[a.curve.length - 1]; if (last?.date === f.date) a.curve[a.curve.length - 1] = point; else a.curve.push(point);
    return seal(a);
  }
  function fingerprint() { return SIMULATOR_BUILD_FINGERPRINT || hash(VERSION + [create, step, validQuote, metrics, boundaries, band, fees, money, quoteAt, dayOf].map(fn => fn.toString()).join('\n')); }
  const KEY = 'shadow.account.v1';
  function read(store) { const a = store.get(KEY, null); return a ? copy(a) : null; }
  function save(store, a) {
    a.saveFailed = false;
    const ok = store.set(KEY, a);
    if (!ok) a.saveFailed = true;
    return ok;
  }
  function archives(store) { return store.get(KEY + '.archives', []); }
  function archived(store, id) {
    return archives(store).some(x => x.id === id) ? store.get(KEY + '.archive.' + id, null) : null;
  }
  // Archive first. A failed archive/index write never replaces the active experiment.
  function restart(store, config, meta) {
    const old = read(store), m = Object.assign({}, meta || {});
    if (!old || !verify(old).ok) return { ok: false, reason: '旧日志校验失败；请先导出排查，不能覆盖' };
    const endedAt = m.at || Date.now(), rows = archives(store), existing = archived(store, old.id);
    if (existing && existing.account.seal !== old.seal) return { ok: false, reason: '同名归档与当前状态不同，请先导出排查' };
    const reference = { id: old.id, seal: old.seal, endedAt, ruleHash: old.ruleHash,
      modelHash: old.modelHash, openPositions: old.positions.length };
    const payload = { type: 'yeren-paper-export', endedAt, reason: '手动结束并另启独立实验；未模拟平仓', account: old };
    if (!store.set(KEY + '.archive.' + old.id, payload) ||
        !store.set(KEY + '.archives', rows.filter(x => x.id !== old.id).concat(reference)))
      return { ok: false, reason: '归档未能持久保存，旧实验继续保留；请先导出并释放浏览器存储空间' };
    m.at = Math.max(endedAt, old.createdAt + 1); m.previousExperiment = reference;
    const fresh = create(config, m), ok = save(store, fresh);
    return { ok, account: fresh, reason: ok ? '旧实验已完整归档，新实验从独立模拟现金开始' :
      '旧实验已归档；新实验仅在本会话，写盘失败，请导出后再关闭' };
  }
  function summary(a) {
    if (!a) return null;
    if (!verify(a).ok) return { integrity:false, status:'corrupt', mode:a.mode||'unknown',
      cash:0,equity:0,returnPct:0,marketValue:0,plannedRisk:0,stressOneLimit:0,stressThreeLimits:0,
      maxDrawdownPct:0,fees:0,stale:1,sessions:0,coverageGaps:0,pending:0,journal:0,
      counters:{rejected:0,buys:0,sells:0},ruleHash:'unknown',modelHash:'unknown' };
    const m = metrics(a, a.sessions[a.sessions.length - 1] || dayOf(a.createdAt));
    return Object.assign(m, { mode: a.mode, status: a.status, sessions: a.sessions.length,
      coverageGaps: a.coverageGaps || 0,
      pending: a.orders.length, journal: a.journal.length, counters: a.counters, integrity: true,
      ruleHash: a.ruleHash, modelHash: a.modelHash, lastAt: a.lastAt });
  }
  return { VERSION, DEFAULTS, create, step, verify, summary, metrics, hash, fingerprint, read, save, archives, archived, restart, fees, KEY };
});
