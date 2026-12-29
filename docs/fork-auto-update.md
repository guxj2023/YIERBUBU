# Fork 自动更新说明

本 fork 的自动更新以**中继网关**为主源、**GitHub Releases** 为备源：

| 用途 | 地址 |
| --- | --- |
| 中继更新清单（主源） | `https://pet-companion-relay.app.workbuddy.host/updater/latest.json?sharecode=VCYXUQH3BT` |
| GitHub 更新清单（备源） | `https://github.com/guxj2023/YIERBUBU/releases/latest/download/latest.json` |
| 公开下载页（推荐给朋友） | `https://pet-companion-relay.app.workbuddy.host/download?sharecode=VCYXUQH3BT` |

客户端代码在 `src-tauri/src/updater.rs`（`RELAY_MANIFEST_URL` / `GITHUB_MANIFEST_URL`），
`src-tauri/tauri.conf.json` 的 `plugins.updater.endpoints` 保持一致。

## 中继网关如何托管安装包

中继网关（`relay/` 目录，WorkBuddy 已发布应用「桌宠中继」，域名
`pet-companion-relay.app.workbuddy.host`，与陪伴模式共用同一个网关）新增了两个只读路由：

- `GET /updater/latest.json?sharecode=...`：服务端实时拉取 GitHub 最新 Release 的
  `latest.json`，把其中各平台下载地址改写成中继的 `/updater/<文件名>.bin?sharecode=...`；
- `GET /updater/<文件名>.bin?sharecode=...`：优先读中继本地缓存 `relay/updater/`，没有则回源到
  `https://github.com/guxj2023/YIERBUBU/releases/latest/download/<文件名>`，边转发边落盘缓存。
  平台网关（stgw）会对 `.tar.gz` / `.app.tar.gz` / `.sig` 路径直接回 403，所以对外文件名统一
  追加 `.bin` 后缀（如 `YIERBUBU.app.tar.gz.bin`），回源时再剥掉；本地缓存仍按真实文件名存放。

因此每次发版只需要在 GitHub 发布 Release，**不需要上传安装包到中继**；朋友客户端拿到的
清单和安装包链接都是中继网关域名（国内访问稳定），中继挂了或回源失败时客户端自动回退
GitHub 直连。中继重新部署后缓存清空，下一次下载会自动重新回源。

仓库还没有发布过 Release 时，GitHub 对清单返回 404，中继按 Tauri updater 约定改回
`204 No Content`，客户端把这种情况当作「暂无更新」处理（设置页点「检查更新」显示
「当前已是最新版本」），不会报成网络失败。客户端回退 GitHub 直连时遇到 404 也同样视为
暂无更新。

## 朋友安装也走中继

