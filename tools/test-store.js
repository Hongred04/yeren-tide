/* 本地存储配额单测
 *
 * 背景：localStorage 写满之后 setItem 会抛 QuotaExceededError。原来的实现
 * 是 catch 之后静默返回 false——池子和快照不再落盘，用户第二天打开发现
 * 「昨天的数据没了」，而且没有任何提示。这里把淘汰策略钉死：
 *   只淘汰网络可重建的缓存；持仓、自选、账本和设置一律不动。
 *   缓存写失败不等于用户数据丢失，不能进入全局“未保存”提示。
 */
'use strict';
const path = require('path');

const LIMIT = 4000;
let used = 0;
const map = new Map();

global.window = {
  addEventListener() {}, removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  localStorage: {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i]; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) {
      const old = map.has(k) ? map.get(k).length : 0;
      if (used - old + v.length > LIMIT) {
        const e = new Error('QuotaExceededError');
        e.name = 'QuotaExceededError';
        throw e;
      }
      used += v.length - old;
      map.set(k, v);
    },
    removeItem(k) {
      if (map.has(k)) { used -= map.get(k).length; map.delete(k); }
    }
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
const S = global.window.YB.util.store;

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); }
};

console.log('\n存储配额');
const filler = 'x'.repeat(600);
['20260101', '20260102', '20260103', '20260104', '20260105'].forEach((d, i) => {
  S.set('pool.getTopicZTPool.' + d, filler + i);
});
const okBefore = S.get('pool.getTopicZTPool.20260105');
ok('先写满历史池', typeof okBefore === 'string' && okBefore.length > 600);
ok('配额未触发时没有淘汰标记', S.quota().freed === false);

const big = 'y'.repeat(1200);
const wrote = S.set('pool.getTopicZTPool.20260106', big);
ok('配额满时能淘汰旧池并写入成功', wrote === true && S.quota().freed === true, S.quota());
ok('写入的内容完整', S.get('pool.getTopicZTPool.20260106') === big);
ok('最旧的池被淘汰', S.get('pool.getTopicZTPool.20260101') == null,
  S.get('pool.getTopicZTPool.20260101'));
ok('较新的池还在（不是一刀全清）', S.get('pool.getTopicZTPool.20260105') != null);

/* 关键数据不能被淘汰策略碰到：持仓写在 yb.pf.* 下 */
S.set('pf.list', [{ code: '600519', qty: 100 }]);
ok('持仓不参与淘汰', Array.isArray(S.get('pf.list')));

const originalWrite = window.localStorage.setItem;
window.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
ok('纯缓存写失败返回false', S.set('kline.blocked', { bars: filler }) === false);
ok('纯缓存写失败不产生未保存提示', S.quota().pending === 0, S.quota());
ok('纯缓存写失败不冒充关键数据失败', S.quota().failed === false, S.quota());
window.localStorage.setItem = originalWrite;

S.set('positions', [{ shares: 100 }]);
window.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
ok('关键写入失败明确返回false', S.set('positions', [{ shares: 200 }]) === false);
ok('写入失败后本会话仍读取最新持仓', S.get('positions')[0].shares === 200);
ok('失败状态可供界面提示', S.quota().failed === true);
window.localStorage.setItem = originalWrite;
S.set('positions', [{ shares: 300 }]);
ok('恢复写盘后读持久化新值', S.get('positions')[0].shares === 300);
ok('成功补写后解除当前未保存标记', S.quota().pending === 0);

/* K 线缓存再大也应给关键数据让路，但持仓与自选不能被淘汰。 */
map.clear();
used = 0;
const protectedHeld = 'p'.repeat(900);
const protectedWatch = 'w'.repeat(500);
S.set('pf.list', { blob: protectedHeld });
S.set('watch', { blob: protectedWatch });
S.set('kline.old', { bars: 'k'.repeat(1400) });
const capitalWrote = S.set('capital', { cash: 'c'.repeat(1400) });
ok('关键写入会淘汰 K 线缓存后重试', capitalWrote === true, S.quota());
ok('淘汰后持仓仍完整', S.get('pf.list', {}).blob === protectedHeld);
ok('淘汰后自选仍完整', S.get('watch', {}).blob === protectedWatch);
ok('旧 K 线缓存已让出空间', S.get('kline.old', null) === null);

/* 桌面版用 batch 原子提交持仓与交割单；它也必须在配额满时先让缓存腾位置。 */
map.clear();
used = 0;
['1', '2', '3'].forEach(i => S.set('kline.batch.' + i, 'x'.repeat(1200)));
const batchWrote = S.batch({
  positions: [{ code: '600519', shares: 100 }],
  closed: [{ code: '000001', pnl: 88 }]
}, []);
ok('批量关键写入同样能淘汰缓存', batchWrote === true, S.quota());
ok('批量写入后持仓与交割单都可读',
  S.get('positions', [])[0].shares === 100 && S.get('closed', [])[0].pnl === 88);

/* keys() 只枚举键，调用方随后 get；不能为了过滤先解析一遍全部值。 */
map.clear();
used = 0;
S.set('k1', { a: 1 });
S.set('k2', { b: 2 });
let parses = 0;
const realParse = JSON.parse;
JSON.parse = function () { parses++; return realParse.apply(JSON, arguments); };
const listed = S.keys();
JSON.parse = realParse;
ok('列出键时不重复解析存储值', listed.join(',') === 'k1,k2' && parses === 0, { listed, parses });
map.set('yb.corrupt', '{');
ok('损坏键仍列出，便于排查与清理', S.keys().includes('corrupt'), S.keys());
S.del('corrupt');
ok('删除后不再列出', !S.keys().includes('corrupt'));

S.set('rawsnap', { at: 1, value: 'x' }, { raw: '{"at":2,"value":"y"}' });
ok('调用方已序列化的大对象可直接复用，不再重复 stringify',
  S.get('rawsnap', null).at === 2 && S.get('rawsnap', null).value === 'y', S.get('rawsnap', null));

window.localStorage.removeItem = () => { throw new Error('StorageBlocked'); };
S.del('positions');
ok('删除失败不会把旧持仓读回来', S.get('positions', null) === null);

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
