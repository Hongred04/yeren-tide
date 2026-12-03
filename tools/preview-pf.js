/**
 * 生成「持仓 / 自选」页面的静态预览（无需真机与网络）
 *
 * 用途：样式与结构改动后，直接产出可截图的 HTML 对照图，
 *      不依赖行情接口，也不会污染 localStorage。
 * 运行：node tools/preview-pf.js [hold|watch|all]
 * 产物：build/preview/preview-hold.html / build/preview/preview-watch.html
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'www');
const BUILD = path.join(ROOT, 'build', 'preview');
const which = process.argv[2] || 'all';

/* ---------- 最小浏览器环境 ---------- */
global.window = {};
global.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  dispatchEvent: () => {},
  getElementById: () => null,
  documentElement: { setAttribute: () => {}, getAttribute: () => 'dark' },
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} })
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };
global.navigator = { userAgent: 'node' };
global.getComputedStyle = () => ({ getPropertyValue: () => '' });
/* 内存版 localStorage：store.batch 依赖真实可写存储，置 null 会让保存被判定失败 */
const _mem = new Map();
const _ls = {
  getItem: (k) => (_mem.has(String(k)) ? _mem.get(String(k)) : null),
  setItem: (k, v) => { _mem.set(String(k), String(v)); },
  removeItem: (k) => { _mem.delete(String(k)); },
  clear: () => _mem.clear(),
  key: (i) => Array.from(_mem.keys())[i] || null,
  get length() { return _mem.size; }
};
global.localStorage = _ls;
global.window.localStorage = _ls;

['util.js', 'net.js', 'sources.js', 'engine.js', 'portfolio.js', 'kline.js', 'shadow.js', 'ui.js']
  .forEach((f) => require(path.join(WEB, 'js', f)));

const YB = global.window.YB;
const PF = YB.pf;

/* 迷你走势读的是本地日线包，浏览器里懒加载、预览时手工造一段，
   只为看版式。真实数值由 klines-bundle-*.js 提供。 */
const TREND = {
  '002685': [7.9, -0.010, 0.05], '601138': [21.0, 0.008, 0.03],
  '300308': [150, 0.013, 0.04], '603083': [46, 0.012, 0.06],
  '002230': [52, -0.004, 0.03], '600519': [1750, -0.001, 0.012]
};
global.window.KLINES_BUNDLE = {};
Object.keys(TREND).forEach(function (code) {
  const p = TREND[code];
  let c = p[0];
  const bars = [];
  for (let i = 0; i < 26; i++) {
    c = Math.max(1, c * (1 + p[1] + Math.sin(i * 1.7) * p[2]));
    bars.push(['202611' + String(i + 1).padStart(2, '0'), c, c * 1.01, c * 0.99, c, 1e6]);
  }
  global.window.KLINES_BUNDLE[code] = bars;
});

/* ---------- 造一份贴近真实的仓底 ---------- */
function seed() {
  PF.reset();
  PF.add({ code: '002685', name: '华东重机', shares: 8000, cost: 7.30, note: '4 板后再封，尾盘回封' });
  PF.add({ code: '300750', name: '宁德时代', shares: 200, cost: 268.50 });
  PF.add({ code: '601138', name: '工业富联', shares: 3000, cost: 21.80 });
  PF.add({ code: '600000', name: '浦发银行', shares: 5000, cost: 9.80 });

  /* 都当成昨天以前买的：当日盈亏才按昨收算（否则「今日」会等于累计） */
  PF.save(PF.list().map(function (x) { return Object.assign({}, x, { lastBuy: '2026-11-25' }); }));

  /* 交割单：今天两笔 */
  const today = YB.util.dateStr();
  const cl = [
    { id: 'c1', code: '002230', name: '科大讯飞', shares: 1000, cost: 48.2, exitPrice: 51.3,
      fees: 31.4, pnl: 3068.6, pnlPct: 6.43, openedAt: '2026-11-20', exitAt: today },
    { id: 'c2', code: '603324', name: '盛剑科技', shares: 500, cost: 23.4, exitPrice: 20.9,
      fees: 18.2, pnl: -1268.2, pnlPct: -10.68, openedAt: '2026-11-18', exitAt: today },
    { id: 'c3', code: '000001', name: '平安银行', shares: 2000, cost: 11.2, exitPrice: 11.9,
      fees: 24.6, pnl: 1375.4, pnlPct: 6.25, openedAt: '2026-11-12', exitAt: '2026-11-25' }
  ];
  YB.util.store.set('closed', cl);
}

const quotes = {
  '002685': { code: '002685', name: '华东重机', price: 7.12, prev: 7.30, pct: -2.47, turnover: 18.4, volRatio: 1.62 },
  '300750': { code: '300750', name: '宁德时代', price: 252.40, prev: 260.10, pct: -2.96, turnover: 1.8, volRatio: 0.92 },
  '601138': { code: '601138', name: '工业富联', price: 23.16, prev: 22.40, pct: 3.39, turnover: 2.4, volRatio: 1.31 },
  '600000': { code: '600000', name: '浦发银行', price: 9.86, prev: 9.80, pct: 0.61, turnover: 0.5, volRatio: 0.88 }
};

