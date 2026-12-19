当前交付版本：v1.2.54（versionCode 73），影子验证整体移除。沿用项目签名，未安装或发布。

# 一键打包说明

v1.2.49新增Android系统文件保存接口，需安装新APK后才可保存电脑分析包；仅替换网页资源无法补齐原生能力。
导出入口为“我的 → 导出电脑分析包”，设置精简见[导出说明](reports/电脑分析导出说明.md)。

## 运行命令

| 场景 | 命令 |
|---|---|
| 日常打包（推荐） | 双击根目录 **一键打包.cmd**，或在 Git Bash 里 `bash package_apk.sh` |
| 快速出包（跳过混淆，assets 明文，仅供本机自测） | `HARDEN=0 bash package_apk.sh` |
| 只预览相对上次打包的变更（不构建） | `bash package_apk.sh --diff` 或 `python tools/record_build.py diff` |
| 只跑完整构建（不记档案） | `bash build_apk.sh`（老入口，仍可用） |

一键入口会在构建前对 `www/`、`android/`、`tools/*.js`、`tools/*.py`、根目录
`*.sh` / `*.cmd` / `*.md`、`package*.json` 和 `.gitattributes` 做构建输入 SHA1
清单快照，因此改了打包器、测试工具或顶层文档也能识别。基线记录的是“上一次
成功 APK”，不是 Git 提交；工作区已提交但还没重新打包的改动仍会列出。构建期间
测试套件与 doc-lint 不过会直接中止。

## 输出目录规则

| 路径 | 内容 |
|---|---|
| `build/yeren-quant-<版本>.apk` | 最新一次打包的可安装 APK |
| `build/archive/` | 历史版本 APK（每次成功打包后，旧版本自动移入） |
| `build/logs/build-<时间戳>.log` | 每次构建的完整日志（含失败） |
| `build/preview/` | 预览页与截图（`preview-kline.js` / `preview-pf.js` 生成，仅本地核对用） |
| `build/BUILD-HISTORY.md` | 打包档案（人读）：打包时间、版本号、相对上次打包的变更文件、CHANGELOG 版本说明 |
| `build/build-history.json` | 同上内容的机器可读版（含 APK sha256、耗时、完整文件列表） |
| `build/.state/manifest.json` | 上次打包的源码清单基线（自动维护，勿手工编辑） |

打包不读取 `data/`（研究数据缓存：qlib 日线 1.4G + 回测缓存 85M，约 6.2 万个文件，
仅回测脚本使用）；它已列入 `.gitignore`，可随时整体移走或删除而不影响出包。

变更对比通过「本次构建输入清单 vs 上次成功打包基线」的 SHA1 对比得出
（新增 `+` / 修改 `M` / 删除 `-`）。打包失败的记录也会写入档案，但基线不前移
——修复重跑后这些变更会再次完整列出。

版本号取自 `android/AndroidManifest.xml` 的 `versionName` / `versionCode`；
发新版时改这两个值，并在 `CHANGELOG.md` 顶部新增 `## vX.Y.Z — 日期` 小节，
打包档案会自动引用该小节作为"版本说明"（不一致时会在输出中提示）。严格预检
会阻止“内容变了但版本没变”的出包：只要相对上次成功 APK 有任何构建输入变化，
`versionCode` 和 `versionName` 都必须递增；手机端只按 `versionCode` 判断更新。

## 常见失败情况与错误提示

失败时脚本会打印退出码、耗时，并按日志内容给出下列排查提示：

| 日志关键词 | 原因与处理 |
|---|---|
| `缺少 build-tools / android.jar / JDK` | 工具链不完整：解压到 `~/android-toolchain/`（build-tools 34.0.0、platform android-34、jdk17） |
| `测试未全过：test-xxx.js` | 单测失败：`node tools/test-xxx.js` 看细节，修完再打包 |
| `文档与代码不一致` | 运行 `node tools/doc-lint.js`，按清单同步 DESIGN.md / LOGIC.md / README.md |
| `缺少 javascript-obfuscator` | 项目根目录执行 `npm i --no-save javascript-obfuscator`；或临时 `HARDEN=0 bash package_apk.sh` |
| `javac 编译失败` | 报错行在日志上方，通常是 `android/java` 的 import 或 API 用法问题（此前漏 import 曾打出残缺 dex 导致闪退） |
| `需要 python` | 安装真 Python 3 并加入 PATH（Windows 商店假 stub 会静默失败） |
| `签名指纹 ... 不一致` | keystore 换过：恢复原 `keystore/yeren.jks`，或同步 `MainActivity.EXPECTED_CERT_SHA256` |
| `APK 校验未通过` | 出厂校验失败：`python tools/verify_apk.py <apk>` 看具体项 |
| `连不上 GitHub`（publish.sh 阶段） | 打开本地代理（预期端口 127.0.0.1:7897）后再发布 |

找不到 bash 时（仅双击 .cmd 场景）：安装 Git for Windows
（https://git-scm.com/download/win ）。注意 `C:\Windows\System32\bash.exe`
是 WSL，脚本会自动跳过它。
