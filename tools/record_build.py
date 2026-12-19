#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打包档案记录工具（配合 package_apk.sh / 一键打包.cmd 使用）。

职责：
  1. snapshot  —— 扫描当前完整构建输入（前端、安卓、工具、构建脚本、文档），
                  生成带 SHA1 的清单 build/.state/manifest.new.json
  2. diff      —— 对比上次打包基线 manifest.json 与本次清单，打印变更（不落盘）
  3. finalize  —— 打包成功后：计算 APK 摘要、提取 CHANGELOG 版本说明、
                  写入 build/build-history.json 与 build/BUILD-HISTORY.md，
                  并把本次清单提升为下次打包的基线
  4. record-failure —— 打包失败时也记一笔（含失败日志路径），但基线不前移
                     （失败的构建没有产出 APK，改动仍未包含在"上一次打包"里）

说明：这里记录的是「相对上一次成功 APK」的构建输入，而不是相对 Git 提交。
因此即使工作区已经提交，只要还没重新打包，文件级 SHA1 清单仍能识别变化。
排除 node_modules / build / dist / keystore 等非源码目录。
"""

import argparse
import glob
import hashlib
import io
import json
import os
import re
import sys
import time

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")
STATE = os.path.join(BUILD, ".state")
BASELINE = os.path.join(STATE, "manifest.json")
NEW = os.path.join(STATE, "manifest.new.json")
HISTORY_JSON = os.path.join(BUILD, "build-history.json")
HISTORY_MD = os.path.join(BUILD, "BUILD-HISTORY.md")
MANIFEST = os.path.join(ROOT, "android", "AndroidManifest.xml")
CHANGELOG = os.path.join(ROOT, "CHANGELOG.md")

# 参与变更对比的构建输入：
#   - APK 内容：www/ + android/
#   - 测试、混淆、组包、校验、档案工具
#   - 根目录的打包入口与构建脚本
#   - doc-lint 会读取的顶层文档（用通配符覆盖以后新增的顶层 .md）
SCAN_DIRS = ["www", "android"]
SCAN_GLOBS = [
    "tools/*.js",
    "tools/*.py",
    "*.sh",
    "*.cmd",
    "*.md",
    "package*.json",
]
SCAN_FILES = [".gitattributes"]
EXCLUDE_DIRS = {"node_modules", ".git", ".workbuddy", ".toolchain",
                "build", "dist", "keystore", "preview"}
MAX_LISTED_FILES = 40  # markdown 里最多列这么多条，其余汇总


def sha1_of(path):
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def scan_manifest():
    items = {}
    for d in SCAN_DIRS:
        base = os.path.join(ROOT, d)
        for dp, dns, fns in os.walk(base):
            dns[:] = [x for x in dns if x not in EXCLUDE_DIRS]
            for fn in fns:
                p = os.path.join(dp, fn)
                rel = os.path.relpath(p, ROOT).replace("\\", "/")
                items[rel] = [sha1_of(p), os.path.getsize(p)]
    for pat in SCAN_GLOBS:
        for p in sorted(glob.glob(os.path.join(ROOT, pat))):
            rel = os.path.relpath(p, ROOT).replace("\\", "/")
            items[rel] = [sha1_of(p), os.path.getsize(p)]
    for f in SCAN_FILES:
        p = os.path.join(ROOT, f)
        if os.path.isfile(p):
            items[f] = [sha1_of(p), os.path.getsize(p)]
    return {k: items[k] for k in sorted(items)}


def read_versions():
    with io.open(MANIFEST, encoding="utf-8") as f:
        s = f.read()
    ver = re.search(r'android:versionName="([^"]+)"', s)
    code = re.search(r'android:versionCode="(\d+)"', s)
    if not ver or not code:
        raise SystemExit("AndroidManifest.xml 缺少有效的 versionName / versionCode")
    return ver.group(1), code.group(1)


def read_changelog_head():
    """取 CHANGELOG.md 最顶部一节：(标题, 正文行列表)。"""
    if not os.path.isfile(CHANGELOG):
        return None, []
    with io.open(CHANGELOG, encoding="utf-8") as f:
        lines = f.read().splitlines()
    head, body, started = None, [], False
    for ln in lines:
        if ln.startswith("## "):
            if started:
                break
            started, head = True, ln[3:].strip()
            continue
        if started:
            body.append(ln)
    while body and not body[-1].strip():
        body.pop()
    return head, body


def load_baseline():
    if os.path.isfile(BASELINE):
        with io.open(BASELINE, encoding="utf-8") as f:
            return json.load(f)
    return None


def load_new_manifest():
    if os.path.isfile(NEW):
        with io.open(NEW, encoding="utf-8") as f:
            return json.load(f)
    return scan_manifest()


def last_successful_build():
    if not os.path.isfile(HISTORY_JSON):
        return None
    try:
        with io.open(HISTORY_JSON, encoding="utf-8") as f:
            history = json.load(f)
    except Exception:
        return None
    for entry in reversed(history):
        if entry.get("result") == "ok" and entry.get("versionCode") is not None:
            return entry
    return None


def version_code(entry):
    try:
        return int(entry.get("versionCode"))
    except (TypeError, ValueError):
        return None


def release_guard(last, ver, code, added, modified, removed):
    """返回会阻止出新包的版本错误。"""
    if not last:
        return []
    changed = len(added) + len(modified) + len(removed)
    if not changed:
        return []

    errors = []
    old_code = version_code(last)
    new_code = version_code({"versionCode": code})
    old_ver = str(last.get("version") or "?")
    if old_code is not None and new_code is not None and new_code < old_code:
        errors.append("versionCode 从 %d 退回 %d" % (old_code, new_code))
    elif old_code is not None and new_code == old_code:
        errors.append(
            "检测到 %d 个构建输入变化，但 versionCode 仍是 %d；"
            "手机只比较 versionCode，会判定为已是最新版" % (changed, new_code))
    if old_ver == ver:
        errors.append(
            "检测到构建内容变化，但 versionName 仍是 %s；"
            "发布清单和 Release 标签会与上一版重名" % ver)
    return errors


def print_release_context(last, ver, code):
    if last:
        print("· 上次成功包：v%s (versionCode %s)，%s" % (
            last.get("version", "?"), last.get("versionCode", "?"),
            last.get("time", "时间未知")))
    else:
        print("· 上次成功包：未找到成功构建记录")
    print("· 当前源码：v%s (versionCode %s)" % (ver, code))


def print_guard_errors(errors):
    for err in errors:
        print("✗ " + err, file=sys.stderr)
    if errors:
        print("  请同时递增 AndroidManifest.xml 的 versionCode 与 versionName，"
              "并在 CHANGELOG.md 顶部补当前版本说明后重试。", file=sys.stderr)


def diff_manifests(old, new):
    """返回 (added, modified, removed) 路径列表，均为排序后的列表。"""
    old = old or {}
    added = sorted(set(new) - set(old))
    removed = sorted(set(old) - set(new))
    modified = sorted(p for p in set(old) & set(new) if old[p][0] != new[p][0])
    return added, modified, removed


def fmt_head(head):
    """CHANGELOG 标题去掉日期与「未发布」标记，留版本号。"""
    if not head:
        return ""
    m = re.match(r"(v[\d.]+)", head)
    return m.group(1) if m else head


def diff_lines(added, modified, removed):
    out = []
    out += ["+ " + p for p in added]
    out += ["M " + p for p in modified]
    out += ["- " + p for p in removed]
    return out


def summary_of(added, modified, removed):
    parts = []
    if added:
        parts.append("新增 %d" % len(added))
    if modified:
        parts.append("修改 %d" % len(modified))
    if removed:
        parts.append("删除 %d" % len(removed))
    return "、".join(parts) + " 文件" if parts else "无源码变更"


def apk_digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def append_history(entry):
    os.makedirs(BUILD, exist_ok=True)
    data = []
    if os.path.isfile(HISTORY_JSON):
        try:
            with io.open(HISTORY_JSON, encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            data = []
    data.append(entry)
    with io.open(HISTORY_JSON, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    md_path = HISTORY_MD
    if not os.path.isfile(md_path):
        with io.open(md_path, "w", encoding="utf-8") as f:
            f.write("# 打包历史（由 tools/record_build.py 自动生成，勿手工编辑）\n\n")
    lines = ["", "## [%s] %s (versionCode %s) — %s" % (
        entry["time"], entry["version"], entry["versionCode"],
        "成功" if entry["result"] == "ok" else "失败")]
    lines.append("- 结果：%s" % ("APK 已生成" if entry["result"] == "ok"
                                 else "构建失败，基线未前移"))
    if entry.get("apk"):
        lines.append("- APK：%s（%s，sha256 %s…）" % (
            entry["apk"], entry["size"], entry["sha256"][:16]))
    if entry.get("log"):
        lines.append("- 构建日志：%s" % entry["log"])
    lines.append("- 相对上次打包：%s" % entry.get("changeSummary", "?"))
    cl = entry.get("changeFiles") or []
    if cl:
        shown = cl[:MAX_LISTED_FILES]
        for it in shown:
            lines.append("  - `%s`" % it)
        if len(cl) > MAX_LISTED_FILES:
            lines.append("  - …（其余 %d 项见 build/build-history.json）"
                         % (len(cl) - MAX_LISTED_FILES))
    if entry.get("changelogVersion"):
        lines.append("- 版本说明（CHANGELOG %s）：" % entry["changelogVersion"])
        for ln in entry.get("changelog", [])[:12]:
            lines.append("  > " + ln if ln.strip() else ">")
    with io.open(md_path, "a", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


def promote():
    if os.path.isfile(NEW):
        os.replace(NEW, BASELINE)


def cmd_snapshot(_a):
    os.makedirs(STATE, exist_ok=True)
    items = scan_manifest()
    with io.open(NEW, "w", encoding="utf-8") as f:
        json.dump(items, f, ensure_ascii=False, indent=1)
    print("· 构建根目录：%s" % ROOT)
    print("· 已生成构建输入清单（%d 个文件）→ build/.state/manifest.new.json"
          % len(items))


def cmd_diff(a):
    old = load_baseline()
    new = load_new_manifest()
    ver, code = read_versions()
    last = last_successful_build()
    print_release_context(last, ver, code)
    if old is None:
        print("首次打包：无历史基线，本次将建立基线（全量 %d 个文件）" % len(new))
        return 0
    added, modified, removed = diff_manifests(old, new)
    n = len(added) + len(modified) + len(removed)
    if n == 0:
        print("与上次打包完全一致（0 个文件变更）")
        print("允许重新打包，但手机不会把同 versionCode 的 APK 视为新版本。")
    else:
        print("相对上次打包：%s" % summary_of(added, modified, removed))
        for ln in diff_lines(added, modified, removed)[:20]:
            print("  " + ln)
        if n > 20:
            print("  …（共 %d 项）" % n)
    errors = release_guard(last, ver, code, added, modified, removed)
    print_guard_errors(errors)
    if errors and a.strict:
        return 2
    return 0


def cmd_finalize(a):
    ver, code = read_versions()
    old = load_baseline()
    new = load_new_manifest()
    added, modified, removed = diff_manifests(old, new)
    changed = diff_lines(added, modified, removed)
    errors = release_guard(
        last_successful_build(), ver, code, added, modified, removed)
    if errors:
        print_guard_errors(errors)
        raise SystemExit("拒绝把未递增版本的构建提升为新基线")

    head, body = read_changelog_head()
    size = os.path.getsize(a.apk)
    entry = {
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "version": ver,
        "versionCode": code,
        "result": "ok",
        "apk": os.path.relpath(a.apk, ROOT).replace("\\", "/"),
        "size": "%.1f MB" % (size / 1048576.0),
        "sha256": apk_digest(a.apk),
        "durationSec": a.duration,
        "changeSummary": ("首次打包，已建立基线（%d 个文件）" % len(new))
                         if old is None else summary_of(added, modified, removed),
        "changeFiles": changed,
        "changelogVersion": fmt_head(head),
        "changelog": body,
        "log": a.log,
    }
    append_history(entry)
    promote()
    print("· 打包档案已写入 build/BUILD-HISTORY.md 与 build/build-history.json")
    print("· 本次变更：%s" % entry["changeSummary"])
    print("· 版本说明来源：CHANGELOG %s%s" % (
        entry["changelogVersion"] or "(未识别)",
        "" if entry["changelogVersion"] == "v" + ver
        else "（与 APK 版本不一致，请检查 CHANGELOG 顶部小节）"))
    return 0


def cmd_record_failure(a):
    ver, code = read_versions()
    old = load_baseline()
    new = load_new_manifest()
    added, modified, removed = diff_manifests(old, new)
    entry = {
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "version": ver,
        "versionCode": code,
        "result": "failed",
        "apk": None,
        "durationSec": a.duration,
        "changeSummary": ("首次打包尝试，已建立基线" if old is None
                          else summary_of(added, modified, removed)),
        "changeFiles": diff_lines(added, modified, removed),
        "log": a.log,
    }
    append_history(entry)
    print("· 失败记录已写入打包历史（基线未前移，修复后重跑会再次列出这些变更）")
    return 0


def main():
    ap = argparse.ArgumentParser(description="打包档案记录")
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("snapshot", help="扫描源码生成清单快照")
    dp = sp.add_parser("diff", help="对比上次打包基线，打印变更（不落盘）")
    dp.add_argument("--strict", action="store_true",
                    help="内容有变化但 versionCode/versionName 未递增时返回失败")
    fp = sp.add_parser("finalize", help="打包成功后写档案并前移基线")
    fp.add_argument("--apk", required=True)
    fp.add_argument("--log", default="")
    fp.add_argument("--duration", type=int, default=0)
    rp = sp.add_parser("record-failure", help="打包失败时记档案（基线不动）")
    rp.add_argument("--log", default="")
    rp.add_argument("--duration", type=int, default=0)
    a = ap.parse_args()
    return {"snapshot": cmd_snapshot, "diff": cmd_diff,
            "finalize": cmd_finalize,
            "record-failure": cmd_record_failure}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
