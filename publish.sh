#!/usr/bin/env bash
# ============================================================
# 发布一版
#
# 做四件事：
#   1. 构建 APK（可跳过）
#   2. 生成 dist/（update.js / update.json / apk）
#   3. 提交并推送，打 tag
#   4. 在 GitHub 建 Release 并上传 APK
#
# 为什么要生成 dist/update.js 而不是只发 Release：
#   GitHub 在国内时通时不通。仓库里的文件可以由 jsDelivr 这类 CDN 代理，
#   客户端就多了一条能跑满速度的下载路径。Release 是正式渠道，也是兜底。
#
# 用法：
#   ./publish.sh              构建 + 发布
#   ./publish.sh --no-build   用 build/ 里现成的 APK
#   ./publish.sh --local      只生成 dist 并本地提交，不推送（先看 diff 用）
# ============================================================
set -euo pipefail

# 同 package_apk.sh：Python 子进程统一 UTF-8，避免 GBK 控制台下中文打印失败
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

PROXY_HOST="127.0.0.1:7897"
NO_BUILD=0
LOCAL_ONLY=0
for a in "$@"; do
  case "$a" in
    --no-build) NO_BUILD=1 ;;
    --local) LOCAL_ONLY=1 ;;
  esac
done

die() { echo "✗ $1" >&2; exit 1; }

PY="$(command -v python3 || command -v python)"

read_ver() {
  "$PY" - <<'PY'
import io, re
s = io.open('android/AndroidManifest.xml', encoding='utf-8').read()
print(re.search(r'android:versionName="([^"]+)"', s).group(1))
PY
}

VER="$(read_ver)"
TAG="v$VER"
echo "▸ 目标版本 $TAG"

# ---------- 1. 构建 ----------
if [ "$NO_BUILD" = "0" ]; then
  echo "▸ 构建 APK"
  bash build_apk.sh 2>&1 | tail -6
else
  echo "▸ 跳过构建（--no-build）"
fi

# ---------- 2. dist ----------
echo "▸ 生成 dist/"
"$PY" tools/make_dist.py

# ---------- 3. 提交 ----------
echo "▸ 提交"
git add -A
if git diff --cached --quiet; then
  echo "  · 没有变更，跳过提交"
else
  git commit -q -m "release: $TAG" -m "$(git diff --cached --stat | tail -1)"
fi

if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "  · tag $TAG 已存在，跳过"
else
  git tag -a "$TAG" -m "野人量化 $TAG"
  echo "  · 已打 tag $TAG"
fi

if [ "$LOCAL_ONLY" = "1" ]; then
  echo ""
  echo "✓ 已在本地完成（未推送）"
  echo "  检查无误后执行：git push origin main && git push origin $TAG"
  exit 0
fi

# ---------- 4. 推送 ----------
# GitHub 直连不通，必须走本地代理。先探一下，别让 push 跑到一半失败。
if ! curl -s -m 4 -x "http://$PROXY_HOST" -o /dev/null https://github.com 2>/dev/null; then
  die "连不上 GitHub。请先打开代理（Clash / Watt Toolkit），预期端口 $PROXY_HOST"
fi

echo "▸ 推送"
git -c "http.proxy=http://$PROXY_HOST" -c "https.proxy=http://$PROXY_HOST" \
  push origin HEAD --follow-tags

# ---------- 4.5 清 CDN 缓存 ----------
# jsDelivr 对分支引用有 12 小时缓存。不清的话，刚发版后用户点「检查更新」
# 会拿到上一个版本的清单，被告知「已是最新」。客户端有「取最大版本」兜底，
# 但主动清一次更省事。
echo "▸ 清理 jsDelivr 缓存"
for p in "dist/update.js" "dist/update.json" "dist/cdn/yeren-quant-$VER.apk.js"; do
  curl -s -m 20 -x "http://$PROXY_HOST" \
    "https://purge.jsdelivr.net/gh/Hongred04/yeren-tide@main/$p" >/dev/null 2>&1 \
    && echo "  · $p" || echo "  · $p（清理失败，可忽略）"