const phase = { phase: '主升', maxPosition: 50 };

/* 快照必须在 seed() 之后构建：它读的是刚写入的仓位，不是空仓 */
function buildState() {
  return {
    pfTab: 'hold',
    pfSort: process.env.PFSORT || 'mv',
    closedAll: !!process.env.PFALL,
    pf: PF.snapshot(quotes, 500000, 6, phase),
    pfLoading: false, pfQuotes: quotes, market: null
  };
}

/* ---------- 自选（身份 + 盘口） ---------- */
const today = YB.util.dateStr();
const watchRows = [
  { code: '002685', name: '华东重机', price: 7.12, pct: -2.47, boards: 4, inPool: true,
    base: 6.57, sincePct: 8.37, tags: ['总龙', '机器人概念'], at: Date.now() - 86400000 * 6 },
  { code: '601138', name: '工业富联', price: 23.16, pct: 3.39, boards: 0, inPool: true,
    base: 24.80, sincePct: -6.61, tags: ['中军', '算力'], at: Date.now() - 86400000 * 3 },
  { code: '300308', name: '中际旭创', price: 186.40, pct: 5.62, boards: 0, inPool: true,
    base: 152.30, sincePct: 22.39, tags: ['卡位', 'CPO'], at: Date.now() - 86400000 * 9 },
  { code: '603083', name: '剑桥科技', price: 52.80, pct: 10.0, boards: 2, inPool: true,
    base: 48.10, sincePct: 9.77, tags: ['补涨节点'],
    seal: { breaks: 1, reseals: 1, lastReseal: 863 }, at: Date.now() - 86400000 * 2 },
  { code: '002230', name: '科大讯飞', price: 51.30, pct: -1.15, boards: 0, inPool: false,
    base: 49.20, sincePct: 4.27, tags: [], at: Date.now() - 86400000 * 12 },
  { code: '600519', name: '贵州茅台', price: 1712.50, pct: 0.34, boards: 0, inPool: false,
    base: 1740.00, sincePct: -1.58, tags: [], at: Date.now() - 86400000 * 20 }
];
const watchState = {
  pfTab: 'watch',
  watchSort: process.env.WSORT || 'pct',
  watchManage: !!process.env.WMANAGE,
  watchSel: process.env.WMANAGE ? new Set(['002230']) : null,
  watchFold: {},
  watch: { list: [], quotes: {}, rows: watchRows, loaded: true },
  market: null
};

/* ---------- 组装静态页 ---------- */
function shell(title, content) {
  const css = fs.readFileSync(path.join(WEB, 'css', 'app.css'), 'utf8');
  const theme = process.env.THEME === 'light' ? 'light' : 'dark';
  return '<!DOCTYPE html><html lang="zh-CN" data-theme="' + theme + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + title + '</title><style>' + css + '</style>' +
    '<style>body{background:#05070a;margin:0;padding:0}' +
    '.phone{width:390px;min-height:844px;background:var(--bg);position:relative;overflow:hidden}' +
    '#view{padding:0 0 88px}</style></head><body>' +
    '<div class="phone">' +
    '<header class="topbar"><div class="brand"><div class="brand-mark">野</div>' +
    '<div class="brand-name">野人量化</div></div><div class="topbar-spacer"></div>' +
    '<button class="icon-btn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M20 13.5A8.5 8.5 0 019.5 3a8.5 8.5 0 1010.5 10.5z"/></svg></button>' +
    '<button class="icon-btn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 11-3-6.7"/><path d="M21 4v5h-5"/></svg></button>' +
    '</header><main id="view">' + content + '</main>' +
    '<nav class="tabbar">' +
    ['market:市场', 'picks:选股', 'portfolio:持仓', 'person:我的'].map(function (x) {
      const k = x.split(':')[0], n = x.split(':')[1];
      return '<button class="tab' + (k === 'portfolio' ? ' active' : '') + '">' + YB.ui.ICON[k] +
        '<span>' + n + '</span><span class="tab-dot"></span></button>';
    }).join('') +
    '</nav></div>' +
    /* 无头浏览器会把窗口宽度钳到 500 左右，截图再缩放，量出来的间距不可信。
       用 zoom 把 390 的设计宽度铺满真实视口，截图即所见。 */
    '<script>function fit(){var z=window.innerWidth/390;if(z>0)document.body.style.zoom=z;}' +
    'fit();window.addEventListener("resize",fit);</script>' +
    '</body></html>';
}

if (!fs.existsSync(BUILD)) fs.mkdirSync(BUILD, { recursive: true });
seed();
const pfState = buildState();

if (which === 'all' || which === 'hold') {
  const html = shell('持仓预览', YB.ui.renderPortfolio(pfState));
  fs.writeFileSync(path.join(BUILD, 'preview-hold.html'), html);
  console.log('build/preview/preview-hold.html');
}
if (which === 'all' || which === 'watch') {
  const html = shell('自选预览', YB.ui.renderPortfolio(watchState));
  fs.writeFileSync(path.join(BUILD, 'preview-watch.html'), html);
  console.log('build/preview/preview-watch.html');
}
