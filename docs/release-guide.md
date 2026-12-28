# YIERBUBU 三平台发版与自动更新操作指南

本文档面向开发者与 AI Agent，记录 YIERBUBU（Windows / macOS / Ubuntu）从版本号升级、三端构建签名到 GitHub + GitCode 双源发布的完整标准流程。

---

## 1. 双源更新架构与文件分布

客户端默认 **GitCode 优先，失败自动回退 GitHub**（清单拉取与安装包下载均支持自动回退）：

- **GitCode 清单入口（方式 1 · 仓库固定 raw 地址）**：
  `https://raw.gitcode.com/RedIce007/YIERBUBU/raw/main/updater/latest-gitcode.json`
- **GitHub 清单入口（Release latest 固定地址）**：
  `https://github.com/RedIce007/YIERBUBU/releases/latest/download/latest.json`

### 各平台每次发版需要上传的文件一览

| 目标位置 | 必须上传的文件 | 说明 |
| --- | --- | --- |
| **GitHub Release (`vX.Y.Z`)** | `*-setup.exe`<br>`*_universal.dmg`（供手动安装）<br>`*_universal.app.tar.gz`（供 macOS 自动更新）<br>`*_amd64.deb`<br>**`latest.json`** | `*.sig` 和 `SHA256SUMS-*.txt` 可保留归档，客户端实际只读 `latest.json` 中的 `signature` 字段。 |
| **GitCode Release (`vX.Y.Z`)** | `*-setup.exe`<br>`*_universal.app.tar.gz`<br>`*_amd64.deb`<br>（可选：`*_universal.dmg` 供手动下载） | **不需要上传 `*.sig`、`latest.json` 或校验文件**。安装包必须上传，否则 `latest-gitcode.json` 里的下载直链会 404（虽会自动回退 GitHub，但失去国内加速意义）。 |
| **GitCode 仓库 `main` 分支** | **`updater/latest-gitcode.json`** | 由脚本 `--sync-repo` 自动写入，推送到 `main` 即生效。 |

---

## 2. 一次性密钥初始化（整个项目只需做一次）

Tauri 自动更新使用免费的 **minisign** 密钥对校验安装包完整性（与 Apple / Windows 付费证书无关）。

### 2.1 生成密钥对（任意一台本机执行一次）

Windows PowerShell：

```powershell
npx tauri signer generate -w "$env:USERPROFILE\.tauri\yierbubu.key"
```

macOS / Linux：

```bash
npx tauri signer generate -w "$HOME/.tauri/yierbubu.key"
```

- 按提示设置密码（可直接回车留空，或设置密码并妥善记录）。
- 生成两个文件：
  - `yierbubu.key`：**私钥**，请本地加密/离线备份，**绝对不要提交到 git 仓库**。
  - `yierbubu.key.pub`：**公钥**。

### 2.2 写入公钥到仓库

