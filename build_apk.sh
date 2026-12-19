#!/usr/bin/env bash
# ============================================================
# 野人量化 · APK 打包脚本（不依赖 Gradle / Android Studio）
#
# 流程：aapt2 compile → aapt2 link → javac → d8 → aapt add → zipalign → apksigner
# 依赖本仓库 .toolchain 下已解压的 JDK17 / platform-35 / build-tools
#
# 注意：aapt2 在中文路径下会报 "failed to open directory"，
#      因此全部构建在英文临时目录里进行，最后把 APK 拷回 build/。
# ============================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 工具链用本机已解压的一份（Microsoft JDK 17.0.13 + build-tools 34.0.0 + platform-34）；
# 如需回到仓库内 .toolchain，把这三个变量改回 .toolchain 路径即可。
TC="$HOME/android-toolchain"
JDK="$TC/jdk17"
BT="$TC/sdk/build-tools/34.0.0"
PLATFORM="$TC/sdk/platforms/android-34/android.jar"
APP="$ROOT/android"
KS="$ROOT/keystore/yeren.jks"
KS_PASS="yerenquant"

# 英文工作目录
WORK="${TEMP:-/tmp}/yb-apk-build"
WORK="$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")"

export JAVA_HOME="$JDK"
export PATH="$JAVA_HOME/bin:$PATH"
# Python 子进程（pack_apk.py / verify_apk.py / record_build.py）一律按 UTF-8 输出。
# 否则 Windows 双击环境（控制台 cp936）下打印 ✓ / 中文会抛 UnicodeEncodeError，
# 把已经打完的 APK 误判成构建失败（2026-12-02 两次）。
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8

die() { echo "✗ $1" >&2; exit 1; }

[ -x "$BT/aapt2.exe" ]  || die "缺少 build-tools，请先解压到 .toolchain/sdk"
[ -f "$PLATFORM" ]      || die "缺少 android.jar"
[ -x "$JDK/bin/javac" ] || die "缺少 JDK"

# 文档与代码漂移在这里拦住：靠人记不住，就让它构建失败
echo "▸ 0/8 测试套件 + 文档一致性 (tests / doc-lint)"
command -v node >/dev/null 2>&1 || die "需要 node"
for tf in "$ROOT"/tools/test-*.js; do
  node "$tf" --quiet >/dev/null 2>&1 || die "测试未全过：$(basename "$tf")（跑 node $tf 看细节）"
done
node "$ROOT/tools/doc-lint.js" --quiet || die "文档与代码不一致，见上面的清单"

echo "▸ 1/8 准备构建目录  $WORK"
rm -rf "$WORK"
mkdir -p "$WORK/android" "$WORK/out/gen" "$WORK/out/classes" "$WORK/out/dex"

cp -r "$APP/res" "$WORK/android/res"
cp "$APP/AndroidManifest.xml" "$WORK/android/"
cp -r "$APP/java" "$WORK/android/java"
mkdir -p "$WORK/android/assets"

# 前端加固：assets/www 是全部业务逻辑，解压 APK 就能读。
# 构建期用 javascript-obfuscator 混淆（缺依赖时报错，不静默降级）。
if [ "${HARDEN:-1}" = "0" ]; then
  echo "  · 跳过混淆（HARDEN=0），assets 为明文源码"
  cp -r "$ROOT/www" "$WORK/android/assets/www"
  WWW_SRC="$ROOT/www"
else
  if ! node -e "require('javascript-obfuscator')" >/dev/null 2>&1; then
    die "缺少 javascript-obfuscator：先执行 npm i --no-save javascript-obfuscator（或 HARDEN=0 跳过混淆）"
  fi
  echo "  · 混淆前端代码"
  node "$ROOT/tools/obfuscate.js" "$ROOT/www" "$WORK/www-obf" >/dev/null || die "前端混淆失败"
  cp -r "$WORK/www-obf" "$WORK/android/assets/www"
  WWW_SRC="$WORK/www-obf"
fi

# aapt2 同样读不了中文路径下的 android.jar，一并拷到英文目录
cp "$PLATFORM" "$WORK/android.jar"
PLATFORM="$WORK/android.jar"

echo "▸ 2/8 编译资源 (aapt2 compile)"
"$BT/aapt2.exe" compile --dir "$WORK/android/res" -o "$WORK/out/res.zip"

