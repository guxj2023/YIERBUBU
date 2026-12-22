# 陪伴模式中继（relay）

按房间号转发帧的 WebSocket 中继，另带一个状态页工作台。桌面端的陪伴模式
（`src-tauri/src/net/`）按这里的协议收发。

## 结构

```
relay/
  src/
    server.js    HTTP + WebSocket 入口：静态页、/health、/status、/release、/download、心跳
    hub.js       帧分发：HANDLERS 表驱动，每种帧一个 handler
    rooms.js     房间与成员：加入、离开、广播、操作流水、快照
    protocol.js  协议字段表与解析/整理，net/ 和这里必须对齐
    release.js   最新客户端发布探测：回源 GitHub latest.json，带 TTL 缓存给 /release 用
    download.js  公开下载页的安装包列表与中继下载地址（三端安装包命名）
    auth.js      工作台管理员令牌：解析与校验（请求头 / Cookie / 查询参数）
    static.js    静态资源路径归一化与 Public 目录边界判断（工作台入口门禁）
  public/
    index.html   工作台页面（管理员）
    download.html 公开下载页（给朋友看的静态页，数据走 /download-info）
    app-icon.png 下载页用的应用图标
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
| c→s | `hello` | `room, id, nickname, character, keyboardLayout, hat?, selection?, headphones?` | 连接后第一帧；`room` 为空 = 只在线、不进任何房间 |
| c→s | `state` | `character, keyboardLayout, hat, selection?, headphones?, idle?, anim?` | 角色、配列、帽子、角色包选择、耳机、长待机状态、正在演的动作 |
| c→s | `op` | `op` | 协作事件（`按 KeyA` / `松开 KeyA` / `按下左键` / `松开左键` / `滚轮` / `移动鼠标 +12,-4`），广播 + 记进状态页（`松开` 只广播不记流水） |
| c→s | `anim` | `kind, on, ms?` | 内置待机/进场离场，或外部角色包的时间线动作 id（≤64 字节，`[A-Za-z0-9_-]`、首字符字母数字）；接收端按本机时钟起算；`ms` 只在有固定时长的动作上带 |
| c→s | `animOff` | — | 结束当前动作（测试入口用） |
| c→s | `touch` | `target, kind, x, y, on, to?` | 揉头/捏脸，带 `to` 只投给那个人 |
| c→s | `watch` | `{frames?}` | 状态页订阅快照，不进房间；`frames:true` 同时收房间里转发的原始帧（工作台镜像用） |
| s→c | `peer` | `id, nickname, character, keyboardLayout, hat?, selection?, headphones?` | 房间里有新人 |
| s→c | `peerState` | `id, character, keyboardLayout, hat?, selection?, headphones?, idle?, anim?` | 有人换角色/配列/帽子/角色包/耳机/待机/动作 |
| s→c | `peerOp` | `id, op` | |
| s→c | `peerAnim` | `id, kind, on` | |
| s→c | `peerTouch` | `id, target, kind, x, y, on, to` | |
| s→c | `peerBye` | `id` | 有人离开 |
| s→c | `snapshot` | `data` | 给 `watch` 的完整快照 |

**键盘配列必须跟着 state 走**：对方窗口要按**对端**的配列画键盘，否则对端按下的键
在这边画面上会落在错误的位置。

**耳机**：`headphones` 是 `{on, color}`，`on` 表示戴着（或正在戴），`color` 是 AirPods Max 配色 id
（`silver` / `midnight` / `starlight` / `blue` / `purple` / `orange`，空字符串 = 按角色默认）。
中继只裁剪长度并透传，不认识的颜色由客户端回退到默认色；状态从 `on` 变 `false` 时流水会记一条
「摘下耳机」。桌面端主窗在耳机可见状态变化时广播 `state`，对方窗口首帧直接到位、之后按本机时钟播
戴/摘过渡；工作台的虚拟用户卡片可以选「戴上耳机 / 不戴耳机」和配色，镜像虚拟用户跟随转发源的
`state` 一起变。

**需要摘耳机的动作**（摸鱼、玩手机、趴睡、揉脸、伸懒腰、补妆）由主窗和对方窗口共用同一条展示规则：
即使远端直接发 `anim` 没先发 `headphones.on=false`（虚拟用户测试就是这样），对方窗口也会先播摘耳机
过渡、摘完再开始动作，动作结束后若远端仍要求戴着会自动戴回；喝茶、奶茶、吃面等可直接戴着执行的
动作不摘。真实客户端会先发 `off` 状态再发动作，两种来源在对方窗口上看到的行为一致。

**出场与耳机**：和真实客户端一致，出场（`anim: entrance`）期间不戴耳机；若远端此时要求戴着（虚拟用户
带耳机加入、或中途补入场帧），对方窗口会等出场播完再播 1.85 秒戴耳机过渡，不会直接跳到戴着。

**退场与耳机**：真实客户端戴耳机下班会先摘耳机（1.55s）再演退场（2.7s）并广播 `anim: exit`；虚拟用户
点「离开」也照同样顺序先发 `headphones.on=false`、等 1.55s 再发 `exit`；对方窗口收到直接发来的
`exit` 而耳机还戴着时，会先播摘耳机过渡再演退场，和主窗表现一致。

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

## 版本与发版

中继与桌面客户端同仓库同分支，但版本号和发版节奏独立：

- 版本号在 `relay/package.json`（`package-lock.json` 同步），`/health` 与 `/status` 的 `version` 即它（可用 `RELAY_VERSION` 覆盖）；
- 改动记录写在 `relay/CHANGELOG.md`；
- 部署新版本前更新版本号与 CHANGELOG，提交后打附注 tag `relay-vX.Y.Z` 并推送；`relay-v*` 不会触发客户端 Release workflow（只匹配 `v*`）；
- 客户端更新日志只写客户端可见变化，不写中继改动（见 `docs/release-guide.md`）。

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
| `/` | 工作台页面；未带管理员令牌时只返回空白 HTML 壳（200，无文字无脚本），见下节 |
| `/download` | 公开下载页：给朋友打开的静态页，列出最新版本三端安装包，不涉及任何成员信息 |
| `/download-info` | 公开下载页的数据：`{ok, version, pubDate, files:[{id,label,arch,hint,fileName,url}]}`；安装包地址走中继 `/updater/<别名>.bin?sharecode=...`；按版本缓存 60 秒探测 Release 里实际存在的包（`HEAD` 回源 GitHub，404 的跳过） |
| `/health` | `{ok, version, startedAt, rooms, online, members}`，给健康检查（`online` 含没进房间的；`version` 取 `package.json` 或 `RELAY_VERSION`，`startedAt` 为进程启动时间 ISO 字符串，用来确认线上部署是否已更新） |
| `/status` | 完整快照 JSON，给轮询兜底（含每个成员的 `ip`/`region` 与事件流水，只给管理员工作台用；也带 `version`/`startedAt`，工作台右上角据此显示中继版本与启动时间）；需要管理员令牌 |
| `/release` | 最新客户端发布信息：`{ok, version, pubDate, minSupportedVersion, notes, platforms, checkedAt, stale}`；回源 GitHub 最新 Release 的 `latest.json`，服务端缓存 60 秒（失败 10 秒后重试）；仓库还没发过 Release 时 `version` 为 `null`，回源失败且无历史结果时返回 `502`。工作台右上角「客户端 vX.Y.Z · MM-DD」读的就是它；需要管理员令牌 |
| `/push-update` | 向所有在线客户端广播最新版本提示；需要管理员令牌 |
| `/updater/latest.json` | 桌面端自动更新清单（Tauri updater）：实时回源 GitHub 最新 Release；仓库还没发过 Release 时返回 `204`（客户端视为暂无更新）。清单里的下载地址会改写成中继自身 origin，优先取非回环的 `Host` / `X-Forwarded-Host`；两者都是回环地址时回退到 `https://pet-companion-relay.app.workbuddy.host`，也可用 `RELAY_PUBLIC_ORIGIN` 显式覆盖 |
| `/updater/<文件名>.bin` | 自动更新安装包、`.sig` 与下载页安装包的对外别名；`GET`/`HEAD` 公开下载，本地无缓存时回源 GitHub 并落盘缓存；响应带 `Content-Disposition`（真实文件名，不带 `.bin`） |

