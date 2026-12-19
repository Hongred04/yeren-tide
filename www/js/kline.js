/* ============================================================
 * 野人量化 · K 线图
 *
 * 手写 canvas 渲染，不引任何图表库。参照手机炒股软件的常见布局：
 *   主图（蜡烛 + MA5/10/20/60） / 副图（成交量 + 量均线） / 右侧价格轴 / 底部日期轴
 * 支持按住出现十字光标，读取某根 K 线的开高低收。
 *
 * 坐标约定：所有绘制都在 CSS 像素下进行，通过 setTransform(dpr) 做高分屏适配。
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("kline",["util"]);

  const PAD_L = 4;
  const PAD_R = 46;     // 右侧价格轴宽度
  const PAD_T = 8;
  const AXIS_H = 14;
  const GAP = 12;

  const MA_DEFS = [
    { n: 5, dark: '#f0b90b', light: '#c98a06' },
    { n: 10, dark: '#4da3ff', light: '#2f7fd1' },
    { n: 20, dark: '#c07ff0', light: '#8e5bb5' },
    { n: 60, dark: '#4ec9b0', light: '#1f8f7f' }
  ];

  function cssVar(name, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name);
      return (v && v.trim()) || fallback;
    } catch (e) {
      return fallback;
    }
  }

  function palette() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      dark: dark,
      up: cssVar('--up', '#f5475b'),
      down: cssVar('--down', '#1fbf75'),
      text: cssVar('--text', '#e9edf2'),
      text2: cssVar('--text-2', '#98a3b0'),
      text3: cssVar('--text-3', '#626b76'),
      border: cssVar('--border', '#242a33'),
      surface: cssVar('--surface', '#14181d'),
      // accent 之前漏定义了：筹码带的现价虚线/现价标签赋 undefined 会被 canvas 静默忽略，
      // 画出来的是上一笔的描边色
      accent: cssVar('--accent', '#f0b90b'),
      ma: MA_DEFS.map((d) => (dark ? d.dark : d.light))
    };
  }

  /** 简单移动平均，返回与 bars 等长的数组，前置为 null */
  function maSeries(bars, n) {
    const out = new Array(bars.length).fill(null);
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= n) sum -= bars[i - n].close;
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }

  function fmtNum(v, digits) {
    if (v == null || !isFinite(v)) return '--';
    return v.toFixed(digits == null ? 2 : digits);
  }

  function fmtVol(shou) {
    if (!isFinite(shou) || shou <= 0) return '--';
    if (shou >= 1e8) return (shou / 1e8).toFixed(2) + '亿';
    if (shou >= 1e4) return (shou / 1e4).toFixed(1) + '万';
    return String(Math.round(shou));
  }

  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  var lastLayout = null;   // 记录当前画布布局，供坐标换算复用
  const layouts=new WeakMap(),backdrops=new WeakMap();

  function draw(canvas, bars, opt) {
    const o = opt || {};
    const pal = palette();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = canvas.clientWidth || 320;
    const H = canvas.clientHeight || 360;

    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'middle';

    if (!bars || bars.length < 2) {
      ctx.fillStyle = pal.text3;
      ctx.textAlign = 'center';
      ctx.fillText(o.emptyText || '暂无K线数据', W / 2, H / 2);
      lastLayout = null;
      layouts.delete(canvas);backdrops.delete(canvas);
      return;
    }

    /* 只画最近 visible 根：日线 320 根挤在手机宽度里会变成一排细线，
       但均线要用全量数据算，否则左端会缺段。 */
    const n = bars.length;
    const visible = Math.min(n,Math.max(15,Math.min(o.visible||n,240)));
    const from = n - visible;
    const last=bars[n-1],stamp=[n,last.date,last.open,last.high,last.low,last.close,last.vol].join(':');
    const previous=backdrops.get(canvas),cacheKey=[stamp,W,H,dpr,visible,pal.dark,pal.up,pal.down,o.axisFormat].join('|');
    const cross=Number.isInteger(o.cross)&&o.cross>=from&&o.cross<n;
    if(cross&&previous&&previous.bars===bars&&previous.key===cacheKey){
      ctx.drawImage(previous.canvas,0,0,W,H);lastLayout=previous.layout;layouts.set(canvas,lastLayout);
      drawCross(ctx,bars,o,pal,previous.layout);return;
    }

    const volH = Math.max(46, Math.round(H * 0.19));
    const mainH = H - PAD_T - volH - GAP - AXIS_H - 4;
    /* 筹码分布独立成卡片（renderKline 里的 chipChart），主图保持全宽——
       早期筹码带叠在主图右侧，与蜡烛无缝相连、同底色，视觉上连成一片，
       右上角还和价格刻度挤在一起，看不出边界。 */

    const maS = MA_DEFS.map((d) => maSeries(bars, d.n));

    /* ---- 价格区间（只看可见区间） ---- */
    let hi = -Infinity, lo = Infinity;
    for (let i = from; i < n; i++) {
      if (bars[i].high > hi) hi = bars[i].high;
      if (bars[i].low < lo) lo = bars[i].low;
    }
    for (let m = 0; m < maS.length; m++) {
      const ser = maS[m];
      for (let i = from; i < n; i++) {
        const v = ser[i];
        if (v != null) { if (v > hi) hi = v; if (v < lo) lo = v; }
      }
    }
    if (!isFinite(hi) || !isFinite(lo)) { hi = 1; lo = 0; }
    if (hi - lo < 1e-6) { hi = lo + Math.max(lo * 0.02, 0.02); }
    const pricePad = (hi - lo) * 0.06;
    const top = hi + pricePad, bot = lo - pricePad;

    /* 2026-11-28(用户报障「指数页还是有裁切」):右轴宽度按网格标签与
       现价标签实测自适应——固定 46px 对 4 位数价格("3606.5")贴边、
       现价胶囊标签会探出画布右缘 1~3px */
    let padR = PAD_R;
    for (let i = 0; i <= 4; i++) {
      const v = bot + (top - bot) * (i / 4);
      padR = Math.max(padR, ctx.measureText(fmtNum(v, v >= 100 ? 1 : 2)).width + 12);
    }
    const curTag0 = fmtNum(bars[n - 1].close, bars[n - 1].close >= 100 ? 1 : 2);
    padR = Math.max(padR, ctx.measureText(curTag0).width + 14);

    const plotW = Math.max(60, W - PAD_L - padR);

    const cw = plotW / visible;
    const bw = Math.max(1.2, Math.min(cw * 0.66, 14));

    const py = (v) => PAD_T + (top - v) / (top - bot) * mainH;
    const cx = (i) => PAD_L + cw * (i - from + 0.5);
    // 现价：画在主图上的虚线与右轴标签
    const curPrice = bars[n - 1].close;

    lastLayout = {
      W: W, H: H, plotW: plotW, n: n, from: from, visible: visible, cw: cw,
      mainTop: PAD_T, mainH: mainH, volH: volH,
      volTop: PAD_T + mainH + GAP,
      top: top, bot: bot, bars: bars, padR: padR,
      px: PAD_L,
      right: PAD_L + plotW
    };

    /* ---- 网格与价格轴 ---- */
    const gridCount = 4;
    ctx.lineWidth = 1;
    for (let i = 0; i <= gridCount; i++) {
      const v = bot + (top - bot) * (i / gridCount);
      const y = Math.round(py(v)) + 0.5;
      ctx.strokeStyle = pal.border;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD_L, y);
      ctx.lineTo(PAD_L + plotW, y);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // 价格刻度画在右侧轴区
      ctx.fillStyle = pal.text3;
      ctx.textAlign = 'right';
      ctx.fillText(fmtNum(v, v >= 100 ? 1 : 2), W - 4, y);
    }

    /* ---- 蜡烛 ---- */
    for (let i = from; i < n; i++) {
      const b = bars[i];
      const rising = b.close >= b.open;
      const color = rising ? pal.up : pal.down;
      const x = cx(i);

      ctx.strokeStyle = color;
      ctx.fillStyle = color;

      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, py(b.high));
      ctx.lineTo(Math.round(x) + 0.5, py(b.low));
      ctx.stroke();

      const yo = py(b.open), yc = py(b.close);
      const yTop = Math.min(yo, yc);
      const h = Math.max(Math.abs(yc - yo), 1);
      const left = Math.round(x - bw / 2);
      const wBody = Math.max(Math.round(bw), 1);

      if (bw <= 2) {
        ctx.fillRect(left, yTop, 1, h);
      } else if (rising) {
        // 阳线空心，贴近国内软件观感
        ctx.fillStyle = pal.surface;
        ctx.fillRect(left, Math.round(yTop), wBody, Math.max(Math.round(h), 1));
        ctx.strokeRect(left + 0.5, Math.round(yTop) + 0.5,
          Math.max(wBody - 1, 1), Math.max(Math.round(h) - 1, 1));
      } else {
        ctx.fillRect(left, Math.round(yTop), wBody, Math.max(Math.round(h), 1));
      }
    }

    /* ---- 均线 ---- */
    for (let m = 0; m < maS.length; m++) {
      const ser = maS[m];
      ctx.strokeStyle = pal.ma[m];
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let started = false;
      for (let i = from; i < n; i++) {
        if (ser[i] == null) continue;
        const y = py(ser[i]);
        if (!started) { ctx.moveTo(cx(i), y); started = true; }
        else ctx.lineTo(cx(i), y);
      }
      ctx.stroke();
    }

    /* ---- 现价虚线 + 右轴标签 ----
       早期画在筹码带里；筹码独立成卡片后，主图自己也必须有现价标记，
       否则止损/目标价位没有可对照的基准。 */
    const prevBar = bars[n - 2] || bars[n - 1];
    const curColor = curPrice >= prevBar.close ? pal.up : pal.down;
    const yCur = py(curPrice);
    ctx.strokeStyle = curColor;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(PAD_L, yCur);
    ctx.lineTo(PAD_L + plotW, yCur);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    {
      const tag = fmtNum(curPrice, curPrice >= 100 ? 1 : 2);
      const tw = ctx.measureText(tag).width + 10;
      const bwid = Math.min(tw, padR - 4);
      const bx = W - bwid;
      ctx.fillStyle = curColor;
      roundRect(ctx, bx, yCur - 8, bwid, 16, 3);
      ctx.fill();
      ctx.fillStyle = pal.dark ? '#0b0d10' : '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(tag, bx + 5, yCur);
    }

    /* ---- 均线图例（画进画布，省掉 DOM 里的一行标签） ---- */
    const legendY = PAD_T + 6;
    let legendX = PAD_L + 2;
    ctx.font = '9px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left';
    for (let m = 0; m < maS.length; m++) {
      const v = maS[m][n - 1];
      if (v == null) continue;
      const txt = 'MA' + MA_DEFS[m].n;
      ctx.fillStyle = pal.ma[m];
      ctx.fillText(txt, legendX, legendY);
      legendX += ctx.measureText(txt).width + 3;
    }
    ctx.font = '10px ui-monospace, Menlo, monospace';

    /* ---- 成交量 ---- */
    let vmax = 0;
    for (let i = from; i < n; i++) if (bars[i].vol > vmax) vmax = bars[i].vol;
    if (vmax <= 0) vmax = 1;
    const volTop = PAD_T + mainH + GAP;
    const volBase = volTop + volH;

    for (let i = from; i < n; i++) {
      const b = bars[i];
      const h = Math.max((b.vol / vmax) * (volH - 4), 0.6);
      ctx.fillStyle = b.close >= b.open ? pal.up : pal.down;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(Math.round(cx(i) - bw / 2), volBase - h, Math.max(Math.round(bw), 1), h);
      ctx.globalAlpha = 1;
    }

    const vma = (function () {
      const out = new Array(n).fill(null);
      let sum = 0;
      for (let i = 0; i < n; i++) {
        sum += bars[i].vol;
        if (i >= 5) sum -= bars[i - 5].vol;
        if (i >= 4) out[i] = sum / 5;
      }
      return out;
    })();
    ctx.strokeStyle = pal.ma[0];
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    let vStarted = false;
    for (let i = from; i < n; i++) {
      if (vma[i] == null) continue;
      const y = volBase - (vma[i] / vmax) * (volH - 4);
      if (!vStarted) { ctx.moveTo(cx(i), y); vStarted = true; }
      else ctx.lineTo(cx(i), y);
    }
    ctx.stroke();

    /* ---- 日期轴 ---- */
    ctx.fillStyle = pal.text3;
    const labelCount = 4;
    const axisY = H - 7;
    lastLayout.volBase=volBase;lastLayout.axisY=axisY;
    for (let k = 0; k < labelCount; k++) {
      const i = from + Math.round((visible - 1) * k / (labelCount - 1));
      const d = String((bars[i] && bars[i].date) || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
      const short = o.axisFormat === 'month' || o.axisFormat === 'week'
        ? d.slice(2, 7).replace('-', '/') : d.slice(5);
      let tx = cx(i);
      if (k === 0) { ctx.textAlign = 'left'; tx = PAD_L + 1; }
      else if (k === labelCount - 1) { ctx.textAlign = 'right'; tx = PAD_L + plotW - 1; }
      else ctx.textAlign = 'center';
      ctx.fillText(short, tx, axisY);
    }

    layouts.set(canvas,lastLayout);
    try{
      const layer=previous?.canvas||document.createElement('canvas');layer.width=canvas.width;layer.height=canvas.height;
      layer.getContext('2d').drawImage(canvas,0,0);
      backdrops.set(canvas,{bars,key:cacheKey,canvas:layer,layout:lastLayout});
    }catch(e){}
    drawCross(ctx,bars,o,pal,lastLayout);
  }
  function drawCross(ctx,bars,o,pal,L){
    const {W,H,plotW,n,from,cw,mainH,top,bot,volBase,axisY}=L;
    const padR = L.padR || PAD_R;
    const cx=i=>PAD_L+(i-from+.5)*cw,py=p=>PAD_T+(top-p)/(top-bot)*mainH;
    const normDate = d => String(d || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    /* ---- 十字光标 ---- */
    if (o.cross != null && o.cross >= from && o.cross < n) {
      const i = o.cross;
      const b = bars[i];
      const x = cx(i);

      ctx.strokeStyle = pal.text2;
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, PAD_T);
      ctx.lineTo(x, volBase);
      ctx.stroke();
      const yPrice = py(b.close);
      ctx.beginPath();
      ctx.moveTo(PAD_L, yPrice);
      ctx.lineTo(PAD_L + plotW, yPrice);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      // 右轴价格气泡（宽度用自适应的 padR，1000 以上的价格不会被裁掉）
      const label = fmtNum(b.close, b.close >= 100 ? 1 : 2);
      const tw = ctx.measureText(label).width + 10;
      const bwid = Math.min(tw, padR - 4);
      const bx = W - bwid;
      ctx.fillStyle = pal.text2;
      roundRect(ctx, bx, yPrice - 8, bwid, 16, 3);
      ctx.fill();
      ctx.fillStyle = pal.dark ? '#0b0d10' : '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(label, bx + 5, yPrice);

      // 左上角双行数据板：单行塞日期+开高低收+涨跌幅+量，窄屏必溢出，
      // 拆两行并垫背板，压在蜡烛上也读得清
      const prevB = bars[i - 1] || b;
      const chg = prevB.close > 0 ? (b.close / prevB.close - 1) * 100 : 0;
      ctx.font = '9.5px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'left';
      const dateTxt = normDate(b.date);
      const chgTxt = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%';
      const l2 = '开' + fmtNum(b.open, 2) + ' 高' + fmtNum(b.high, 2) +
        ' 低' + fmtNum(b.low, 2) + ' 收' + fmtNum(b.close, 2) +
        '  量' + fmtVol(b.vol);
      // 背板宽度按两行中较长者，右缘不越过主图区
      const dateW = ctx.measureText(dateTxt).width;
      const pw = Math.min(Math.max(dateW, ctx.measureText(l2).width) + 14,
        PAD_L + plotW - PAD_L);
      ctx.fillStyle = pal.dark ? 'rgba(11,13,16,.82)' : 'rgba(255,255,255,.86)';
      ctx.fillRect(PAD_L - 2, PAD_T + 9, pw, 36);
      ctx.fillStyle = pal.text3;
      ctx.fillText(dateTxt, PAD_L + 5, PAD_T + 22);
      ctx.fillStyle = chg >= 0 ? pal.up : pal.down;
      ctx.fillText(chgTxt, PAD_L + 5 + dateW + 10, PAD_T + 22);
      ctx.fillStyle = pal.text2;
      ctx.fillText(l2, PAD_L + 5, PAD_T + 36);
      ctx.font = '10px ui-monospace, Menlo, monospace';

      // 底部日期气泡
      const dlabel = normDate(b.date);
      const dw = ctx.measureText(dlabel).width + 10;
      const dx = Math.max(PAD_L, Math.min(x - dw / 2, PAD_L + plotW - dw));
      const dy = axisY - 7;
      ctx.fillStyle = pal.text2;
      roundRect(ctx, dx, dy, dw, 14, 3);
      ctx.fill();
      ctx.fillStyle = pal.dark ? '#0b0d10' : '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(dlabel, dx + dw / 2, dy + 7);
    }
  }

  /**
   * 把触点换算成 K 线下标。x 必须是画布内坐标——
   * 早期直接传视口的 clientX，没减画布在页面里的偏移，
   * 点按选中的蜡烛整体偏了约一根的宽度。
   */
  function indexAt(x,canvas) {
    const L = layouts.get(canvas)||lastLayout;
    if (!L) return null;
    const slot = Math.floor((x - L.px) / L.cw);
    const bar = L.from + slot;
    return Math.max(L.from, Math.min(L.n - 1, bar));
  }

  /**
   * 绑定触摸交互。cb(bar, index) 在十字光标移动时回调。
   * 返回解绑函数。
   */
  function attach(canvas, bars, cb, opts) {
    let idx = null;
    const base = opts || {};

    let frame=null,disposed=false;
    function repaint() {
      if(disposed||frame!==null)return;
      if(typeof requestAnimationFrame!=='function'){paint();return;}
      frame=requestAnimationFrame(()=>{frame=null;if(!disposed)paint();});
    }
    function paint() {
      draw(canvas, bars, {
        cross: idx, visible: base.visible,
        axisFormat: base.axisFormat
      });
    }

    /** 事件坐标 → 画布内 x（画布有页边距，clientX 不能直接用） */
    function toLocal(clientX) {
      const rect = canvas.getBoundingClientRect();
      return clientX - rect.left;
    }

    /* 手势方向判定
     *
     * 图表占据屏幕一半高度，如果吞掉所有触摸事件，手指在图上就再也滑不动页面——
     * 这是真实发生过的 bug。正确做法是按方向分流：
     *   横向拖动 → 看图（接管并阻止默认滚动）
     *   纵向拖动 → 交给页面滚动（立刻放弃接管）
     * 用 touch-action: pan-y 让浏览器保留纵向滚动，横向事件仍会派发给我们。
     */
    let startX = 0, startY = 0;
    let mode = null;          // null=未判定 / 'h'=横向看图 / 'v'=纵向滚动
    const DIR_THRESHOLD = 6;

    function onStart(ev) {
      if (!bars || !bars.length) return;
      const t = ev.touches && ev.touches[0];
      if (!t) return;
      startX = t.clientX;
      startY = t.clientY;
      mode = null;
      // 这里刻意不 preventDefault：还没判断方向，不能先掐断滚动
    }

    function onMove(ev) {
      if (!bars || !bars.length) return;
      const t = ev.touches && ev.touches[0];
      if (!t) return;

      const dx = Math.abs(t.clientX - startX);
      const dy = Math.abs(t.clientY - startY);

      if (mode === null) {
        if (dx < DIR_THRESHOLD && dy < DIR_THRESHOLD) return;   // 还没滑够，继续等
        if (dx > dy) {
          mode = 'h';
        } else {
          mode = 'v';          // 纵向手势：交还给页面，之后不再干预
          return;
        }
      }
      if (mode === 'v') return;

      if (ev.cancelable) ev.preventDefault();
      const i = indexAt(toLocal(t.clientX),canvas);
      if (i == null || i === idx) return;
      idx = i;
      repaint();
      if (cb) cb(bars[i], i);
    }

    function onEnd(ev) {
      // 轻点（没有发生方向判定）：在该位置显示十字光标，方便查看单根 K 线
      if (mode === null && idx == null && ev && ev.changedTouches && ev.changedTouches[0]) {
        const t = ev.changedTouches[0];
        const dd = Math.abs(t.clientX - startX) + Math.abs(t.clientY - startY);
        if (dd < DIR_THRESHOLD * 2) {
          const i = indexAt(toLocal(t.clientX),canvas);
          if (i != null) {
            idx = i; repaint(); if (cb) cb(bars[i], i);
            mode = 'h';
            return;
          }
        }
      }
      mode = null;
      if (idx == null) return;
      idx = null;
      repaint();
      if (cb) cb(null, -1);
    }

    canvas.addEventListener('touchstart', onStart, { passive: true });
    canvas.addEventListener('touchmove', onMove, { passive: false });
    canvas.addEventListener('touchend', onEnd);
    canvas.addEventListener('touchcancel', onEnd);

    // 鼠标：方便在电脑上预览
    let mouseDownIndex = null, mousePinned = false;
    function onMouseDown(ev) {
      const i = indexAt(toLocal(ev.clientX),canvas);
      if (i == null) return;
      /* 第二次点同一根 = 取消光标；单击保留十字光标（旧实现 mouseup 立即清空，
         电脑预览里永远看不到光标）。 */
      mouseDownIndex = i;
      mousePinned = (idx === i);
      if (mousePinned) return;
      idx = i; repaint(); if (cb) cb(bars[i], i);
    }
    function onMouseMove(ev) {
      if (idx == null) return;
      const i = indexAt(toLocal(ev.clientX),canvas);
      if (i == null || i === idx) return;
      idx = i; repaint(); if (cb) cb(bars[i], i);
    }
    function onMouseUp() {
      const wasClick = mouseDownIndex != null && idx === mouseDownIndex;
      mouseDownIndex = null;
      if (wasClick && mousePinned) {
        mousePinned = false; idx = null; repaint(); if (cb) cb(null, -1);
      }
    }
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    let rt = null;
    function onResize() {
      clearTimeout(rt);
      // rect 从未声明过（历史遗留），这里只重算布局再重绘即可
      rt = setTimeout(() => { repaint(); }, 120);
    }
    window.addEventListener('resize', onResize);

    return function detach() {
      disposed=true;clearTimeout(rt);if(frame!==null&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(frame);
      canvas.removeEventListener('touchstart', onStart);
      canvas.removeEventListener('touchmove', onMove);
      canvas.removeEventListener('touchend', onEnd);
      canvas.removeEventListener('touchcancel', onEnd);
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('resize', onResize);
    };
  }

  /* ==========================================================
   * 分时图
   *
   * 与日 K 分开实现：分时的时间轴是「交易日内的分钟」，不是自然日，
   * 且必须以昨收为中轴做对称价格轴——这样涨跌的视觉比例才正确。
   * ========================================================== */

  /** 交易分钟 → 横轴序号（上午 0-120，下午 120-240，午休压缩掉） */
  function tToSlot(t) {
    if (t <= 690) return Math.max(0, t - 570);          // 9:30-11:30
    if (t >= 780) return Math.min(240, 120 + (t - 780)); // 13:00-15:00
    return 120;                                          // 午休归于 120
  }

  function drawMinute(canvas, points, opt) {
    const o = opt || {};
    const pal = palette();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = canvas.clientWidth || 320;
    const H = canvas.clientHeight || 300;

    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'middle';

    if (!points || points.length < 2) {
      ctx.fillStyle = pal.text3;
      ctx.textAlign = 'center';
      ctx.fillText('暂无分时数据', W / 2, H / 2);
      return;
    }

    const prevClose = o.prevClose > 0 ? o.prevClose : points[0].price;
    const volH = Math.max(40, Math.round(H * 0.24));
    const mainH = H - PAD_T - volH - GAP - AXIS_H - 2;

    /* 分时用「左价格、右涨跌幅」的双轴布局（与主流软件一致）。
       早期把两者都塞在右侧，46px 根本放不下两列数字，直接重叠。 */
    const AX_R = 44;      // 右侧涨跌幅轴

    /* 2026-11-28(用户报障「分时变化看不出,一条直线」):Y 轴从「昨收对称」
       改为「实际成交区间(含昨收)±8% padding」。旧对称轴的致命场景:高开/低开
       一跳占掉轴的一半,全天剩下的微小波动被压成顶部一条直线。改后轴贴着
       当日实际走出的区间,昨收若在区间外也纳入并画基准虚线(原本就画)。
       涨跌幅刻度仍按昨收换算(数值正确,只是刻度线不再均匀落在整数百分比上)。 */
    let lo = Infinity, hi = -Infinity;
    points.forEach(function (p) {
      if (p.price > 0) { if (p.price < lo) lo = p.price; if (p.price > hi) hi = p.price; }
      if (p.avg > 0) { if (p.avg < lo) lo = p.avg; if (p.avg > hi) hi = p.avg; }
    });
    if (!(hi > 0)) { lo = prevClose * 0.99; hi = prevClose * 1.01; }
    lo = Math.min(lo, prevClose);
    hi = Math.max(hi, prevClose);
    const pad = (hi - lo) > 0 ? (hi - lo) * 0.08 : prevClose * 0.004;
    const top = hi + pad;
    const bot = lo - pad;

    /* 2026-11-28(用户报障「指数页还是有裁切」):左轴宽度按标签实测自适应——
       固定 42px 只放得下两位价格("28.65"),指数 4 位数("3619.30")与
       高价股("1472.36")都会被画布左缘裁掉 */
    let AX_L = 42;
    for (let i = 0; i <= 4; i++) {
      const gv = bot + (top - bot) * (i / 4);
      AX_L = Math.max(AX_L, ctx.measureText(fmtNum(gv, 2)).width + 11);
    }
    const plotW = Math.max(40, W - AX_L - AX_R);
    const plotL = AX_L;

    const py = function (v) { return PAD_T + (top - v) / (top - bot) * mainH; };
    const px = function (slot) { return plotL + (slot / 240) * plotW; };

    /* 网格线 + 左侧价格 + 右侧涨跌幅 */
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const v = bot + (top - bot) * (i / 4);
      const y = Math.round(py(v)) + 0.5;

      ctx.strokeStyle = pal.border;
      ctx.globalAlpha = 0.4;
      ctx.beginPath();
      ctx.moveTo(plotL, y);
      ctx.lineTo(plotL + plotW, y);
      ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.fillStyle = pal.text3;
      ctx.textAlign = 'right';
      ctx.fillText(fmtNum(v, 2), plotL - 5, y);

      const dev = (v / prevClose - 1) * 100;
      ctx.fillStyle = dev > 0.05 ? pal.up : dev < -0.05 ? pal.down : pal.text3;
      ctx.textAlign = 'left';
      ctx.fillText((dev >= 0 ? '+' : '') + dev.toFixed(1) + '%', plotL + plotW + 5, y);
    }

    /* 昨收基准线：必须单独画，不能指望网格正好落在昨收上 */
    const yPrev = Math.round(py(prevClose)) + 0.5;
    ctx.strokeStyle = pal.text3;
    ctx.globalAlpha = 0.9;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(plotL, yPrev);
    ctx.lineTo(plotL + plotW, yPrev);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    /* 纵向时间网格 */
    [60, 120, 180].forEach(function (slot) {
      const x = Math.round(px(slot)) + 0.5;
      ctx.strokeStyle = pal.border;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.moveTo(x, PAD_T);
      ctx.lineTo(x, PAD_T + mainH);
      ctx.stroke();
      ctx.globalAlpha = 1;
    });

    /* 价格线 + 均价线 */
    const last = points[points.length - 1];
    const lineColor = last.price >= prevClose ? pal.up : pal.down;

    /* 2026-11-28(用户报障「分时变化不太明显」):价格线 1.4→2.2px、
       填充 0.12→0.2、末端加现价圆点——分时的每一次转折一眼可辨 */
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    points.forEach(function (p, i) {
      const x = px(tToSlot(p.t)), y = py(p.price);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // 价格线下方淡填充
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = lineColor;
    ctx.lineTo(px(tToSlot(last.t)), PAD_T + mainH);
    ctx.lineTo(px(tToSlot(points[0].t)), PAD_T + mainH);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = pal.ma[0];
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let started = false;
    points.forEach(function (p) {
      if (!(p.avg > 0)) return;
      const x = px(tToSlot(p.t)), y = py(p.avg);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();

    /* 末端现价点:最新一分钟的落点,白圈+色芯,滚动盯盘时一眼定位 */
    const endX = px(tToSlot(last.t));
    const endY = py(last.price);
    ctx.beginPath();
    ctx.arc(endX, endY, 4, 0, Math.PI * 2);
    ctx.fillStyle = pal.surface;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(endX, endY, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();

    /* 成交量 */
    let vmax = 0;
    points.forEach(function (p) { if (p.vol > vmax) vmax = p.vol; });
    if (vmax <= 0) vmax = 1;
    const volTop = PAD_T + mainH + GAP;
    const volBase = volTop + volH;
    const bw = Math.max(1, plotW / 240 * 0.8);

    points.forEach(function (p, i) {
      const h = Math.max((p.vol / vmax) * (volH - 3), 0.5);
      const x = px(tToSlot(p.t));
      // 与上一分钟比较：涨的分钟红、跌的分钟绿（软件通行口径）
      const prevP = i > 0 ? points[i - 1].price : prevClose;
      ctx.fillStyle = p.price >= prevP ? pal.up : pal.down;
      ctx.globalAlpha = 0.8;
      ctx.fillRect(x - bw / 2, volBase - h, bw, h);
      ctx.globalAlpha = 1;
    });

    /* 时间轴 */
    ctx.fillStyle = pal.text3;
    const marks = [[0, '09:30'], [60, '10:30'], [120, '11:30'], [180, '14:00'], [240, '15:00']];
    marks.forEach(function (m, i) {
      const x = px(m[0]);
      if (i === 0) { ctx.textAlign = 'left'; }
      else if (i === marks.length - 1) { ctx.textAlign = 'right'; }
      else ctx.textAlign = 'center';
      ctx.fillText(m[1], x, H - 7);
    });

    /* 现价小标签（左轴）：轴宽已自适应,但标签含 10px 内边距、轴留白 11px,
       极端宽度仍可能探出 2px——钳到画布内 */
    const yLast = py(last.price);
    const label = fmtNum(last.price, 2);
    const tw = ctx.measureText(label).width + 10;
    const tagX = Math.max(2, plotL - tw - 3);
    ctx.fillStyle = lineColor;
    roundRect(ctx, tagX, yLast - 8, tw, 16, 3);
    ctx.fill();
    ctx.fillStyle = pal.dark ? '#0b0d10' : '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(label, tagX + tw / 2, yLast);
  }

  /* ==========================================================
   * 筹码分布（独立卡片，个股页日K/周K/月K下方）
   *
   * 横向柱状：纵轴是价格（上高下低），横轴是筹码量。
   * 现价以下的筹码是获利的（红），以上是套牢的（蓝）——
   * 这个颜色区分是筹码图最有价值的信息：套牢盘决定上方压力。
   * ========================================================== */
  function drawChips(canvas, chips, opt) {
    const o = opt || {};
    const pal = palette();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = canvas.clientWidth || 320;
    const H = canvas.clientHeight || 300;

    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textBaseline = 'middle';

    if (!chips || !chips.dist || !chips.dist.length) {
      ctx.fillStyle = pal.text3;
      ctx.textAlign = 'center';
      ctx.fillText('暂无筹码数据', W / 2, H / 2);
      return;
    }

    const dist = chips.dist;
    const price = o.price > 0 ? o.price : chips.price;

    /* 取景范围用 90% 成本区间，而不是全部历史价格。
       否则几个月前低位的零星筹码会把价格轴拉到 6~35 元，
       真正密集的区间被压成一条线，什么也看不出来。 */
    let lo = chips.lo, hi = chips.hi;
    if (chips.p5 > 0 && chips.p95 > chips.p5) {
      const span = chips.p95 - chips.p5;
      lo = Math.max(chips.lo, chips.p5 - span * 0.1);
      hi = Math.min(chips.hi, chips.p95 + span * 0.1);
    }

    const boxL = 44, boxR = 52;
    const plotW = W - boxL - boxR;
    const plotH = H - 8;

    const yOf = function (p) { return 4 + (hi - p) / (hi - lo) * (plotH - 8); };

    // 只统计取景范围内筹码的最大值，让可见区间的柱子能撑满宽度
    let maxRatio = 0;
    dist.forEach(function (d) {
      if (d.price < lo || d.price > hi) return;
      if (d.ratio > maxRatio) maxRatio = d.ratio;
    });
    if (maxRatio <= 0) maxRatio = 1;

    const barH = Math.max(1, plotH / dist.length * 0.92);
    // 套牢盘用蓝色：与整体口径一致（红为获利盘、蓝为套牢盘），不用绿——
    // 绿在主图里表示下跌，混进筹码图容易读成「跌的筹码」
    const lockColor = pal.dark ? '#5b8fd6' : '#7aa8e0';

    ctx.save();
    ctx.beginPath();
    ctx.rect(boxL, 2, plotW, plotH - 4);
    ctx.clip();
    dist.forEach(function (d) {
      if (d.price < lo || d.price > hi) return;   // 取景外不画
      const bh = (d.ratio / maxRatio) * plotW;
      const y = yOf(d.price);
      const gained = d.price <= price;
      ctx.fillStyle = gained ? pal.up : lockColor;
      ctx.globalAlpha = gained ? 0.6 : 0.42;
      ctx.fillRect(boxL, y - barH / 2, Math.max(bh, 0.5), barH);
      ctx.globalAlpha = 1;
    });
    ctx.restore();

    /* 价格刻度 */
    ctx.fillStyle = pal.text3;
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const p = hi - (hi - lo) * (i / 4);
      const y = yOf(p);
      ctx.fillText(fmtNum(p, 2), boxL - 6, y);
      ctx.strokeStyle = pal.border;
      ctx.globalAlpha = 0.3;
      ctx.beginPath();
      ctx.moveTo(boxL, Math.round(y) + 0.5);
      ctx.lineTo(boxL + plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    /* 现价线 */
    const yPrice = yOf(price);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(boxL, yPrice);
    ctx.lineTo(boxL + plotW, yPrice);
    ctx.stroke();
    ctx.setLineDash([]);

    const label = '现价 ' + fmtNum(price, 2);
    const tw = ctx.measureText(label).width + 8;
    ctx.fillStyle = pal.accent;
    roundRect(ctx, boxL + plotW - tw, yPrice - 7, tw, 14, 3);
    ctx.fill();
    ctx.fillStyle = pal.dark ? '#0b0d10' : '#ffffff';
    ctx.textAlign = 'left';
    ctx.fillText(label, boxL + plotW - tw + 4, yPrice);

    /* 平均成本线 */
    if (chips.avgCost > 0 && chips.avgCost >= lo && chips.avgCost <= hi) {
      const yAvg = yOf(chips.avgCost);
      ctx.strokeStyle = pal.ma[1];
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(boxL, yAvg);
      ctx.lineTo(boxL + plotW, yAvg);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = pal.ma[1];
      ctx.textAlign = 'left';
      ctx.fillText('成本 ' + fmtNum(chips.avgCost, 2), boxL + 3, yAvg - 6);
    }

    /* 右侧说明：获利比例 */
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.text3;
    ctx.fillText('获利', boxL + plotW + 8, 16);
    ctx.fillStyle = pal.up;
    ctx.fillText(Math.round(chips.profitRatio * 100) + '%', boxL + plotW + 8, 30);
    ctx.fillStyle = pal.text3;
    ctx.fillText('套牢', boxL + plotW + 8, 52);
    ctx.fillStyle = lockColor;
    ctx.fillText(Math.round((1 - chips.profitRatio) * 100) + '%', boxL + plotW + 8, 66);
  }

  YB.kline = { draw, attach, drawMinute, drawChips, tToSlot,
    palette, fmtVol, fmtNum, layout: function () { return lastLayout; } };
})(window.YB);
