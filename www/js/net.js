/* ============================================================
 * 野人量化 · 网络层
 * 部分行情接口缺少CORS头，使用隔离iframe加载JSONP/变量响应。
 * 沙箱不授予同源权限，供应商脚本不在保存持仓的主页面执行。
 * 同时负责：超时、重试、内存缓存、数据源健康度统计。
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("net",["util"]);

  let seq = 0;

  /** 数据源健康度：{ name: {ok, fail, lastError, lastAt} } */
  const health = {};

  /**
   * 熔断器：只给「会限流」的源用（东财、同花顺）。
   *
   * 为什么需要：原来东财被限流时，每 30 秒的自动刷新会重试 5 个池子 × 2 次退避，
   * 期间首屏全被这些注定失败的请求占着。熔断之后连败 3 次就冷却 60 秒，
   * 请求直接短路，让上层立刻走兜底，而不是干等。
   *
   * 注意：腾讯/新浪不接熔断。它们是长连接型的高可用源，把偶发的 3 次超时
   * 判成「坏了」会让整个 App 60 秒没有行情，代价远大于收益。
   */
  const BREAK_SOURCES = { eastmoney: 1, ths: 1 };
  const BREAK_N = 3;
  const BREAK_MS = 60000;
  const breaker = {};

  function breakerOf(name) {
    return breaker[name] || (breaker[name] = { streak: 0, until: 0 });
  }

  /** 现在允许发请求吗（冷却期内为 false） */
  function allow(name) {
    if (!BREAK_SOURCES[name]) return true;
    const b = breakerOf(name);
    if (!b.until) return true;
    if (Date.now() >= b.until) {          // 冷却结束：放一次试探（half-open）
      b.until = 0;
      return true;
    }
    return false;
  }

  function breakerState(name) {
    const b = breaker[name];
    if (!b || !b.until) return { open: false, leftMs: 0, streak: b ? b.streak : 0 };
    const left = b.until - Date.now();
    if (left <= 0) return { open: false, leftMs: 0, streak: 0 };
    return { open: true, leftMs: left, streak: b.streak };
  }

  function mark(name, ok, err) {
    const h = health[name] || (health[name] = { ok: 0, fail: 0, lastError: '', lastAt: 0 });
    if (ok) h.ok++; else { h.fail++; h.lastError = String(err && err.message || err || ''); }
    h.lastAt = Date.now();

    if (BREAK_SOURCES[name]) {
      const b = breakerOf(name);
      if (ok) { b.streak = 0; b.until = 0; }
      else {
        b.streak++;
        if (b.streak >= BREAK_N && !b.until) b.until = Date.now() + BREAK_MS;
      }
    }
    return h;
  }

  /* Keep executable provider responses outside the page that stores portfolio data. */
  function sandboxRequest(url,names,callbackName,o){
    if(!/^https:\/\//.test(url))throw Error('仅允许HTTPS脚本');
    if(!o.manifest)YB.src.assertEndpoint(url);
    return new Promise((resolve,reject)=>{
      const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');
      frame.setAttribute('aria-hidden','true');frame.style.display='none';
      const id='market-'+(++seq)+'-'+Math.random().toString(36).slice(2),config=JSON.stringify({url,names,callbackName,id}).replace(/</g,'\\u003c');
      let settled=false;
      const finish=(error,data)=>{if(settled)return;settled=true;clearTimeout(timer);window.removeEventListener('message',receive);
        try{frame.parentNode&&frame.parentNode.removeChild(frame);}catch(e){}error?reject(error):resolve(data);};
      const receive=e=>{if(e.source!==frame.contentWindow||!e.data||e.data.id!==id)return;
        e.data.error?finish(Error(e.data.error)):finish(null,e.data.values);};
      const timer=setTimeout(()=>finish(Error('timeout')),o.timeout||9000);window.addEventListener('message',receive);
      frame.srcdoc='<meta charset="utf-8"><script>const cfg='+config+';let sent=false;function send(error,values){if(sent)return;sent=true;parent.postMessage({id:cfg.id,error,values},"*");}'+
        'if(cfg.callbackName)window[cfg.callbackName]=value=>send("",{[cfg.callbackName]:value});'+
        'const script=document.createElement("script");script.charset='+JSON.stringify(o.charset||'utf-8')+';script.src=cfg.url;'+
        'script.onerror=()=>send("script load failed");script.onload=()=>{if(cfg.callbackName){if(!sent)send("no callback");return;}const values={};cfg.names.forEach(k=>{if(window[k]!==undefined)values[k]=window[k];});send("",values);};document.head.appendChild(script);<\/script>';
      (document.body||document.head).appendChild(frame);
    });
  }
  function request(url,names,callback,opts){
    const o=Object.assign({timeout:9000,source:'tencent'},opts||{});
    if(!allow(o.source))return Promise.reject(new Error('source cooling: '+o.source));
    return Promise.resolve().then(()=>{
      if(typeof document.createElement('iframe').srcdoc!=='string')throw Error('当前WebView不支持隔离行情请求，请升级系统WebView');
      return sandboxRequest(url,names,callback,o);
    }).then(values=>{if(!Object.keys(values||{}).length)throw Error('no vars');mark(o.source,true);return values;})
      .catch(error=>{mark(o.source,false,error);throw error;});
  }
  function jsonp(url,opts){
    const o=Object.assign({cbParam:'cb',source:'eastmoney'},opts||{});
    const name='__ybjp'+(++seq)+'_'+Math.random().toString(36).slice(2,12);
    return request(url+(url.includes('?')?'&':'?')+o.cbParam+'='+name,[],name,o).then(values=>values[name]);
  }
  function vars(url,names,opts){return request(url,names,null,Object.assign({charset:'gbk'},opts||{}));}
  function capture(url,name,opts){return request(url,[],name,Object.assign({timeout:6000,source:'ths'},opts||{})).then(values=>values[name]);}
  function pick(url,name,opts){return request(url,[name],null,opts).then(values=>values[name]);}

  /* ---------- 缓存 ---------- */
  const cache = new Map();
  const cacheStats = { hit: 0, miss: 0 };
  function cached(key, ttl, producer) {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && now - hit.at < ttl) { cacheStats.hit++; return hit.p; }
    cacheStats.miss++;
    /* 慢请求可能在 TTL 过期后才返回；只有仍持有该条目的那次请求才能写入或删除，
       否则旧结果会覆盖后来已经刷新的新值，或旧失败把新请求的在飞缓存删掉。 */
    const entry = { at: now, p: null };
    const p = Promise.resolve().then(producer).then(
      (v) => { if (cache.get(key) === entry) cache.set(key, { at: Date.now(), p: Promise.resolve(v) }); return v; },
      (e) => { if (cache.get(key) === entry) cache.delete(key); throw e; }
    );
    entry.p = p;
    cache.set(key, entry);
    return p;
  }
  function clearCache(prefix) {
    if (!prefix) { cache.clear(); return; }
    Array.from(cache.keys()).forEach((k) => { if (k.indexOf(prefix) === 0) cache.delete(k); });
  }

  /** 简单重试包装 */
  async function retry(fn, times) {
    const max = times == null ? 2 : times;
    const BACKOFF = [350, 900, 1800];
    let last;
    for (let i = 0; i <= max; i++) {
      try { return await fn(i); } catch (e) { last = e; if (i < max) await sleep(BACKOFF[Math.min(i, 2)]); }
    }
    throw last;
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  /**
   * 东财请求闸门：错峰并发。
   *
   * 早期是完全串行（GAP 380ms），5 个池子就要 1.9 秒，光排队就吃掉首屏。
   * 实测东财能承受 3 个并发（各 500ms 正常返回），真正触发限流的是
   * 「密集连发」而不是并发本身。所以改成：
   *   同时最多 3 个在飞 + 每次发起至少间隔 150ms
   * 5 个请求从 ~1.9s 降到 ~0.8s，稳定性不受影响。
   */
  const GAP = 150;
  const EM_MAX = 3;
  let lastAt = 0;
  let emRunning = 0;
  const emQueue = [];

  /* 自适应降速：连续失败说明已经在限流，这时继续并发只会更糟。
     失败 2 次后退回「单并发 + 400ms 间隔」，成功一次即恢复。 */
  let emFailStreak = 0;

  function pumpEm() {
    const maxC = emFailStreak >= 2 ? 1 : EM_MAX;
    const gap = emFailStreak >= 2 ? 400 : GAP;

    while (emRunning < maxC && emQueue.length) {
      const task = emQueue.shift();
      // 按「发起时刻」排队错峰，而不是等上一个返回
      const now = Date.now();
      const wait = Math.max(0, lastAt - now);
      lastAt = Math.max(now, lastAt) + gap;
      emRunning++;
      const fire = () => Promise.resolve().then(task.fn).then(
        (v) => {
          emRunning--; emFailStreak = 0;
          task.resolve(v); pumpEm();
        },
        (e) => {
          emRunning--; emFailStreak++;
          task.reject(e); pumpEm();
        }
      );
      if (wait > 0) sleep(wait).then(fire);
      else fire();
    }
  }

  function emGate(fn) {
    return new Promise((resolve, reject) => {
      emQueue.push({ fn: fn, resolve: resolve, reject: reject });
      pumpEm();
    });
  }

  /** 并发池 */
  async function pool(tasks, limit, onProgress) {
    const results = new Array(tasks.length);
    let idx = 0, done = 0;
    const n = Math.max(1, Math.min(limit || 8, tasks.length));
    async function worker() {
      while (true) {
        const i = idx++;
        if (i >= tasks.length) return;
        try { results[i] = await tasks[i](); }
        catch (e) { results[i] = { __error: e }; }
        done++;
        if (onProgress) onProgress(done, tasks.length);
      }
    }
    await Promise.all(Array.from({ length: n }, worker));
    return results;
  }

  /** 缓存现状：给「行情与数据源」页用，避免只能靠猜 */
  function cacheInfo() {
    const keys = Array.from(cache.keys());
    const total = cacheStats.hit + cacheStats.miss;
    return {
      entries: keys.length,
      hit: cacheStats.hit,
      miss: cacheStats.miss,
      hitRate: total ? cacheStats.hit / total : null,
      keys: keys.slice(0, 40)
    };
  }

  YB.net = {
    jsonp, vars, pick, capture, cached, clearCache, retry, sleep, pool, emGate,
    manifest:(url,timeout)=>request(url,['YB_UPDATE'],null,{source:'update',timeout:timeout||7000,manifest:true}).then(v=>v.YB_UPDATE),
    health, mark, allow, breakerState, cacheInfo
  };
})(window.YB);