## 公开下载页与管理员令牌

**下载页 `/download`** 给拿到链接的朋友用：页面只有静态壳，脚本请求 `/download-info` 拿到最新版本号和三端安装包的
中继下载地址（`/updater/<别名>.bin?sharecode=...`），点下载走中继代理缓存，不需要访问 GitHub；页面不链接工作台，
也不展示任何在线成员信息。设置页「推荐给朋友」复制的就是 `https://<中继域名>/download?sharecode=<分享码>`。

**为什么还需要管理员令牌**：中继域名和分享码本来就装在每个客户端里（客户端要靠它连中继和自动更新），所以
「知道域名」挡不住任何已装客户端的用户；只靠 sharecode，拿到链接的普通用户把路径从 `/download` 改成 `/` 就能
打开工作台、看 `/status` 里的成员 IP/归属地与操作流水、甚至点「推送更新」。因此：

- `/status`、`/push-update`、`/release` 与 WebSocket `watch` 订阅都要管理员令牌；
- 令牌来源（任一）：请求头 `x-relay-admin`、Cookie `relay_admin`、查询参数 `admin`（或 `token`，本地调试用；
  线上网关会剥掉 query）；
- 服务端优先读环境变量 `RELAY_ADMIN_TOKEN`，没配时用 `relay/src/auth.js` 里的内置默认值。仓库是公开的，
  内置默认值只能挡住顺手点开工作台的普通用户，不要当成强安全边界；部署平台能配环境变量时请设置
  `RELAY_ADMIN_TOKEN`（设置后内置默认值立即失效）；
