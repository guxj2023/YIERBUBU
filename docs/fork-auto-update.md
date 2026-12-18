# Fork 自动更新说明

本 fork 的自动更新以**中继网关**为主源、**GitHub Releases** 为备源：

| 用途 | 地址 |
| --- | --- |
| 中继更新清单（主源） | `https://wbapp-czqon3lr57tonx3oqvkxdd.apps.workbuddy.host/updater/latest.json?sharecode=N5J3AQJH6A` |
| GitHub 更新清单（备源） | `https://github.com/guxj2023/YIERBUBU/releases/latest/download/latest.json` |

客户端代码在 `src-tauri/src/updater.rs`（`RELAY_MANIFEST_URL` / `GITHUB_MANIFEST_URL`），
`src-tauri/tauri.conf.json` 的 `plugins.updater.endpoints` 保持一致。

## 中继网关如何托管安装包

中继网关（`relay/` 目录，WorkBuddy 已发布应用「桌宠中继」，域名
`wbapp-czqon3lr57tonx3oqvkxdd.apps.workbuddy.host`）新增了两个只读路由：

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

## 一次性配置

1. **更新签名密钥**（已生成在本机 `~/.tauri/yierbubu-fork.key`，无密码；公钥已写入
   `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`）
   - 在 GitHub 仓库 `guxj2023/YIERBUBU` → `Settings → Secrets and variables → Actions` 新建
     `TAURI_SIGNING_PRIVATE_KEY` = `~/.tauri/yierbubu-fork.key` 的完整文本；
     `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 留空（无密码密钥不需要）。
   - 私钥和 `.pub` 一起离线备份；私钥丢失后已安装客户端将无法自动升级。
2. **中继网关**：`relay/` 已重新发布到 WorkBuddy 应用「桌宠中继」，无需再配置令牌。

## 发版流程

```bash
# 1. 升版本号并同步 5 个文件（package.json / package-lock.json /
#    tauri.conf.json / Cargo.toml / Cargo.lock）
npm run version:bump            # 修订号 +1：0.3.0 → 0.3.1（修 bug）
npm run version:bump -- --minor # 次版本 +1：0.3.0 → 0.4.0（加功能）
# 或手动指定：node scripts/bump-version.mjs --version 0.4.0

# 2. 提交并打 tag（版本号必须与 tag 一致）
git add -A
git commit -m "chore: release 0.3.1"
git tag v0.3.1
git push origin feat/companion
git push origin v0.3.1
```

推送 tag 后 `.github/workflows/release.yml` 自动完成：

1. Windows / macOS 构建前按 tag 版本执行 `scripts/bump-version.mjs --version <版本>`；
2. 用 `TAURI_SIGNING_PRIVATE_KEY` 签名构建，产出 `*-setup.exe`、`*.app.tar.gz`、`.dmg` 及 `.sig`；
3. 生成 `latest.json`（指向 GitHub Release 附件）并创建 GitHub Release 上传全部产物；
4. 中继网关自动读取这个最新 Release：`latest.json` 实时回源，安装包首次下载时回源并缓存。

版本号规则：标准 SemVer `主.次.修订`（如 `0.3.0`），和上游及 Tauri 生态保持一致。修复类发版
升修订号，新增功能升次版本；各段 ≤ 65535，满足 Windows 安装包版本资源上限。

## 强制更新（不兼容版本）

`latest.json` 顶层支持可选字段 `minSupportedVersion`（SemVer，如 `0.4.0`）：当前版本**低于**
它的客户端会被强制更新，等于或高于它的客户端走普通提示。

- **生成方式**：`scripts/generate-updater-manifests.mjs --min-supported 0.4.0`（写入 `latest.json`
  与 `latest-gitcode.json`，字段缺省则不强制）。中继网关原样透传该字段，无需改动。
- **发版触发**：
  - `workflow_dispatch` 手动触发时填写 `min_supported` 输入；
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
