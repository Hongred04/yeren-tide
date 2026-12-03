#!/usr/bin/env node
/* ============================================================
 * 文档一致性检查（doc-lint）
 *
 * 为什么需要：文档漂移不是"忘了写"，而是"改代码时文档不在任务里"。
 * 靠人（或 AI）记得同步，本质上不可靠。这里把几类**能机械判定**的漂移
 * 变成构建失败：
 *
 *   1. 禁用语   —— 曾经为真、现在为假的具体表述（"板块榜隐藏"、"串行 380ms"）
 *   2. 数量一致 —— 文档说"四个 tab"，代码里 TABS 就必须是 4 个
 *   3. 清单一致 —— DESIGN 项目结构列出的文件必须存在；源码目录里的文件必须被列出
 *   4. 数字一致 —— 各测试文件的项数、当前版本号，必须和文档写的一致
 *
 * 不检查的部分（必须手写，机器判不了）：设计取舍、历史案例、"为什么这么定"。
 *
 * 用法：node tools/doc-lint.js          只检查
 *       node tools/doc-lint.js --quiet  只输出失败项
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const QUIET = process.argv.indexOf('--quiet') >= 0;

const problems = [];
const notes = [];
function bad(msg) { problems.push(msg); }
function note(msg) { if (!QUIET) notes.push(msg); }

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const README = read('README.md');
const DESIGN = read('DESIGN.md');
const CHANGELOG = read('CHANGELOG.md');
const MANIFEST = read('android/AndroidManifest.xml');
const srcText = read('www/js/sources.js');

const versionName = (MANIFEST.match(/android:versionName="([^"]+)"/) || [])[1];

/* ---------- 1. 禁用语 ---------- */
/* 这些都是"当时为真、后来为假"的具体表述。判据：一句话里出现曾经的事实。
   新增时机：每次因为过时而改文档，就把旧说法加进来——它不能再次出现。 */
const BANNED = [
  { re: /板块榜隐藏/, why: '备用源已能按同花顺概念归类，板块榜不隐藏' },
  { re: /串行排队（间隔 380ms）|串行闸门.*380ms|380ms 的串行/, why: '现在是 3 并发 + 150ms 间隔 + 熔断' },
  { re: /取前 6 名做决赛圈|人气口径算分，取前 6/, why: '决赛圈是成交额前 10 + 强势股榜前 3 + 卫冕保送' },
  { re: /约 155 KB|155KB/, why: '安装包已到 260KB 量级' },
  { re: /底部五个 tab|五个页面/, why: '现在是四个 tab（市场/选股/持仓/我的）' },
  { re: /主动性.*记 0/, why: '首封时间已能从 block_top 补回，主动性不再是 0' }
];
[['README.md', README], ['DESIGN.md', DESIGN]].forEach(([name, text]) => {
  BANNED.forEach((b) => {
    const m = text.match(b.re);
    if (m) bad(name + ' 出现过时表述「' + m[0] + '」：' + b.why);
  });
});

