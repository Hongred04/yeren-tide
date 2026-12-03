/* Portable user data only. Quotes and regenerable caches are deliberately excluded. */
(function (YB) {
  'use strict';
  if(YB.require)YB.require('backup',['util','shadow']);
  const U=YB.util,S=YB.shadow,MAX=12*1024*1024;
  const SETTINGS=['theme','capital','stopPct','refreshSec','autoRefresh','sourcePref','checks','feerate','updateBase',
    'phase.lock','emotion.phaseLock','risk.anchors','leaderLock'];
  function owned(k){return SETTINGS.includes(k)||['positions','closed','watch','hist'].includes(k)||/^ledger\.(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(k)||
    k===S.KEY||k===S.KEY+'.archives'||k.startsWith(S.KEY+'.archive.');}
  function sane(value,depth){
    if(depth>30)throw Error('备份层级过深');
    if(value && typeof value==='object')Object.keys(value).forEach(k=>{
      if(['__proto__','prototype','constructor'].includes(k))throw Error('备份包含非法字段');sane(value[k],depth+1);
    });
  }
  function validate(entries){
    if(!entries||Array.isArray(entries)||typeof entries!=='object')throw Error('备份内容结构不正确');
    sane(entries,0);
    Object.keys(entries).forEach(k=>{if(!owned(k))throw Error('备份含不支持的数据项：'+k);});
    const rows=(k,max)=>{const a=entries[k]||[];if(!Array.isArray(a)||a.length>max)throw Error(k+'记录过多或格式不正确');return a;};
    const finite=n=>typeof n==='number'&&Number.isFinite(n);
    for(const k of ['positions','closed','watch']){
      const seen=new Set();rows(k,k==='watch'?30:3000).forEach(r=>{
        if(!r||!/^\d{6}$/.test(r.code)||typeof r.name!=='string')throw Error(k+'股票记录不正确');
        if(k==='watch'){if(seen.has(r.code))throw Error('自选代码重复');seen.add(r.code);}
        else if(!Number.isInteger(r.shares)||r.shares<=0||!finite(r.cost)||r.cost<=0||typeof r.id!=='string')throw Error(k+'持仓数量或成本不正确');
        if(k==='positions'){if(seen.has(r.code)||seen.has(r.id))throw Error('持仓代码或编号重复');seen.add(r.code);seen.add(r.id);}
        if(k==='closed'&&(!finite(r.pnl)||!finite(r.exitPrice)||r.exitPrice<=0))throw Error('交割单金额不正确');
        if(k==='positions'&&r.stopPct!=null&&(!finite(r.stopPct)||r.stopPct<=0||r.stopPct>=100))throw Error('持仓止损参数不正确');
      });
    }
    const ranges={capital:[1,1e12],stopPct:[.01,99],refreshSec:[15,120]};
    Object.keys(ranges).forEach(k=>{if(k in entries&&(!finite(entries[k])||entries[k]<ranges[k][0]||entries[k]>ranges[k][1]))throw Error(k+'参数越界');});
    if('theme'in entries&&!['auto','dark','light'].includes(entries.theme))throw Error('主题参数不正确');
    if('sourcePref'in entries&&!['auto','tencent','sina'].includes(entries.sourcePref))throw Error('行情优先级不正确');
    if('autoRefresh'in entries&&typeof entries.autoRefresh!=='boolean')throw Error('刷新参数不正确');
    if('checks'in entries&&(!entries.checks||typeof entries.checks!=='object'||Array.isArray(entries.checks)||Object.values(entries.checks).some(x=>typeof x!=='boolean')))throw Error('执行清单结构不正确');
    for(const k of ['hist','risk.anchors','phase.lock','emotion.phaseLock','leaderLock'])if(k in entries&&(!entries[k]||typeof entries[k]!=='object'||Array.isArray(entries[k])))throw Error(k+'结构不正确');
    if(entries['risk.anchors']&&!Array.isArray(entries['risk.anchors'].items))throw Error('核心风险锚点结构不正确');
    if(entries.feerate){const f=entries.feerate;for(const k of ['commission','min','stamp','transfer'])if(!finite(f[k])||f[k]<0||f[k]>(k==='min'?100: .05))throw Error('费率参数不正确');}
    if(entries.updateBase && !/^https:\/\/[^\s]+$/.test(entries.updateBase))throw Error('更新地址格式不正确');
    for(const k of Object.keys(entries)){
      if(k==='hist'&&(!entries[k]||Array.isArray(entries[k])||typeof entries[k]!=='object'))throw Error('复盘结构不正确');
      if(/^ledger\./.test(k)&&(!entries[k]||entries[k].date!==k.slice(7)))throw Error('判定账本日期不一致');
      if(k===S.KEY&&!S.verify(entries[k]).ok)throw Error('影子日志校验未通过');
      if(k.startsWith(S.KEY+'.archive.')&&(!entries[k]||!S.verify(entries[k].account).ok))throw Error('影子归档校验未通过');
      if(k===S.KEY+'.archives'&&!Array.isArray(entries[k]))throw Error('影子归档目录不正确');
    }
    for(const row of entries[S.KEY+'.archives']||[]){
      if(!row||typeof row.id!=='string'||row.id.length>160||!entries[S.KEY+'.archive.'+row.id]||entries[S.KEY+'.archive.'+row.id].account.id!==row.id)throw Error('影子归档目录与日志不对应');
    }
    return entries;
  }
  function create(){
    const entries={};U.store.keys().filter(owned).forEach(k=>{entries[k]=U.store.get(k,null);});
    validate(entries);
    return {type:'yeren-user-backup',version:1,createdAt:Date.now(),entries,checksum:S.hash(entries)};
  }
  function inspect(data){
    if(!data||data.type!=='yeren-user-backup'||data.version!==1||S.hash(data.entries)!==data.checksum)throw Error('备份版本或完整性校验失败');
    validate(data.entries);
    return {positions:(data.entries.positions||[]).length,closed:(data.entries.closed||[]).length,watch:(data.entries.watch||[]).length,
      ledgers:Object.keys(data.entries).filter(k=>/^ledger\./.test(k)).length,shadow:!!data.entries[S.KEY],createdAt:data.createdAt};
  }
  function restore(data){
    inspect(data);
    const remove=U.store.keys().filter(k=>(owned(k)&&!(k in data.entries))||/^(?:snap\.|swing\.cache$|hot\.disk$|closeRefresh$)/.test(k));
    if(!U.store.batch(data.entries,remove))throw Error('备份尚未持久保存，原数据未替换；请释放空间后重试');
    return inspect(data);
  }
  function base64(bytes){let text='';for(let i=0;i<bytes.length;i++)text+=String.fromCharCode(bytes[i]);return btoa(text);}
  function bytes(text){return Uint8Array.from(atob(text),c=>c.charCodeAt(0));}
  async function key(password,salt){
    if(!window.crypto?.subtle)throw Error('当前环境不支持安全加密，请使用支持Web Crypto的浏览器或系统WebView');
    const material=await window.crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
    return window.crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:210000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  }
  async function encode(password){
    const data=create(),plain=JSON.stringify(data);if(plain.length>MAX)throw Error('备份超过12MB，请分别导出影子实验日志后再备份');
    if(!password)return plain;
    if(password.length<8)throw Error('加密口令至少8个字符');
    if(!window.crypto?.subtle)throw Error('当前环境不支持安全加密，请使用支持Web Crypto的浏览器或系统WebView');
    const salt=window.crypto.getRandomValues(new Uint8Array(16)),iv=window.crypto.getRandomValues(new Uint8Array(12));
    const encrypted=await window.crypto.subtle.encrypt({name:'AES-GCM',iv},await key(password,salt),new TextEncoder().encode(plain));
    return JSON.stringify({type:'yeren-encrypted-backup',version:1,salt:base64(salt),iv:base64(iv),data:base64(new Uint8Array(encrypted))});
  }
  async function decode(text,password){
    if(typeof text!=='string'||text.length>MAX)throw Error('备份文件过大或内容不可读');
    let data;try{data=JSON.parse(text);}catch(e){throw Error('不是有效的JSON备份');}
    if(data.type==='yeren-encrypted-backup'){
      if(data.version!==1||!password)throw Error('请输入此备份的加密口令');
      try{const salt=bytes(data.salt),iv=bytes(data.iv);if(salt.length!==16||iv.length!==12)throw Error('size');
        const plain=await window.crypto.subtle.decrypt({name:'AES-GCM',iv},await key(password,salt),bytes(data.data));
        data=JSON.parse(new TextDecoder().decode(plain));
      }catch(e){throw Error('口令不正确或加密备份已损坏');}
    }
    inspect(data);return data;
  }
  function download(text,name){
    const url=URL.createObjectURL(new Blob([text],{type:'application/json'})),a=document.createElement('a');
    a.href=url;a.download=name;document.body.appendChild(a);a.click();document.body.removeChild(a);setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  YB.backup={create,inspect,restore,encode,decode,download};
})(window.YB);
