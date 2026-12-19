/* ============================================================
 * 野人量化 · 基础工具层
 * ============================================================ */
window.YB = window.YB || {};
window.YB.require = function (name, dependencies) {
  const missing = dependencies.filter(key => !window.YB[key]);
  if (missing.length) {
    const message=name + ' 缺少依赖：' + missing.join('、');
    try{const host=document.getElementById('view');if(host)host.textContent='应用资源未完整加载，请重新打开。'+message;}catch(e){}
    throw new Error(message);
  }
};

(function (YB) {
  'use strict';

  /* ---------- DOM ---------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  /* ---------- 数值 ---------- */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const clamp01 = (v) => clamp(v, 0, 1);
  /** 把 v 从 [a,b] 线性映射到 [0,1] 并裁剪 */
  const norm = (v, a, b) => clamp01((v - a) / (b - a));
  const num = (v, d) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : (d === undefined ? 0 : d);
  };
  /** 取字符串里第一个数字，东财有时返回 "-" */
  const safeNum = (v, d) => {
    if (v === '-' || v === '' || v == null) return d === undefined ? 0 : d;
    return num(v, d);
  };

  function fmtPct(v, digits) {
    const d = digits === undefined ? 2 : digits;
    if (!isFinite(v)) return '--';
    return (v > 0 ? '+' : '') + v.toFixed(d) + '%';
  }

  function fmtPrice(v) {
    if (!isFinite(v) || v <= 0) return '--';
    return v.toFixed(2);
  }

  /** 金额：输入单位为「元」 */
  function fmtAmount(yuan) {
    if (!isFinite(yuan) || yuan <= 0) return '--';
    const yi = yuan / 1e8;
    if (yi >= 10000) return (yi / 10000).toFixed(2) + '万亿';
    if (yi >= 1) return yi.toFixed(yi >= 100 ? 0 : 2) + '亿';
    const wan = yuan / 1e4;
    return wan.toFixed(0) + '万';
  }

  /** 成交量：输入单位为「手」 */
  function fmtVol(shou) {
    if (!isFinite(shou) || shou <= 0) return '--';
    if (shou >= 1e8) return (shou / 1e8).toFixed(2) + '亿手';
    if (shou >= 1e4) return (shou / 1e4).toFixed(shou >= 1e6 ? 0 : 1) + '万手';
    return shou.toFixed(0) + '手';
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function todayStr(d) {
    const t = d || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return t.getFullYear() + p(t.getMonth() + 1) + p(t.getDate());
  }

  function dateStr(d) {
    const t = d || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
  }

  /* ---------- 存储（localStorage 不可用时降级内存） ---------- */
  const memStore = {};
  const dirtyStore = new Set();  // 仅跟踪关键数据写盘失败；可重建缓存失败不算“丢失”。
  let quotaFreed = false;     // 曾因配额满而淘汰过旧缓存
  let quotaFailed = false;    // 淘汰后仍写不进去（真正的写失败）
  /* 只清理网络可重建的缓存。持仓、交割、自选、账本、参数和设置不在其中：
     配额再紧也不能拿用户数据换空间。 */
  const CACHE_PATTERNS = [
    /^kline\./,
    /^pool\./,
    /^ths\.blocks\./,
    /^snap\.market$/,
    /^swing\.cache$/,
    /^hot\.disk$/,
    /^conceptSticky$/,
    /^phase\.lock$/,
    /^leaderLock$/,
    /^risk\.anchors$/,
    /^closeRefresh$/,
    /^updateMeta$/
  ];

  function isCacheKey(key, opts) {
    if (opts && opts.cache === true) return true;
    if (opts && opts.cache === false) return false;
    return CACHE_PATTERNS.some(function (re) { return re.test(key); });
  }

  function isQuotaError(e) {
    const name = e && e.name || '';
    const msg = e && e.message || '';
    return name === 'QuotaExceededError' ||
      name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      /quota/i.test(msg);
  }

  /** 可重建缓存，按“对下一条结论的影响最小”排列。 */
  function cacheVictims(fullKey) {
    const groups = [
      /^yb\.kline\./,
      /^yb\.ths\.blocks\./,
      /^yb\.pool\./,
      /^yb\.snap\.market$/,
      /^yb\.swing\.cache$/,
      /^yb\.hot\.disk$/,
      /^yb\.conceptSticky$/,
      /^yb\.phase\.lock$/,
      /^yb\.leaderLock$/,
      /^yb\.risk\.anchors$/,
      /^yb\.closeRefresh$/,
      /^yb\.updateMeta$/
    ];
    const out = [];
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k !== fullKey && groups.some(function (re) { return re.test(k); })) {
          out.push(k);
        }
      }
    } catch (e) {
      return [];
    }
    return out.sort(function (a, b) {
      const ai = groups.findIndex(function (re) { return re.test(a); });
      const bi = groups.findIndex(function (re) { return re.test(b); });
      return ai - bi;
    });
  }

  /** 先直接写；仅遇到真实配额错误才逐项清理可重建缓存并重试。 */
  function writeAfterEviction(fullKey, raw) {
    const victims = cacheVictims(fullKey);
    for (let i = 0; i < victims.length; i++) {
      try {
        window.localStorage.removeItem(victims[i]);
        quotaFreed = true;
      } catch (e) {
        continue;
      }
      try {
        window.localStorage.setItem(fullKey, raw);
        return true;
      } catch (e) {
        if (!isQuotaError(e)) return false;
      }
    }
    return false;
  }

  function persistRaw(fullKey, raw) {
    try {
      window.localStorage.setItem(fullKey, raw);
      return true;
    } catch (e) {
      return isQuotaError(e) && writeAfterEviction(fullKey, raw);
    }
  }

  /** 键是否仍可读：只看存在性，不解析整份值（keys() 的调用方随后还会再 get）。 */
  function present(key) {
    const tx = batchState();
    if (tx && Object.prototype.hasOwnProperty.call(tx.values, key)) return true;
    if (tx && tx.remove.indexOf(key) >= 0) return false;
    if (dirtyStore.has(key)) return key in memStore;
    try { return window.localStorage.getItem('yb.' + key) != null; }
    catch (e) { return key in memStore; }
  }

  const BATCH_KEY = 'yb.pending-write.v1';
  let pendingBatch, batchLoaded = false;
  function batchState() {
    if (!batchLoaded) {
      batchLoaded = true;
      try {
        const tx=JSON.parse(window.localStorage.getItem(BATCH_KEY) || 'null');
        pendingBatch=tx && tx.values && typeof tx.values==='object' && !Array.isArray(tx.values) &&
          Array.isArray(tx.remove) && Object.keys(tx.values).concat(tx.remove).every(k=>typeof k==='string' && !/^(?:__proto__|prototype|constructor)$/.test(k)) ? tx : null;
      } catch (e) { pendingBatch = null; }
    }
    return pendingBatch;
  }
  function finishBatch() {
    const tx = batchState();
    if (!tx) return true;
    try {
      Object.keys(tx.values).forEach(key => {
        if (!persistRaw('yb.' + key, JSON.stringify(tx.values[key]))) {
          throw new Error('StorageBlocked');
        }
      });
      tx.remove.forEach(key => window.localStorage.removeItem('yb.' + key));
      if (!persistRaw(BATCH_KEY, '')) throw new Error('StorageBlocked');
      window.localStorage.removeItem(BATCH_KEY);
      pendingBatch = null; return true;
    } catch (e) { quotaFailed = true; return false; }
  }
  const store = {
    get(key, def) {
      const tx = batchState();
      if (tx && Object.prototype.hasOwnProperty.call(tx.values, key)) return tx.values[key];
      if (tx && tx.remove.indexOf(key) >= 0) return def;
      if (dirtyStore.has(key)) return key in memStore ? memStore[key] : def;
      try {
        const raw = window.localStorage.getItem('yb.' + key);
        if (raw == null) return def;
        return JSON.parse(raw);
      } catch (e) {
        return key in memStore ? memStore[key] : def;
      }
    },
    /**
     * 写盘。配额满时按“结论影响最小”淘汰旧 K 线、题材池、市场快照和派生
     * 状态后重试。缓存写失败不进入全局“未保存”提示；关键写入失败才记录，
     * 且持仓、交割、自选、账本、参数和设置永远不作为淘汰对象。
     */
    set(key, val, opts) {
      if (!finishBatch()) return false;
      const cacheOnly = isCacheKey(key, opts);
      memStore[key] = val;
      let raw;
      try {
        /* 调用方已经序列化过大对象时可直接传 raw，避免同样的 JSON 再造一次。 */
        raw = opts && typeof opts.raw === 'string' ? opts.raw : JSON.stringify(val);
      } catch (e) {
        if (!cacheOnly) {
          quotaFailed = true;
          dirtyStore.add(key);
        }
        return false;
      }
      if (persistRaw('yb.' + key, raw)) {
        dirtyStore.delete(key);
        return true;
      }
      if (!cacheOnly) {
        quotaFailed = true;
        dirtyStore.add(key);
      }
      return false;
    },
    quota() { return { freed: quotaFreed, failed: quotaFailed, pending: dirtyStore.size + (batchState() ? 1 : 0) }; },
    keys() {
      const keys = new Set(Object.keys(memStore));
      try { for (let i=0; i<window.localStorage.length; i++) {
        const k=window.localStorage.key(i); if (k && k.indexOf('yb.')===0 && k!==BATCH_KEY) keys.add(k.slice(3));
      } } catch(e) {}
      const tx=batchState(); if(tx){Object.keys(tx.values).forEach(k=>keys.add(k));tx.remove.forEach(k=>keys.delete(k));}
      return Array.from(keys).filter(present).sort();
    },
    batch(values, remove) {
      if (!finishBatch()) return false;
      let tx;
      try { tx = { values: JSON.parse(JSON.stringify(values)), remove: remove || [] }; }
      catch(e) { quotaFailed=true; return false; }
      if (!persistRaw(BATCH_KEY, JSON.stringify(tx))) { quotaFailed=true; return false; }
      pendingBatch=tx;
      Object.keys(tx.values).concat(tx.remove).forEach(k=>{delete memStore[k];dirtyStore.delete(k);});
      finishBatch();
      return true; // Durable intent is committed; reads use the complete overlay until checkpointing succeeds.
    },
    recover: finishBatch,
    del(key, opts) {
      if (!finishBatch()) return false;
      const cacheOnly = isCacheKey(key, opts);
      delete memStore[key];
      try {
        window.localStorage.removeItem('yb.' + key);
        dirtyStore.delete(key);
      } catch (e) {
        if (cacheOnly) dirtyStore.delete(key);
        else dirtyStore.add(key);
      }
    }
  };

  /* Track top-level state changes and reject obsolete async responses without a framework. */
  function createState(initial) {
    const trace=[], tokens={}; let revision=0, epoch=0;
    const value=new Proxy(initial,{set(target,key,next){
      if(target[key]!==next){target[key]=next;trace.push({revision:++revision,key:String(key),at:Date.now()});if(trace.length>32)trace.shift();}
      return true;
    }});
    return { value, commit(patch){Object.assign(value,patch);},
      begin(scope){const n=tokens[scope]=(tokens[scope]||0)+1,e=epoch;return ()=>epoch===e&&tokens[scope]===n;},
      invalidate(){epoch++;}, version(){return epoch;}, trace(){return trace.slice();} };
  }
  const errors=[];
  function clearData(){
    if(!finishBatch())return false;
    const keys=store.keys();
    try{keys.forEach(k=>window.localStorage.removeItem('yb.'+k));window.localStorage.removeItem(BATCH_KEY);}
    catch(e){reportError('重置存储',e);return false;}
    Object.keys(memStore).forEach(k=>delete memStore[k]);dirtyStore.clear();pendingBatch=null;return true;
  }
  function reportError(where,error) {
    errors.push({at:Date.now(),where,message:String(error && error.message || error || '未知错误').slice(0,240)});
    if(errors.length>12)errors.shift();
    try{if(YB.ui&&YB.ui.toast&&Date.now()-(reportError.lastAt||0)>5000){reportError.lastAt=Date.now();YB.ui.toast('操作未完成，可重试或到导出与备份保存数据');}}catch(e){}
    return errors[errors.length-1];
  }
  if(window.addEventListener){
    window.addEventListener('error',e=>{if(e.error)reportError('运行',e.error);});
    window.addEventListener('unhandledrejection',e=>reportError('异步任务',e.reason));
  }

  /* ---------- 主题 ---------- */
  const Theme = {
    KEY: 'theme',
    current: 'dark',
    init() {
      const saved = store.get(this.KEY, 'auto');
      this.apply(saved);
      try {
        const mq = window.matchMedia('(prefers-color-scheme: light)');
        const onChange = () => {
          if (store.get(this.KEY, 'auto') === 'auto') this.apply('auto');
        };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
      } catch (e) {}
    },
    resolved(pref) {
      const p = pref || store.get(this.KEY, 'auto');
      if (p === 'light' || p === 'dark') return p;
      try {
        return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
      } catch (e) {
        return 'dark';
      }
    },
    apply(pref) {
      const r = this.resolved(pref);
      this.current = r;
      document.documentElement.setAttribute('data-theme', r);
      const bg = r === 'light' ? '#f4f6f8' : '#0b0d10';
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', bg);
      // 同步 Android 原生状态栏（APK 外壳注入的桥；浏览器里不存在，忽略即可）
      try {
        if (window.AndroidBridge && window.AndroidBridge.setTheme) {
          window.AndroidBridge.setTheme(bg);
        }
      } catch (e) {}
      document.dispatchEvent(new CustomEvent('yb:theme', { detail: r }));
    },
    set(pref) {
      store.set(this.KEY, pref);
      this.apply(pref);
    },
    get() { return store.get(this.KEY, 'auto'); }
  };

  /* ---------- 市场时段 ---------- */
  function marketState(now) {
    const d = now || new Date();
    const day = d.getDay();
    if (day === 0 || day === 6) return 'closed';
    const m = d.getHours() * 60 + d.getMinutes();
    if (m < 9 * 60 + 15) return 'pre';
    if (m < 9 * 60 + 30) return 'auction';
    if (m < 11 * 60 + 30) return 'open';
    if (m < 13 * 60) return 'lunch';
    if (m < 15 * 60) return 'open';
    return 'closed';
  }

  /** 是否处于盘中（决定自动刷新） */
  function isTrading() {
    const s = marketState();
    return s === 'open' || s === 'auction';
  }

  /* ---------- 其他 ---------- */
  function debounce(fn, ms) {
    let t;
    return function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(self, args), ms);
    };
  }

  /** 上一交易日（简单回退，不处理长假，仅用于东财池接口的日期参数） */
  function prevTradingDay(offset) {
    const d = new Date();
    let n = offset === undefined ? 1 : offset;
    while (n > 0) {
      d.setDate(d.getDate() - 1);
      if (d.getDay() !== 0 && d.getDay() !== 6) n--;
    }
    return todayStr(d);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  /** 涨跌配色 class */
  function pctClass(v) {
    if (!isFinite(v) || Math.abs(v) < 0.005) return 'flat';
    return v > 0 ? 'up' : 'down';
  }

  YB.util = {
    $, $$, el,
    clamp, clamp01, norm, num, safeNum,
    fmtPct, fmtPrice, fmtAmount, fmtVol, fmtTime,
    todayStr, dateStr, prevTradingDay,
    store, Theme, createState, reportError, errors, clearData,
    marketState, isTrading,
    debounce, escapeHtml, pctClass
  };
})(window.YB);
