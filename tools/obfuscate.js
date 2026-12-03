#!/usr/bin/env node
/* ============================================================
 * 前端代码加固：assets/www 是这套 App 的全部业务逻辑，
 * 解压 APK 就能读源码。这里用 javascript-obfuscator 做构建期混淆。
 *
 * 取舍（都试过，只留不伤功能的）：
 *   - renameGlobals: false            window.YB 是对外契约，改名会断
 *   - selfDefending: false            代码一旦被格式化/再加工就自毁，构建链里太脆
 *   - debugProtection: false          移动端 WebView 会被 debugger 卡死
 *   - controlFlowFlattening: false    体积翻倍、移动端掉帧，收益有限
 *   - stringArray + base64            收益最大的一项：字符串常量全部收进数组
 *   - splitStrings                    把长中文字面量切碎，断了「搜索关键词定位逻辑」
 *
 * 用法：
 *   node tools/obfuscate.js www .build/www-obf      # 混淆到指定目录
 *   node tools/obfuscate.js www .build/www-obf --stats
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const src = path.resolve(process.argv[2] || 'www');
const dst = path.resolve(process.argv[3] || '.build/www-obf');
const showStats = process.argv.indexOf('--stats') >= 0;

let Obfuscator;
try {
  Obfuscator = require('javascript-obfuscator');
} catch (e) {
  console.error('✗ 缺少 javascript-obfuscator，先执行：npm i --no-save javascript-obfuscator');
  process.exit(1);
}

const OPTIONS = {
  compact: true,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  selfDefending: false,
  debugProtection: false,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  disableConsoleOutput: false,
  numbersToExpressions: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 8,
  stringArray: true,
  stringArrayThreshold: 1,
  stringArrayCallsTransform: true,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersType: 'variable',
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  target: 'browser'
};

function walk(dir, out) {
  fs.readdirSync(dir).forEach((name) => {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  });
  return out;
}

/* 不在脚本里删目录：宿主的安全策略会拦 rm，且删除目标目录本身有风险。
   目标目录由调用方（build_apk.sh 的临时工作区）保持干净。 */
if (fs.existsSync(dst)) {
  console.warn('· 目标目录已存在，直接覆盖（残留文件需调用方清理）');
}
fs.mkdirSync(dst, { recursive: true });

const files = walk(src, []);
const modelDigest = crypto.createHash('sha256');
files.filter(f=>/\.js$/i.test(f)).sort().forEach(f=>{
  modelDigest.update(path.relative(src,f).replace(/\\/g,'/'));modelDigest.update(fs.readFileSync(f));
});
const sourceModelHash = modelDigest.digest('hex');
const simulatorFile=path.join(src,'js','shadow.js');
const sourceSimulatorHash=fs.existsSync(simulatorFile)?require(simulatorFile).fingerprint():null;
let jsCount = 0, before = 0, after = 0;

files.forEach((f) => {
  const rel = path.relative(src, f);
  const target = path.join(dst, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });

  if (!/\.js$/i.test(f)) {
    fs.copyFileSync(f, target);
    return;
  }

  let code = fs.readFileSync(f, 'utf8');
  if (rel.replace(/\\/g,'/')==='js/shadow.js' && sourceSimulatorHash)
    code=code.replace("const SIMULATOR_BUILD_FINGERPRINT = '';",'const SIMULATOR_BUILD_FINGERPRINT = '+JSON.stringify(sourceSimulatorHash)+';');
  if (rel.replace(/\\/g,'/')==='js/app.js')
    code=code.replace("const SHADOW_MODEL_BUILD = '';",'const SHADOW_MODEL_BUILD = '+JSON.stringify(sourceModelHash)+';');
  before += Buffer.byteLength(code);
  let out;
  try {
    out = Obfuscator.obfuscate(code, OPTIONS).getObfuscatedCode();
  } catch (e) {
    console.error('✗ 混淆失败：' + rel + ' — ' + e.message);
    process.exit(1);
  }
  /* 语法自检：混淆器偶尔会产出坏代码，宁可构建失败也别打出去 */
  try {
    new Function(out);
  } catch (e) {
    console.error('✗ 混淆产物语法错误：' + rel + ' — ' + e.message);
    process.exit(1);
  }
  fs.writeFileSync(target, out);
  after += Buffer.byteLength(out);
  jsCount++;
});

const kb = (n) => (n / 1024).toFixed(1) + ' KB';
console.log('✓ 混淆 ' + jsCount + ' 个 JS：' + kb(before) + ' → ' + kb(after) +
  '（+ ' + ((after / before - 1) * 100).toFixed(0) + '%）  → ' + path.relative(process.cwd(), dst));
if (showStats) console.log('  其余文件原样拷贝：' + (files.length - jsCount) + ' 个');