/* ---------- 2. 数量一致：tab 数 ---------- */
const appJs = read('www/js/app.js');
const tabsBlock = (appJs.match(/const TABS = \[([\s\S]*?)\];/) || [])[1] || '';
const tabCount = (tabsBlock.match(/\{ k:/g) || []).length;
const CN = ['零', '一', '两', '三', '四', '五', '六'];
if (tabCount && CN[tabCount]) {
  const cn = CN[tabCount];
  if (DESIGN.indexOf('底部' + cn + '个 tab') < 0) {
    bad('DESIGN 的页面结构没写「底部' + cn + '个 tab」（代码里 TABS = ' + tabCount + ' 个）');
  } else {
    note('tab 数一致：' + cn + '个');
  }
  /* 反向：文档里别出现别的数字 */
  ['两', '三', '四', '五'].forEach((n) => {
    if (n !== cn && DESIGN.indexOf('底部' + n + '个 tab') >= 0) {
      bad('DESIGN 写着「底部' + n + '个 tab」，与代码（' + tabCount + ' 个）不符');
    }
  });
}

/* ---------- 3. 清单一致：项目结构 ---------- */
const jsFiles = fs.readdirSync(path.join(ROOT, 'www/js')).filter((f) => f.endsWith('.js'));
jsFiles.forEach((f) => {
  if (DESIGN.indexOf('js/' + f) < 0) bad('DESIGN 项目结构漏了 www/js/' + f);
});

const toolFiles = fs.readdirSync(path.join(ROOT, 'tools'))
  .filter((f) => /\.(js|py)$/.test(f))
  .filter((f) => f !== 'doc-lint.js');   // 自检工具本身不必列
toolFiles.forEach((f) => {
  if (DESIGN.indexOf(f) < 0) bad('DESIGN 项目结构漏了 tools/' + f);
});

/* 反向：文档里列了、磁盘上却没有（改名/删除后的残留） */
const listed = DESIGN.match(/tools\/([\w.-]+\.(?:js|py))/g) || [];
Array.from(new Set(listed)).forEach((p) => {
  const f = p.replace('tools/', '');
  if (!fs.existsSync(path.join(ROOT, 'tools', f))) {
    bad('DESIGN 里列了不存在的文件：' + p);
  }
});

/* ---------- 4. 数字一致：测试项数 + 版本号 ---------- */
const testFiles = fs.readdirSync(path.join(ROOT, 'tools'))
  .filter((f) => /^test-.*\.js$/.test(f));
testFiles.forEach((f) => {
  /* 允许「（14 项）」和「（14 项：说明）」两种写法 */
  const re = new RegExp(f.replace(/\./g, '\\.') + '[^\\n]*?（(\\d+) 项');
  const m = DESIGN.match(re);
  if (!m) { bad('DESIGN 没写 ' + f + ' 的项数（格式：' + f + '  ……（N 项））'); return; }
  const declared = +m[1];
  let actual = null;
  try {
    const out = execFileSync('node', [path.join(ROOT, 'tools', f)], {
      timeout: 60000, encoding: 'utf8',
      env: Object.assign({}, process.env, { NODE_OPTIONS: '' })
    }).toString();
    const mm = out.match(/通过 (\d+)/);
    if (mm) actual = +mm[1];
  } catch (e) {
    bad(f + ' 执行失败，不能以通过项数替代测试成功');
    const mm = String(e.stdout || '').match(/通过 (\d+)/);
    if (mm) actual = +mm[1];
  }
  if (actual == null) { bad(f + ' 跑不出结果，项数无法核对（文档写的是 ' + declared + '）'); return; }
  if (actual !== declared) bad('DESIGN 写 ' + f + ' 是 ' + declared + ' 项，实际跑出 ' + actual + ' 项');
  else note(f + ' 项数一致：' + actual);
});

const firstHeading = (CHANGELOG.match(/^## (.+)$/m) || [])[1] || '';
if (versionName && firstHeading.indexOf(versionName) < 0) {
  bad('CHANGELOG 首节标题是「' + firstHeading + '」，当前版本是 ' + versionName +
    '（make_dist 会把首节当发布说明）');
} else {
  note('CHANGELOG 首节 = 当前版本 ' + versionName);
}

/* ---------- 5. 章节依赖：描述的行为必须还有对应实现 ----------
 * 数字和清单能查，但"整段描述的功能被重构掉了"查不出来。
 * 做法：关键章节标一行 <!-- depends: 符号1, 符号2 -->，
 * 符号必须仍出现在 www/js 或 android/java 里。函数改名/删除 → 构建失败。 */
const codeAll = fs.readdirSync(path.join(ROOT, 'www/js'))
  .filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(ROOT, 'www/js', f), 'utf8'))
  .concat(fs.readdirSync(path.join(ROOT, 'android/java/com/yeren/quant'))
    .filter((f) => f.endsWith('.java'))
    .map((f) => fs.readFileSync(path.join(ROOT, 'android/java/com/yeren/quant', f), 'utf8')))
  .join('\n');

const depMarks = [];
DESIGN.split('\n').forEach((line) => {
  const i = line.indexOf('<!-- depends:');
  if (i < 0) return;
  const body = line.slice(i + '<!-- depends:'.length);
  const j = body.indexOf('-->');
  depMarks.push(j < 0 ? body : body.slice(0, j));
});
if (!depMarks.length) {
  bad('DESIGN 里没有任何 depends 标注，行为描述无法机械校验');
}
depMarks.forEach((raw) => {
  raw.split(',').map((x) => x.trim()).filter(Boolean).forEach((sym) => {
    if (codeAll.indexOf(sym) < 0) {
      bad('DESIGN 标注依赖「' + sym + '」，但代码里已经找不到它（章节描述的可能是重构前的行为）');
    } else {
      note('依赖仍在：' + sym);
    }
  });
});

/* ---------- 6. 出口白名单：数据源代码里不许有表外端点 ----------
 * 对应 Codex 的「默认禁网 + 可信域名」：接新数据源必须先登记（域名+用途）。
 * 防两类事故：手滑把请求改到不可信地址；新端点没写用途就没法排障。 */
const epStart = srcText.indexOf('const ENDPOINTS = {');
const epEnd = srcText.indexOf('\n  };', epStart);
if (epStart < 0 || epEnd < 0) {
  bad('sources.js 找不到 ENDPOINTS 白名单（出口必须登记）');
} else {
  const block = srcText.slice(epStart, epEnd);
  const hosts = {};
  block.split('\n').forEach(function (line) {
    const q = line.indexOf("'");
    if (q < 0) return;
    const host = line.slice(q + 1, line.indexOf("'", q + 1));
    if (host) hosts[host] = 1;
  });
  const seenU = {};
  let pos = 0;
  while (true) {
    const i = srcText.indexOf('https://', pos);
    if (i < 0) break;
    let rest = srcText.slice(i + 8);
    let j = 0;
    while (j < rest.length && /[a-z0-9.]/.test(rest[j])) j++;
    const host = rest.slice(0, j);
    pos = i + 8 + j;
    if (!host || seenU[host]) continue;
    seenU[host] = 1;
    if (!hosts[host]) bad('sources.js 出现白名单之外的端点：' + host);
    else note('白名单端点：' + host);
  }
}

/* ---------- 输出 ---------- */
if (!QUIET) {
  notes.forEach((n) => console.log('  · ' + n));
}
if (problems.length) {
  console.log('\n✗ 文档与代码不一致 ' + problems.length + ' 处：');
  problems.forEach((p) => console.log('  - ' + p));
  console.log('\n修完再构建。这些项机器能判，别靠人记。');
  process.exit(1);
}
console.log('✓ 文档与代码一致（' + notes.length + ' 项已核对）');
