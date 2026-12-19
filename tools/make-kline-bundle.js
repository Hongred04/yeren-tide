#!/usr/bin/env node
/* 生成本地日线快照：www/js/klines-bundle.js
 * 来源 data/relay-data/klines-all.json（同花顺口径全市场日线），
 * 每只裁剪到最近 130 根（趋势窗口 120 + 余量）。
 * 用途：在线 K 线全部失败时（WAF/限流），趋势与总龙判定仍有数据——
 * 这是「fail-closed 的最后一层」：历史是事实，永远不该因为网络而丢失。
 * 重新生成：node tools/make-kline-bundle.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../data/relay-data', 'klines-all.json');
const OUT = path.join(__dirname, '..', 'www', 'js', 'klines-bundle.js');
const KEEP = 130;

if (!fs.existsSync(SRC)) {
  console.error('找不到 ' + SRC + ' —— 跳过生成（保留旧 bundle）');
  process.exit(0);
}
const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'));
let codes = Object.keys(raw);
const FULL = process.argv.indexOf('--full') >= 0;

/* 瘦身（默认）：只保留「数据末 30 根内有过涨停」的股票——
   总龙/伴生/接力候选必然是近期活跃股，远端老票用不上。
   阈值按板块：主板 9.8 / 创业科创 19.8 / 北交 29.8 */
const limitChg = (c) => /^(30|68)/.test(c) ? 0.198 : /^(43|83|87|92)/.test(c) ? 0.298 : 0.098;
if (!FULL) {
  const active = {};
  let limitDays = 0;
  codes.forEach((c) => {
    const arr = raw[c].slice(-30);
    for (let i = 1; i < arr.length; i++) {
      const prev = arr[i - 1][4];
      if (prev > 0 && arr[i][4] / prev - 1 >= limitChg(c)) { active[c] = 1; limitDays++; return; }
    }
  });
  codes = codes.filter((c) => active[c]);
  console.log('瘦身：近 30 根内有过涨停的股票 ' + codes.length + ' 只');
}

const out = {};
codes.forEach((c) => { out[c] = raw[c].slice(-KEEP); });

/* 分片（2026-11-27）：4.7MB 一次性解析会让启动瞬间卡顿几百毫秒。
   拆成 3 片错峰注入，每片解析约 100~200ms，卡顿被摊薄到不可感。 */
const CHUNK = 300;
const chunks = [];
for (let i = 0; i < codes.length; i += CHUNK) chunks.push(codes.slice(i, i + CHUNK));

const rows = codes.reduce((s, c) => s + out[c].length, 0);
const buildAt = new Date().toISOString().slice(0, 10);
const js =
  '/* 本地日线快照：' + codes.length + ' 只 × 最近 ' + KEEP + ' 根，共 ' + rows + ' 行。\n' +
  ' * 覆盖范围：' + (FULL ? '全市场' : '近 30 根内有过涨停的活跃股（--full 可生成全量）') + '。\n' +
  ' * 行格式（同花顺口径，与 klines-all.json 一致）：[date, open, high, low, close, vol]。\n' +
  ' * 由 tools/make-kline-bundle.js 在打包时生成，勿手改。\n' +
  ' * 用途：所有在线 K 线源失败时，趋势 / 总龙判定仍有数据。 */\n' +
  '(function () {\n' +
  '  window.KLINES_BUNDLE = ' + JSON.stringify(out) + ';\n' +
  '  window.KLINES_BUNDLE_AT = "' + new Date().toISOString().slice(0, 10) + '";\n' +
  '})();\n';

const per = [];
chunks.forEach((ch, idx) => {
  const part = {};
  ch.forEach((c) => { part[c] = out[c]; });
  const body =
    'window.KLINES_BUNDLE = window.KLINES_BUNDLE || {};\n' +
    'Object.assign(window.KLINES_BUNDLE, ' + JSON.stringify(part) + ');\n' +
    (idx === 0 ? 'window.KLINES_BUNDLE_AT = "' + buildAt + '";\n' : '') +
    (idx === 0 ? 'window.KLINES_BUNDLE_COUNT = ' + chunks.length + ';\n' : '');
  const f = path.join(__dirname, '..', 'www', 'js', 'klines-bundle-' + (idx + 1) + '.js');
  fs.writeFileSync(f, '/* 快照分片 ' + (idx + 1) + '/' + chunks.length + '（勿手改，见 make-kline-bundle.js） */\n' + body);
  per.push(path.basename(f) + ' ' + Math.round(fs.statSync(f).size / 1048576 * 10) / 10 + 'MB');
});
try { fs.unlinkSync(OUT); } catch (e) {}
console.log('快照分片生成：' + codes.length + ' 只 / ' + rows + ' 行 / ' + chunks.length + ' 片');
console.log('  ' + per.join('  '));