echo "▸ 3/8 链接资源与清单 (aapt2 link)"
# 注意：这里刻意不传 -A。Windows 上 aapt2 -A 会把 assets 条目名写成反斜杠，
# Android 的 AssetManager 认不出，运行时会 ERR_FILE_NOT_FOUND。
# assets 由 tools/pack_apk.py 在组包阶段写入（强制正斜杠）。
"$BT/aapt2.exe" link \
  -o "$WORK/out/res.apk" \
  -I "$PLATFORM" \
  --manifest "$WORK/android/AndroidManifest.xml" \
  --java "$WORK/out/gen" \
  --min-sdk-version 23 \
  --target-sdk-version 34 \
  "$WORK/out/res.zip"

echo "▸ 4/8 编译 Java (javac)"
find "$WORK/out/gen" "$WORK/android/java" -name "*.java" > "$WORK/out/sources.txt"
# 注意：这里绝不能吞掉 javac 的退出码。上一版就是因为漏了 import 却继续往下走，
# 打出个残缺 dex，装上直接闪退。
if ! javac -encoding UTF-8 -source 8 -target 8 -nowarn \
      -bootclasspath "$PLATFORM" \
      -d "$WORK/out/classes" @"$WORK/out/sources.txt" > "$WORK/out/javac.log" 2>&1; then
  grep -v "bootstrap class path" "$WORK/out/javac.log" | head -40 >&2
  die "javac 编译失败，已中止（见上面的报错行）"
fi
[ -n "$(find "$WORK/out/classes" -name '*.class' -print -quit)" ] || die "javac 没有产出任何 class 文件"

echo "▸ 5/8 转 dex (d8)"
find "$WORK/out/classes" -name "*.class" > "$WORK/out/classes.txt"
java -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 \
  --lib "$PLATFORM" --min-api 21 --release \
  --output "$WORK/out/dex" $(cat "$WORK/out/classes.txt")

echo "▸ 6/8 组包 + 对齐"
# Windows 的 python3 常是商店假 stub（静默失败），真 Python 叫 python
PY_BIN="$(command -v python || command -v python3)"
[ -n "$PY_BIN" ] || die "需要 python3 来组包（aapt add 会写坏条目名）"
"$PY_BIN" "$ROOT/tools/pack_apk.py" \
  "$WORK/out/res.apk" "$WORK/out/dex/classes.dex" \
  "$WORK/android/assets" "$WORK/out/unsigned.apk"
[ -s "$WORK/out/dex/classes.dex" ] || die "d8 没有产出 classes.dex"
"$BT/zipalign.exe" -f -p 4 "$WORK/out/unsigned.apk" "$WORK/out/aligned.apk"

echo "▸ 7/8 签名 (apksigner)"
mkdir -p "$ROOT/keystore"
if [ ! -f "$KS" ]; then
  echo "  · 生成签名密钥（首次运行）"
  keytool -genkeypair -v \
    -keystore "$KS" -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -alias yeren -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Yeren Quant, OU=Mobile, O=Yeren, L=Shanghai, ST=Shanghai, C=CN" \
    > /dev/null 2>&1
fi

mkdir -p "$ROOT/build"
APK_VERSION="$(grep -o 'android:versionName="[^"]*"' "$APP/AndroidManifest.xml" | cut -d'"' -f2)"
APK="$ROOT/build/yeren-quant-$APK_VERSION.apk"
java -jar "$BT/lib/apksigner.jar" sign \
  --ks "$KS" --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --ks-key-alias yeren \
  --min-sdk-version 23 \
  --out "$WORK/out/signed.apk" "$WORK/out/aligned.apk"

echo "▸ 8/8 校验并输出"
java -jar "$BT/lib/apksigner.jar" verify --min-sdk-version 23 "$WORK/out/signed.apk"

# 签名指纹必须和壳代码里的 EXPECTED_CERT_SHA256 一致，否则装上去会被自己的
# 签名校验拦下来（换过 keystore、或者忘了同步常量时，在这里就失败）。
CERT_SHA="$(java -jar "$BT/lib/apksigner.jar" verify --print-certs "$WORK/out/signed.apk" \
  | grep -i 'SHA-256 digest' | head -1 | awk '{print tolower($NF)}')"
if [ -n "$CERT_SHA" ] && ! grep -qi "$CERT_SHA" "$APP/java/com/yeren/quant/MainActivity.java"; then
  die "签名指纹 $CERT_SHA 与 MainActivity 的 EXPECTED_CERT_SHA256 不一致（换过 keystore？）"
fi
cp "$WORK/out/signed.apk" "$APK"

echo "▸ 9/9 出厂校验"
"$PY_BIN" "$ROOT/tools/verify_apk.py" "$APK" "$WWW_SRC" || die "APK 校验未通过"

SIZE=$(du -h "$APK" | cut -f1)
echo ""
echo "✓ 打包完成：$APK  ($SIZE)"
