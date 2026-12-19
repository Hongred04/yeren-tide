/**
 * 触摸手势测试：验证「横向看图、纵向滚页面」的分流是否正确。
 *
 * 背景：K 线原来用 touch-action: none + 无差别 preventDefault，
 * 导致手指按在图表上就滑不动页面。这类 bug 在真机上才暴露，
 * 所以在这里用事件桩把它钉住。
 */
const path = require('path');

const windowHandlers = {};
global.window = { devicePixelRatio: 1, addEventListener: (n, fn) => { windowHandlers[n] = fn; }, removeEventListener: () => {} };
global.document = { documentElement: { getAttribute: () => 'dark' },createElement:()=>({getContext:()=>({drawImage(){}})}) };
global.getComputedStyle = () => ({ getPropertyValue: () => '' });

const web = path.resolve(__dirname, '..', 'www', 'js');
require(path.join(web, 'util.js'));
require(path.join(web, 'kline.js'));
const K = global.window.YB.kline;

const noop = () => {};
let barPaints=0,imagePaints=0;
function makeCtx() {
  return {
    setTransform: noop, clearRect: noop, beginPath: noop, moveTo: noop, lineTo: noop,
    stroke: noop, fill: noop, fillRect: noop, strokeRect(){barPaints++;},fillText: noop,drawImage(){imagePaints++;},
    measureText: (t) => ({ width: String(t).length * 6 }),
    setLineDash: noop, save: noop, restore: noop,
    arcTo: noop, quadraticCurveTo: noop, arc: noop, closePath: noop,
    translate: noop, scale: noop, rotate: noop, clip: noop,
    font: '', textBaseline: '', textAlign: '', lineWidth: 1, globalAlpha: 1,
    strokeStyle: '', fillStyle: ''
  };
}

const handlers = {};
const canvas = {
  clientWidth: 360, clientHeight: 420, width: 0, height: 0,
  getContext: () => makeCtx(),
  getBoundingClientRect: () => ({ left: 12, top: 0, width: 360, height: 420 }),
  addEventListener: (name, fn) => { handlers[name] = fn; },
  removeEventListener:()=>{},
  style: {}
};

const bars = [];
let px = 30;
for (let i = 0; i < 120; i++) {
  const o = px, c = +(px * (1 + Math.sin(i / 8) * 0.02)).toFixed(2);
  bars.push({ date: '2026-0' + (1 + (i % 9)) + '-' + String((i % 28) + 1).padStart(2, '0'),
    open: o, close: c, high: +(Math.max(o, c) * 1.01).toFixed(2),
    low: +(Math.min(o, c) * 0.99).toFixed(2), vol: 1e6 });
  px = c;
}

K.draw(canvas, bars, { visible: 30, axisFormat: 'day' });
K.attach(canvas, bars, () => {}, { visible: 30, axisFormat: 'day' });

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? '  → ' + detail : '')); }
}

function touch(x, y) {
  return { touches: [{ clientX: x, clientY: y }], changedTouches: [{ clientX: x, clientY: y }],
    cancelable: true, prevented: false,
    preventDefault() { this.prevented = true; } };
}

console.log('触摸手势分流\n');

// 1) 按下时不能阻止默认行为，否则一开始就掐断滚动
{
  const e = touch(200, 200);
  handlers.touchstart(e);
  ok('touchstart 不阻止默认行为（否则页面滑不动）', e.prevented === false, e.prevented);
}

// 2) 纵向滑动：交给页面滚动
{
  handlers.touchstart(touch(200, 200));
  const e = touch(201, 240);      // 主要向下移动
  handlers.touchmove(e);
  ok('纵向滑动不阻止默认行为（页面可以滚）', e.prevented === false, e.prevented);
}

// 3) 横向滑动：接管，用于看 K 线
{
  handlers.touchstart(touch(200, 200));
  const e = touch(260, 202);      // 主要横向移动
  handlers.touchmove(e);
  ok('横向滑动阻止默认行为（接管看图）', e.prevented === true, e.prevented);
}

// 4) 纵向判定之后，后续横向位移也不应重新接管（避免滚动中途被抢）
{
  handlers.touchstart(touch(200, 200));
  handlers.touchmove(touch(201, 260));   // 先纵向
  const e = touch(280, 262);             // 再横向
  handlers.touchmove(e);
  ok('一旦判定为纵向就不再抢事件', e.prevented === false, e.prevented);
}

// 5) 微小抖动不应误判为横向
{
  handlers.touchstart(touch(200, 200));
  const e = touch(202, 201);
  handlers.touchmove(e);
  ok('小于阈值的抖动不触发接管', e.prevented === false, e.prevented);
}