done
echo "  注：raw.githubusercontent 自身缓存约 5 分钟，这段时间内反代源可能仍返回旧清单"

# ---------- 5. Release ----------
if command -v gh >/dev/null 2>&1; then
  echo "▸ 创建 Release"
  NOTES_FILE="$(mktemp)"
  "$PY" - > "$NOTES_FILE" <<'PY'
import io
s = io.open('CHANGELOG.md', encoding='utf-8').read().splitlines()
out, started = [], False
for line in s:
    if line.startswith('## '):
        if started:
            break
        started = True
        continue
    if started:
        out.append(line)
print('\n'.join(out).strip())
PY
  # 三个资产缺一不可：客户端是从 latest/download/update.js 读清单的，
  # 只传 APK 会让新版本的清单链接 404，所有老版本都查不到这次更新。
  if HTTPS_PROXY="http://$PROXY_HOST" gh release view "$TAG" >/dev/null 2>&1; then
    echo "  · Release $TAG 已存在，只补传附件"
    HTTPS_PROXY="http://$PROXY_HOST" gh release upload "$TAG" \
      dist/yeren-quant.apk dist/update.js dist/update.json --clobber
  else
    HTTPS_PROXY="http://$PROXY_HOST" gh release create "$TAG" \
      dist/yeren-quant.apk dist/update.js dist/update.json \
      --title "野人量化 $TAG" \
      --notes-file "$NOTES_FILE"
  fi
  rm -f "$NOTES_FILE"
else
  echo "  · 未安装 gh，跳过 Release（可手动上传 dist/yeren-quant.apk）"
fi

# ---------- 6. Gitee 渠道巡检 ----------
# Gitee 是国内第一优先渠道（清单与 APK 下载均排首位）。它不在本脚本自动推送
# 范围里（需要 Gitee 凭据），曾经自 1.2.4 起就没人同步——线上清单停在旧版本，
# 所有比它新的设备的更新弹窗集体失灵（「弹窗没用」的根因）。发布后必须巡检。
echo "▸ Gitee 渠道巡检"
GITEE_RAW="https://gitee.com/xbcla/the-wildmans-strategy/raw/main/dist/update.json"
GITEE_VER=$(curl -sL -m 15 "$GITEE_RAW" 2>/dev/null | grep -o '"versionCode":[0-9]*' | grep -o '[0-9]*' | head -1)
LOCAL_CODE=$(grep -o 'versionCode="[0-9]*"' android/AndroidManifest.xml | grep -o '[0-9]*' | head -1)
if [ -z "$GITEE_VER" ]; then
  echo "  ⚠ 读不到 Gitee 清单（网络或仓库问题），请手动核对："
  echo "    $GITEE_RAW"
elif [ "$GITEE_VER" != "$LOCAL_CODE" ]; then
  echo "  ⚠⚠ Gitee 渠道落后：线上 versionCode=$GITEE_VER，本次发布=$LOCAL_CODE"
  echo "    不同步的话，Gitee 通道与更新弹窗对新版本集体失效。二选一："
  echo "    a) Gitee 仓库若是 GitHub 镜像：去仓库页点「强制同步」，再核对本步"
  echo "    b) 手动覆盖两个文件并提交：dist/update.json 与 dist/yeren-quant.apk"
else
  echo "  ✓ Gitee 渠道已是最新（versionCode=$GITEE_VER）"
fi

echo ""
echo "✓ 发布完成 $TAG"
echo "  仓库    https://github.com/Hongred04/yeren-tide"
echo "  发布页  https://github.com/Hongred04/yeren-tide/releases/tag/$TAG"
echo "  清单    https://cdn.jsdelivr.net/gh/Hongred04/yeren-tide@main/dist/update.json"
