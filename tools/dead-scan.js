#!/usr/bin/env node
/* 死代码扫描：导出未引用 / CSS 孤儿类 / 存储键孤儿
 * 只报告，不删除——删除由人确认后进行（误报率不可能为零，动态引用查不全）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const W = path.join(__dirname, '..', 'www');
const files = fs.readdirSync(path.join(W,'js')).filter(n=>n.endsWith('.js')&&!n.startsWith('klines-bundle'))
  .map(n=>path.join(W,'js',n));
const research=fs.readdirSync(__dirname).filter(n=>/\.js$/.test(n)&&n!=='dead-scan.js').map(n=>fs.readFileSync(path.join(__dirname,n),'utf8')).join('\n');
const nativeDir=path.join(W,'../android/java/com/yeren/quant');
const native=fs.readdirSync(nativeDir).filter(n=>n.endsWith('.java')).map(n=>fs.readFileSync(path.join(nativeDir,n),'utf8')).join('\n');
const code = {};
files.forEach((f) => { code[f] = fs.readFileSync(f, 'utf8'); });
const all = Object.values(code).join('\n');

/* 1) 导出未引用：抓 YB.xxx = { ... } 导出块里的名字 */
console.log('== 导出未引用 ==');
let expTotal = 0;
files.forEach((f) => {
  const s = code[f];
  const m = s.match(/YB\.\w+ = \{([\s\S]*?)\n  \};/);
  if (!m) return;
  const names = Array.from(m[1].matchAll(/(?:^|[,\n])\s*([a-zA-Z_$][\w$]*)\s*(?=:|,|$)/g),x=>x[1]);
  names.forEach((line) => {
    const name = line.split(':')[0].trim();
    if (!name) return;
    expTotal++;
    const others = files.filter((x) => x !== f)
      .map((x) => code[x]).join('\n') + fs.readFileSync(path.join(W, 'index.html'), 'utf8')+research;
    const uses = (others.match(new RegExp('\\b' + name + '\\b', 'g')) || []).length;
    const self = (s.match(new RegExp('\\b' + name + '\\b', 'g')) || []).length;
    if (uses === 0 && self <= 2 && !native.includes(name) && !name.includes('$')) {
      console.log('  ' + path.basename(f) + ' → ' + name + '（自身 ' + self + ' 次，外部 0 次）');
    }
  });
});
console.log('  （共检查 ' + expTotal + ' 个导出名）');

/* 1.5) 顶层死函数：function 声明后全仓库引用 ≤1 次（仅声明处） */
console.log('\n== 顶层死函数 ==');
files.forEach((f) => {
  const s = code[f];
  const decls = [...s.matchAll(/\n  (?:async )?function ([a-zA-Z_$][\w$]*)\(/g)].map((m) => m[1]);
  const others = files.filter((x) => x !== f)
    .map((x) => code[x]).join('\n') + fs.readFileSync(path.join(W, 'index.html'), 'utf8')+research;
  const seen = new Set();
  decls.forEach((name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const outside = (others.match(new RegExp('\\b' + name + '\\b', 'g')) || []).length;
    const inside = (s.match(new RegExp('\\b' + name + '\\b', 'g')) || []).length;
    if (outside === 0 && inside <= 1) {
      console.log('  ' + path.basename(f) + ' → function ' + name + '（全仓库仅声明处 1 次）');
    }
  });
});

/* 2) CSS 孤儿类：app.css 定义但 JS/HTML 从不引用 */
console.log('\n== CSS 孤儿类 ==');
const css = fs.readFileSync(path.join(W, 'css', 'app.css'), 'utf8');
const cls = new Set();
(css.match(/\.[a-z][a-z0-9-]*/g) || []).forEach((c) => cls.add(c.slice(1)));
const html = fs.readFileSync(path.join(W, 'index.html'), 'utf8');
const haystack = all + html;
let orphans = [];
cls.forEach((c) => {
  if (c.length < 4) return;                       // 太短易误报
  if (haystack.indexOf(c) >= 0) return;           // JS/HTML 里有引用
  orphans.push(c);
});
console.log(orphans.length ? orphans.map((c) => '  .' + c).join('\n') : '  （无）');

/* 3) 存储键孤儿：写了没人读，或读了没人写 */
console.log('\n== 存储键孤儿 ==');
const keys = {};
(all.match(/(?:store\.(?:get|set|del)|localStorage\.getItem)\('[^']+'/g) || [])
  .forEach((m) => {
    const k = m.match(/'([^']+)'/)[1];
    keys[k] = keys[k] || { get: 0, set: 0, del: 0 };
    if (m.indexOf('store.get') >= 0) keys[k].get++;
    if (m.indexOf('store.set') >= 0) keys[k].set++;
    if (m.indexOf('store.del') >= 0) keys[k].del++;
  });
Object.keys(keys).forEach((k) => {
  const v = keys[k];
  if (k.indexOf('pool.') === 0 || k.indexOf('kline.') === 0 || k.indexOf('ledger.') === 0) return; // 动态键族
  if (v.get && v.set) return;
  console.log('  ' + k + '  get=' + v.get + ' set=' + v.set + ' del=' + v.del);
});
console.log('  （动态键族 pool./kline./ledger. 已跳过）');