// 6) 轻点：显示十字光标（回调收到下标）
{
  let got = null;
  const h2 = {};
  const c2 = Object.assign({}, canvas, {
    addEventListener: (n, f) => { h2[n] = f; }
  });
  K.draw(c2, bars, { visible: 30, axisFormat: 'day' });
  K.attach(c2, bars, (bar, i) => { got = i; }, { visible: 30, axisFormat: 'day' });
  h2.touchstart(touch(200, 200));
  h2.touchend(touch(200, 201));
  ok('轻点图表显示该根 K 线的十字光标', got != null && got >= 0, got);
}

{
  K.draw(canvas,bars,{visible:30});const paints=barPaints;
  K.draw(canvas,bars,{visible:30,cross:110});K.draw(canvas,bars,{visible:30,cross:111});
  ok('十字光标移动复用底图而不重画全部蜡烛',barPaints===paints&&imagePaints>=2);
  const short=bars.slice(-2);K.draw(canvas,short,{visible:30});
  ok('两根数据不会得到负起始下标',K.layout().from===0&&K.layout().visible===2);
  K.draw(canvas,Array.from({length:3000},(_,i)=>bars[i%bars.length]),{});
  ok('默认最多绘制240根可见K线',K.layout().visible===240);
  K.draw(canvas,bars,{visible:30});const tailPaint=barPaints;bars[bars.length-1].close+=.1;
  K.draw(canvas,bars,{visible:30,cross:111});ok('尾部行情更新使底图缓存失效',barPaints>tailPaint);
  let scheduled=[],cancelled=0;
  global.requestAnimationFrame=fn=>{scheduled.push(fn);return scheduled.length;};global.cancelAnimationFrame=()=>cancelled++;
  const h={},c=Object.assign({},canvas,{addEventListener:(n,f)=>h[n]=f});K.draw(c,bars,{visible:30});const detach=K.attach(c,bars,null,{visible:30});
  h.mousedown({clientX:200});h.mousemove({clientX:210});h.mousemove({clientX:220});
  ok('一帧内连续拖动只调度一次绘制',scheduled.length===1);detach();
  ok('解绑清理待绘制帧',cancelled===1);
  delete global.requestAnimationFrame;delete global.cancelAnimationFrame;
}

// 7) 鼠标单击保留十字光标；再次点击同一根才清除
{
  const got = [], h = {};
  const c = Object.assign({}, canvas, { addEventListener: (n, f) => { h[n] = f; } });
  K.draw(c, bars, { visible: 30, axisFormat: 'day' });
  K.attach(c, bars, (bar, i) => got.push(i), { visible: 30, axisFormat: 'day' });
  h.mousedown({ clientX: 200, clientY: 200 });
  const first = got.at(-1);
  windowHandlers.mouseup({});
  ok('鼠标单击后松开不清空十字光标', first >= 0 && got.at(-1) === first, got.join(','));
  h.mousedown({ clientX: 200, clientY: 200 });
  windowHandlers.mouseup({});
  ok('再次点击同一根才清除十字光标', got.at(-1) === -1, got.join(','));
}

// 8) 本地快照的紧凑日期按 ISO 显示；高价指数右轴自适应
{
  const texts = [];
  const ctx3 = makeCtx(); ctx3.fillText = (t) => texts.push(String(t));
  const c3 = Object.assign({}, canvas, { getContext: () => ctx3, width: 0, height: 0 });
  const compact = Array.from({ length: 40 }, (_, i) => ({
    date: '2026' + String(1 + (i % 12)).padStart(2, '0') + String(1 + (i % 28)).padStart(2, '0'),
    open: 10, close: 10 + i * 0.01, high: 10.2, low: 9.8, vol: 1e6
  }));
  K.draw(c3, compact, { visible: 30, axisFormat: 'day' });
  ok('紧凑日期 YYYYMMDD 与 ISO 日期显示一致', texts.includes('11-11') && !texts.includes('111'),
    texts.filter(t => /^\d/.test(t)).slice(0, 6).join(','));
  const hi = compact.map(b => ({ ...b, open: b.open * 300, close: b.close * 300, high: b.high * 300, low: b.low * 300 }));
  K.draw(c3, hi, { visible: 30, axisFormat: 'day' });
  ok('高价右轴按标签实测加宽（十字光标气泡不再固定 46px）', K.layout() && K.layout().padR > 46,
    K.layout() && K.layout().padR);
}

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
