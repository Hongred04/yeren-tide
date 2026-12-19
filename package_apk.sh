#!/usr/bin/env bash
# ============================================================
# 野人量化 · 一键打包入口（推荐日常使用这个，而不是直接跑 build_apk.sh）
#
# 在 build_apk.sh 的完整管线（测试 → doc-lint → 混淆 → aapt2/javac/d8 →
# 组包 → 签名 → 出厂校验）之外，额外负责"打包档案"：
#   1. 打包前对源码做 SHA1 清单快照（本仓库不是 git，用清单对比取变更）
#   2. 调用 build_apk.sh 完整构建，全程日志落盘 build/logs/
#   3. 成功后：把旧版本 APK 移入 build/archive/，写入打包时间、版本号、
#      相对上次打包的变更文件列表与 CHANGELOG 说明
#      （build/BUILD-HISTORY.md + build/build-history.json）
#   4. 失败时：记录失败档案（基线不前移），并按日志给出常见原因排查提示
#
# 用法：
#   bash package_apk.sh            # 双击 一键打包.cmd 等价
#   HARDEN=0 bash package_apk.sh   # 跳过前端混淆（快速出包，assets 明文）
#   bash package_apk.sh --diff     # 只预览相对上次打包的变更，不构建
# ============================================================
set -uo pipefail

# 双击运行时控制台默认是 GBK：先切 UTF-8，并强制所有 Python 子进程按 UTF-8 输出，
# 避免 ✓ / 中文在 cp936 控制台下抛 UnicodeEncodeError 导致假失败。
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8
chcp.com 65001 >/dev/null 2>&1 || true

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

LOG_DIR="$ROOT/build/logs"
TS="$(date +%Y-%m-%dT%H:%M:%S)"
TSF="$(date +%Y%m%d-%H%M%S)"
LOG="$LOG_DIR/build-$TSF.log"
START=$SECONDS

die() { echo "✗ $1" >&2; exit 1; }

PY_BIN="$(command -v python || command -v python3)"
[ -n "$PY_BIN" ] || die "找不到 Python。请安装 Python 3 并加入 PATH（Windows 商店的假 python stub 不行，用真安装包）"

mkdir -p "$LOG_DIR"

# -------- 0. 打包前快照 + 严格版本预检 --------
echo "▸ 一键打包 $TS"
if [ "${1:-}" = "--diff" ]; then
  "$PY_BIN" tools/record_build.py snapshot || die "源码清单扫描失败"
  "$PY_BIN" tools/record_build.py diff
  exit 0
fi
"$PY_BIN" tools/record_build.py snapshot || die "源码清单扫描失败"
"$PY_BIN" tools/record_build.py diff --strict \
  || die "版本预检未通过（内容有变化时，versionCode 与 versionName 必须同步递增）"

# -------- 1. 完整构建（build_apk.sh：测试 → 混淆 → 编译 → 签名 → 校验） --------
echo "▸ 开始完整构建，日志：build/logs/$(basename "$LOG")"
DUR=0
RC=0
bash "$ROOT/build_apk.sh" 2>&1 | tee "$LOG"
RC=${PIPESTATUS[0]}
DUR=$((SECONDS - START))

# -------- 2. 失败分支：记档案 + 排查提示 --------
diag() {
  echo ""
  echo "---- 常见失败原因排查（按日志命中项提示） ----"
  grep -q "缺少 build-tools" "$LOG" && echo "· 工具链缺失：把 build-tools 34.0.0 解压到 ~/android-toolchain/sdk/build-tools/"
  grep -q "缺少 android.jar" "$LOG" && echo "· 缺 platform：把 android-34 解压到 ~/android-toolchain/sdk/platforms/"
  grep -q "缺少 JDK" "$LOG" && echo "· 缺 JDK17：解压到 ~/android-toolchain/jdk17"
  grep -q "需要 node" "$LOG" && echo "· 需要安装 Node.js 并加入 PATH"
  grep -q "测试未全过" "$LOG" && echo "· 单测未过：逐个运行 node tools/test-*.js 看细节，修完再打包"
  grep -q "versionCode" "$LOG" && echo "· 版本预检：修改 AndroidManifest 的 versionCode/versionName，并更新 CHANGELOG 顶部版本"
  grep -q "文档与代码不一致" "$LOG" && echo "· 文档漂移：运行 node tools/doc-lint.js，按清单同步 DESIGN/LOGIC/README"
  grep -q "javascript-obfuscator" "$LOG" && echo "· 在项目根目录执行：npm i --no-save javascript-obfuscator（或临时 HARDEN=0 bash package_apk.sh）"
  grep -q "javac 编译失败" "$LOG" && echo "· Java 编译失败：报错行在本日志上方，通常是 android/java 里 import / API 用法问题"
  grep -q "没有产出 classes.dex\|d8" "$LOG" && echo "· dex 生成异常：确认 classes.txt 非空，检查 build-tools 内 d8.jar 是否完整"
  grep -q "需要 python" "$LOG" && echo "· 组包需要真 Python 3（商店假 stub 会静默失败），重新安装并加入 PATH"
  grep -q "签名指纹" "$LOG" && echo "· keystore 与 MainActivity.EXPECTED_CERT_SHA256 不一致：恢复原 keystore 或同步常量后再打"
  grep -q "APK 校验未通过" "$LOG" && echo "· 出厂校验失败：运行 python tools/verify_apk.py <apk> 看具体未过项"
  grep -qi "aapt2" "$LOG" && grep -qi "failed to open" "$LOG" && echo "· aapt2 路径问题：确认构建走的是英文临时目录（本脚本已处理，出现此错说明临时目录被改）"
  echo "完整日志：$LOG"
}

if [ "$RC" -ne 0 ]; then
  "$PY_BIN" tools/record_build.py record-failure --log "build/logs/$(basename "$LOG")" --duration "$DUR" || true
  echo ""
  echo "✗ 打包失败（退出码 $RC，耗时 ${DUR}s）"
  diag
  exit "$RC"
fi

# -------- 3. 成功分支：归档旧 APK + 写打包档案 --------
VER="$("$PY_BIN" - <<'PY'
import io, re
s = io.open('android/AndroidManifest.xml', encoding='utf-8').read()
print(re.search(r'android:versionName="([^"]+)"', s).group(1))
PY
)"
APK="$ROOT/build/yeren-quant-$VER.apk"
[ -f "$APK" ] || die "构建显示成功但找不到 $APK，检查 build_apk.sh 输出路径"

mkdir -p "$ROOT/build/archive"
for old in "$ROOT"/build/yeren-quant-*.apk; do
  [ -f "$old" ] || continue
  [ "$old" = "$APK" ] && continue
  mv "$old" "$ROOT/build/archive/"
  echo "· 旧版本已归档：build/archive/$(basename "$old")"
done

"$PY_BIN" tools/record_build.py finalize \
  --apk "$APK" --log "build/logs/$(basename "$LOG")" --duration "$DUR" \
  || die "写打包档案失败（APK 本身已生成，手动补记即可）"

SIZE=$(du -h "$APK" | cut -f1)
echo ""
echo "✓ 一键打包完成（耗时 ${DUR}s）"
echo "  APK        ：build/yeren-quant-$VER.apk ($SIZE)"
echo "  打包历史   ：build/BUILD-HISTORY.md / build/build-history.json"
echo "  构建日志   ：$LOG"