1. 复制 `yierbubu.key.pub` 中的完整公钥字符串；
2. 填入 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`；
3. 提交并推送。

> **重要**：所有将来希望通过应用内自动更新升级到更高版本的安装包，都必须在打包时内置此公钥；公钥为空的构建包无法完成后续版本的签名校验。

### 2.3 配置 GitHub Actions Secrets（启用三端云端自动签名）

进入 GitHub 仓库 `Settings → Secrets and variables → Actions → New repository secret`，添加：

- `TAURI_SIGNING_PRIVATE_KEY`：`yierbubu.key` 的完整文本内容；
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：生成密钥时设置的密码（若为空则无需填写）。

发版工作流（`.github/workflows/release.yml`）检测到 `TAURI_SIGNING_PRIVATE_KEY` 非空时，会自动追加 `--config src-tauri/tauri.updater.conf.json`，同时输出三端安装包、macOS `.app.tar.gz` 及对应的 `.sig` 文件。

---

## 更新说明（notes）编写规范

客户端更新弹窗、GitHub Release 页面共用同一份更新说明（`latest.json` 的 `notes` 字段），**只写桌面客户端用户可见的变化**：

- **写**：桌面端新功能、缺陷修复、性能与体验变化（动作渲染、更新提示、设置项、快捷键等）。
- **不写**：中继/服务端改动（工作台界面与按钮、状态页、成员卡展示、推送接口、部署等）、CI/工作流、文档、测试、版本号提交。
- 以用户视角描述现象，不出现「服务端」「工作台」「状态页」「成员卡」「relay」「CI」「workflow」「部署」等内部实现词；中继相关但客户端可见的能力用用户能理解的说法，例如「支持接收远程推送的更新提示」。
- 只写 `- ` 条目，不要包含 `chore(release): vX.Y.Z` 标题行（CI 取 tag 提交正文时会自动去掉）。

本 fork 的 tag 提交采用 `chore(release): vX.Y.Z` + 正文写更新说明，CI 默认把正文当作 notes（`workflow_dispatch` 的 `notes` 输入优先）。

CI 的 `Generate updater manifest` 步骤在生成清单前会执行 `node scripts/check-release-notes.mjs <notes文件>`，命中上述禁用词会直接失败；本地手动发版时可先跑同一命令自检：

```bash
node scripts/check-release-notes.mjs ./release-notes.txt
```

---

## 中继（relay）版本与发版约定

中继（`relay/`）与桌面客户端同仓库同分支，协议两端（`relay/src/protocol.js` 与 `src-tauri/src/net/`）需要一起改，但**版本号和发版节奏独立**：

- 版本号：`relay/package.json` 的 `version`（同步改 `relay/package-lock.json` 两处），`/health`、`/status` 与工作台右上角「中继 vX.Y.Z」读的就是它（`RELAY_VERSION` 可覆盖）。
- 改动记录：写在 `relay/CHANGELOG.md`，每次部署前把新改动归到对应版本下。
- 更新版本号与 CHANGELOG，在 `relay/` 执行 `npm ci` 和 `npm test`，提交并推送附注标签 `relay-vX.Y.Z`，再部署中继。`relay-v*` 不会触发客户端 Release workflow（只匹配 `v*`）。
- 密码工作台首次配置或重设时，双击[设置工作台密码.command](../relay/设置工作台密码.command)。每次发布都从该电脑的 `relay/` 运行 `npm run --silent bundle`，用输出的临时目录发布。只从 Git 检出代码会缺少校验文件。
- 按[中继升级与回归](../relay/README.md#升级与回归)先验证 WorkBuddy 测试应用的登录、退出、备注恢复和实时订阅。测试部署和正式部署后分别核对 `/health` 版本，在本机设置 `RELAY_BASE_URL`，从 `relay/` 运行 `npm run check:admin`，确认工作台有内容、`GET /notes` 可读、`/status` 和 `watch` 正常。验收不触发「推送更新」。
- 与客户端的关系：客户端 tag `vX.Y.Z` 只发客户端；若某版本同时依赖新中继（如新帧、新字段），先部署中继并打 `relay-v*`，客户端更新说明里仍只写客户端可见变化，不写中继细节。

---

## 3. 标准发版流程（推荐：GitHub Actions 自动出三端包）

假设本次要发布版本 **`0.2.0`**（Tag 为 **`v0.2.0`**），按以下 5 步顺序执行：

### 步骤 1：同步更新版本号

将以下文件中的版本号全部改为 `0.2.0`：

1. `package.json` → `"version": "0.2.0"`
2. `src-tauri/tauri.conf.json` → `"version": "0.2.0"`
3. `src-tauri/Cargo.toml` → `version = "0.2.0"`
4. `src-tauri/Cargo.lock` → 找到 `name = "yierbubu"` 段落，同步更新为 `version = "0.2.0"`（或在有 Cargo 的环境执行一次 `cargo check --manifest-path src-tauri/Cargo.toml` 自动刷新）

运行 `npm install --package-lock-only` 同步锁文件中的两处版本号，再运行 `npm run check:versions -- --tag v0.2.0` 检查一致性。

> **防踩坑**：Ubuntu CI（`.github/workflows/linux.yml`）使用 `cargo test --locked` 与 `--locked` 构建；如果改了 `Cargo.toml` 但忘记同步 `Cargo.lock`，Linux CI 会直接报错失败。

### 步骤 2：提交并推送版本号变更 + Tag

```powershell
git add package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -m "chore: bump version to 0.2.0"
git push origin main