客户端设置页「版本与更新 → 推荐给朋友」复制的是中继公开下载页 `/download?sharecode=...`，不是 GitHub 地址
（普通用户在国内经常打不开 GitHub Release）。下载页向 `/download-info` 要最新版本与三端安装包地址
（`YIERBUBU_<版本>_universal.dmg`、`YIERBUBU_<版本>_x64-setup.exe`、`YIERBUBU_<版本>_amd64.deb`），
每个下载按钮都指向中继自己的 `/updater/<真实文件名>.bin?sharecode=...`（复用自动更新代理与本地缓存），
响应带 `Content-Disposition` 让浏览器直接存成真实文件名。中继工作台（`/`、`/status`、`/push-update`、
`/release`、`/notes` 与 WebSocket `watch`）需要管理员权限。启用密码后，在浏览器打开 `/` 登录，
详见[公开下载页与工作台登录](../relay/README.md#公开下载页与工作台登录)。

## 一次性配置

1. **更新签名密钥**（已生成在本机 `~/.tauri/yierbubu-fork.key`，无密码；公钥已写入
   `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`）
   - 在 GitHub 仓库 `guxj2023/YIERBUBU` → `Settings → Secrets and variables → Actions` 新建
     `TAURI_SIGNING_PRIVATE_KEY` = `~/.tauri/yierbubu-fork.key` 的完整文本；
     `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 留空（无密码密钥不需要）。
   - 私钥和 `.pub` 一起离线备份；私钥丢失后已安装客户端将无法自动升级。
2. WorkBuddy 应用「桌宠中继」的公开更新和下载无需登录。工作台密码在本机设置，部署前后按[中继升级与回归](../relay/README.md#升级与回归)验证。

## 更新后保持 macOS 签名不变（TCC 授权不丢）

macOS 的「输入监控」等 TCC 授权按应用的 designated requirement 记忆：用自签名证书
（`YIERBUBU Dev`）签出的 requirement 是
`identifier "local.yierbubu.desktop" and certificate leaf = H"a4809b3b70fdbd3ab69d7b4241245a14c4b40eb3"`，
只要每次构建都用同一张证书，自动更新换包后授权继续有效；ad-hoc 签名的 requirement 是
cdhash，每次构建都变，更新后权限必掉。

所以 CI 的 macOS 构建也要用同一张证书：

1. 本机导出 `YIERBUBU Dev`（证书 + 私钥）为 p12 并转 base64：

   ```bash
   security export -t identities -f pkcs12 -P '<p12 密码>' \
     -k ~/Library/Keychains/login.keychain-db -o /tmp/yierbubu-dev.p12
   base64 -i /tmp/yierbubu-dev.p12 | pbcopy
   rm /tmp/yierbubu-dev.p12
   ```

   若弹出钥匙串授权框，输入登录密码点「允许」。p12 与密码请离线备份——证书丢失后新包
   不再是同一身份，所有客户端的 TCC 授权都会掉一次（本机也要重新授权）。
2. GitHub 仓库 `Settings → Secrets and variables → Actions` 新建：
   - `APPLE_CERTIFICATE` = 上面 base64 全文
   - `APPLE_CERTIFICATE_PASSWORD` = 导出时设置的 p12 密码
3. `.github/workflows/release.yml` 的 `build-macos` 会把 p12 手动导入临时 keychain，再设置
   `APPLE_SIGNING_IDENTITY: YIERBUBU Dev`（未配置时退回 Tauri 默认签名），构建后自动跑
   `codesign --verify` 并检查 `Authority=YIERBUBU Dev`，签名不对直接失败。
   不能用 Tauri 自带的 `APPLE_CERTIFICATE` 自动导入：它只识别 Apple 前缀的开发者证书，
   自签名 `YIERBUBU Dev` 会在 `ResolveSigningIdentity` 阶段失败。

验证：更新到 CI 构建的新版本后

```bash
codesign -dvvv /Applications/YIERBUBU.app 2>&1 | grep -E "Authority|Signed Time"
codesign -d -r- /Applications/YIERBUBU.app 2>&1 | tail -1
```

应看到 `Authority=YIERBUBU Dev`，且 `certificate leaf = H"..."` 与更新前完全一致；
系统设置里「输入监控」的勾选保留、键鼠捕获照常工作。

## 本地安装 Dev

在 macOS 仓库根目录运行 `npm run dev:install`。需要已安装项目依赖、Python 3 和钥匙串中的 `YIERBUBU Dev` 证书。本机只构建原生架构的应用，Apple Silicon 上为 arm64。安装位置为 `/Applications/YIERBUBU.app`，与正式版共用路径和配置。

命令先验证版本、架构和新旧签名，再正常退出旧进程并替换应用。启动检查失败会回滚，成功后清理暂存目录。应用标识或签名不匹配时停止安装。

## 发布陪伴版

以下示例假定正在 `feat/companion` 上发布 `0.7.3`。请按实际版本替换版本号和提交正文，正文只写给客户端用户看的变化。

```bash
npm run version:bump -- --version 0.7.3
git add package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -m "chore(release): v0.7.3" -m "- 修复联机时偶尔不同步的问题。"
npm run release:tag -- windows,linux
git push --atomic origin feat/companion refs/tags/v0.7.3
```

创建标签时从下表选一条命令。命令只创建本地附注标签，推送标签才会触发发布。选项保存在标签说明里，不会出现在更新弹窗。

| 发布目标 | 创建本地标签 |
| --- | --- |
| Windows、macOS、Linux | `npm run release:tag` |
| 仅 Windows | `npm run release:tag -- windows` |
| Windows 和 Linux | `npm run release:tag -- windows,linux` |
| 仅 macOS，使用 Intel 构建机 | `npm run release:tag -- macos intel` |

平台用英文逗号组合。无选项的普通版本标签仍发三端。macOS 默认使用 Apple Silicon 构建机，两个机型都生成通用包。

`release.yml` 统一选择平台，Linux 由 `linux.yml` 构建并在 Ubuntu 22.04 和 24.04 上验证安装。每个平台独立发布。发布器依次验签、核对校验和、合并更新清单，保留已发布平台的链接、签名、更新说明和最低支持版本。

### 补发缺失的平台

原标签直接重试会复用原构建机。先预览，再加 `--execute` 执行。支持 v0.7.0 起的分平台工作流。

```bash
npm run release:retry -- v0.7.3 macos
npm run release:retry -- v0.7.3 macos --execute
```

如果上传安装包后更新清单写入失败，在原 GitHub Actions 运行里只重试失败的 `publish` 作业。新版发布器会逐一比对已有文件，内容一致就复用，不一致则停止。重新构建可能产生不同的签名。

换构建机、补发打标签时跳过的平台或重新构建过期产物时，从 `feat/companion` 运行新版工作流，指定已有标签。需要登录 GitHub CLI 并有 Actions 写权限。可把 `arm64` 换成 `intel`，或把 `platforms` 换成 `windows,linux`。省略 `publish=true` 时仅构建。

```bash
gh workflow run release.yml -R guxj2023/YIERBUBU --ref feat/companion \
  -f version=v0.7.3 -f platforms=macos -f macos_runner=arm64 -f publish=true
```

工作流从所选标签对应的提交构建。手动补发仅限当前最新版本缺失的平台，无需移动标签或创建临时分支。不要把 `--ref` 改成旧标签，否则会运行旧工作流。[GitHub 手动运行工作流说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

### 本机构建 macOS 通用包

需要 Xcode 命令行工具、两种 Rust 目标、Dev 证书、与标签公钥匹配的更新签名密钥，以及与远端一致的本地标签。默认密钥路径为 `~/.tauri/yierbubu-fork.key`，可用 `TAURI_SIGNING_PRIVATE_KEY_PATH` 指定其他路径。补发还需 `gh`、`jq`、`minisign`，以及对仓库有发布写权限的 GitHub 登录。

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run release:macos -- v0.7.3
```

默认只构建到 `release-macos-v0.7.3/`，不覆盖已有目录，也不替换本机应用。要直接补发，确认同版本的 Actions 已经结束，再运行下面的命令。它从原标签重新构建，验证签名后把产物直接上传至 GitHub Release，不把安装包放进 Git。

```bash
npm run release:macos -- v0.7.3 --publish
```

## 确认发版是否生效

中继工作台右上角会并排显示两枚标签：`客户端 vX.Y.Z · MM-DD` 是 GitHub 最新 Release 的版本
（来自中继 `/release`，服务端缓存 60 秒；还没发过 Release 时显示「客户端 未发布」），
`中继 vX.Y.Z · MM-DD HH:mm` 是当前运行的中继版本与启动时间。脚本或发布流水线里也可以直接
请求 `GET /release?sharecode=...` 读取 `version` / `pubDate` / `minSupportedVersion` /
`platforms` / `checkedAt` / `stale`，不用打开页面。

## 强制更新（不兼容版本）

`latest.json` 顶层支持可选字段 `minSupportedVersion`（SemVer，如 `0.4.0`）：当前版本**低于**
它的客户端会被强制更新，等于或高于它的客户端走普通提示。

- **生成方式**：`scripts/generate-updater-manifests.mjs --min-supported 0.4.0`（写入 `latest.json`
  与 `latest-gitcode.json`，字段缺省则不强制）。中继网关原样透传该字段，无需改动。
- **发版触发**：
  - 手动补发沿用原清单的最低版本。
  - 推 tag 发版时在提交信息里加一行 `Min-Supported: 0.4.0`（publish 步骤会从提交信息里解析）。
- **客户端行为**（`src-tauri/src/updater.rs`）：启动检查对自动 / 手动两种更新模式都执行；
  一旦 `当前版本 < minSupportedVersion` 进入强制模式：
  - 忽略已保存的「忽略此版本」记录，窗口不显示「忽略 / 忽略当前版本」；
  - 更新窗口置顶且拦截关闭请求，`dismiss_update` / `ignore_current_update_version` 直接拒绝；
  - 桌宠主窗隐藏，重新启动应用 / 托盘「显示桌宠」只会把更新窗口拉到前面；
  - 打开后自动开始下载安装，失败只保留「重试更新」和「退出应用」；
  - 字段缺失或格式不合法时不强制，避免清单写错把所有人锁住。
- **能力边界**：桌面端无法 100% 强制（用户可杀进程、断网或卸载）；强制能力必须先包含在
  客户端版本里——`0.2.0` 及更早版本不在新更新链上，只能手动安装一次；从 `0.3.x` 起发出的
  版本都能被后续的 `minSupportedVersion` 强制。

## 首次迁移

当前已发出的 `0.2.0` 安装包内置的是上游公钥和上游更新源，无法自动升级到 fork 版本。
朋友需要手动安装一次带新公钥的新版本（如 `0.3.0`）；此后在设置里切到「自动更新」
或点「检查更新」，后续版本会自动下载、验签、覆盖安装并重启，不再需要重发安装包。
