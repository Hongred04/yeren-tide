#!/usr/bin/env node
/* ============================================================
 * 补涨龙回测 · 数据拉取
 *
 * 数据源（东财被墙/历史只留一个月的备用方案）：
 *   1. 同花顺 limit_up_pool：YYYYMMDD 历史日期可达数月，给每日涨停名单
 *      （code/name/change_tag 首板标签/change_rate）
 *   2. 东财 push2ex（浏览器页面已拉）：11/02-11/20 15 个交易日完整字段
 *      （连板数/行业 hybk/首封时间）→ 行业映射与当日字段基准
 *   3. 腾讯 fqkline：个股日线 → 连板数重建 + 前瞻收益
 *
 * 产出：data/relay-data/ths-pools.json（每日涨停名单）
 * 用法：node tools/relay-data-pull.js [YYYYMMDD] [YYYYMMDD]（不传保留旧研究区间）
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '../data/relay-data', 'ths-pools.json');
const MKT_OUT = path.join(__dirname, '../data/relay-data', 'ths-market.json');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };

/* 市场信封单独归档（重跑不丢）：涨停/跌停/炸板/晋级率 */
const MARKETS = (() => {
  try { return JSON.parse(fs.readFileSync(MKT_OUT, 'utf8')); } catch (e) { return {}; }
})();

/* 2026-08-20 → 2026-11-20 的工作日（节假日让 API 自己返回空） */
function weekdays(start='20260820',finish='20261120') {
  const out = [];
  const parse=s=>new Date(s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8)+'T00:00:00+08:00');
  const d=parse(start),end=parse(finish);
  if(!/^\d{8}$/.test(start)||!/^\d{8}$/.test(finish)||!isFinite(+d)||!isFinite(+end)||end<d)throw Error('日期应为YYYYMMDD，结束日不早于开始日');
  while (d <= end) {
    const w = d.getDay();
    if (w !== 0 && w !== 6) {
      const ds = d.getFullYear() +
        String(d.getMonth() + 1).padStart(2, '0') +
        String(d.getDate()).padStart(2, '0');
      out.push(ds);
    }
    d.setDate(d.getDate() + 1);
  }
  return out;
}

async function fetchDay(date) {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    let j;try{
    const res = await fetch('https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=' +
      page + '&limit=100&date=' + date, { headers: UA, signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    j = await res.json();
    }finally{clearTimeout(timer);}
    if (!j || j.status_code !== 0 || !j.data || !j.data.info) throw new Error('bad payload');
    if (page === 1 && j.data.limit_up_count) {
      /* 信封：涨停/跌停/炸板/晋级率（情绪阶段重建用） */
      const lu = j.data.limit_up_count.today || {};
      const ld = (j.data.limit_down_count || {}).today || {};
      MARKETS[date] = {
        zt: lu.num || 0,
        dt: ld.num || 0,
        zb: lu.open_num || 0,               // 炸板（开板）家数
        histN: lu.history_num || 0,          // 昨日涨停家数
        promote: lu.rate || null             // 晋级率
      };
      try { fs.writeFileSync(MKT_OUT, JSON.stringify(MARKETS), 'utf8'); } catch (e2) {}
    }
    out.push(...j.data.info);
    const pg = j.data.page||{limit:100,total:out.length};
    if (page * pg.limit >= pg.total) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const unique=new Map(out.map(x=>[String(x.code),x]));return Array.from(unique.values());
}

async function main() {
  const args=process.argv.slice(2),start=args[0],finish=args[1]||start;
  const dates = weekdays(start,finish);
  console.log('拉取同花顺涨停池：' + dates[0] + ' → ' + dates[dates.length - 1] +
    '（' + dates.length + ' 个工作日）');
  let result={};try{result=JSON.parse(fs.readFileSync(OUT,'utf8'));}catch(e){}
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  let ok = 0, empty = 0, fail = 0;
  for (const d of dates) {
    try {
      const info = await fetchDay(d);
      if (!info.length) { empty++; result[d] = []; }
      else {
        ok++;
        result[d] = info.map((x) => ({
          code: String(x.code),
          name: x.name,
          tag: x.change_tag,            // FIRST_LIMIT = 首板
          rate: x.change_rate,
          market: x.market_type
        }));
      }
    } catch (e) {
      fail++;
      if(!Array.isArray(result[d])||!result[d].length)result[d] = { err: String(e && e.message).slice(0, 50) };
    }
    await new Promise((r) => setTimeout(r, 300));
    if ((ok + empty + fail) % 10 === 0) console.log('  … ' + (ok + empty + fail) + '/' + dates.length);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result), 'utf8');
  console.log('完成：有数据 ' + ok + ' 天 / 空 ' + empty + ' 天 / 失败 ' + fail + ' 天 → ' + OUT);
  const codes = new Set();
  Object.keys(result).forEach((d) => {
    if (Array.isArray(result[d])) result[d].forEach((x) => codes.add(x.code));
  });
  console.log('涉及股票 ' + codes.size + ' 只');
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={weekdays};
