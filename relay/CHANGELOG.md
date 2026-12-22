# 中继（relay）更新记录

中继版本独立于桌面客户端：版本号见 `relay/package.json`，发版时打 `relay-vX.Y.Z` tag。
客户端更新日志只写客户端可见变化；中继改动记录在这里。

## 0.4.1 - 2026-12-22

### 变更
- 未带管理员令牌访问工作台 `/`（或 `/index.html`）只返回空白 HTML 壳（200，无标题、无文字、无脚本），不再输出工作台页面结构，也不再弹窗要令牌；`/status`、`/push-update`、`/release` 仍是 401，`watch` 订阅仍是 error + 4401。
- 去掉了工作台前端的 401 弹窗与 `authFetch`；管理员凭 `?admin=<令牌>` 打开一次后由页面脚本写入 `relay_admin` Cookie，后续普通书签直接可用；页面内请求遇到 401 会刷新回空白页。
- 工作台静态入口先做路径归一化再判断令牌（`/./index.html`、`/download/../index.html` 等变体不再绕过空白页），并收紧 Public 目录边界判断。

## 0.4.0 - 2026-12-22

### 新增
- 公开下载页 `/download` 与数据接口 `/download-info`：列出最新版本三端安装包（macOS dmg / Windows exe / Linux deb），下载地址走中继 `/updater` 代理缓存，朋友无需访问 GitHub；自动标出「适合这台电脑」的系统。
- 管理员令牌：`/status`、`/push-update`、`/release` 与 WebSocket `watch` 订阅都要带令牌（请求头 `x-relay-admin`、Cookie `relay_admin` 或查询参数 `admin`）；可用环境变量 `RELAY_ADMIN_TOKEN` 覆盖内置默认值。工作台页面遇到 401 时提示输入一次并记在设备上。
- 安装包下载响应带 `Content-Disposition`（真实文件名），浏览器直接保存不会再存成 `.bin` 别名。

## 0.3.0 - 2026-12-22

### 新增
- 工作台「推送更新」按钮与 `POST /push-update`：强制回源最新 Release 后向所有在线客户端广播 `update` 帧（版本、最低支持版本、更新说明）。
- 成员卡显示客户端版本徽标（`vX.Y.Z`）与可展开的「偏好设置」折叠区；`hello` / `state` 帧新增 `version`、`preferences` 字段（白名单字段 + 范围裁剪）。
- 中继测试台与协议支持上游新动作：喝可乐（`cola`）、吃饼干（`cookie`），并校准动作时长。
- 对端同步补齐：耳机配色、角色模型、音乐摇摆、叠叠乐（定向 `anim` 帧 `to` + `target=peer`，回放带 `elapsed`）。

### 修复
- 状态页成员信息换行显示，不再截断归属地 / IP。
- 网关剥离 `sharecode` 时更新代理下载地址回退到 `RELAY_SHARE_CODE` 或默认分享码，避免客户端下载 403。
- 定向动作只投给目标成员；`state` 帧不再对同一动作重复触发 `onAnim`；重复 `on` 帧不再重启动锁定短待机。

## 0.2.0 - 2026-12-21

- 首个陪伴模式中继：按房间转发 WebSocket 帧，附带状态页工作台、虚拟用户测试台、镜像跟随与更新清单代理。
