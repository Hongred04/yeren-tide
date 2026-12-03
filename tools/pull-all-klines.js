#!/usr/bin/env node
/* ============================================================
 * 全市场日线归档：涨停池涉及的所有股票 × 2025/2026 年线
 * （同花顺 d.10jqka 年度文件，不复权；增量缓存，重跑只补缺）
 * 产出：data/relay-data/klines-all.json
 * 用法：node tools/pull-all-klines.js
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const POOLS = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/relay-data', 'ths-pools.json'), 'utf8'));
const CACHE_FILE = path.join(__dirname, '../data/relay-data', 'klines-all.json');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
const CONCURRENCY = 4;

const CACHE = (() => {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) { return {}; }
})();
let dirty = 0;

function save() {
  if (dirty > 40) {
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify(CACHE)); dirty = 0; } catch (e) {}
  }
}

async function fetchStock(code) {
  const rows = [];
  for (const y of ['2025', '2026']) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      const res = await fetch('https://d.10jqka.com.cn/v6/line/hs_' + code + '/01/' + y + '.js',
        { headers: UA, signal: ctl.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const txt = await res.text();
      const m = txt.match(/\(([\s\S]*)\)\s*$/);
      if (!m) continue;
      const obj = JSON.parse(m[1]);
      String(obj.data || '').split(';').forEach((line) => {
        const p = line.split(',');
        if (p.length >= 6 && +p[4] > 0) {
          rows.push([p[0], +p[1], +p[2], +p[3], +p[4], +p[5]]);
        }
      });
    } catch (e) { /* 年份缺数正常 */ }
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return rows;
}

(async function main() {
  const codes = new Set();
  Object.keys(POOLS).forEach((d) => {
    if (Array.isArray(POOLS[d])) POOLS[d].forEach((x) => codes.add(x.code));
  });
  const list = Array.from(codes).filter((c) => !/^(8|4|920)/.test(c));
  console.log('全市场 K 线归档：' + list.length + ' 只（已缓存 ' +
    Object.keys(CACHE).length + ' 只）');
  const queue = list.slice();
  let done = 0, fail = 0;
  const t0 = Date.now();

  async function worker() {
    while (queue.length) {
      const code = queue.shift();
      if (CACHE[code] && CACHE[code].length > 100) { done++; continue; }
      try {
        const rows = await fetchStock(code);
        if (rows.length > 50) { CACHE[code] = rows; dirty++; }
        else fail++;
      } catch (e) { fail++; }
      done++;
      save();
      if (done % 100 === 0) {
        console.log('  … ' + done + '/' + list.length + '（失败 ' + fail + '，' +
          ((Date.now() - t0) / 1000).toFixed(0) + 's）');
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(CACHE)); } catch (e) {}
  console.log('✓ 归档完成：' + Object.keys(CACHE).length + ' 只（失败 ' + fail + '）→ ' + CACHE_FILE);
  console.log('  体积 ' + (fs.statSync(CACHE_FILE).size / 1048576).toFixed(1) + ' MB');
})();
