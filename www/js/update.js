/* ============================================================
 * 野人量化 · 更新检查
 *
 * 三个约束决定了这里的做法：
 *
 * 1) 页面是 file://（WebView 加载 assets）。file:// 发 fetch 到 https
 *    属于跨域，会被拦。所以清单用 <script> 注入取，和 net.js 拉行情
 *    是同一套思路——script 标签不受 CORS 限制。
 *
 * 2) GitHub 在国内时通时不通。单一源不可靠，所以同时打多个镜像。
 *    实测过：cdn.jsdelivr.net 国内直连不通，fastly/gcore 通；
 *    ghfast.top 不通，ghproxy.net 通。不并行就一定会有人用不了。
 *
 * 3) jsDelivr 不代理 .apk（301 回 raw，国内到不了），但代理 .js。
 *    所以安装包在仓库里另存一份 `.apk.js` 副本，放在带版本号的目录里
 *    ——路径随版本变化，天然没有 CDN 缓存问题。
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("update",["util","net"]);

  /* 改仓库名只需改这一行 */
  var REPO = 'Hongred04/yeren-tide';

  /**
   * 源按「实测国内可达性」与「时效性」排序。
   *
   * 第一个是 GitHub 的 `releases/latest/download/<文件>` —— 固定路径，
   * 由 GitHub 实时解析到最新那个 release。release 资产是 immutable 的，
   * 所以这条路上的内容永远是对的，不存在「刚发版却拿到旧清单」。
   *
   * 其余是仓库文件的镜像。它们有缓存：jsDelivr 对分支引用缓存 12 小时，
   * raw 约 5 分钟。所以只能当备胎，靠「取版本号最大的一份」来纠偏。
   *
   * packCdn=true 表示该源只代理前端资源，取安装包要走仓库里的 .apk.js 副本
   * （jsDelivr 看到 .apk 会 301 回 raw，国内到不了）。
   */
  var GH_LATEST = 'https://ghproxy.net/https://github.com/' + REPO + '/releases/latest/download/';
  var RAW = 'https://raw.githubusercontent.com/' + REPO + '/main/';

  var SOURCES = [
    /* Gitee 的 raw 有两个硬限制：.js 以 text/plain 下发且带 nosniff，
       <script> 会被浏览器直接拒绝；但它不拦 XHR（WebView 已开
       setAllowUniversalAccessFromFileURLs）。所以这条源取 update.json。 */
    { id: 'gitee', base: 'https://gitee.com/xbcla/the-wildmans-strategy/raw/main/',
      meta: 'dist/update.json', pack: 'dist/yeren-quant.apk', json: true },
    { id: 'release', base: GH_LATEST, meta: 'update.js', pack: 'yeren-quant.apk' },
    { id: 'fastly', base: 'https://fastly.jsdelivr.net/gh/' + REPO + '@main/', meta: 'dist/update.js', packCdn: true },
    { id: 'gcore', base: 'https://gcore.jsdelivr.net/gh/' + REPO + '@main/', meta: 'dist/update.js', packCdn: true },
    { id: 'ghproxy', base: 'https://ghproxy.net/https://raw.githubusercontent.com/' + REPO + '/main/', meta: 'dist/update.js', pack: 'dist/yeren-quant.apk' },
    { id: 'ghfast', base: 'https://ghfast.top/https://raw.githubusercontent.com/' + REPO + '/main/', meta: 'dist/update.js', pack: 'dist/yeren-quant.apk' },
    { id: 'jsdelivr', base: 'https://cdn.jsdelivr.net/gh/' + REPO + '@main/', meta: 'dist/update.js', packCdn: true },
    { id: 'raw', base: RAW, meta: 'dist/update.js', pack: 'dist/yeren-quant.apk' }
  ];

  /* ---------------- 自定义更新通道 ----------------
   * GitHub 在国内时通时不通，内置的七个源又都指向 GitHub。
   * 允许用户填一个任意 HTTPS 静态目录（对象存储 / Gitee raw / 自建 Nginx），
   * 目录下放 tools/make_dist.py --selfhost 生成的三个文件即可。
   * 换渠道不用重新打包：地址存在本机，改完点一次「检查更新」就生效。
   */
  var BASE_KEY = 'updateBase';

  /** 只接受 https 目录地址；补结尾斜杠。非法输入返回空串（= 用内置源） */
  function normBase(raw) {
    var v = String(raw == null ? '' : raw).trim();
    if (!v) return '';
    if (!/^https:\/\/[^\s]+$/i.test(v)) return '';
    if (!/\/$/.test(v)) v += '/';
    return v;
  }

  function savedBase() {
    try { return normBase(YB.util.store.get(BASE_KEY, '')); } catch (e) { return ''; }
  }

  /* 自建目录可能是对象存储（.js 正常 MIME，script 可取），也可能是 Gitee
     这类 text/plain 的 raw（只能 XHR）。两条都挂上，哪条通用哪条。 */
  function customSources(base) {
    return [
      { id: 'custom-js', base: base, meta: 'update.js', pack: 'yeren-quant.apk' },
      { id: 'custom-json', base: base, meta: 'update.json', pack: 'yeren-quant.apk', json: true }
    ];
  }

  var APK_PATH = 'dist/yeren-quant.apk';
  var PAGE_URL = 'https://github.com/' + REPO + '/releases/latest';


  /* 自定义通道排第一：用户既然填了，就是他当下最信的源 */
  /* 就地插入，保证 YB.update.sources 的引用始终有效 */
  function prependCustom(base) {
    var arr = customSources(base);
    for (var i = arr.length - 1; i >= 0; i--) SOURCES.unshift(arr[i]);
  }

  if (savedBase()) {
    prependCustom(savedBase());
  }

  /**
   * 改完地址后重建源列表（就地改，保持 YB.update.sources 的引用有效）。
   * 同时清掉 6 小时清单缓存，否则刚切通道还按旧缓存判「已是最新」。
   */
  function reloadSources() {
    var b = savedBase();
    for (var i = SOURCES.length - 1; i >= 0; i--) {
      if (/^custom/.test(SOURCES[i].id)) SOURCES.splice(i, 1);
    }
    if (b) prependCustom(b);
    try { YB.util.store.del(CACHE_KEY); } catch (e) {}
    return b;
  }

  var CACHE_KEY = 'updateMeta';
  var CACHE_TTL = 6 * 3600 * 1000;

  /* ---------------- 当前版本 ---------------- */

  /**
   * 版本以 AndroidManifest 为唯一真源，运行时从原生读。
   * 网页预览没有 Bridge，用下面这个兜底值（build 脚本会同步）。
   */
  var FALLBACK = { code: 67, name: '1.2.48' };

  function current() {
    try {
      var b = window.AndroidBridge;
      if (b && b.versionName) {
        var name = String(b.versionName() || '');
        var code = parseInt(b.versionCode(), 10);
        if (name) return { name: name, code: isNaN(code) ? 0 : code };
      }
    } catch (e) { /* 非原生环境 */ }
    return { name: FALLBACK.name, code: FALLBACK.code };
  }

  function hasNative() {
    try {
      return !!(window.AndroidBridge && window.AndroidBridge.installUpdate);
    } catch (e) { return false; }
  }

  /* ---------------- 取清单 ---------------- */

  /** XHR 取 JSON 清单：Gitee 这类 text/plain + nosniff 的宿主只能用这条 */
  function jsonOne(url, timeout) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      var done = false;
      function fin(ok, v) {
        if (done) return;
        done = true;
        if (ok) resolve(v); else reject(v instanceof Error ? v : new Error(String(v)));
      }
      try {
        x.open('GET', url, true);
        x.timeout = timeout || 7000;
        x.onload = function () {
          if (x.status < 200 || x.status >= 300) return fin(false, new Error('http ' + x.status));
          var d = null;
          try { d = JSON.parse(x.responseText); } catch (e) { return fin(false, new Error('bad json')); }
          if (!d || !d.versionCode) return fin(false, new Error('empty'));
          fin(true, d);
        };
        x.onerror = function () { fin(false, new Error('network')); };
        x.ontimeout = function () { fin(false, new Error('timeout')); };
        x.send();
      } catch (e) { fin(false, e); }
    });
  }

  function injectOne(url, timeout) {
    return YB.net.manifest(url,timeout);
  }

  /**
   * 多源并行，取「窗口内版本号最大」的那份。
   *
   * 为什么不取第一个返回的：jsDelivr 对分支引用有 12 小时缓存，
   * 刚发版时它可能返回上一个版本的清单。如果谁先回用谁，
   * 用户点了检查更新却被告知「已是最新」。
   *
   * 窗口 2 秒：全部源都回来就立刻收口，否则 2 秒后用手里最好的那份。
   */
  var WINDOW_MS = 2000;

  function fetchMeta() {
    return new Promise(function (resolve, reject) {
      var best = null;
      var left = SOURCES.length;
      var errs = [];
      var settled = false;
      var stamp = '?t=' + Date.now();
      var timer = setTimeout(collect, WINDOW_MS);

      function collect() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (best) resolve(best);
        else reject(new Error(errs.join(' ') || 'all failed'));
      }

      SOURCES.forEach(function (src) {
        var load = src.json ? jsonOne : injectOne;
        load(src.base + src.meta + stamp, 7000).then(function (got) {
          var d = got;
          if (!d || !d.versionCode) {
            errs.push(src.id + ':empty');
          } else if (!best || d.versionCode > best.versionCode) {
            d.__from = src.id;
            best = d;
          }
          if (--left === 0) collect();
        }, function (e) {
          errs.push(src.id + ':' + (e && e.message || 'fail'));
          if (--left === 0) collect();
        });
      });
    });
  }

  function cachedMeta() {
    try {
      var rec = YB.util.store.get(CACHE_KEY, null);
      if (rec && rec.at && Date.now() - rec.at < CACHE_TTL && rec.meta) return rec;
    } catch (e) {}
    return null;
  }

  function saveMeta(meta) {
    try { YB.util.store.set(CACHE_KEY, { at: Date.now(), meta: meta }); } catch (e) {}
  }

  /* ---------------- 检查 ---------------- */

  var state = {
    checking: false,
    checkedAt: 0,
    latest: null,
    error: '',
    downloading: false,
    done: 0,
    total: 0,
    stage: '',
    installError: ''
  };

  /**
   * @param {Boolean} force 忽略本地缓存
   * @returns {Promise<Object>} { hasUpdate, current, latest }
   */
  function check(force) {
    if (state.checking) return Promise.resolve(summary());

    state.checking = true;
    state.error = '';
    state.installError = '';
    if (force) { try { YB.util.store.del(CACHE_KEY); } catch (e) {} }

    var hit = force ? null : cachedMeta();
    var p = hit ? Promise.resolve(hit.meta) : fetchMeta();

    return p.then(function (meta) {
      state.checking = false;
      state.checkedAt = Date.now();
      state.latest = meta;
      saveMeta(meta);
      return summary();
    }, function (e) {
      state.checking = false;
      state.checkedAt = Date.now();
      state.error = describeError(e);
      throw e;
    });
  }

  /** 把底层错误翻成用户能理解的一句话 */
  function describeError(e) {
    var m = String(e && e.message || '');
    if (/timeout/.test(m)) return '检查超时，GitHub 相关域名可能需要代理';
    if (/network/.test(m)) return '访问不到更新源，请检查网络';
    return '检查失败：' + m;
  }

  function summary() {
    var cur = current();
    var meta = state.latest;
    var has = !!(meta && meta.versionCode > cur.code);
    return {
      current: cur,
      latest: meta,
      hasUpdate: has,
      notes: (meta && meta.notes) || [],
      from: meta && meta.__from || '',
      checking: state.checking,
      error: state.error
    };
  }

  /* ---------------- 安装 ---------------- */

  /**
   * 安装包的所有可用地址，顺序即优先级。
   *
   * release 源排第一：路径固定、内容不可变，不存在「下到旧包」的问题。
   * 版本化 CDN 副本排第二：路径随版本变化，同样不会被缓存成旧包，而且速度快。
   * 反代的原始 .apk 排最后：raw 自己有缓存，发版后几分钟内可能还是旧文件
   * ——原生会校验 sha256 挡下来，但白跑一趟几十秒不值。
   */
  function apkUrls(meta) {
    var out = [];
    var seen = {};

    function push(s) {
      var p = s.packCdn
        ? ((meta && meta.apkCdn) || APK_PATH)
        : (s.pack || (meta && meta.apk) || APK_PATH);
      var full = s.base + p;
      if (seen[full]) return;
      seen[full] = 1;
      out.push(full);
    }

    // release 源先走（库里带出的顺序就是优先级）
    SOURCES.forEach(push);

    // 最后补 Release 直链：镜像全挂时还能搏一次
    if (meta && meta.versionName) {
      out.push('https://github.com/' + REPO + '/releases/download/v' + meta.versionName +
        '/yeren-quant.apk');
    }
    return out;
  }

  /**
   * 交给原生下载并安装。
   * 原生侧逐源尝试（HttpURLConnection 没有 CORS，镜像、直链都能用），
   * 失败自动换下一个，比在 JS 里探测可靠。
   */
  function install() {
    var meta = state.latest;
    if (!meta) return { ok: false, why: 'no-meta' };

    var urls = apkUrls(meta);

    if (hasNative()) {
      state.downloading = true;
      state.done = 0;
      state.total = meta.size || 0;
      state.stage = '正在连接…';
      state.installError = '';
      try {
        window.AndroidBridge.installUpdate(
          JSON.stringify(urls), meta.versionCode, meta.sha256 || '', window.__ybBridgeToken || '');
        return { ok: true, mode: 'native' };
      } catch (e) {
        state.downloading = false;
        state.installError = String(e && e.message || e);
        return { ok: false, why: 'bridge' };
      }
    }

    // 网页版 / 预览：只能交给浏览器
    try { window.open(urls[0], '_blank'); } catch (e2) {}
    return { ok: true, mode: 'web', url: urls[0] };
  }

  /* 原生回调 */
  function onProgress(done, total, msg) {
    state.downloading = true;
    state.done = done || 0;
    state.total = total || state.total || 0;
    state.stage = msg || '下载中';
    if (YB.app && YB.app.refreshUpdateView) YB.app.refreshUpdateView();
  }

  function onInstalled(msg) {
    state.downloading = false;
    state.stage = msg || '已交给系统安装';
    /* 2026-11-28:完成/失败在任意页面都弹 toast——旧逻辑只在更新页可见,
       用户从弹窗点更新后停在别的页面,下载结果毫无感知(「弹窗没用」的根因之一) */
    try { if (YB.ui && YB.ui.toast) YB.ui.toast(state.stage); } catch (e) {}
    if (YB.app && YB.app.refreshUpdateView) YB.app.refreshUpdateView();
  }

  function onInstallFail(msg) {
    state.downloading = false;
    state.installError = msg || '下载失败';
    try { if (YB.ui && YB.ui.toast) YB.ui.toast('更新下载失败：' + state.installError); } catch (e) {}
    if (YB.app && YB.app.refreshUpdateView) YB.app.refreshUpdateView();
  }

  /* ---------------- 启动提醒的判定 ----------------
   * 只在这些条件同时成立时弹窗：
   *   · 上游版本号 > 当前版本
   *   · 用户没有「跳过此版本」（updateSkip >= 该版本就不再问）
   *   · 24 小时内没提醒过（updateNoticeAt）
   * 拆成纯函数是为了能测：弹窗本身在 app.js，判定逻辑不该跟着 DOM 走。
   */
  function shouldNotify(meta) {
    if (!meta || !meta.versionCode) return false;
    var cur = current();
    if (meta.versionCode <= (cur.code || 0)) return false;
    try {
      var skip = YB.util.store.get('updateSkip', 0);
      if (skip && meta.versionCode <= skip) return false;
      var at = YB.util.store.get('updateNoticeAt', 0);
      if (Date.now() - at < 24 * 3600 * 1000) return false;
    } catch (e) { /* 存储不可用就按未提醒处理 */ }
    return true;
  }

  function markNotified() {
    try { YB.util.store.set('updateNoticeAt', Date.now()); } catch (e) {}
  }

  function skipVersion(code) {
    try { YB.util.store.set('updateSkip', code | 0); } catch (e) {}
  }

  function pageUrl() { return PAGE_URL; }

  YB.update = {
    current: current,
    check: check,
    summary: summary,
    install: install,
    apkUrls: apkUrls,
    sources: SOURCES,
    base: savedBase,
    reloadSources: reloadSources,
    state: state,
    hasNative: hasNative,
    pageUrl: pageUrl,
    shouldNotify: shouldNotify,
    markNotified: markNotified,
    skip: skipVersion,
    /* 原生调用的入口，下划线表示内部使用 */
    __progress: onProgress,
    __installed: onInstalled,
    __installFail: onInstallFail
  };
})(window.YB);