git tag v0.2.0
git push origin v0.2.0
```

### 步骤 3：等待三端 CI 完成并下载产物

在 GitHub Actions 确认 `Release Installers` 完成三端构建及 Ubuntu 22.04 / 24.04 安装验证。只有标签构建可以发布，三端共用一个发布任务。启用签名后，任何平台缺少产物或签名都会阻止发布。未配置签名的构建只提供手动安装包。日常 `linux.yml` 不参与发布。

如需复核产物或手工补发，从 GitHub Release `v0.2.0`（或 Actions Artifacts）下载三端安装包及 `.sig` 到本机同一个文件夹（如 `./release-v0.2.0`，支持嵌套子目录，脚本会自动递归扫描）：

- `YIERBUBU_0.2.0_x64-setup.exe` + `YIERBUBU_0.2.0_x64-setup.exe.sig`
- `YIERBUBU_0.2.0_universal.app.tar.gz` + `YIERBUBU_0.2.0_universal.app.tar.gz.sig`（以及 `YIERBUBU_0.2.0_universal.dmg`）
- `YIERBUBU_0.2.0_amd64.deb` + `YIERBUBU_0.2.0_amd64.deb.sig`

### 步骤 4：复核自动生成的双源更新清单（手动补发时使用）

在仓库根目录执行：

```powershell
node scripts/generate-updater-manifests.mjs `
  --dir ./release-v0.2.0 `
  --version 0.2.0 `
  --notes "写本次版本的更新说明" `
  --sync-repo
```

（若更新说明较长，可用 `--notes-file ./release-notes.txt` 替代 `--notes`。）

执行后脚本会校验三端产物与 `.sig` 齐全，并自动生成：

- `./release-v0.2.0/latest.json`（GitHub Release 专用）
- `./release-v0.2.0/latest-gitcode.json`（GitCode 专用）
- `updater/latest-gitcode.json`（由 `--sync-repo` 自动同步写入仓库）

### 步骤 5：上传清单与安装包

1. **GitHub**：
   - 确认 GitHub Release 附件包含自动生成的 `latest.json`。手动补发时再上传本地清单。
2. **GitCode**：
   - 打开 `https://gitcode.com/RedIce007/YIERBUBU`，创建 Tag / Release `v0.2.0`；
   - 上传安装包附件：`YIERBUBU_0.2.0_x64-setup.exe`、`YIERBUBU_0.2.0_universal.app.tar.gz`、`YIERBUBU_0.2.0_amd64.deb`（建议同时上传 `YIERBUBU_0.2.0_universal.dmg` 供手动下载）。**无需上传 `.sig` 或 `latest.json`**。
   - 提交并推送更新后的 `updater/latest-gitcode.json` 到 `main` 分支（同步推至 GitCode 与 GitHub）：
     ```powershell
     git add updater/latest-gitcode.json
     git commit -m "chore: update updater manifest for v0.2.0"
     git push
     ```

---

## 4. 备选：三台电脑本地手动打包命令

如果不走 GitHub Actions，需将**同一份** `yierbubu.key` 复制到三台电脑，通过环境变量传入私钥后分别打包，再汇总到同一目录执行第 3 节的步骤 4、5。

