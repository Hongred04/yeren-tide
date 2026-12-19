/* Read-only, portable analysis export. No new quotes or simulated trades are created. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root){root.YB=root.YB||{};root.YB.exporter=api;}
})(typeof window==='undefined'?null:window,function(){
  'use strict';
  const text=new TextEncoder(),MAX=32*1024*1024;
  const clone=value=>JSON.parse(JSON.stringify(value));
  const array=value=>Array.isArray(value)?value:[];
  const cst=at=>Number.isFinite(at)?new Date(at+8*3600000).toISOString().slice(0,19).replace('T',' '):'';
  function cell(value){
    if(value==null)return '';
    let s=typeof value==='object'?JSON.stringify(value):String(value);
    // Keep user names/notes from becoming spreadsheet formulas. Raw JSON stays exact.
    if(typeof value==='string'&&/^[\s\u0000-\u001f]*[=+@-]/.test(s))s="'"+s;
    return '"'+s.replace(/"/g,'""')+'"';
  }
  function csv(columns,rows){return '\ufeff'+columns.join(',')+'\r\n'+rows.map(row=>columns.map(k=>cell(row[k])).join(',')).join('\r\n')+(rows.length?'\r\n':'');}
  function crc32(data){let crc=-1;for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^-1)>>>0;}
  function zip(files,at){
    const parts=[],directory=[];let offset=0,size=0;
    const date=new Date(at+8*3600000),year=Math.max(1980,Math.min(2107,date.getUTCFullYear()));
    const dosDate=((year-1980)<<9)|((date.getUTCMonth()+1)<<5)|date.getUTCDate();
    const dosTime=(date.getUTCHours()<<11)|(date.getUTCMinutes()<<5)|(date.getUTCSeconds()>>1);
    for(const file of files){
      const name=text.encode(file.name),data=text.encode(file.content),crc=crc32(data);
      size+=data.length;if(size>MAX)throw Error('分析包超过32MB，请先清理行情缓存后重试');
      const local=new Uint8Array(30+name.length),v=new DataView(local.buffer);
      v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);
      v.setUint16(10,dosTime,true);v.setUint16(12,dosDate,true);v.setUint32(14,crc,true);
      v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,name.length,true);local.set(name,30);
      const central=new Uint8Array(46+name.length),d=new DataView(central.buffer);
      d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);d.setUint16(6,20,true);d.setUint16(8,0x800,true);
      d.setUint16(12,dosTime,true);d.setUint16(14,dosDate,true);d.setUint32(16,crc,true);d.setUint32(20,data.length,true);d.setUint32(24,data.length,true);
      d.setUint16(28,name.length,true);d.setUint32(42,offset,true);central.set(name,46);
      parts.push(local,data);directory.push(central);offset+=local.length+data.length;
    }
    const centralSize=directory.reduce((n,p)=>n+p.length,0),end=new Uint8Array(22),v=new DataView(end.buffer);
    v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);
    const all=parts.concat(directory,[end]),out=new Uint8Array(offset+centralSize+22);let cursor=0;
    for(const part of all){out.set(part,cursor);cursor+=part.length;}return out;
  }
  function build(input){
    const data=clone(input),stored=data.stored||{},session=data.session||{},at=data.exportedAt||Date.now();
    const files=[],tables={},warnings=[];
    function table(name,columns,rows){files.push({name,content:csv(columns,rows)});tables[name]={rows:rows.length,columns};}
    const positions=array(stored.positions).filter(Boolean),closed=array(stored.closed).filter(Boolean),watch=array(stored.watch).filter(Boolean);
    table('positions.csv',['code','name','shares','cost','openedAt','lastBuy','stopPct','note','id'],positions);
    table('trades.csv',['id','code','name','shares','cost','exitPrice','fees','pnl','pnlPct','openedAt','exitAt','partial','remain'],closed);
    table('watchlist.csv',['code','name','base','added_at_cst'],watch.map(r=>({...r,added_at_cst:cst(r.at)})));
    const history=stored.hist||{};
    table('daily_market.csv',['date','mes','phase','zt','dt','maxBoard','volRatio','premium'],Object.keys(history).sort().map(date=>({date,...history[date]})));
    const ledgerKeys=Object.keys(stored).filter(k=>/^ledger\./.test(k)).sort(),decisions=[];
    for(const key of ledgerKeys){const rec=stored[key];if(!rec)continue;
      for(const [role,rows]of [['leader',rec.leader?[rec.leader]:[]],['companion',rec.companion?[rec.companion]:[]],['siege',rec.siege?[rec.siege]:[]],['candidate',array(rec.top)]])
        for(const r of rows.filter(Boolean))decisions.push({date:rec.date,role,...r,phase:rec.market?.phase,mes:rec.market?.mes,market:rec.market});
    }
    table('daily_decisions.csv',['date','role','code','name','boards','industry','hybk','concepts','alertRoom','score','tags','why','phase','mes','market'],decisions);
    table('current_candidates.csv',['code','name','industry','hybk','concepts','alertRoom','price','pct','score','boards','tags','flags','relay','executionQuote','sectorBreadth'],array(session.candidates).filter(Boolean));
    const quotes=[];for(const [code,q]of Object.entries(session.quotes||{}))if(q)quotes.push({code,...q,volume_unit:q.src==='eastmoney'?'shares':q.src==='tencent'||q.source==='sina'?'lots':'source_unit_unverified'});
    table('quotes.csv',['code','name','price','prevClose','prev','open','high','low','pct','amount','vol','volume_unit','time','src','source'],quotes);
    const bars=[];
    for(const [key,cache]of Object.entries(stored)){const m=/^kline\.(day|week|month)\.((?:sh|sz|bj)\d{6})$/.exec(key);if(!m||!Array.isArray(cache?.bars))continue;
      for(const b of cache.bars)bars.push({code:m[2],period:m[1],...b,cached_at_cst:cst(cache.at),source:cache.source||'cache_source_unrecorded',adjustment:'qfq_cache_not_independent_backtest',volume_unit:'cached_source_unit_unverified'});
    }
    table('cached_klines.csv',['code','period','date','open','high','low','close','vol','volume_unit','source','adjustment','cached_at_cst'],bars);
    files.push({name:'raw_local.json',content:JSON.stringify(data,null,2)});
    if(data.backup)files.push({name:'backup.json',content:JSON.stringify(data.backup)});
    else warnings.push('恢复备份未生成：'+(data.backupError||'个人数据校验未通过，原始值保留在raw_local.json'));
    if(data.storage?.pending)warnings.push('有尚未持久保存的数据；本分析包包含当前会话能读取到的值');
    const manifest={type:'yeren-analysis-export',version:1,exported_at_cst:cst(at),timezone:'Asia/Shanghai',app_version:data.appVersion||'',tables,warnings,
      local_only:true,market_updated_at_cst:cst(session.market?.updatedAt),market_stale:!!session.market?.stale,
      notes:['只导出本机已有记录，不联网补历史；缺失日期不填零。','金额元；百分比字段是百分点；股票代码在Excel中应按文本导入。','行情和K线缓存的量单位/复权按字段说明，不能直接当统一回测数据。']};
    files.push({name:'manifest.json',content:JSON.stringify(manifest,null,2)});
    files.push({name:'分析说明.txt',content:[
      '野人量化 · 本机分析包','导出时间（东八区）：'+cst(at),'',
      '1. 解压ZIP后，用Excel的数据→从文本/CSV导入表格，编码UTF-8，code列选择文本，保留000001这样的前导零。',
      '2. CSV有UTF-8 BOM；文本中的逗号、换行、双引号已转义；疑似公式的文本前加单引号，raw_local.json保留原值。',
      '3. Python可用 pandas.read_csv("positions.csv", dtype={"code":"string"}, encoding="utf-8-sig")。',
      '4. positions=录入持仓；trades=真实录入交割单；watchlist=自选；daily_market=情绪复盘；daily_decisions=每日判断与候选。',
      '5. current_candidates/quotes是导出当时应用已有快照，不代表行情刚刚更新。行情本身时间见time列。',
      '6. cached_klines仅本机动态缓存，不含安装包静态日线或全市场历史；前复权可能随权益变化，不可当独立无偏回测。vol保留源单位，未知不猜。',
      '7. raw_local.json含本机存储、当前快照；backup.json校验成功时可用于软件恢复。manifest.json列出每张表的行数、字段与异常。',
      '8. 金额单位人民币元；pct/returnPct/pnlPct为百分点；没有交易的地方留空，不捏造收益。',
      '9. 本分析包未加密，保存在自己选择的位置；仅在本机生成，不上传。需要口令加密的恢复备份请使用“备份与恢复”。','',...warnings].join('\r\n')});
    const bytes=zip(files,at);
    return {bytes,name:'yeren-analysis-'+cst(at).replace(/[-: ]/g,'')+'.zip',manifest,files};
  }
  return {build,csv,crc32};
});
