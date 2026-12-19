'use strict';
const assert=require('assert'),{webcrypto}=require('crypto'),path=require('path');
const disk=new Map();let failWrite=false;
global.window={crypto:webcrypto,addEventListener(){},localStorage:{get length(){return disk.size;},key:i=>Array.from(disk.keys())[i],getItem:k=>disk.get(k)||null,
  setItem(k,v){if(failWrite)throw Error('quota');disk.set(k,v);},removeItem:k=>disk.delete(k)}};
global.document={documentElement:{},addEventListener(){}};
for(const f of ['util','engine','backup','portfolio'])require(path.join(__dirname,'../www/js/'+f+'.js'));
const {backup:B,util:U,pf:P}=window.YB;let pass=0,fail=0;
function canonical(x){
  if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
  if(x&&typeof x==='object')return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
  return JSON.stringify(x);
}
function hash(x){const t=typeof x==='string'?x:canonical(x);let h=2166136261;
  for(let i=0;i<t.length;i++)h=Math.imul(h^t.charCodeAt(i),16777619);return (h>>>0).toString(16).padStart(8,'0');}
function ok(n,c){try{assert.ok(c);pass++;console.log('  ✓ '+n);}catch(e){fail++;console.log('  ✗ '+n);}}
async function rejects(fn){try{await fn();return false;}catch(e){return true;}}
(async()=>{
  P.add({code:'600001',name:'样本',shares:100,cost:10});P.watchAdd('600002','自选',12);U.store.set('capital',123456);
  U.store.set('ledger.2026-12-02',{date:'2026-12-02',market:{mes:50},top:[]});
  U.store.set('pool.getTopicZTPool.20261202',[{huge:'cache'}]);U.store.set('kline.day.sh600001',{bars:[]});
  const data=B.create();ok('备份包含持仓自选和设置',B.inspect(data).positions===1&&B.inspect(data).watch===1&&data.entries.capital===123456);
  ok('行情缓存不进入备份',!Object.keys(data.entries).some(k=>/^(pool|kline)\./.test(k)));
  ok('真实带横线日期的判定账本被纳入备份',B.inspect(data).ledgers===1&&!!data.entries['ledger.2026-12-02']);
  const plain=await B.encode('');ok('明文备份可以校验读取',(await B.decode(plain,'')).checksum===data.checksum);
  const encrypted=await B.encode('test-passphrase');ok('加密备份不暴露股票名称或成本',!encrypted.includes('样本')&&!encrypted.includes('positions'));
  ok('正确口令可恢复AES-GCM备份',B.inspect(await B.decode(encrypted,'test-passphrase')).positions===1);
  const legacy=JSON.parse(plain);
  legacy.entries['paper.account']={version:'shadow-1.0.0',journal:[]};
  legacy.entries['paper.archives']=[{id:'paper-1',seal:'abc',openPositions:0}];
  legacy.checksum=hash(legacy.entries);
  B.restore(legacy);
  ok('旧备份中的影子账户被丢弃，其余个人数据照常恢复',
    U.store.get('paper.account',null)===null&&U.store.get('paper.archives',null)===null&&P.list().length===1);
  ok('错误口令拒绝导入',await rejects(()=>B.decode(encrypted,'wrong-passphrase')));
  const bad=JSON.parse(plain);bad.entries.positions[0].shares=-1;bad.checksum=hash(bad.entries);
  ok('非法股数在写盘前拒绝',await rejects(()=>B.restore(bad))&&P.list()[0].shares===100);
  const extra=JSON.parse(plain);extra.entries['kline.inject']='x';extra.checksum=hash(extra.entries);
  ok('非个人数据项不允许借备份导入',await rejects(()=>B.restore(extra)));
  const changed=JSON.parse(plain);changed.entries.positions[0].cost=30;
  ok('误改内容完整性校验失败',await rejects(()=>B.restore(changed)));
  U.store.set('hist',{x:{mes:30}});B.restore(data);
  ok('恢复替换个人数据但不清理行情缓存',U.store.get('hist',null)===null&&!!U.store.get('pool.getTopicZTPool.20261202',null));
  failWrite=true;ok('提交失败不覆盖原持仓',await rejects(()=>B.restore(data))&&P.list()[0].cost===10);failWrite=false;
  const old=P.list()[0].id;failWrite=true;ok('清仓写盘失败不丢持仓或增加交割单',await rejects(()=>P.close(old,11))&&P.list().length===1&&P.closedList().length===0);failWrite=false;
  P.close(old,11);ok('清仓现金记录与持仓一次提交',P.list().length===0&&P.closedList().length===1);
  const journal={positions:[{id:'x',code:'600003',name:'恢复',shares:100,cost:3}],closed:[]};
  const set=window.localStorage.setItem;let writes=0;
  window.localStorage.setItem=(k,v)=>{if(++writes>1)throw Error('interrupt');set(k,v);};
  ok('提交后检查点失败仍有完整一致读取',U.store.batch(journal)&&P.list()[0].code==='600003'&&P.closedList().length===0&&U.store.quota().pending>0);
  const freshWindow={localStorage:window.localStorage,addEventListener(){}};
  const context=require('vm').createContext({window:freshWindow,document:{},Date,Set,Map,Proxy,JSON});
  require('vm').runInContext(require('fs').readFileSync(path.join(__dirname,'../www/js/util.js'),'utf8'),context);
  ok('重启会话仍从持久意图恢复一致账本',freshWindow.YB.util.store.get('positions',[])[0].code==='600003'&&freshWindow.YB.util.store.get('closed',null).length===0);
  window.localStorage.setItem=set;ok('后续恢复检查点并释放待保存状态',U.store.recover()&&U.store.quota().pending===0);
  ok('过深备份与原型字段拒绝',await rejects(()=>B.decode('{"type":"yeren-user-backup","version":1,"entries":{"__proto__":{}},"checksum":"x"}','')));
  const before=JSON.stringify({positions:P.list(),closed:P.closedList()});
  ok('超大文本不进入解析',await rejects(()=>B.decode('x'.repeat(13*1024*1024),''))&&before===JSON.stringify({positions:P.list(),closed:P.closedList()}));
  const cl=Array.from({length:200},(_,i)=>({id:'closed'+i,code:'600004',name:'旧记录',shares:100,cost:2,exitPrice:3,pnl:100}));U.store.set('closed',cl);
  const current=P.list()[0];P.close(current.id,4);ok('第201笔交割不再删掉旧盈亏',P.closedList().length===201&&P.closedList().some(x=>x.id==='closed199'));
  const crypto=window.crypto;window.crypto={};ok('加密不可用不会悄悄降级明文',await rejects(()=>B.encode('safe-passphrase')));window.crypto=crypto;
  const state=U.createState({market:null});const a=state.begin('quotes'),b=state.begin('quotes');
  ok('旧异步响应不会覆盖新任务',!a()&&b());state.commit({market:{id:1}});
  ok('状态变化保留有界字段轨迹',state.value.market.id===1&&state.trace()[0].key==='market');state.invalidate();ok('恢复数据后旧任务全部失效',!b());
  window.__ybBridgeToken='native-save-test';let request;
  window.AndroidBridge={saveFile(name,mime,data,id,token){request={name,mime,data,id,token};return true;}};
  let finished=false;const save=B.saveFile(new TextEncoder().encode('中文保存'),'test.json','application/json').then(r=>{finished=true;return r;});
  await Promise.resolve();ok('手机文件未完成写入前不报告成功',!finished&&request.token==='native-save-test');
  window.__ybFileSaved(request.id,true,'错误来源','different-token');await Promise.resolve();ok('伪造保存回调不改变状态',!finished);
  window.__ybFileSaved(request.id,true,'文件已保存','native-save-test');ok('原生写盘成功才确认已保存',(await save).saved&&Buffer.from(request.data,'base64').toString('utf8')==='中文保存');
  const cancel=B.saveFile(new Uint8Array([1]),'test.zip','application/zip');window.__ybFileSaved(request.id,false,'已取消保存','native-save-test');
  ok('取消系统保存不会假称导出成功',!(await cancel).saved);
  window.AndroidBridge.saveFile=()=>false;ok('原生忙或拒绝时可见失败',await rejects(()=>B.saveFile(new Uint8Array([1]),'x.zip','application/zip')));
  window.AndroidBridge={};ok('旧安装包明确提示升级而不发无效Blob下载',await rejects(()=>B.saveFile(new Uint8Array([1]),'x.zip','application/zip')));
  delete window.AndroidBridge;
  console.log('\n通过 '+pass+' / 失败 '+fail);process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1);});
