/* ============================================================
 * 野人量化 · 数据源适配层
 *
 * 分层策略（针对东财限流的应对）：
 *   行情 → 腾讯 → 东财批量 → 新浪；K线另有同花顺/本地快照兜底
 *   涨停池类 → 东财 → 同花顺（缺封单等字段时保留覆盖说明）
 *   全市场榜单→ 东财 clist（仅波段初筛用，可用腾讯行情补齐）
 *
 * 每个函数都会记录实际命中的源，UI 里能看到当前数据来自哪。
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("sources",["util","net"]);

  const U = YB.util, N = YB.net;
  const EM_UT = '7eea3edcaed734bea9cbfc24409ed989';

  /** 沪深京全市场 fs 过滤串 */
  const FS_ALL = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048';

  /* ---------------- 代码工具 ---------------- */
  /** 6位代码 → 带市场前缀（腾讯格式 sh/sz/bj）；已带前缀则原样返回 */
  function txCode(code) {
    const s = String(code).toLowerCase().trim();
    if (/^(sh|sz|bj)\d{6}$/.test(s)) return s;
    const c = String(code).replace(/\D/g, '').slice(-6);
    if (/^(6|5|9|11|13)/.test(c) && !/^920/.test(c)) {
      if (/^(60|68|51|58|56|50|11|13|9)/.test(c)) return 'sh' + c;
    }
    if (/^(920|8|4)/.test(c)) return 'bj' + c;
    if (/^(60|68|51|58|56|50)/.test(c)) return 'sh' + c;
    if (/^(00|30|12|15|16|18)/.test(c)) return 'sz' + c;
    if (/^9/.test(c)) return 'sh' + c;
    return 'sz' + c;
  }

  /** 6位代码（可带 sh/sz/bj 前缀） → 东财 secid (市场.代码) */
  function emSecid(code) {
    const s = String(code).toLowerCase().trim();
    if (/^(sh|sz|bj)\d{6}$/.test(s)) {
      return (s.slice(0, 2) === 'sh' ? '1.' : '0.') + s.slice(2);
    }
    const c = String(code).replace(/\D/g, '').slice(-6);
    if (/^(60|68|51|58|56|50|11|9)/.test(c) && !/^920/.test(c)) return '1.' + c;
    return '0.' + c;
  }

  function plainCode(c) { return String(c).replace(/\D/g, '').slice(-6); }

  /* ---------------- 行情解析 ---------------- */
  /**
   * 腾讯行情字段（按 ~ 分割，已用 sh600000 / sh000001 双向实测核对）：
   * 3现价 4昨收 5今开 6成交量(手) 30时间
   * 31涨跌 32涨跌幅 33最高 34最低 36成交量(手) 37成交额(万)
   * 38换手率 39市盈率(动) 43振幅 44流通市值(亿) 45总市值(亿)
   * 46市净率 47涨停价 48跌停价 49量比 51均价
   * 注意：曾经误把 31 当涨跌幅，个股只差 0.x 但指数会拿到「跌的点数」，
   *      3565 点显示成 -22.28%，必须用 32。
   */
  function parseTencent(txt, code) {
    if (!txt) return null;
    const f = String(txt).split('~');
    if (f.length < 50) {
      schemaFail('腾讯行情', '响应字段不足（' + f.length + ' 列）');
      return null;
    }
    const price = U.num(f[3]);
    const prev = U.num(f[4]);
    if (price <= 0 && prev <= 0) return null;
    const pct = f[32] !== '' && f[32] !== undefined
      ? U.num(f[32])
      : (prev > 0 ? (price - prev) / prev * 100 : 0);
    return checkedQuote({
      code: plainCode(code || f[2]),
      name: f[1] || '',
      price: price,
      prev: prev,
      prevClose: prev,
      src: 'tencent',
      open: U.num(f[5]),
      high: U.num(f[33]),
      low: U.num(f[34]),
      pct: pct,
      vol: U.num(f[6]),                 // 手
      amount: U.num(f[37]) * 1e4,       // 元
      turnover: U.num(f[38]),           // 换手率 %
      pe: U.num(f[39]),
      amplitude: U.num(f[43]),
      floatCap: U.num(f[44]) * 1e8,     // 元
      totalCap: U.num(f[45]) * 1e8,     // 元
      pb: U.num(f[46]),
      limitUp: U.num(f[47]),
      limitDown: U.num(f[48]),
      volRatio: U.num(f[49]),
      avgPrice: U.num(f[51]),
      source: 'tencent',
      time: /^\d{14}$/.test(f[30] || '') ? f[30].slice(0, 4) + '-' + f[30].slice(4, 6) + '-' +
        f[30].slice(6, 8) + ' ' + f[30].slice(8, 10) + ':' + f[30].slice(10, 12) + ':' + f[30].slice(12, 14) : ''
    }, '腾讯行情');
  }

  /** 新浪字段：0名称 1今开 2昨收 3现价 4最高 5最低 8成交量(股) 9成交额(元) 30日期 31时间 */
  function parseSina(txt, code, fallback) {
    if (!txt) return null;
    const f = String(txt).split(',');
    if (f.length < 10) return null;
    const price = U.num(f[3]);
    const prev = U.num(f[2]);
    if (price <= 0) return null;
    const base = fallback || {};
    return checkedQuote({
      code: plainCode(code),
      name: f[0] || base.name || '',
      price: price,
      prev: prev,
      prevClose: prev,
      src: 'sina',
      open: U.num(f[1]),
      high: U.num(f[4]),
      low: U.num(f[5]),
      pct: prev > 0 ? (price - prev) / prev * 100 : 0,
      vol: U.num(f[8]) / 100,
      amount: U.num(f[9]),
      turnover: base.turnover || 0,
      floatCap: base.floatCap || 0,
      totalCap: base.totalCap || 0,
      volRatio: base.volRatio || 0,
      limitUp: base.limitUp || 0,
      limitDown: base.limitDown || 0,
      source: 'sina',
      time: (f[30] || '') + ' ' + (f[31] || '')
    }, '新浪行情');
  }

  /* ---------------- 行情入口（多源容灾） ---------------- */
  function batch(arr, size) {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  async function quotesTencent(codes) {
    const groups = batch(codes, 50);
    const result = {};
    await N.pool(groups.map((g) => async () => {
      const tx = g.map(txCode);
      const names = tx.map((c) => 'v_' + c);
      const url = 'https://qt.gtimg.cn/q=' + tx.join(',') + '&_=' + Date.now();
      const got = await N.retry(() => N.vars(url, names, { charset: 'gbk', source: 'tencent' }), 1);
      tx.forEach((c, i) => {
        const q = parseTencent(got['v_' + c], c.slice(2));
        if (q) result[q.code] = q;
      });
    }), 4);
    return result;
  }

  /**
   * 东财 push2 批量行情（2026-11-26 新增，作为真正的行情兜底）
   *
   * 为什么不是新浪：新浪 hq.sinajs.cn 必须带 Referer 才返回，
   * 而 <script> 注入无法自定义请求头，纯前端下成功率极低（实测 403）。
   * 东财 ulist.np 支持 JSONP，是唯一能真正接上的第二行情源。
   *
   * fltt=2 让 f2 直接是价格（否则是分）；f5 是手、f6 是元、f21 是流通市值。
   */
  function mapEMQuotes(diff) {
    const out = {};
    /* f124 是行情时间（秒级或毫秒级时间戳，按东八区展示）。缺了它，
       quoteStatus 会把整批东财报价判成「日期未确认」，溢价与开仓门槛全部失效。 */
    const quoteTime = function (ts) {
      const n = +ts;
      if (!isFinite(n) || n <= 0) return '';
      const sec = n > 1e12 ? Math.floor(n / 1000) : n;
      const d = new Date((sec + 8 * 3600) * 1000), p = function (v) { return String(v).padStart(2, '0'); };
      return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' +
        p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
    };
    (diff || []).forEach(function (d) {
      const code = String(d && d.f12 || '');
      const price = +d.f2;
      if (!code || !(price > 0)) {
        schemaFail('东财行情', '条目缺代码或价格');
        return;
      }
      const q = checkedQuote({
        code: code, name: d.f14 || code,
        price: price, pct: +d.f3 || 0,
        prev: +d.f18 || 0, prevClose: +d.f18 || 0,
        open: +d.f17 || 0, high: +d.f15 || 0, low: +d.f16 || 0,
        vol: (+d.f5 || 0) * 100,        // 手 → 股
        amount: +d.f6 || 0,
        turnover: +d.f8 || 0,
        amplitude: +d.f7 || 0,
        pe: +d.f9 || 0, pb: +d.f23 || 0,
        floatCap: +d.f21 || 0, totalCap: +d.f20 || 0,
        time: quoteTime(d.f124),
        src: 'eastmoney'
      },'东财行情');
      if(q)out[code]=q;
    });
    return out;
  }

  async function quotesEM(list) {
    const out = {};
    const groups = batch(list, 50);
    await N.pool(groups.map((g) => async () => {
      /* 2026-11-28:改用 emSecid——内联正则把 5 开头基金/920 北交拼错市场 */
      const secids = g.map((c) => emSecid(c)).join(',');
      const url = 'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&secids=' +
        secids + '&fields=f2,f3,f4,f5,f6,f7,f8,f9,f12,f14,f15,f16,f17,f18,f20,f21,f23,f124&_=' + Date.now();
      /* 行情单独一个健康键：池子被熔断时，行情仍要能取到 */
      const raw = await N.emGate(() => N.retry(() => N.jsonp(url,
        { cbParam: 'cb', source: 'em-quote', timeout: 6000 }), 1));
      Object.assign(out, mapEMQuotes(raw && raw.data && raw.data.diff));
    }), 2);
    return out;
  }

  async function quotesSina(codes, fallbackMap) {
    const groups = batch(codes, 60);
    const result = {};
    await N.pool(groups.map((g) => async () => {
      const tx = g.map(txCode);
      const names = tx.map((c) => 'hq_str_' + c);
      const url = 'https://hq.sinajs.cn/list=' + tx.join(',') + '&_=' + Date.now();
      // 新浪需要 Referer 才返回数据；script 标签无法自定义头，因此在纯前端下成功率有限
      const got = await N.retry(() => N.vars(url, names, { charset: 'gbk', source: 'sina' }), 1);
      tx.forEach((c, i) => {
        const q = parseSina(got['hq_str_' + c], c.slice(2), (fallbackMap || {})[c.slice(2)]);
        if (q) result[q.code] = q;
      });
    }), 3);
    return result;
  }

  /**
   * 批量行情：腾讯优先，失败则新浪兜底（新浪缺换手/市值，用东财榜单缓存补齐）
   */
  /* 最近一次批量行情的主来源：'tencent' / 'eastmoney' / 'sina' / 'mixed'
     —— 界面靠它告诉用户「价格是谁给的」，而不是默默降级。 */
  let lastQuoteSrc = '';

  async function quotes(codes) {
    const list = (codes || []).map(plainCode).filter(Boolean);
    if (!list.length) return {};
    let out = {};
    try { out = await quotesTencent(list); } catch (e) { out = {}; }
    /* 腾讯失败（或返回 0 价）→ 东财 push2；东财再失败才试新浪。
       新浪在纯前端下基本拿不到（要 Referer），只作最后一道。 */
    const ok = (q) => q && q.price > 0;
    let missing = list.filter((c) => !ok(out[c]));
    if (missing.length) {
      try {
        Object.assign(out, await quotesEM(missing));
      } catch (e) { /* 继续 */ }
      missing = list.filter((c) => !ok(out[c]));
    }
    if (missing.length) {
      try {
        Object.assign(out, await quotesSina(missing));
      } catch (e) {}
    }

    const cnt = {};
    Object.keys(out).forEach(function (c) {
      const s2 = out[c] && out[c].src;
      if (s2) cnt[s2] = (cnt[s2] || 0) + 1;
    });
    const kinds = Object.keys(cnt);
    lastQuoteSrc = !kinds.length ? ''
      : kinds.length === 1 ? kinds[0]
        : cnt[kinds[0]] >= cnt[kinds[1]] * 4 ? kinds[0] : 'mixed';
    return out;
  }

  /* ---------------- 指数 ---------------- */
  const INDEXES = [
    { code: '000001', tx: 'sh000001', name: '上证指数' },
    { code: '399001', tx: 'sz399001', name: '深证成指' },
    { code: '399006', tx: 'sz399006', name: '创业板指' }
  ];

  async function indexQuotes() {
    return N.cached('idx', 8000, async () => {
      const names = INDEXES.map((i) => 'v_' + i.tx);
      const url = 'https://qt.gtimg.cn/q=' + INDEXES.map((i) => i.tx).join(',') + '&_=' + Date.now();
      const got = await N.retry(() => N.vars(url, names, { charset: 'gbk', source: 'tencent' }), 1);
      return INDEXES.map((i) => {
        const q = parseTencent(got['v_' + i.tx], i.code);
        return {
          code: i.code,
          name: i.name,
          price: q ? q.price : 0,
          pct: q ? q.pct : 0,
          time: q ? q.time : '',    // Preserve upstream clock; consumers must not invent a trading session.
          amount: q ? q.amount : 0,   // 上证/深证为对应市场成交额
          vol: q ? q.vol : 0
        };
      });
    });
  }

  /* ---------------- K 线（三级容灾） ----------------
   * 实测 web.ifzq.gtimg.cn 频繁请求后会返回反爬 HTML（script.onerror），
   * 而 proxy.finance.qq.com 走的是同一套 fqkline 接口但没被拦，所以放第一顺位；
   * 东财 push2his 支持 cb 回调，作为最后兜底。
   */
  /* 2026-11-26 实测：WAF 只拦了 proxy.finance 与 web.ifzq 这两个前缀，
     裸域 ifzq.gtimg.cn 仍然正常返回（甚至支持 _var=）。所以把它放到第一顺位，
     被拦的两个降为备用——将来解封也不用改代码，顺序在这里一眼可见。 */
  const KLINE_QQ_HOSTS = [
    'https://ifzq.gtimg.cn/appstock/app/fqkline/get',
    'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get',
    'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'
  ];

  /** 腾讯 K 线：unit = day / week / month */
  async function klineQQ(c, count, host, unit, timeout) {
    const varName = '_ybk' + Math.random().toString(36).slice(2, 9);
    const url = host + '?_var=' + varName + '&param=' + c + ',' + (unit || 'day') +
      ',,,' + count + ',qfq&_=' + Date.now();
    const raw = await N.pick(url, varName, { source: 'tencent', timeout: timeout || 2500 });
    return extractKline(raw, c, unit || 'day');
  }

  /** 东财 K 线 klt：101 日 / 102 周 / 103 月；klines 每行 "日期,开,收,高,低,量(手),额" */
  const EM_KLT = { day: 101, week: 102, month: 103 };

  async function klineEM(c, count, unit) {
    const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + emSecid(c) +
      '&fields1=f1,f2,f3,f4,f5&fields2=f51,f52,f53,f54,f55,f56,f57' +
      '&klt=' + (EM_KLT[unit] || 101) + '&fqt=1&end=20500101&lmt=' + count + '&_=' + Date.now();
    const raw = await N.emGate(() => N.retry(() => N.jsonp(url, { source: 'eastmoney' }), 1));
    const kl = raw && raw.data && raw.data.klines;
    if (!Array.isArray(kl)) return [];
    return kl.map((line) => {
      const p = String(line).split(',');
      return {
        date: p[0],
        open: U.num(p[1]),
        close: U.num(p[2]),
        high: U.num(p[3]),
        low: U.num(p[4]),
        vol: U.num(p[5])
      };
    }).filter((b) => b.close > 0);
  }

  /* ============================================================
   * 出口白名单（对应 Codex CLI 的「默认禁网 + 可信域名」机制）
   *
   * 规则：所有第三方请求的 URL 必须来自这张表。
   * tools/doc-lint.js 会扫描 www/js 里的 https:// 字面量，
   * 出现表外端点 = 构建失败——防止手滑接上未审计的数据源，
   * 也防止有人（或某次"优化"）把请求改到不可信的地址。
   * 加新数据源的正确姿势：先在这里登记（域名 + 用途），再写代码。
   * ============================================================ */
  const ENDPOINTS = {
    // 行情 / K 线
    'qt.gtimg.cn':            '腾讯实时行情（主源）',
    'proxy.finance.qq.com':   '腾讯 K 线 / 分时（备用，WAF 常拦）',
    'web.ifzq.gtimg.cn':      '腾讯 K 线（备用二，WAF 常拦）',
    'ifzq.gtimg.cn':          '腾讯 K 线（裸域，2026-11-26 实测可用）',
    'hq.sinajs.cn':           '新浪行情（需 Referer，纯前端下基本 403，仅最后兜底）',
    'push2his.eastmoney.com': '东财历史 K 线',
    'd.10jqka.com.cn':        '同花顺 K 线（日线，总龙兜底）',
    // 池子 / 板块 / 家数
    'push2ex.eastmoney.com':  '东财涨停池 / 跌停池 / 炸板池 / 涨跌分布',
    'push2.eastmoney.com':    '东财批量行情（兜底）与全市场榜单',
    'data.10jqka.com.cn':     '同花顺涨停池 / 连板天梯 / 概念板块 / 炸板池'
  };

  /* ---------------- 入口数据校验（Codex 式「明确告知」） ----------------
   * 解析层发现「字段缺失/类型不对」时不静默吞掉：计数 + 记录最近原因，
   * 数据源页可见。上游悄悄改字段名这类事故，从此有迹可循。 */
  let schemaFails = 0;
  let schemaLast = '';
  function schemaFail(where, why) {
    schemaFails++;
    schemaLast = where + ': ' + why;
  }
  function schemaStat() { return { fails: schemaFails, last: schemaLast }; }

  function checkedQuote(q,source) {
    const bad=why=>{schemaFail(source,why);return null;};
    if(!q||!/^\d{6}$/.test(q.code)||!Number.isFinite(q.price)||q.price<=0||!Number.isFinite(q.prev)||q.prev<=0)return bad('价格或昨收无效');
    for(const k of ['open','high','low','vol','amount'])if(!Number.isFinite(q[k])||q[k]<0)return bad(k+'数值无效');
    if(q.high>0&&q.low>0&&(q.high+ .005<Math.max(q.price,q.open)||q.low-.005>Math.min(q.price,q.open||q.price)||q.high<q.low))return bad('OHLC关系不一致');
    const calculated=(q.price/q.prev-1)*100;
    if(!Number.isFinite(q.pct)||Math.abs(q.pct-calculated)>.35)return bad('涨幅与现价昨收不一致');
    if(q.limitUp>0&&q.limitDown>0&&q.limitUp<q.limitDown)return bad('涨跌停边界顺序错误');
    return q;
  }

  /** 登记校验：任何新拼出的 URL 必须命中白名单域名，否则开发期就该炸 */
  function assertEndpoint(url) {
    const s = String(url);
    const match=/^https:\/\/([a-z0-9.-]+)(?=\/|\?|#|$)/i.exec(s);
    const host=match&&match[1].toLowerCase();
    if (!ENDPOINTS[host]) {
      throw new Error('未登记的出口端点: ' + s.slice(0, 60) +
        ' —— 请先加入 ENDPOINTS 白名单并写明用途');
    }
    return url;
  }

  const THS_KLINE = 'https://d.10jqka.com.cn/v6/line/';

  /**
   * 同花顺 K 线（日线）——真正独立的第三方源（2026-11-26 加）
   *
   * 背景：腾讯两家域名会一起被 WAF 拦（返回 waf.tencent 挑战页），东财 kline
   * 也会空返回，这时日/周/月线就全断了。新浪和网易的 K 线接口没有 CORS 头、
   * 也不支持 JSONP，WebView 里用不了——能不能"浏览器里拿到"和能不能 curl 到
   * 是两件事。同花顺 d.10jqka.com.cn 返回的是 `quotebridge_v6_line_xxx(...)`，
   * 属于可注入的调用式数据，是当前唯一可用的独立兜底。
   *
   * 它只给日线（周/月路径 502），周月由 E.aggregateBars 本地聚合。
   * 字段：日期,开,高,低,收,成交量,成交额,换手,?,?,?（11 列）
   */
  function klineTHS(c, unit, count) {
    const code = plainCode(c);
    const sym = 'hs_' + code;
    const need = count || KLINE_COUNT.day;
    const perUnit = unit === 'month' ? 22 : unit === 'week' ? 5 : 1;
    const daysNeed = need * perUnit;
    /* last.js 只有 140 根；周线最多补 1 年、月线补 2 年，避免请求爆炸 */
    let yearsBack = daysNeed <= 140 ? 0 : (daysNeed <= 500 ? 1 : 2);

    function parse(payload) {
      const rows = String((payload && payload.data) || '').split(';');
      const out = [];
      rows.forEach(function (r) {
        const p = r.split(',');
        if (p.length < 6) return;
        const d = p[0];
        if (d.length !== 8) return;
        const bar = {
          date: d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8),
          open: U.num(p[1]), high: U.num(p[2]), low: U.num(p[3]),
          close: U.num(p[4]), vol: U.num(p[5])
        };
        if (bar.close > 0 && bar.open > 0) out.push(bar);
      });
      return out;
    }

    function fetchLast() {
      return N.capture(THS_KLINE + sym + '/01/last.js',
        'quotebridge_v6_line_' + sym + '_01_last', { timeout: 2500 }).then(parse);
    }

    function fetchYear(y) {
      return N.capture(THS_KLINE + sym + '/01/' + y + '.js',
        'quotebridge_v6_line_' + sym + '_01_' + y, { timeout: 2500 }).then(parse)
        .catch(function () { return []; });
    }

    return fetchLast().then(function (last) {
      if (!last.length && !yearsBack) return [];
      const tasks = [];
      const thisYear = new Date().getFullYear();
      yearsBack = Math.min(yearsBack, thisYear - 1991);
      for (let i = 1; i <= yearsBack; i++) tasks.push(fetchYear(thisYear - i));

      return Promise.all(tasks).then(function (older) {
        const seen = {};
        const all = [];
        older.forEach(function (arr) {
          arr.forEach(function (b) { if (!seen[b.date]) { seen[b.date] = 1; all.push(b); } });
        });
        last.forEach(function (b) { if (!seen[b.date]) { seen[b.date] = 1; all.push(b); } });
        all.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
        /* sources 比 engine 先加载，这里必须走 YB.engine 而不能用局部别名 */
        const bars = unit === 'day' ? all : YB.engine.aggregateBars(all, unit);
        const out = bars.slice(-need);
        if (out.length) out.source = 'ths';
        return out;
      });
    });
  }

  const KLINE_COUNT = { day: 320, week: 160, month: 84 };

  /**
   * K 线（前复权）。unit = day / week / month
   * 依次尝试：腾讯 proxy → 腾讯 ifzq → 东财 push2his
   *
   * 磁盘缓存（stale-while-revalidate）：
   * 日线绝大部分是历史数据、不会变，每次开 App 重拉一次要 1.5 秒，
   * 而这 1.5 秒正好卡在首屏量能计算上。所以日/周/月线都落本地，
   * 有缓存就立即返回、同时后台静默刷新，下次打开即是新的。
   */
  /**
   * @param {Number} [minBars] 最少要多少根才算有效。给定时若磁盘缓存更短
   *   （旧版本只留 90 根），不用它、直接等新数据——总龙趋势窗口 120 根，
   *   拿 90 根去算会把起涨天数少算十几天。网络失败时才退回短缓存。
   */
  async function kline(code, unit, count, minBars) {
    const c = txCode(code);
    const u = unit === 'week' || unit === 'month' ? unit : 'day';
    const n = count || KLINE_COUNT[u];

    /* 取数策略（2026-11-26 改）：
     * 原来是「第一个非空就返回」——某源返回 1 根残缺 K 线也算成功，图就花了。
     * 现在要「足够长」才算成功（minBars 或 n 的六成，新股按实际给），
     * 都达不到就留最长的那份，而不是让用户看空白。
     * 每源独立超时 2.5s：一个源卡 9 秒会把整条链拖死。 */
    const need = minBars || Math.min(n, 20);

    const fresh = () => N.cached('k' + u + '_' + c + '_' + n, 60000, async () => {
      let best = null;
      const bun = u === 'day' ? bundleBars(c) : null;   // 本地快照只覆盖日线
      /* 在线段先接上 bundle 的更早历史，再参与「够不够长」的评判 */
      const take = (bars, src) => {
        if (!bars || !bars.length) return false;
        const merged = u === 'day' ? mergeBundleHead(bun, bars) : bars;
        if (!merged.length) return false;
        if (!best || merged.length > best.length) { best = merged; best.source = src; }
        return merged.length >= need;
      };
      for (let i = 0; i < KLINE_QQ_HOSTS.length; i++) {
        try { if (take(await klineQQ(c, n, KLINE_QQ_HOSTS[i], u), 'tencent')) return best; } catch (e) {}
      }
      try { if (take(await klineEM(c, n, u), 'eastmoney')) return best; } catch (e) {}
      try { if (take(await klineTHS(c, u, n), 'ths')) return best; } catch (e) {}
      /* 在线全挂：本地快照整段兜底（截至打包日的历史，宁可略旧也不给空白） */
      if (!best && bun && bun.length >= Math.min(need, 60)) {
        bun.source = 'bundle';
        return bun;
      }
      if (best) return best;
      throw new Error('K线获取失败: ' + c);
    });

    // 先初始化 fresh 再使用缓存快路，避免命中 bundle+disk 时触发 const 暂时性死区。
    if (u === 'day' && need >= 20) {
      const bun = bundleBars(c);
      const disk = readKlineDisk(c, u);
      if (bun && bun.length >= need && disk && disk.length >= 5 &&
          disk[disk.length - 1].date > bun[bun.length - 1].date) {
        const merged = mergeBundleHead(bun, disk);
        if (merged && merged.length >= need) {
          merged.source = 'bundle+disk';
          fresh().then((bars) => { if (bars && bars.length) writeKlineDisk(c, u, bars); })
            .catch(() => {});
          return merged;
        }
      }
    }

    const persisted = readKlineDisk(c, u);
    if (persisted && (!minBars || persisted.length >= minBars)) {
      fresh().then((bars) => { if (bars && bars.length) writeKlineDisk(c, u, bars); })
        .catch(() => {});
      return persisted;
    }

    try {
      const bars = await fresh();
      if (bars && bars.length) writeKlineDisk(c, u, bars);
      return bars;
    } catch (e) {
      if (persisted) return persisted;   // 网络不行就先用短缓存，有总比没有强
      throw e;
    }
  }

  /* 磁盘缓存保留根数。
     90 根对均线够用，但总龙趋势窗口是 120 根（engine.TREND_WINDOW）：
     只留 90 根会让缓存命中时「起涨天数」被截短（九阳 98 日 → 89 日），
     首屏与二次刷新报出两个不同的数。留 130 根给 120 窗口留出余量，
     单只多约 40 根 ≈ 2.5KB，只有看过的票才会落盘。 */
  const KLINE_DISK_KEEP = 130;

  /* ---------------- 本地日线快照（klines-bundle） ----------------
   * 打包时生成的全市场 130 根日线（见 tools/make-kline-bundle.js）。
   * 定位是「fail-closed 的最后一层」：历史是事实，不该因为网络丢失。
   * 用法有二：
   *   · 所有在线源失败时，整段返回（来源标 bundle）
   *   · 在线源返回的根数不足时，把 bundle 里更早的部分接在前面（合并） */
  let bundleDecoded = null;   // {code: bars[]}，解码一次常驻
  function bundleBars(c) {
    /* 指数必须挡掉:plainCode 会把 sh000001 剥成 000001,一旦平安银行
       (或任何同号股票)进了 bundle,指数序列就会接上一段股票日线
       (2026-11-28 审计发现的潜在串包)。bundle 只服务个股。 */
    if (/^(sh000|sz399)/i.test(String(c))) return null;
    /* 传入可能带市场前缀（sh600001），bundle 键是 6 位纯代码 */
    const code = plainCode(c);
    const B = window.KLINES_BUNDLE;
    if (!B || !B[code]) return null;
    if (!bundleDecoded) bundleDecoded = {};
    if (!bundleDecoded[code]) {
      bundleDecoded[code] = B[code].map(function (b) {
        /* 行格式（同花顺口径）：[date, open, high, low, close, vol] */
        return { date: b[0], open: +b[1], high: +b[2], low: +b[3],
          close: +b[4], vol: +b[5] };
      }).filter(function (b) { return b.close > 0; });
    }
    return bundleDecoded[code];
  }

  /** bundle 覆盖的全部代码（趋势门全扫用，2026-11-29） */
  function bundleCodes() {
    const B = window.KLINES_BUNDLE;
    return B ? Object.keys(B) : [];
  }

  /** bundle 的更早部分 + 在线段，按日期去重拼接 */
  function mergeBundleHead(base, live) {
    if (!base || !base.length || !live || !live.length) return live || base || null;
    const first = live[0].date;
    const head = base.filter(function (b) { return b.date < first; });
    return head.length ? head.concat(live) : live;
  }

  function readKlineDisk(c, u) {
    try {
      const rec = U.store.get('kline.' + u + '.' + c, null);
      if (!rec || !Array.isArray(rec.bars) || rec.bars.length < 6) return null;
      // 超过 3 天的缓存不再作为「立即返回」使用，避免长期停用后拿到过时数据
      if (Date.now() - (rec.at || 0) > 3 * 86400000) return null;
      return rec.bars;
    } catch (e) {
      return null;
    }
  }

  function writeKlineDisk(c, u, bars) {
    try {
      const tail = bars.length > KLINE_DISK_KEEP ? bars.slice(-KLINE_DISK_KEEP) : bars;
      U.store.set('kline.' + u + '.' + c, { at: Date.now(), bars: tail });
    } catch (e) { /* 配额满了就算了，不影响功能 */ }
  }

  /** 日K 快捷方式（波段扫描在用；minBars 见 kline） */
  function dayKline(code, count, minBars) {
    return kline(code, 'day', count, minBars);
  }

  // 独立轻量路径：不拼接本地股票快照，严格保留腾讯qfq字段来源。
  function alertSeries(code) {
    const c=txCode(code);
    return N.cached('alert-series-v1.'+c, 60000, async function () {
      let error;
      for (const host of KLINE_QQ_HOSTS.slice(0,2)) {
        try {
          const varName='_yba'+Math.random().toString(36).slice(2,9);
          const raw=await N.pick(host+'?_var='+varName+'&param='+c+',day,,,40,qfq&_='+Date.now(),varName,{source:'tencent',timeout:2500});
          const node=raw && raw.data && raw.data[c], rows=node && node.qfqday;
          // 指数没有复权项时允许day，个股不允许把裸价格假称qfq。
          const index=/^(sh000|sz399)/.test(c);
          if (!Array.isArray(rows) && !(index && Array.isArray(node && node.day))) throw Error('缺已确认复权字段');
          const bars=extractKline(raw,c,'day');
          if (bars.length<4) throw Error('日线不足');
          return { bars, code:c, source:'tencent', adjustment:index?'index':'qfq', observedAt:Date.now() };
        } catch(e) { error=e; }
      }
      throw error || Error('异动数据获取失败');
    });
  }

  function extractKline(raw, c, unit) {
    const u = unit || 'day';
    try {
      const node = raw && raw.data && raw.data[c];
      if (!node) return [];
      // 优先取 qfq 前缀的同周期字段，其次取裸字段，最后按后缀兜底
      let arr = node['qfq' + u] || node[u] || null;
      if (!Array.isArray(arr)) {
        const k = Object.keys(node).filter((x) => x.slice(-u.length) === u)[0];
        if (k) arr = node[k];
      }
      if (!Array.isArray(arr)) return [];
      return arr.map((r) => ({
        date: r[0],
        open: U.num(r[1]),
        close: U.num(r[2]),
        high: U.num(r[3]),
        low: U.num(r[4]),
        vol: U.num(r[5])   // 手
      })).filter((b) => b.close > 0);
    } catch (e) {
      return [];
    }
  }

  /* ---------------- 分时 ---------------- */

  /**
   * 当日分时。腾讯返回：
   *   data[code].data.data = ["0930 28.65 69051 197831115.00", ...]
   * 即「时间 价格 累计成交量(手) 累计成交额(元)」，最后一条通常是收盘快照。
   * 这里转成逐分钟增量，均价用 累计额 ÷ 累计量 计算（与软件口径一致）。
   */
  async function minuteData(code) {
    const c = txCode(code);
    return N.cached('min_' + c, 20000, async () => {
      const varName = '_ybm' + Math.random().toString(36).slice(2, 9);
      const url = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/minute/query?_var=' +
        varName + '&code=' + c + '&_=' + Date.now();
      const raw = await N.pick(url, varName, { source: 'tencent', timeout: 9000 });

      const node = raw && raw.data && raw.data[c];
      const arr = (node && node.data && node.data.data) || [];
      if (!Array.isArray(arr) || arr.length < 2) return null;

      const out = [];
      let lastVol = 0;
      let lastAmt = 0;

      for (let i = 0; i < arr.length; i++) {
        const p = String(arr[i]).split(/\s+/);
        if (p.length < 3) continue;
        const tm = p[0];
        if (!/^\d{4}$/.test(tm)) continue;
        const hh = +tm.slice(0, 2), mm = +tm.slice(2, 4);
        const price = +p[1];
        const cumVol = +p[2];
        const cumAmt = p[3] ? +p[3] : 0;
        if (!(price > 0)) continue;

        const vol = Math.max(0, cumVol - lastVol);
        const amt = Math.max(0, cumAmt - lastAmt);
        lastVol = cumVol;
        lastAmt = cumAmt;

        out.push({
          t: hh * 60 + mm,          // 分钟序号，9:30 = 570
          time: tm,
          price: price,
          vol: vol,                 // 当分钟成交量（手）
          cumVol: cumVol,
          amt: amt,
          cumAmt: cumAmt,
          // 均价：累计成交额 / 累计成交股数（手 × 100）
          avg: cumVol > 0 && cumAmt > 0 ? cumAmt / (cumVol * 100) : price
        });
      }

      const date = String(node && node.data && node.data.date || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
      out.date = date;
      return out.length ? out : null;
    });
  }

  /* ---------------- 东财涨停池系列 ---------------- */
  function emDate(d) { return d || U.todayStr(); }

  /**
   * 涨停池通用取数。ttl 分级：
   *  - 今日池随时在变（陆续封板）→ 60s
   *  - 昨日池是静态名单 → 10min（只用来取代码，涨跌幅另外实时拉）
   */
  async function poolApi(name, sort, date, ttl) {
    const d = emDate(date);
    const isHistory = d !== U.todayStr();

    // 历史池子是静态名单，收盘后永不再变：落本地，隔天打开直接秒读，
    // 省掉一次东财请求（昨日池是首屏必经的一环）。
    if (isHistory) {
      const saved = U.store.get('pool.' + name + '.' + d, null);
      if (saved && Array.isArray(saved) && saved.length) return saved;
      const pool = await poolApiRemote(name, sort, d, ttl);
      if (pool.length) {
        U.store.set('pool.' + name + '.' + d, pool);
        prunePoolDisk();
      }
      return pool;
    }
    return poolApiRemote(name, sort, d, ttl);
  }

  /** 只保留最近 6 个交易日的本地池子，避免占满配额 */
  function prunePoolDisk() {
    try {
      const today = U.todayStr();
      const keep = [];
      for (let i = 1; i <= 6; i++) keep.push(U.prevTradingDay(i));
      const keys = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.indexOf('yb.pool.') === 0) keys.push(k);
      }
      keys.forEach((k) => {
        const m = k.match(/\.(\d{8})$/);
        if (m && m[1] !== today && keep.indexOf(m[1]) < 0) {
          try { window.localStorage.removeItem(k); } catch (e) {}
        }
      });
    } catch (e) { /* 忽略 */ }
  }

  function poolApiRemote(name, sort, d, ttl) {
    return N.cached(name + '_' + d, ttl || 60000, async () => {
      const raw = await N.emGate(() => N.retry(() => N.jsonp(
        'https://push2ex.eastmoney.com/' + name +
        '?ut=' + EM_UT + '&dpt=wz.ztzt&Pageindex=0&pagesize=500&sort=' + sort +
        '&date=' + d + '&_=' + Date.now(),
        { source: 'eastmoney' }
      ), 2));
      return (raw && raw.data && raw.data.pool) || [];
    });
  }

  /* ---------------- 同花顺（备用源：东财限流/被墙时兜底） ----------------
   * 东财 push2ex 按 IP 限流，被限时整个 App 就没有涨停池。
   * data.10jqka.com.cn 的 dataapi 带 `Access-Control-Allow-Origin: *`，
   * WebView 可以直接 fetch（不需要 JSONP），只校验 UA（curl 默认 UA 会 403）。
   *
   * 能拿到的：涨停名单、连板高度（连板天梯）、炸板名单（thsBrokenPool，
   * 行情字段走腾讯批量报价）、概念题材（block_top，板块榜主口径 R-D0-07）、
   * 涨停/跌停/炸板家数（limit_up_pool 响应内嵌）。
   * 拿不到的：封单额、首封时间（由 block_top 的 first_limit_up_time 补）、
   * 跌停名单（同花顺涨停服务无此端点，只有家数——实测 limit_down_pool 404）、
   * 行业字段（由概念归属覆盖，未命中概念的票退东财行业/「其他」）。
   */
  const THS_BASE = 'https://data.10jqka.com.cn/dataapi/limit_up/';
  let thsMeta = null;        // {zt, dt, zb, at}

  function thsDate(date) { return String(date || '').replace(/-/g, ''); }

  function thsFetch(path, params) {
    if (typeof fetch !== 'function') return Promise.reject(new Error('no fetch'));
    /* 熔断期内直接短路：连败 3 次说明同花顺在限流，再发只是浪费首屏时间 */
    if (N.allow && !N.allow('ths')) return Promise.reject(new Error('source cooling: ths'));
    const url = assertEndpoint(THS_BASE + path + (params ? '?' + params : ''));
    const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = setTimeout(function () { if (ctl) ctl.abort(); }, 9000);
    return fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        if (!r.ok) throw new Error('THS HTTP ' + r.status);
        return r.json();
      })
      .then(function (j) {
        clearTimeout(timer);
        if (!j || j.status_code !== 0 || !j.data) throw new Error('THS bad payload');
        N.mark('ths', true);
        return j.data;
      })
      .catch(function (e) {
        clearTimeout(timer);
        N.mark('ths', false, e);
        throw e;
      });
  }

  /**
   * 同花顺概念板块（题材口径）。
   * block_top 给热门板块及其当日涨停样本，不是概念完整成分库，
   * 成分只有涨停股 —— 正好用来给涨停池打题材标签，把东财的「行业」换成「题材」。
   * days = 源提供的连续上榜天数，不代表连续最强或业务分类。
   */
  function thsBlocks(date) {
    const d = thsDate(date);
    const diskKey = 'ths.blocks.' + d;
    /* 历史日期是静态名单：落盘直读（同池子口径，冷启动省一次 2.1s 大响应） */
    if (date && d !== U.todayStr()) {
      const saved = U.store.get(diskKey, null);
      if (Array.isArray(saved) && saved.length) return Promise.resolve(saved);
    }
    return N.cached('ths_bk_' + d, 300000, function () {
      return thsFetch('block_top', 'filter=HS,GEM2STAR' + (d ? '&date=' + d : ''))
        .then(function (arr) {
          const list = (Array.isArray(arr) ? arr : []).map(function (b) {
            return {
              name: b.name, source: 'ths-block-top', scope: 'limit-up-sample',
              change: typeof b.change === 'number' && isFinite(b.change) ? b.change : null,
              asOf: (d || U.todayStr()).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
              observedAt: Date.now(),
              ztNum: U.num(b.limit_up_num),
              continuousNum: U.num(b.continuous_plate_num),
              high: b.high || '',
              days: U.num(b.days),
              codes: (b.stock_list || []).map(function (x) { return plainCode(x.code); }),
              /* 首封/最后封时间（unix 秒）。东财挂掉时这是唯一能算「主动性」的来源 —
                 没有它，总龙度里的主动性会退化成所有票同一个常数。 */
              stocks: (b.stock_list || []).map(function (x) {
                return {
                  code: plainCode(x.code),
                  first: U.num(x.first_limit_up_time),
                  last: U.num(x.last_limit_up_time)
                };
              })
            };
          });
          /* 落盘：历史日期永久（旧键随后清理），今日也存一份供失败兜底。
             2026-11-28 修复：这段原本写在 return 之后，永远不执行——
             历史概念不落盘、失败兜底读不到、旧键也不清理。 */
          if (list.length) {
            U.store.set(diskKey, list);
            for (let i = 8; i <= 40; i++) {
              const dt = new Date(Date.now() - i * 86400000);
              U.store.del('ths.blocks.' + U.dateStr(dt));
              U.store.del('ths.blocks.' + U.todayStr(dt));
            }
          }
          return list;
        })
        .catch(function (e) {
          /* 拉取失败：读今天的落盘兜底（宁可略旧，不给空白） */
          const saved = U.store.get(diskKey, null);
          if (Array.isArray(saved) && saved.length) {
            saved.stale = true;
            return saved;
          }
          throw e;
        });
    });
  }

  /**
   * 近 N 个交易日「涨停过」的票（2026-11-26）
   *
   * 为什么需要：总龙以前只在「今日涨停池 + 当日强势榜」里选。
   * 九阳今天没涨停就不在候选里——于是它前几个月 346% 的趋势、
   * 99 个交易日的走势，一条都用不上，系统只能从今天涨停的票里挑，
   * 挑出来的自然是「今天成交额最大的那只」。
   *
   * 这里从本地落盘的池子缓存（保留 6 个交易日）里取出近期涨停过的票，
   * 让「今天歇一天」的强势股继续有资格参评。
   */
  function recentZtCodes(days) {
    const N = days || 5;
    const out = {};
    /* 池子落盘键是紧凑日期（20261125），且条目有两种历史形态：
       东财原始（c/n/lbc/amount）与同花顺映射后（code/name/boards/amount）。
       之前只认映射形态、还用带横线的日期读键——两条都错，
       一条候选都读不出来，这就是「九阳进不了评选」的数据层原因。 */
    const today = U.todayStr();
    for (let i = 1; i <= N + 3; i++) {
      /* 键格式兼容：poolApi 写入用的是 prevTradingDay 的**紧凑日期**
         （20261126），历史版本写过带横线的——两种键都读，
         这里的键口径不一致曾让「近5日候选」在真机上恒为 0，
         九阳根本进不了总龙评选（2026-11-27 修复）。 */
      const dt = new Date(Date.now() - i * 86400000);
      const compact = U.todayStr(dt);
      const dashed = U.dateStr(dt);
      if (compact === today) continue;
      let arr = U.store.get('pool.getTopicZTPool.' + compact, null);
      if (!Array.isArray(arr)) arr = U.store.get('pool.getTopicZTPool.' + dashed, null);
      if (!Array.isArray(arr)) continue;
      arr.forEach(function (x) {
        if (!x) return;
        const code = plainCode(x.code || x.c);
        if (!code) return;
        const name = x.name || x.n || code;
        const boards = U.num(x.boards != null ? x.boards : x.lbc) || 1;
        const amount = U.num(x.amount) || 0;
        const cur = out[code];
        const lastDate = compact;
        if (!cur || boards > cur.boards) {
          out[code] = { code: code, name: name, boards: boards,
            lastDate: lastDate, amount: amount };
        }
      });
    }
    return Object.keys(out).map(function (k) { return out[k]; })
      .sort(function (a, b) {
        if (a.lastDate !== b.lastDate) return a.lastDate < b.lastDate ? 1 : -1;
        if (a.boards !== b.boards) return b.boards - a.boards;
        return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
      });
  }

  /**
   * 同花顺开板池原始名单（code/name）。thsBroken（代码集合）与
   * thsBrokenPool（结构化行）共用一次请求，避免兜底时双倍打接口。
   */
  function thsOpenRaw(date) {
    const d = thsDate(date);
    return N.cached('ths_zbraw_' + d, 60000, function () {
      return thsFetch('open_limit_pool', 'page=1&limit=200' + (d ? '&date=' + d : ''))
        .then(function (data) { return (data && data.info) || []; })
        .catch(function () { return []; });
    });
  }

  /**
   * 同花顺炸板池 → 今天开过板的代码集合。
   * 备用源拿不到「炸板次数」，但知道「炸没炸过」就够扣主动性了。
   */
  function thsBroken(date) {
    const d = thsDate(date);
    return thsOpenRaw(d).then(function (arr) {
      const set = {};
      arr.forEach(function (x) { set[plainCode(x.code)] = 1; });
      return set;
    });
  }

  /**
   * 同花顺炸板池 → 结构化行（与东财 brokenPool 同形，2026-11-28 加）。
   * 东财炸板池被限流时，尾盘分析（挑最弱三只看分时）与波段候选兜底
   * 不再拿到空池。开板名单只给 code/name，行情字段由腾讯批量报价补；
   * 东财的 lbc（炸板时连板高度）没有对应字段，置 0（炸板行不进板块评分）。
   */
  function thsBrokenPool(date) {
    return thsOpenRaw(thsDate(date)).then(function (arr) {
      if (!arr.length) return [];
      const codes = [];
      arr.forEach(function (x) {
        const c = plainCode(x.code);
        if (c) codes.push(c);
      });
      const chunks = [];
      for (let i = 0; i < codes.length; i += 50) chunks.push(codes.slice(i, i + 50));
      return Promise.all(chunks.map(function (cs) {
        return quotes(cs).catch(function () { return {}; });
      })).then(function (parts) {
        const quoted = {};
        parts.forEach(function (m) { Object.assign(quoted, m); });
        return arr.map(function (x) {
          const c = plainCode(x.code);
          const qq = quoted[c] || {};
          return {
            code: c,
            name: x.name,
            price: qq.price || 0,
            pct: qq.pct != null ? qq.pct : 0,
            amount: qq.amount || 0,
            floatCap: qq.floatCap || 0,
            turnover: qq.turnover || 0,
            boards: 0,
            industry: '其他',
            src: 'ths'
          };
        }).filter(function (x) { return !!x.code; });
      });
    });
  }

  /** 涨停/跌停/炸板家数（东财挂了情绪引擎还得有数） */
  function thsEnsureMeta(date) {
    const d = thsDate(date)||U.todayStr();
    if (thsMeta && thsMeta.date===d && Date.now()-thsMeta.at<60000) return Promise.resolve(thsMeta);
    return N.cached('ths_meta_'+d,60000,()=>thsFetch('limit_up_pool', 'page=1&limit=1&date=' + d)
      .then(function (data) {
        const lu = (data.limit_up_count || {}).today || {};
        const ld = (data.limit_down_count || {}).today || {};
        thsMeta = {
          zt: U.num(lu.num), dt: U.num(ld.num), zb: U.num(lu.open_num),
          at: Date.now(),date:d
        };
        return thsMeta;
      })
      .catch(function () { return null; }));
  }

  /**
   * 本地池子历史里查一只票（近 windowDays 个自然日）。
   * 键格式兼容两种历史形态：紧凑日期（poolApi 口径）与带横线（历史版本）。
   * 用途①：recentZtCodes 的近5日候选；用途②：同花顺池的连板结构重建——
   * 备用源丢掉的 stat（N天M板）从本地事实里拼回来（R-D0-05）。
   */
  function poolHistLookup(code, windowDays) {
    const today = U.todayStr();
    for (let i = 1; i <= windowDays; i++) {
      const dt = new Date(Date.now() - i * 86400000);
      const compact = U.todayStr(dt);
      const dashed = U.dateStr(dt);
      if (compact === today) continue;
      let arr = U.store.get('pool.getTopicZTPool.' + compact, null);
      if (!Array.isArray(arr)) arr = U.store.get('pool.getTopicZTPool.' + dashed, null);
      if (!Array.isArray(arr)) continue;
      for (let j = 0; j < arr.length; j++) {
        const x = arr[j];
        if (x && plainCode(x.code || x.c) === code) {
          return { daysAgo: i, boards: U.num(x.boards != null ? x.boards : x.lbc) || 1 };
        }
      }
    }
    return null;
  }

  /**
   * 同花顺池的连板结构重建（R-D0-05，2026-11-28）。
   * 备用源只给「连板天梯」的连续板数，stat（N天M板）恒空 → R-D0-02 的
   * 「非连续连板按节奏跟踪、不按孤板处理」在备用源池上永不触发，
   * 2天2板（中间歇过一天）的票会被当首板进黑名单④判断。
   * 重建口径（本地事实优先，推断只做分类不做精确数）：
   *   天梯在榜         → 连续板：stat = N天N板（boards = 天梯高度）
   *   昨日池续板       → 连板 +1：stat = (B+1)天(B+1)板
   *   历史池有缺口     → 非连续多板：stat = {days: 缺口+1, ct: 历史板+1}，
   *                      首板判定/黑名单④据此走「非连续」分支
   *   全无痕迹         → 真首板：stat 留空（走 boards==1 的旧口径）
   */
  function thsStatRebuild(c, ladderBoards) {
    if (ladderBoards) return { boards: ladderBoards, stat: { days: ladderBoards, ct: ladderBoards } };
    const hist = poolHistLookup(c, 10);
    if (hist && hist.daysAgo === 1) {
      const b = hist.boards + 1;
      return { boards: b, stat: { days: b, ct: b } };
    }
    if (hist) {
      return { boards: 1,
        stat: { days: Math.min(hist.daysAgo + 1, 10), ct: hist.boards + 1 } };
    }
    return { boards: 1, stat: null };
  }

  /**
   * 同花顺涨停池 → 与东财同结构。
   * boards 取「连板天梯」的 continue_num；不在天梯里的按 thsStatRebuild 重建。
   */
  function thsLimitUpPool(date) {
    const d = thsDate(date);
    /* 连板结构重建只对今日池生效：poolHistLookup 以「今天」为基准往回找，
       历史日期套用会拿错参照系（历史池是静态名单，stat 本就无人消费） */
    const isToday = !d || d === U.todayStr();
    const q = d ? '&date=' + d : '';
    /* limit 上限 200（超过直接 status_code:-1），所以按 page 翻，不靠一个超大 limit */
    const page = function (n) {
      return thsFetch('limit_up_pool', 'page=' + n + '&limit=200' + q);
    };
    return Promise.all([
      page(1),
      thsFetch('continuous_limit_up', 'filter=HS,GEM2STAR' + q).catch(function () { return null; })
    ]).then(function (r) {
      const data = r[0] || {};
      const first = data.info || [];
      const total = (data.page && data.page.total) || first.length;
      const pageCount = Math.min(5, Math.max(1, Math.ceil(total / 200)));
      const rest = Promise.all(Array.from({ length: pageCount - 1 }, function (_, i) {
        return page(i + 2).then(function (p2) { return p2.info || []; }).catch(function () { return []; });
      }));
      return rest.then(async function (pages) {
      const unique = {};
      [first].concat(pages).forEach(function (list) { list.forEach(function (x) { unique[plainCode(x.code)] = x; }); });
      // 历史页顺序会漂移；一次有界补取并去重，缺口留在coverage里。
      if (Object.keys(unique).length < total && total > 200) {
        const retry = await Promise.all(Array.from({ length: pageCount }, function (_, i) {
          return page(i + 1).then(function (p2) { return p2.info || []; }).catch(function () { return []; });
        }));
        retry.forEach(function (list) { list.forEach(function (x) { unique[plainCode(x.code)] = x; }); });
      }
      const info = Object.keys(unique).map(function (code) { return unique[code]; });
      if (!info.length) return [];

      const lu = (data.limit_up_count || {}).today || {};
      const ld = (data.limit_down_count || {}).today || {};
      thsMeta = { zt: U.num(lu.num), dt: U.num(ld.num), zb: U.num(lu.open_num), at: Date.now(),date:d||U.todayStr() };

      const board = {};
      (Array.isArray(r[1]) ? r[1] : []).forEach(function (lv) {
        (lv.code_list || []).forEach(function (x) {
          board[plainCode(x.code)] = U.num(x.continue_num || lv.height) || 1;
        });
      });

      const codes = info.map(function (x) { return plainCode(x.code); });
      /* 腾讯批量报价一次 50 只（145 只 → 3 批），并补齐成交额/换手/流通市值 */
      const chunks = [];
      for (let i = 0; i < codes.length; i += 50) chunks.push(codes.slice(i, i + 50));
      return Promise.all(chunks.map(function (cs) {
        return quotes(cs).catch(function () { return {}; });
      })).then(function (parts) {
        const quoted = {};
        parts.forEach(function (m) { Object.assign(quoted, m); });
        return info.map(function (x) {
          const c = plainCode(x.code);
          const qq = quoted[c] || {};
          const rebuilt = isToday
            ? thsStatRebuild(c, board[c] || 0)
            : { boards: board[c] || 1, stat: null };
          return {
            code: c,
            name: x.name,
            price: qq.price || 0,
            pct: qq.pct != null ? qq.pct : 0,
            prevClose: qq.prevClose || qq.prev || 0,
            open: qq.open || 0, high: qq.high || 0, low: qq.low || 0,
            limitUp: qq.limitUp || 0, limitDown: qq.limitDown || 0, time: qq.time || '',
            poolExpected: total, poolComplete: info.length === total,
            amount: qq.amount || 0,
            floatCap: qq.floatCap || 0,
            turnover: qq.turnover || 0,
            boards: rebuilt.boards,
            firstSeal: 0,        // 东财专有字段，备用源没有（block_top 补）
            lastSeal: 0,
            sealAmount: 0,
            breakTimes: 0,
            industry: '其他',     // 行业维度缺失（概念归属覆盖，见 R-D0-07/08）
            stat: rebuilt.stat,   // 连板结构从本地池子历史重建（R-D0-05）
            src: 'ths'
          };
        });
      });
      });
    });
  }

  /** 涨停池：c代码 m市场 n名称 p价格*1000 zdp涨幅 amount成交额 ltsz流通市值
   *  hs换手 lbc连板 fbt首次封板 lbt最后封板 fund封单额 zbc炸板次数 hybk行业 */
  /** 昨日涨停池：名单是静态的，缓存 10 分钟（涨跌幅另走腾讯实时行情） */
  async function limitUpPool(date) {
    const d = emDate(date);
    const isHistory = d !== U.todayStr();
    let pool = [];
    try {
      pool = await poolApi('getTopicZTPool', 'fbt:asc', date, isHistory ? 600000 : 60000);
    } catch (e) {
      pool = [];   // 东财被限流/被墙：走备用源，别让整页塌掉
    }

    if (!pool.length) {
      try {
        const alt = await N.cached('ths_zt_' + d, 60000, function () { return thsLimitUpPool(date); });
        if (alt && alt.length) {
          /* 落盘为紧凑键（与东财路径同键名），recentZtCodes 才能读到同花顺日的池子 */
          U.store.set('pool.getTopicZTPool.' + d, alt.map(function (x) {
            return { code: x.code, name: x.name, boards: x.boards, amount: x.amount };
          }));
          return alt;
        }
      } catch (e) { /* 备用源也不通，交给上层显示空态 */ }
      return [];
    }

    return pool.map((x) => {
      /* 历史池键可能由同花顺兜底写入（code/name/boards/amount），
         不能再按东财字段 (c/p) 映射，否则读回来是空代码、0 价格的垃圾行。 */
      if (x && !x.c && x.code) {
        return {
          code: plainCode(x.code), name: x.name || plainCode(x.code),
          price: U.num(x.price), pct: U.num(x.pct), amount: U.num(x.amount),
          floatCap: U.num(x.floatCap), turnover: U.num(x.turnover),
          boards: U.num(x.boards) || 1,
          firstSeal: U.num(x.firstSeal), lastSeal: U.num(x.lastSeal),
          sealAmount: U.num(x.sealAmount), breakTimes: U.num(x.breakTimes),
          industry: x.industry || '其他', stat: x.stat || null, market: U.num(x.market),
          poolExpected: pool.length, poolComplete: x.poolComplete !== false
        };
      }
      if (!x.c || !(U.num(x.p) > 0)) {
        schemaFail('东财涨停池', '条目缺代码或价格');
      }
      return {
      code: plainCode(x.c),
      name: x.n,
      price: U.num(x.p) / 1000,
      pct: U.num(x.zdp),
      amount: U.num(x.amount),
      floatCap: U.num(x.ltsz),
      turnover: U.num(x.hs),
      boards: U.num(x.lbc),        // 连板数
      firstSeal: U.num(x.fbt),     // HHMMSS
      lastSeal: U.num(x.lbt),
      sealAmount: U.num(x.fund),   // 封单额（元）
      breakTimes: U.num(x.zbc),    // 炸板次数
      industry: x.hybk || '其他',
      stat: x.zttj || null,        // {days, ct}
      market: U.num(x.m),
      poolExpected: pool.length, poolComplete: true
      };
    });
  }

  /** 跌停池 */
  async function limitDownPool(date) {
    const pool = await poolApi('getTopicDTPool', 'fund:asc', date);
    return pool.map((x) => ({
      code: plainCode(x.c),
      name: x.n,
      price: U.num(x.p) / 1000,
      pct: U.num(x.zdp),
      amount: U.num(x.amount),
      floatCap: U.num(x.ltsz),
      turnover: U.num(x.hs),
      boards: U.num(x.lbc),
      industry: x.hybk || '其他'
    }));
  }

  /** 炸板池。东财被限流时切同花顺开板池（code/name + 腾讯报价补字段） */
  async function brokenPool(date) {
    let pool = [];
    try {
      pool = await poolApi('getTopicZBPool', 'fbt:asc', date);
    } catch (e) {
      return thsBrokenPool(date);   // 同花顺也不通时返回 []，交给上层空态
    }
    /* 东财限流时可能返回 rc:0 但 data.pool 缺失（不是抛错）——空结果同样要兜底，
       否则 app 把「炸板 0 家」当成事实，封板率被算成满分、退潮票也不触发。 */
    if (!pool.length) return thsBrokenPool(date);
    return pool.map((x) => ({
      code: plainCode(x.c),
      name: x.n,
      price: U.num(x.p) / 1000,
      pct: U.num(x.zdp),
      amount: U.num(x.amount),
      floatCap: U.num(x.ltsz),
      turnover: U.num(x.hs),
      boards: U.num(x.lbc),
      industry: x.hybk || '其他'
    }));
  }

  /** 涨跌分布：fenbu 的 key 是涨跌幅整数档，'-11'/'-10' 为跌停区，'11'/'10' 为涨停区 */
  async function zdfenbu() {
    return N.cached('zdfb', 60000, async () => {
      try {
      const raw = await N.emGate(() => N.retry(() => N.jsonp(
        'https://push2ex.eastmoney.com/getTopicZDFenBu?ut=' + EM_UT +
        '&dpt=wz.ztzt&_=' + Date.now(),
        { source: 'eastmoney' }
      ), 2));
      const arr = (raw && raw.data && raw.data.fenbu) || [];
      let up = 0, down = 0, flat = 0, limitUp = 0, limitDown = 0;
      arr.forEach((o) => {
        Object.keys(o).forEach((k) => {
          const bucket = parseInt(k, 10);
          const cnt = U.num(o[k]);
          if (!isFinite(bucket)) return;
          if (bucket === 0) flat += cnt;
          else if (bucket > 0) { up += cnt; if (bucket >= 10) limitUp += cnt; }
          else { down += cnt; if (bucket <= -10) limitDown += cnt; }
        });
      });
      return { up, down, flat, limitUp, limitDown, zb: 0, total: up + down + flat };
      } catch (e) {
        /* 东财被限流：全市场涨跌分布拿不到，但涨停/跌停/炸板家数可以从
           同花顺信封补。涨跌家数留空 → 界面隐藏家数条、情绪按中性 0.5 处理。 */
        const m = await thsEnsureMeta();
        if (!m) throw e;
        return { up: 0, down: 0, flat: 0, limitUp: m.zt, limitDown: m.dt, zb: m.zb,
          total: 0, degraded: true };
      }
    });
  }

  /* ---------------- 东财全市场榜单（波段初筛 / 备用行情） ---------------- */
  /**
   * fid 排序字段：f3涨幅 f6成交额 f8换手 f10量比
   * 返回字段：f2价 f3涨幅 f6成交额 f8换手 f10量比 f12代码 f14名称 f20总市值 f21流通市值 f24 60日涨幅
   */
  async function emRank(opts) {
    const o = Object.assign({ fid: 'f6', pn: 1, pz: 100, po: 1 }, opts || {});
    const fields = o.fields || 'f2,f3,f6,f8,f10,f12,f14,f20,f21,f24';
    const url = 'https://push2.eastmoney.com/api/qt/clist/get?pn=' + o.pn + '&pz=' + o.pz +
      '&po=' + o.po + '&np=1&fltt=2&invt=2&fid=' + o.fid +
      '&fs=' + (o.fs || FS_ALL) +
      '&fields=' + fields + '&_=' + Date.now();
    // noGate：次要接口（如涨幅榜）不能占用主池的串行队列，
    // 否则被限流时会把涨停池、涨跌分布一起拖死。
    const run = () => N.retry(() => N.jsonp(url, { source: 'eastmoney' }), o.noGate ? 0 : 2);
    const raw = o.noGate ? await run() : await N.emGate(run);
    const diff = (raw && raw.data && raw.data.diff) || [];
    const list = (Array.isArray(diff) ? diff : Object.keys(diff).map((k) => diff[k]));
    return list.map((x) => ({
      code: plainCode(x.f12),
      name: x.f14,
      price: U.safeNum(x.f2),
      pct: U.safeNum(x.f3),
      amount: U.safeNum(x.f6),
      turnover: U.safeNum(x.f8),
      volRatio: U.safeNum(x.f10),
      totalCap: U.safeNum(x.f20),
      floatCap: U.safeNum(x.f21),
      pct60: U.safeNum(x.f24, NaN),
      industry: (x.f100 && x.f100 !== '-') ? x.f100 : ''
    }));
  }

  /**
   * 当日强势股榜（按涨幅降序）。
   * 用途：龙头不一定涨停——九阳股份这类行业龙头可能只涨 6%，
   * 但它成交额、换手远高于连板杂毛，仍是资金焦点。
   */
  let hotFailAt = 0;
  const HOT_COOLDOWN = 30 * 60 * 1000;   // 失败后 30 分钟内不再试
  const HOT_DISK_TTL = 15 * 60 * 1000;   // 本地强势股榜有效 15 分钟

  /** 同步读本地缓存的强势股榜：首屏龙头识别靠它，不等网络 */
  function hotPoolStale() {
    try {
      const rec = U.store.get('hot.disk', null);
      if (!rec || !Array.isArray(rec.list) || !rec.list.length) return null;
      if (Date.now() - (rec.at || 0) > HOT_DISK_TTL) return null;
      return rec.list;
    } catch (e) {
      return null;
    }
  }

  async function hotPool(limit) {
    const n = limit || 100;
    if (Date.now() - hotFailAt < HOT_COOLDOWN) return hotPoolStale() || [];

    return N.cached('hot_' + n, 60000, async () => {
      try {
        const list = await emRank({
          fid: 'f3', pn: 1, pz: n, po: 1, noGate: true,
          fields: 'f2,f3,f6,f8,f10,f12,f14,f20,f21,f100'
        });
        if (list && list.length) {
          try { U.store.set('hot.disk', { at: Date.now(), list: list }); } catch (e) {}
          return list;
        }
        hotFailAt = Date.now();
        return hotPoolStale() || [];
      } catch (e) {
        hotFailAt = Date.now();
        return hotPoolStale() || [];
      }
    });
  }

  YB.src = {
    INDEXES, FS_ALL, EM_UT,
    txCode, emSecid, plainCode,
    parseTencent, parseSina,
    quotes, quotesTencent, quotesSina,
    indexQuotes, kline, dayKline, alertSeries, klineTHS, quotesEM, mapEMQuotes, ENDPOINTS, assertEndpoint,
    quoteSrc: function () { return lastQuoteSrc; },
    bundleBars: bundleBars, bundleCodes: bundleCodes, mergeBundleHead: mergeBundleHead,
    schemaStat,
    limitUpPool, limitDownPool, brokenPool, zdfenbu, hotPool, hotPoolStale, minuteData,
    thsBlocks, thsBroken, thsBrokenPool, thsCounts: thsEnsureMeta, recentZtCodes,
    emRank
  };
})(window.YB);