- 没有令牌访问 `/`（或 `/index.html`）只返回空白 HTML 页（200 空壳、无标题无脚本、不弹窗），页面上什么都看不到
  （保留 200 HTML 是为了平台健康检查仍能探测根路径）；`/status`、`/push-update`、`/release` 仍返回 401。
- 管理员直接打开 `https://<中继域名>/?sharecode=<分享码>&admin=<令牌>`：服务端按 query 放行页面，页面脚本把令牌
  写进 Cookie（`relay_admin`，一年）；之后普通书签打开 `/` 即可（fetch 与 WebSocket 握手都自动带 Cookie），
  换设备或清 Cookie 后再带一次 `admin`。页面内请求遇到 401 会刷新回空白页；
- `/download`、`/download-info`、`/updater/*`、`/health` 保持公开（仍受网关 sharecode 保护）。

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

## 观察线上版本

工作台右上角并排两枚标签，分别对应「客户端」和「中继」：

- **客户端**（`/release`）：最新已发布的桌面端版本与发布日期，例如 `客户端 v0.3.0 · 12-18`；
  还没发过 Release 时显示 `客户端 未发布`，回源失败显示 `客户端 读取失败`。悬停可看到完整发布时间、最低支持版本、包含的平台和本次检查时间。数据由中继服务端缓存 60 秒，工作台每 60 秒刷新一次，不会每次轮询都打 GitHub；已有成功结果后回源失败会保留旧值并标记 `stale`。
- **中继**（`/status` 的 `version`/`startedAt`）：当前运行的这份中继代码版本和本次启动时间，例如 `中继 v0.2.0 · 12-18 16:21`，用来确认线上部署是否已更新。

脚本里确认发版是否生效直接读 JSON 即可：

```sh
curl 'https://<中继域名>/release?sharecode=<分享码>'
# {"ok":true,"version":"0.3.0","pubDate":"...","minSupportedVersion":"...","notes":"","platforms":[...],"checkedAt":"...","stale":false}
```
