/* 网络层单测：熔断器 + 缓存统计
 *
 * 为什么要测这个：熔断一旦误判（比如把腾讯也熔断），整个 App 会 60 秒没有任何行情，
 * 而且这种故障在界面上只表现为「数据不更新」，极难定位。所以把边界钉死。
 */
'use strict';
const path = require('path');

let now = 1700000000000;
const realNow = Date.now;
Date.now = () => now;

/* DOM 垫片：只给 inject 用 */
const fakeEl = () => ({
  style: {}, dataset: {},
  appendChild() {}, removeChild() {}, setAttribute() {}, addEventListener() {}
});
global.window = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
global.document = {
  querySelector: () => fakeEl(), querySelectorAll: () => [],
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  documentElement: { setAttribute() {}, getAttribute: () => 'dark', style: {} },
  createElement: () => fakeEl(), head: fakeEl(), body: fakeEl()
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };

require(path.resolve(__dirname, '..', 'www/js/util.js'));
require(path.resolve(__dirname, '..', 'www/js/net.js'));
const N = global.window.YB.net;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
};

(async () => {
  console.log('\n熔断器');
  ok('初始放行', N.allow('eastmoney') === true);

  N.mark('eastmoney', false, new Error('x'));
  N.mark('eastmoney', false, new Error('x'));
  ok('连败 2 次还不熔断（给瞬时抖动留余地）', N.allow('eastmoney') === true);

  N.mark('eastmoney', false, new Error('x'));
  ok('连败 3 次熔断', N.allow('eastmoney') === false);
  ok('熔断状态可读（给界面显示冷却倒计时）',
    N.breakerState('eastmoney').open === true && N.breakerState('eastmoney').leftMs > 0,
    N.breakerState('eastmoney'));

  let injected = 0;
  const origCreate = global.document.createElement;
  global.document.createElement = () => { injected++; return fakeEl(); };
  let err = null;
  try { await N.jsonp('https://push2ex.eastmoney.com/x'); } catch (e) { err = e; }
  ok('熔断期内不发请求（不注入 script）', injected === 0 && /cooling/.test(String(err)), String(err));
  global.document.createElement = origCreate;

  now += 60000;
  ok('冷却结束自动半开放行', N.allow('eastmoney') === true);

  N.mark('eastmoney', false, new Error('x'));
  ok('半开失败立即重新熔断', N.allow('eastmoney') === false);

  now += 60000;
  N.mark('eastmoney', true);
  ok('成功一次即完全恢复', N.allow('eastmoney') === true && N.breakerState('eastmoney').open === false);

  console.log('\n不该熔断的源');
  for (let i = 0; i < 10; i++) N.mark('tencent', false, new Error('timeout'));
  ok('腾讯连败 10 次也不熔断（否则整屏没行情）', N.allow('tencent') === true);
  for (let i = 0; i < 10; i++) N.mark('ths', false, new Error('timeout'));
  ok('同花顺同属限流型，会熔断', N.allow('ths') === false);

  console.log('\n缓存统计');
  let calls = 0;
  const prod = async () => { calls++; return { v: 1 }; };
  await N.cached('k1', 1000, prod);
  await N.cached('k1', 1000, prod);
  const info = N.cacheInfo();
  ok('同一 key 第二次走缓存', calls === 1 && info.hit >= 1, { calls, hit: info.hit });
  ok('缓存条目与命中率可读', info.entries >= 1 && info.hitRate > 0, info);

  now += 2000;
  await N.cached('k1', 1000, prod);
  ok('过期后重新取数', calls === 2, calls);

  const badProd = async () => { throw new Error('boom'); };
  let threw = false;
  try { await N.cached('k2', 1000, badProd); } catch (e) { threw = true; }
  const after = N.cacheInfo();
  ok('失败不写入缓存（不会把错误缓存一分钟）',
    threw && after.entries === info.entries + 0, { before: info.entries, after: after.entries });

  require(path.resolve(__dirname,'../www/js/sources.js'));
  const scripts=[],listeners=new Set();window.addEventListener=(type,fn)=>{if(type==='message')listeners.add(fn);};window.removeEventListener=(type,fn)=>listeners.delete(fn);
  const vm=require('vm');
  document.createElement=tag=>tag==='iframe'?{srcdoc:'',style:{},setAttribute(k,v){this[k]=v;},contentWindow:{}}:fakeEl();
  document.body.appendChild=frame=>{
    frame.parentNode={removeChild(){frame.removed=true;}};
    const match=frame.srcdoc.match(/<script>([\s\S]*)<\/script>/);
    const child={parent:{postMessage:payload=>{for(const fn of Array.from(listeners))fn({source:frame.contentWindow,data:payload});}},
      document:{createElement:()=>({}),head:{appendChild:script=>{scripts.push({script,frame,context:child});}}}};
    child.window=child;vm.runInNewContext(match[1],child);
  };
  const tick=()=>new Promise(r=>setImmediate(r));
  let forbidden=false;try{await N.jsonp('https://attacker.invalid/payload');}catch(e){forbidden=true;}
  ok('脚本入口在插入前拒绝未登记域名',forbidden&&scripts.length===0&&!Object.keys(window).some(k=>k.startsWith('__ybjp')));
  window.v_sh600001='yesterday';const first=N.vars('https://qt.gtimg.cn/q=sh600001',['v_sh600001']);await tick();scripts.at(-1).script.onload();
  let stale=false;try{await first;}catch(e){stale=true;}ok('本次未赋值不把主页面旧变量当新行情',stale&&window.v_sh600001==='yesterday');
  const count=scripts.length,one=N.vars('https://qt.gtimg.cn/q=a',['v_a']),two=N.vars('https://qt.gtimg.cn/q=a',['v_a']);await tick();
  ok('同名变量并发请求在独立上下文中互不覆盖',scripts.length===count+2);scripts[count].context.v_a='first';scripts[count+1].context.v_a='second';
  scripts[count+1].script.onload();scripts[count].script.onload();ok('乱序响应仍分别返回正确值',(await one).v_a==='first'&&(await two).v_a==='second'&&window.v_a===undefined);
  const json=N.jsonp('https://push2.eastmoney.com/x',{source:'em-quote'});await tick();const js=scripts.at(-1),callback=new URL(js.script.src).searchParams.get('cb');js.context[callback]({ok:true});await json;
  ok('JSONP成功立即销毁隔离页面和消息监听',js.frame.removed&&listeners.size===0&&window[callback]===undefined&&js.frame.sandbox==='allow-scripts');
  const timed=N.pick('https://ifzq.gtimg.cn/data','quote',{timeout:5});await tick();const abandoned=scripts.at(-1);
  let timeout=false;try{await timed;}catch(e){timeout=/timeout/.test(e.message);}
  ok('超时销毁隔离上下文并清理消息监听',timeout&&abandoned.frame.removed&&listeners.size===0);
  N.mark('ths',true);const fixed=N.capture('https://d.10jqka.com.cn/x','fixedQuote');await tick();const fixedFrame=scripts.at(-1);fixedFrame.context.fixedQuote({close:12});
  ok('固定回调在隔离页面取得数据并不污染主页面',(await fixed).close===12&&window.fixedQuote===undefined);
  const release=N.manifest('https://custom.example/update.js');await tick();const releaseFrame=scripts.at(-1);releaseFrame.context.YB_UPDATE={versionCode:99};releaseFrame.script.onload();
  ok('更新脚本同样隔离且不读取主页面残留元数据',(await release).versionCode===99&&window.YB_UPDATE===undefined);
  console.log('\n迟到请求不得覆盖新缓存');
  let releaseOld;
  const slow=N.cached('race-old',100,()=>new Promise(r=>{releaseOld=r;}));
  await tick();
  now+=500;
  await N.cached('race-old',100,()=>Promise.resolve('new'));
  releaseOld('old');
  await slow;
  const afterSlow=await N.cached('race-old',1000,()=>Promise.resolve('unexpected'));
  ok('旧请求迟到返回不覆盖已刷新的新值',afterSlow==='new',afterSlow);

  let rejectOld;
  const failing=N.cached('race-fail',100,()=>new Promise((_,rej)=>{rejectOld=rej;}));
  await tick();
  now+=500;
  await N.cached('race-fail',100,()=>Promise.resolve('good'));
  rejectOld(Error('late'));
  let lateFailed=false;try{await failing;}catch(e){lateFailed=true;}
  const kept=await N.cached('race-fail',1000,()=>Promise.resolve('recomputed'));
  ok('旧请求失败不删除较新的缓存',lateFailed&&kept==='good',kept);

  let syncThrow=false;try{await N.cached('sync-throw',10,()=>{throw Error('producer');});}catch(e){syncThrow=true;}
  ok('同步producer异常变成可捕获失败且不留缓存',syncThrow&&!N.cacheInfo().keys.includes('sync-throw'));

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  Date.now = realNow;
  process.exit(fail ? 1 : 0);
})();
