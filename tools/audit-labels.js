#!/usr/bin/env node
'use strict';
// Frozen parameters, same production detectors, next-open paired baseline; no threshold search.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const ROOT=path.resolve(__dirname,'..'),OUT=path.join(ROOT,'reports');
const configuration=path.join(ROOT,'.verification/data-paths.json');
const paths=fs.existsSync(configuration)?JSON.parse(fs.readFileSync(configuration,'utf8')):
  {project:ROOT,data:path.join(__dirname,'../data/relay-data')};
const DATA=paths.data;
global.window={};
require(path.join(ROOT,'www/js/util.js'));
require(path.join(ROOT,'www/js/engine.js'));
const E=window.YB.engine,raw=JSON.parse(fs.readFileSync(path.join(OUT,'audit-bars.json'),'utf8'));
const detectorFingerprint=crypto.createHash('sha256').update([
  E.detectSignals,E.detectShakeout,E.swingPatterns,E.shortPool,E.rankMainlines,E.trendOfBars,E.pickByTrend
].map(fn=>fn.toString()).join('\n')).digest('hex');
const read=f=>JSON.parse(fs.readFileSync(path.join(DATA,f),'utf8'));
const pools=read('ths-pools.json'),blocks=read('bk-compact.json'),market=read('market-history.json');
const emPools=JSON.parse(fs.readFileSync(path.join(paths.project,'tools/relay-pools.json'),'utf8'));
const H=[3,5,10,20],PRIMARY=5,COST=0.003,START='2023-01-03',HOLDOUT='2026-01-01';
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const median=a=>{if(!a.length)return null;const s=a.slice().sort((a,b)=>a-b),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const round=v=>v==null||!Number.isFinite(v)?null:+v.toFixed(6);
function hac(values,lag) {
  const n=values.length,m=mean(values);
  if(n<3)return {mean:m,se:null,t:null};
  let variance=values.reduce((s,x)=>s+(x-m)**2,0)/n;
  for(let k=1;k<=Math.min(lag,n-1);k++){
    let cov=0;for(let i=k;i<n;i++)cov+=(values[i]-m)*(values[i-k]-m);
    variance+=2*(1-k/(lag+1))*cov/n;
  }
  const se=Math.sqrt(Math.max(0,variance)/n);
  return {mean:m,se,t:se>0?m/se:null};
}
function wilson(w,n){if(!n)return [null,null];const z=1.96,p=w/n,den=1+z*z/n,c=(p+z*z/(2*n))/den,d=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/den;return [c-d,c+d];}
const map={},series={},dates=new Set(),allEvents={},baseline={},skips={},inventory=new Set();
for(const code of Object.keys(raw)){
  const rows=raw[code];
  series[code]=rows.map(r=>({date:r[0],open:r[1],high:r[2],low:r[3],close:r[4],vol:r[5],rawClose:r[6],di:r[7]}));
  map[code]={};rows.forEach((r,i)=>{map[code][r[0]]=i;dates.add(r[0]);});
}
const mkt={};market.dates.forEach((d,i)=>mkt[d]={zt:market.zt[i],dt:market.dt[i],zb:market.zb[i],maxBoard:market.height[i],up:market.up[i],down:market.down[i],premium:market.prem[i],volRatio:i>=5?market.vol[i]/mean(market.vol.slice(i-5,i)):1});
const regime=d=>mkt[d]?E.regimeOf(mkt[d]):'未知';
function entry(code,i){
  const b=series[code],a=b[i],next=b[i+1];
  if(!next||next.di!==a.di+1||!(next.open>0))return false;
  // At-limit opening is excluded even if later unlocked: no assumed queue execution.
  return Math.abs(next.open/a.close-1)<E.limitChg(code)-0.0001;
}
function outcome(code,i,h){
  const b=series[code],last=b[i+h];
  if(!last||last.di!==b[i].di+h)return null;
  const lower=i+h>0 && last.open/b[i+h-1].close-1<=-E.limitChg(code) && Math.abs(last.high-last.low)<0.0001*last.close;
  return {gross:last.close/b[i+1].open-1,exitLocked:lower};
}
function add(id,code,i,family='daily',scope='universe'){
  inventory.add(id);
  const d=series[code][i].date;
  if(!entry(code,i)){skips[id]=(skips[id]||0)+1;return;}
  const o={code,date:d,regime:regime(d),family,scope};
  for(const h of H){const r=outcome(code,i,h);if(r)o['r'+h]=r.gross,o['locked'+h]=r.exitLocked;}
  (allEvents[id]=allEvents[id]||[]).push(o);
}
console.log('Building same-entry baseline for '+Object.keys(series).length+' codes');
for(const code of Object.keys(series)){
  const b=series[code];
  for(let i=250;i<b.length-1;i++){
    if(b[i].date<START||!entry(code,i))continue;
    const d=b[i].date,day=baseline[d]||(baseline[d]={});
    for(const h of H){const r=outcome(code,i,h);if(r)(day[h]=day[h]||[]).push(r.gross);}
  }
}
const baseMedian={};for(const d of Object.keys(baseline)){baseMedian[d]={};for(const h of H)baseMedian[d][h]=median(baseline[d][h]||[]);}
let done=0;
const types=['分歧转一致','低位放量涨停','缩量回踩阴线','龙头首阴','高位放量滞涨','跌破20日线','主力洗盘','突破回踩','二波低吸','老龙反抽','断板首日','断板次日大幅高开'];
types.forEach(x=>inventory.add(x));
const pbMap={pullback:'强趋势回踩',breakout:'平台突破',weeklyPullback:'周线多头回踩',limitBase:'涨停后横盘'};
console.log('Walk-forward production signals; progress every100 codes');
for(const code of Object.keys(series)){
  const b=series[code],lastHit={};
  for(let i=250;i<b.length-1;i++){
    if(b[i].date<START)continue;
    const w=b.slice(Math.max(0,i-259),i+1),lim=E.limitChg(code);
    let has=false;for(let j=Math.max(1,i-19);j<=i;j++)if(b[j].close/b[j-1].close-1>=lim){has=true;break;}
    const detected=E.detectSignals(w,{code,hasLimitUp20:has});
    const pb=E.swingPatterns(w,code);
    for(const key of Object.keys(pbMap))if(pb[key])detected.push({type:pbMap[key]});
    for(const sig of detected){
      const cooldown=pbMap && Object.values(pbMap).includes(sig.type)?20:5;
      if(lastHit[sig.type]!=null&&i-lastHit[sig.type]<cooldown)continue;
      lastHit[sig.type]=i;add(sig.type,code,i);
    }
  }
  if(++done%100===0)console.log(done+'/'+Object.keys(series).length);
}
// Exact historical concept snapshots: no modern cap data or invented turnover for missing fields.
const poolBase={};
const poolDays=Object.keys(pools).sort(),compact=d=>d.replace(/-/g,''),normal=d=>d.length===8?d.slice(0,4)+'-'+d.slice(4,6)+'-'+d.slice(6):d;
function historicalPool(d){
  const concepts={};for(const block of blocks[d]||[])for(const code of block.codes||[])if(!concepts[code]||block.codes.length>concepts[code].n)concepts[code]={name:block.name,n:block.codes.length,days:block.days};
  const emd={};for(const x of emPools[d]||[])emd[x.code]=x;
  return (pools[d]||[]).map(x=>{
    const i=map[x.code]&&map[x.code][normal(d)],bars=series[x.code];if(i==null||i<1)return null;
    let streak=0;for(let j=i;j>0&&bars[j].close/bars[j-1].close-1>=E.limitChg(x.code);j--)streak++;
    const e=emd[x.code]||{},cm=concepts[x.code];
    return Object.assign({},x,e,{price:bars[i].rawClose,boards:Math.max(1,streak),pct:(bars[i].close/bars[i-1].close-1)*100,
      amount:e.amount||bars[i].rawClose*bars[i].vol*100,industry:cm?cm.name:'其他',conceptDays:cm?cm.days:0,
      src:emd[x.code]?'em':'ths',_hasFields:!!emd[x.code],_idx:i});
  }).filter(Boolean);
}
console.log('Replaying short-pool labels');
for(let di=1;di<poolDays.length;di++){
  const d=poolDays[di],date=normal(d),pool=historicalPool(d),prev=historicalPool(poolDays[di-1]);
  if(!pool.length||!(blocks[d]||[]).length)continue;
  const prevQuotes={};for(const x of prev){const i=map[x.code][date],b=series[x.code];if(i!=null&&i>0)prevQuotes[x.code]={pct:(b[i].close/b[i-1].close-1)*100};}
  const em=E.emotion(mkt[date]||{}),main=E.rankMainlines(pool,{prevPool:prev,prevQuotes,extras:[],indexPct:0});
  const cands=pool.map(x=>Object.assign({},x,{bars:series[x.code].slice(0,x._idx+1),
    trend:E.trendOfBars(series[x.code].slice(0,x._idx+1))}));
  const leader=E.pickByTrend(cands);
  const scored=E.shortPool(pool,{heightCap:em.heightCap,emotion:em,mainline:main.map,prevPool:prev,
    leader:leader||{code:'unavailable'}});
  const pb={};for(const h of H)pb[h]=[];
  for(const x of pool)if(entry(x.code,x._idx))for(const h of H){const o=outcome(x.code,x._idx,h);if(o)pb[h].push(o.gross);}
  poolBase[date]={};for(const h of H)poolBase[date][h]=mean(pb[h]);
  for(const x of scored.list){
    const labels=new Set(x.tags||[]);
    if(labels.delete('总龙'))labels.add('池内趋势首位代理');
    for(const flag of x.flags||[])if(flag.includes('黑名单'))for(const mark of flag.match(/[①②③④⑤⑥⑦]/g)||[])labels.add('黑名单'+mark);
    if(x.veto)labels.add('硬否决');
    if(x.focusOnly)labels.add('高度压制非龙头');
    if(x._hasFields){labels.add(x.score>=70?'评分≥70':x.score<45?'评分<45':'评分45~69');}
    for(const label of labels){
      if(/炸板\d/.test(label))continue;
      if(['中军','烂板回封','硬否决','龙一','并列龙一','跟风'].includes(label)&&!x._hasFields)continue;
      if(label==='池内趋势首位代理'&&!leader)continue;
      add(label,x.code,x._idx,'pool','pool');
    }
  }
}
function summarize(events,h){
  const rows=events.filter(e=>Number.isFinite(e['r'+h])&&Number.isFinite((e.scope==='pool'?poolBase:baseMedian)[e.date]?.[h]));
  if(!rows.length)return {n:0,days:0};
  const daily={};let locked=0;
  for(const e of rows){const base=(e.scope==='pool'?poolBase:baseMedian)[e.date][h];(daily[e.date]=daily[e.date]||[]).push(e['r'+h]-base);if(e['locked'+h])locked++;}
  const dateKeys=Object.keys(daily).sort(),dailyValues=dateKeys.map(d=>mean(daily[d])),test=hac(dailyValues,h);
  const abs=rows.map(e=>e['r'+h]),net=abs.map(x=>x-COST),wins=net.filter(x=>x>0).length,ci=wilson(wins,net.length);
  return {n:rows.length,days:dateKeys.length,gross:round(mean(abs)),net:round(mean(net)),medianNet:round(median(net)),
    winNet:round(wins/net.length),win95:ci.map(round),p05:round(net.slice().sort((a,b)=>a-b)[Math.floor(net.length*.05)]),
    lift:round(mean(rows.map(e=>e['r'+h]-(e.scope==='pool'?poolBase:baseMedian)[e.date][h]))),
    dailyLift:round(test.mean),hacT:round(test.t),dailyCI:[round(test.mean-1.96*test.se),round(test.mean+1.96*test.se)],
    lockedExitRate:round(locked/rows.length),costSensitivity:{bps10:round(mean(abs)-.001),bps30:round(mean(abs)-.003),bps60:round(mean(abs)-.006)}};
}
const labels={};
for(const id of inventory){
  const ev=allEvents[id]||[],o={skippedEntry:skips[id]||0,horizons:{},years:{},regimes:{}};
  for(const h of H)o.horizons[h]=summarize(ev,h);
  for(const year of ['2023','2024','2025','2026'])o.years[year]=summarize(ev.filter(e=>e.date.startsWith(year)),PRIMARY);
  for(const r of ['强','中性','弱'])o.regimes[r]=summarize(ev.filter(e=>e.regime===r),PRIMARY);
  o.development=summarize(ev.filter(e=>e.date<HOLDOUT),PRIMARY);o.holdout=summarize(ev.filter(e=>e.date>=HOLDOUT),PRIMARY);
  const s=o.horizons[PRIMARY],v=o.holdout;
  o.role=['高位放量滞涨','跌破20日线','断板首日','断板次日大幅高开'].includes(id)||/黑名单|硬否决|高度压制/.test(id)?'风险纪律':ev[0]?.scope==='pool'?'池内描述':'候选形态';
  o.status=s.days<30||s.n<100?'样本不足':s.dailyCI[0]>0&&s.net>0&&v.days>=30&&v.dailyCI[0]>0&&v.net>0?'待独立复验':s.dailyCI[1]<0?'相对表现偏弱':'未确认稳定优势';
  labels[id]=o;
}
const result={meta:{asOf:'2026-12-01',start:START,end:market.dates[market.dates.length-1],holdoutStart:HOLDOUT,primaryHorizon:PRIMARY,
  entry:'signal day t, next open t+1; exit close t+h; h>=3 permits A-share T+1; no stops or intraday fill assumptions',
  costBps:30,cooldown:'daily signals5 sessions; swing20; pool labels repeated daily',baseline:'daily: same-entry same-exit cross-sectional median; pool: same-day eligible pool mean',
  uncertainty:'daily equal-weight lift; Newey-West Bartlett HAC lag=h; 95% normal CI; descriptive Wilson event win CI',
  multipleTesting:'16 daily hypotheses + descriptive pool labels, no family-wise correction; significance is exploratory',
  caveats:['active-stock universe has survivorship/lookahead selection','2026 chronological segment reused in previous research, not untouched out-of-sample','no historical ST membership; nominal code limits only','exit locked-down is marked at close, not guaranteed liquidation','pool replay omits live incumbent lock/industry bridge/extras; metadata restrictions apply','missing pool cap/turnover not fabricated; affected identity/score labels only full-field rows','daily volume uses fixed qlib volume scale; corporate-action volume discontinuities remain'],
  detectorSHA256:detectorFingerprint,
  inputSHA256:crypto.createHash('sha256').update(fs.readFileSync(path.join(OUT,'audit-bars.json'))).digest('hex'),
  engineSHA256:crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,'www/js/engine.js'))).digest('hex')},labels};
