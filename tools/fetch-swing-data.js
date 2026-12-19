#!/usr/bin/env node
/* ============================================================
 * 波段研究数据补抓：把 swing-universe（活跃股宇宙 639 只）的
 * hfq 日线写入独立缓存 relay-data/klines-hfq-tencent-v3.json。
 * 与 validate-swing.js 同源同参（ifzq.gtimg.cn hfq 640 根），增量可续跑。
 * 用法：node tools/fetch-swing-data.js [--refresh-tail]
 *   --refresh-tail  已缓存的票也重抓（刷到最新交易日）
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

const UNIVERSE = JSON.parse(fs.readFileSync(path.join(__dirname, 'swing-universe.json'), 'utf8'));
// Separate from the mixed legacy cache; do not silently reuse or overwrite it.
const CACHE_FILE = path.join(__dirname, '../data/relay-data', 'klines-hfq-tencent-v3.json');
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
const CONCURRENCY = 6;
const REFRESH_TAIL = process.argv.includes('--refresh-tail');

const CACHE = (() => {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) { return {}; }
})();
let dirty = 0;
function save() {
  if (dirty > 20) {
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify(CACHE)); dirty = 0; } catch (e) {}
  }
}

async function fetchHfq(code) {
  const c = (/^(60|68|51|58|56|50|11|13|9)/.test(code) && !/^920/.test(code)) ? 'sh' + code : 'sz' + code;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  const res = await fetch('https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + c +
    ',day,,,640,hfq', { headers: UA, signal: ctl.signal });
  clearTimeout(timer);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const raw = await res.json();
  const node = raw && raw.data && raw.data[c];
  const arr = node && (node.hfqday || node.day);
  if (!Array.isArray(arr)) return [];
  // Tencent fqkline order is date/open/close/high/low/volume.
  const bars = arr.map((r) => ({ date: r[0], open: +r[1], close: +r[2], high: +r[3], low: +r[4], vol: +r[5] }));
  if (bars.some(b => !(b.low <= Math.min(b.open,b.close) && b.high >= Math.max(b.open,b.close)))) {
    throw new Error('Invalid OHLC: '+code);
  }
  return bars.filter((b) => b.close > 0 && b.vol > 0);
}

(async function main() {
  const codes = UNIVERSE.map((x) => x.code);
  const queue = codes.filter((c) => REFRESH_TAIL || !(CACHE[c] && CACHE[c].length > 100));
  console.log('宇宙 ' + codes.length + ' 只，待抓 ' + queue.length + ' 只（并发 ' + CONCURRENCY + '）');
  let done = 0, fail = 0;
  async function worker() {
    while (queue.length) {
      const code = queue.shift();
      try {
        const rows = await fetchHfq(code);
        if (rows.length > 100) { CACHE[code] = rows; dirty++; save(); }
        else fail++;
      } catch (e) { fail++; }
      done++;
      if (done % 50 === 0) console.log('  … ' + done + '/' + queue.length + '（失败 ' + fail + '）');
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(CACHE)); } catch (e) {}
  console.log('✓ hfq 缓存就绪 ' + Object.keys(CACHE).length + ' 只（本轮失败 ' + fail + '）');
})().catch((e) => { console.error('失败：', e && e.stack); process.exit(1); });
