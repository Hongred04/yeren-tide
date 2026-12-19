/* 判定账本单测：写入 / 覆盖 / 保留期 / 可读导出
 *
 * 账本的意义是「日后能翻出来对账」，所以最怕的不是崩溃，而是
 * 悄悄只存了一天、或多存了几百天把配额吃光——两种都不会报错。
 */
'use strict';
const path = require('path');

const map = new Map();
let used = 0;
global.window = {
  addEventListener() {}, removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  localStorage: {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i]; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { used += v.length; map.set(k, v); },
    removeItem(k) { if (map.has(k)) { used -= map.get(k).length; map.delete(k); } }
  }
};
global.document = {
  querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  documentElement: { setAttribute() {}, getAttribute: () => 'dark', style: {} },
  dispatchEvent() {}, createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
  head: { appendChild() {} }, body: { appendChild() {} }
};
global.CustomEvent = class { constructor(n, o) { this.type = n; this.detail = o && o.detail; } };

require(path.resolve(__dirname, '..', 'www/js/util.js'));
require(path.resolve(__dirname, '..', 'www/js/ledger.js'));
const L = global.window.YB.ledger;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
};

const rec = (d, name, score) => ({
  date: d,
  leader: { code: '002242', name: name, score: score, held: true, why: '连跌 2 日（不足 3 日）' },
  companion: { code: '000530', name: '冰山冷热', score: 72, kind: '伴生龙', corr: 0.61, boards: 2 },
  siege: null,
  top: [{ code: '002242', name: name, boards: 2, score: score, tags: ['总龙', '主线'] }],
  market: { mes: 55, phase: '试错期', phaseKey: 'trial', todayBoard: 5, zt: 55, dt: 2, zb: 30, premium: 1.2 }
});

console.log('\n判定账本');
ok('写入一天后能读回', L.append(rec('2026-11-25', '九阳股份', 81)) && !!L.get('2026-11-25'));
ok('按日期升序列出', L.append(rec('2026-11-24', '九阳股份', 79)) &&
  L.dates().join(',') === '2026-11-24,2026-11-25', L.dates());

/* 同一天重复写：应该覆盖而不是追加（盘中会写很多次） */
L.append(rec('2026-11-25', '九阳股份', 83));
ok('同日覆盖不重复', L.dates().length === 2 && L.get('2026-11-25').leader.score === 83,
  L.get('2026-11-25').leader.score);

ok('latest 取最近一日', L.latest().date === '2026-11-25' && L.latest().leader.score === 83);

const txt = L.toText(L.latest());
ok('可读文本含总龙与卫冕原因', txt.indexOf('九阳股份') >= 0 && txt.indexOf('卫冕') >= 0, txt);
ok('可读文本含伴生相关性', txt.indexOf('伴生 冰山冷热') >= 0 && txt.indexOf('0.61') >= 0, txt);
ok('可读文本含前 10 与标签', txt.indexOf('前 1') >= 0 && txt.indexOf('主线') >= 0, txt);

/* 保留期：写满 KEEP+5 天后，最旧的应被清掉，且总数不超过 KEEP */
for (let i = 0; i < L.KEEP + 5; i++) {
  const d = '2025-' + String(1 + Math.floor(i / 28)).padStart(2, '0') + '-' +
    String(1 + (i % 28)).padStart(2, '0');
  L.append(rec(d, 'x', 50));
}
ok('保留期上限生效（不超过 KEEP 天）', L.dates().length <= L.KEEP, L.dates().length);
ok('最旧的一天被清掉', !L.get('2025-01-01'), L.dates()[0]);

ok('空输入的 toText 不炸', L.toText(null) === '');
ok('没有 date 的记录被拒', L.append({ leader: {} }) === false);

console.log('\n通过 ' + pass + ' / 失败 ' + fail + '   · 账本体量约 ' + Math.round(used / Math.max(1, L.dates().length)) + ' 字节/天');
process.exit(fail ? 1 : 0);
