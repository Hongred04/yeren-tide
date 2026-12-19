'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),E=require('../www/js/export.js');
let pass=0,fail=0;
function ok(label,condition){try{assert.ok(condition);pass++;console.log('  ✓ '+label);}catch(error){fail++;console.log('  ✗ '+label);}}
const at=Date.parse('2026-12-03T10:00:00+08:00');
const input={exportedAt:at,appVersion:'test',storage:{pending:1},stored:{
  positions:[{id:'p1',code:'000001',name:'中文,名称',shares:100,cost:10,note:'第一行\n"第二行"'}],
  closed:[{id:'c1',code:'600001',name:'=HYPERLINK("x")',shares:100,cost:10,exitPrice:9,pnl:-110,fees:10}],
  watch:[{code:'000002',name:'自选',at,base:10}],hist:{'2026-12-02':{mes:50,phase:'试错',zt:30}},
  'ledger.2026-12-02':{date:'2026-12-02',leader:{code:'000001',name:'旧核心',score:80},top:[{code:'600001',tags:['策略限制']}],market:{mes:50,phase:'试错'}},
  'kline.day.sz000001':{at,bars:[{date:'2026-12-02',open:10,close:11,high:11,low:10,vol:100}]}},
  session:{market:{updatedAt:at-200000,stale:true},candidates:[{code:'000001',name:'当前候选',score:80,tags:['回踩']}],quotes:{'000001':{price:10,prev:10,vol:100,src:'tencent',time:'2026-12-03 10:00:00'}}},
  backup:{type:'fixture'},backupError:''};
const before=JSON.stringify(input),result=E.build(input),files=Object.fromEntries(result.files.map(f=>[f.name,f.content]));
ok('导出纯读取不修改原输入',JSON.stringify(input)===before);
ok('ZIP包含8张CSV和原始JSON说明',result.files.filter(f=>f.name.endsWith('.csv')).length===8&&!!files['raw_local.json']&&!!files['分析说明.txt']&&!!files['manifest.json']);
ok('CSV中文使用UTF8 BOM',files['positions.csv'].charCodeAt(0)===0xfeff);
ok('前导零股票代码不被JS转成数字',files['positions.csv'].includes('"000001"'));
ok('CSV正确转义换行逗号双引号',files['positions.csv'].includes('"中文,名称"')&&files['positions.csv'].includes('第一行\n""第二行""'));
ok('文本公式加前缀但数值负盈亏保持数字',files['trades.csv'].includes("'=HYPERLINK")&&files['trades.csv'].includes('"-110"'));
ok('原始JSON保留未经CSV安全改写的文本',JSON.parse(files['raw_local.json']).stored.closed[0].name==='=HYPERLINK("x")');
ok('判定角色和候选记录按日期分别输出',result.manifest.tables['daily_decisions.csv'].rows===2&&files['daily_decisions.csv'].includes('leader'));
ok('当前候选与历史每日判断分表',result.manifest.tables['current_candidates.csv'].rows===1&&files['current_candidates.csv'].includes('当前候选'));
ok('动态缓存标记复权与量单位待核验',files['cached_klines.csv'].includes('qfq_cache_not_independent_backtest')&&files['cached_klines.csv'].includes('cached_source_unit_unverified'));
ok('数据源与报价真实时间一同导出',files['quotes.csv'].includes('lots')&&files['quotes.csv'].includes('2026-12-03 10:00:00'));
ok('保存失败与旧行情状态进manifest',result.manifest.warnings.length>0&&result.manifest.market_stale===true);
ok('导出时间按东八区并命名ZIP',result.name==='yeren-analysis-20261203100000.zip');
ok('ZIP起始及中央目录结束签名正确',new DataView(result.bytes.buffer).getUint32(0,true)===0x04034b50&&new DataView(result.bytes.buffer).getUint32(result.bytes.length-22,true)===0x06054b50);
const empty=E.build({exportedAt:at,stored:{},backupError:'账户损坏'});
ok('空数据仍导出表头和0行统计',empty.manifest.tables['positions.csv'].rows===0&&empty.files.find(f=>f.name==='positions.csv').content.startsWith('\ufeffcode,'));
ok('无法恢复的备份不伪造backup.json',!empty.files.some(f=>f.name==='backup.json')&&empty.manifest.warnings.some(x=>x.includes('账户损坏')));
let oversized=false;try{E.build({exportedAt:at,stored:{large:'x'.repeat(33*1024*1024)}});}catch(error){oversized=error.message.includes('32MB');}
ok('超限导出停止而不悄悄丢文件',oversized);
const multi=E.build({...input,session:{...input.session,candidates:[{code:'600111',industry:'A',hybk:'行业',concepts:[{name:'A'},{name:'B'}],alertRoom:{state:'unknown',reason:'缺基准'}}]}});
const multiCSV=multi.files.find(f=>f.name==='current_candidates.csv').content;
ok('电脑分析表保留多概念证据原行业及异动状态',multiCSV.includes('hybk,concepts,alertRoom')&&multiCSV.includes('""B""')&&multiCSV.includes('缺基准'));
const output=path.join(__dirname,'../.verification/export-test.zip');
if(fs.existsSync(path.dirname(output)))fs.writeFileSync(output,result.bytes);
console.log('\n通过 '+pass+' / 失败 '+fail);process.exit(fail?1:0);
