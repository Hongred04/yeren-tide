/* ============================================================
 * 判定账本（2026-11-26）
 *
 * 存在的理由：这个系统每天都会给出结论——谁是总龙、伴生是谁、
 * 池内前 10 的标签与分数、情绪处在哪个相位。但在此之前，
 * 这些结论**一条都没留下**：只有一份被覆盖的快照、只有 6 天池子、
 * 只有 6 个市场级数字的历史。
 *
 * 结果就是每次"逻辑对不对"的讨论都只能靠记忆和单日截图，
 * 改完参数也无法回答"比改之前好在哪"。
 *
 * 记什么：只记会改变决策的东西（见 DESIGN「判定账本」）——
 *   ① 总龙（含是否卫冕、换人原因）
 *   ② 伴生 / 卡位（含判定依据）
 *   ③ 涨停池前 10（板数、短线分、标签）
 *   ④ 市场（相位、是否待确认、高度、晋级、量能）
 *
 * 怎么存：**按交易日一天一个键** `yb.ledger.<YYYYMMDD>`。
 * 单日损坏不会毁掉整本账；保留 250 个交易日（约一年）。
 * ============================================================ */
(function (YB) {
  'use strict';
  if(YB.require)YB.require("ledger",["util"]);
  const U = YB.util;
  const PREFIX = 'ledger.';
  const KEEP = 250;
  const V = 1;

  function keyOf(d) { return PREFIX + d; }

  /** 已存在的账本日期（升序） */
  function dates() {
    const out = [];
    try {
      const len = window.localStorage.length;
      for (let i = 0; i < len; i++) {
        const k = window.localStorage.key(i);
        if (k && k.indexOf('yb.' + PREFIX) === 0) out.push(k.slice(('yb.' + PREFIX).length));
      }
    } catch (e) { /* 隐私模式没有 localStorage */ }
    return out.sort();
  }

  /** 超出保留期就删最旧的；写到爆了再多删一半重试一次 */
  function prune(extra) {
    let ds = dates();
    const keep = extra || KEEP;
    while (ds.length > keep) U.store.del(keyOf(ds.shift()));
  }

  function append(rec) {
    if (!rec || !rec.date) return false;
    rec.v = V;
    let ok = U.store.set(keyOf(rec.date), rec);
    if (!ok) {
      prune(Math.floor(KEEP / 2));      // 配额满：先砍一半再写
      ok = U.store.set(keyOf(rec.date), rec);
    }
    prune();
    return ok;
  }

  function get(date) { return U.store.get(keyOf(date), null); }

  function list() {
    return dates().map(function (d) { return get(d); }).filter(Boolean);
  }

  function latest() {
    const ds = dates();
    return ds.length ? get(ds[ds.length - 1]) : null;
  }

  /** 人类可读：贴出来就能对着看，不必读 JSON */
  function toText(rec) {
    if (!rec) return '';
    const L = rec.leader || {};
    const C = rec.companion || null;
    const S = rec.siege || null;
    const M = rec.market || {};
    const lines = [];
    lines.push(rec.date + '  情绪 ' + (M.mes != null ? M.mes : '—') + ' · ' + (M.phase || '—') +
      (M.phasePending ? '（待确认 ' + M.phasePending + '）' : ''));
    lines.push('总龙 ' + (L.name || '—') + ' ' + (L.score != null ? L.score : '—') +
      (L.held ? '［卫冕］' : '') + (L.why ? ' ' + L.why : ''));
    if (C) lines.push('伴生 ' + C.name + ' ' + C.score + '［' + (C.kind || '') + '］' +
      (C.corr != null ? ' 相关 ' + C.corr.toFixed(2) : ''));
    if (S) lines.push('卡位 ' + S.name + ' ' + S.boards + ' 板（超 ' + S.gap + '）');
    lines.push('高度 ' + (M.todayBoard != null ? M.todayBoard : '—') + ' 板 · 涨停 ' +
      (M.zt != null ? M.zt : '—') + ' · 炸板 ' + (M.zb != null ? M.zb : '—') +
      ' · 昨停溢价 ' + (M.premium != null ? M.premium + '%' : '—'));
    if ((rec.top || []).length) {
      lines.push('前 ' + rec.top.length + '：' + rec.top.map(function (x) {
        return x.name + '(' + x.boards + '板/' + x.score + ')' +
          (x.tags && x.tags.length ? '[' + x.tags.join(' ') + ']' : '');
      }).join('、'));
    }
    return lines.join('\n');
  }

  YB.ledger = { append, get, list, dates, latest, toText, KEEP: KEEP, VERSION: V };
})(window.YB);