### Windows（NSIS）

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$env:USERPROFILE\.tauri\yierbubu.key"
# 若密钥有密码则取消下一行注释：
# $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "你的密码"
npm run tauri:build -- --config src-tauri/tauri.updater.conf.json
```

产物位于 `src-tauri/target/release/bundle/nsis/`：`*-setup.exe` 和 `*-setup.exe.sig`。

### macOS（Universal `.app.tar.gz` + `.dmg`）

```bash
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/yierbubu.key)"
# export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="你的密码"
npm run tauri:build -- --target universal-apple-darwin --bundles app --config src-tauri/tauri.updater.conf.json
npx tauri bundle --bundles dmg --target universal-apple-darwin
```

产物位于 `src-tauri/target/universal-apple-darwin/release/bundle/`：
- `dmg/*_universal.dmg`
- `macos/*.app.tar.gz` 和 `macos/*.app.tar.gz.sig`（建议重命名为与 `.dmg` 同前缀，例如 `YIERBUBU_0.2.0_universal.app.tar.gz` 与对应 `.sig`）

### Ubuntu（建议 22.04 基线，`.deb`）

```bash
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/yierbubu.key)"
# export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="你的密码"
npm run tauri:build -- --bundles deb --config src-tauri/tauri.updater.conf.json -- --locked
```

产物位于 `src-tauri/target/release/bundle/deb/`：`*_amd64.deb` 和 `*_amd64.deb.sig`。

---

## 5. 单平台快速测试自动更新（例如仅用当前 Windows 电脑）

如果只想先在 Windows 上端到端测试“检查更新 → 弹窗 → 下载进度 → 验签 → 覆盖安装重启”：

1. 完成第 2 节：生成密钥并把公钥写入 `src-tauri/tauri.conf.json`；
2. 用当前版本（如 `0.1.0`）打一个 Windows NSIS 安装包并安装到本机（作为旧版本）；
3. 临时把 4 处版本号改成 `0.1.1`（无需推送或仅发测试 Release），带私钥打出 `0.1.1` 的 `*-setup.exe` 与 `*.sig` 放入 `./test-win`；
4. 加 `--allow-partial` 只生成 Windows 条目清单：
   ```powershell
   node scripts/generate-updater-manifests.mjs --dir ./test-win --version 0.1.1 --notes "自动更新测试" --allow-partial --sync-repo
   ```
5. 将测试安装包传至 GitCode Release `v0.1.1`（或同时传 GitHub Release `v0.1.1` + `latest.json`），并把 `updater/latest-gitcode.json` 推到 GitCode `main`；
6. 启动本机已安装的 `0.1.0`，打开设置页验证：
   - 手动更新模式下默认无任何网络请求；
   - 点「检查更新」弹出 2 按钮弹窗（「忽略」「更新」），不含「忽略当前版本」；
   - 切为「自动更新」生效时立即触发一次检查；
   - 退出重开时自动检查弹出 3 按钮弹窗（「忽略当前版本」「忽略」「更新」）；
   - 点「更新」完成下载、验签、覆盖安装与自动重启。

---

## 6. 常见问题速查

| 现象 | 原因与处理 |
| --- | --- |
| 检查更新报「检查更新失败，请检查网络后重试」 | 1) `tauri.conf.json` 中 `plugins.updater.pubkey` 为空或格式错误；2) GitCode 与 GitHub 清单地址均返回 404/超时；查看终端 stderr 日志可定位具体错误。 |
| 本地 `npm run build` 报 `EPERM` 删除 `dist/YIERBUBU` 失败 | 有进程或文件管理器占用了 `dist/YIERBUBU` 目录；关闭占用或先删除该目录后再执行构建。 |
| 本地 `npm run tauri:build` 报缺少 `TAURI_SIGNING_PRIVATE_KEY` | 普通开发/未签名构建直接跑 `npm run tauri:build` 即可（不要加 `--config src-tauri/tauri.updater.conf.json`）；只有在生成更新签名包时才传入该配置和私钥环境变量。 |
| Ubuntu CI 报 `Cargo.lock needs to be updated but --locked was passed` | 修改 `src-tauri/Cargo.toml` 版本号或依赖后未同步更新 `src-tauri/Cargo.lock`。 |
| macOS 自动更新后全局键鼠同步失效 | 当前 macOS 包使用无付费证书的 ad-hoc 签名，二进制更新后哈希变化，需在「系统设置 → 隐私与安全性 → 输入监控」中取消勾选 YIERBUBU 后重新勾选一次。 |
| 本机 Windows 缺少全局 `cargo` 命令 | 本仓库曾使用 `study/.native-check-cache/` 内的隔离 Rust 工具链，执行 Cargo 前可临时设置 `CARGO_HOME` 与 `RUSTUP_HOME` 指向该目录。 |
