# 陪伴模式中继（relay）

按房间号转发帧的 WebSocket 中继，另带一个状态页工作台。桌面端的陪伴模式
（`src-tauri/src/net/`）按这里的协议收发。

## 结构

```
relay/
  src/
    server.js    HTTP + WebSocket 入口：静态页、/health、/status、心跳
    hub.js       帧分发：HANDLERS 表驱动，每种帧一个 handler
    rooms.js     房间与成员：加入、离开、广播、操作流水、快照
    protocol.js  协议字段表与解析/整理，net/ 和这里必须对齐
  public/
    index.html   工作台页面
    status.js    状态渲染 + WebSocket 订阅（轮询兜底）
    tester.js    虚拟用户测试入口
    memberCard.js 成员卡渲染（状态页和测试台共用）
    mirror.js    工作台「镜像」虚拟用户：跟随某个源用户的操作
    peerCard.js  虚拟用户卡片（独立连接，走和真实客户端一样的帧）
    shared.js    两边共用：常量、格式化、escapeHtml、socketUrl
    style.css
```

**加一种帧**：在 `protocol.js` 补字段说明 → `hub.js` 的 `HANDLERS` 加一个 handler，
如果它会改成员状态，把类型名加进 `MUTATING`。连接生命周期不用动。

## 协议

方向以客户端（c）和中继（s）区分。所有帧都是 JSON 文本，字段长度有上限
（见 `protocol.js` 的 `LIMITS`），超出截断。

| 方向 | 类型 | 字段 | 说明 |
|---|---|---|---|
| c→s | `hello` | `room, id, nickname, character, keyboardLayout, hat?, selection?` | 连接后第一帧；`room` 为空 = 只在线、不进任何房间 |
| c→s | `state` | `character, keyboardLayout, hat, selection?, idle?, anim?` | 角色、配列、帽子、角色包选择、长待机状态、正在演的动作 |
| c→s | `op` | `op` | 协作事件（`按 KeyA` / `松开 KeyA` / `按下左键` / `松开左键` / `滚轮` / `移动鼠标 +12,-4`），广播 + 记进状态页（`松开` 只广播不记流水） |
| c→s | `anim` | `kind, on, ms?` | 内置待机/进场离场，或外部角色包的时间线动作 id（≤64 字节，`[A-Za-z0-9_-]`、首字符字母数字）；接收端按本机时钟起算；`ms` 只在有固定时长的动作上带 |
| c→s | `animOff` | — | 结束当前动作（测试入口用） |
| c→s | `touch` | `target, kind, x, y, on, to?` | 揉头/捏脸，带 `to` 只投给那个人 |
| c→s | `watch` | `{frames?}` | 状态页订阅快照，不进房间；`frames:true` 同时收房间里转发的原始帧（工作台镜像用） |
| s→c | `peer` | `id, nickname, character, keyboardLayout, hat?, selection?` | 房间里有新人 |
| s→c | `peerState` | `id, character, keyboardLayout, hat?, selection?, idle?, anim?` | 有人换角色/配列/帽子/角色包/待机/动作 |
| s→c | `peerOp` | `id, op` | |
| s→c | `peerAnim` | `id, kind, on` | |
| s→c | `peerTouch` | `id, target, kind, x, y, on, to` | |
| s→c | `peerBye` | `id` | 有人离开 |
| s→c | `snapshot` | `data` | 给 `watch` 的完整快照 |

**键盘配列必须跟着 state 走**：对方窗口要按**对端**的配列画键盘，否则对端按下的键
在这边画面上会落在错误的位置。

**角色包选择**：`selection` 是 `{packId, memberId}`，用于同步外部 `.ybpack` 角色；`character`
仍是内置角色名（「一二」/「布布」），给旧客户端和主题兜底。中继只做长度裁剪与透传，
不校验角色包是否存在 —— 对端窗口自己按 `packId` 加载，缺包时回退内置角色。

**外部角色包的动作**：时间线动作直接拿 action id 当 `anim.kind` 透传（内置动作仍按
`IDLE_TEXT` 识别，`entrance`/`exit` 保持生命周期语义）。中继只校验 kind 是否是安全标识符
（`[A-Za-z0-9_-]{1,64}`、首字符字母数字），不合法的仍按「未知动作」丢弃并记事件。
`ms` 带固定时长（循环待机不带），对端按 `kind` 在自己的角色包索引里找同名动作重播，
收到 `off` 停掉。这样外部角色包的菜单动作、待机/随机动作都能同步给对方。

**不存任何内容**：`state` 只暂存在内存里，给后加入的一方补一次画面；进程重启即清空。
`op` 只有物理键码和鼠标动作名，不含输入的文字。

## 运行

```sh
cd relay
npm install
npm start            # 默认 3000，可用 PORT 改
```

服务只监听 `PORT` 环境变量并绑定 `0.0.0.0`，可以直接部署到任何单端口托管平台
（WorkBuddy 发布应用、Railway、Fly.io 等）。没有数据库、没有持久化。

## HTTP 接口

| 路径 | 用途 |
|---|---|
| `/` | 工作台页面 |
| `/health` | `{ok, version, startedAt, rooms, online, members}`，给健康检查（`online` 含没进房间的；`version` 取 `package.json` 或 `RELAY_VERSION`，`startedAt` 为进程启动时间 ISO 字符串，用来确认线上部署是否已更新） |
| `/status` | 完整快照 JSON，给轮询兜底（含每个成员的 `ip`/`region` 与事件流水，只给管理员工作台用） |
| `/updater/latest.json` | 桌面端自动更新清单（Tauri updater）：实时回源 GitHub 最新 Release；仓库还没发过 Release 时返回 `204`（客户端视为暂无更新） |
| `/updater/<文件名>.bin` | 自动更新安装包与 `.sig` 的对外别名；`GET`/`HEAD` 公开下载，本地无缓存时回源 GitHub 并落盘缓存 |

## 自动更新产物托管

桌面端自动更新优先从这里拉清单和安装包（GitHub Releases 作备源）：

- 清单地址：`https://<中继域名>/updater/latest.json?sharecode=<分享码>`
- 安装包地址：`https://<中继域名>/updater/<文件名>?sharecode=<分享码>`

`/updater/latest.json` 实时回源到 GitHub 最新 Release 的 `latest.json`，把其中各平台的
下载地址改写成中继自己的 `/updater/<别名文件名>?sharecode=...`；`/updater/<文件名>.bin`
先从 `UPDATER_DIR`（默认 `relay/updater/`，可用同名环境变量覆盖）读取，没有就回源到
`https://github.com/<UPDATER_GITHUB_REPO>/releases/latest/download/<真实文件名>`，边转发给
客户端边落盘缓存一份，后续下载直接命中本地缓存。仓库默认
`UPDATER_GITHUB_REPO=guxj2023/YIERBUBU`。

平台网关（stgw）会对路径里带 `.tar.gz` / `.app.tar.gz` / `.sig` 的请求直接返回 403，
所以中继对外统一给产物文件名追加 `.bin` 后缀（例如 `YIERBUBU.app.tar.gz.bin`），
回源 GitHub 时再去掉后缀；旧的直接 `/updater/<真实文件名>` 地址仍可用（但可能被网关拦截），
本地缓存始终按真实文件名存放。

这样每次发版只需要在 GitHub 上发布 Release，中继无需上传安装包；中继重新部署后缓存会
清空，下一次下载会自动重新回源。