fs.writeFileSync(path.join(OUT,'label-evidence.json'),JSON.stringify(result,null,2));
const pct=v=>v==null?'—':(v*100).toFixed(2)+'%',num=v=>v==null?'—':v.toFixed(2);
const lines=['# 标签回测审查 · 2026-12-01','','口径：信号后次日开盘入场，t+5收盘估值，双边成本合计30bp；同日同入场基线；按日期等权并以HAC(5)估计区间。结果为事件研究，非组合收益。',
  '', '用途区分：风险标签的正收益不表示应当买入，也不自动否定风控；本表没有测持仓退出、止损或最大回撤，只检验是否足以支持标签中的收益方向说法。池内身份为历史数据下的代理，不能冒充完整实盘身份。',
  '', '所有区间均为探索性比较，未通过多重假设的独立确认；不能挑选多个期限中最好的一档。主观察期限固定t+5；t+3/10/20、年度、环境与成本敏感性详见JSON。',
  '','| 标签 | 事件/日期 | 成本后均值 | 相对基线 | 日均超额95%区间 | HAC t | 2026成本后/日均超额 | 判定 |','|---|---:|---:|---:|---|---:|---|---|'];
for(const [id,o] of Object.entries(labels)){const s=o.horizons[5],v=o.holdout;lines.push(`| ${id} | ${s.n}/${s.days} | ${pct(s.net)} | ${pct(s.lift)} | ${s.dailyCI?s.dailyCI.map(pct).join(' ~ '):'—'} | ${num(s.hacT)} | ${pct(v.net)}/${pct(v.dailyLift)} | ${o.status} |`);}
lines.push('','不能回测的标签：成交确认、核心实时受损、尾盘承接、封单衰减等缺历史分时/盘口/固定锚点记录；不得补造历史输入。','',...result.meta.caveats.map(s=>'- '+s));
fs.writeFileSync(path.join(OUT,'标签回测结果.md'),lines.join('\n'));
console.log('Wrote '+Object.keys(labels).length+' labels; '+Object.values(allEvents).reduce((s,a)=>s+a.length,0)+' events');
