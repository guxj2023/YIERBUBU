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
    password.js  本机设置密码，服务端校验加盐的 scrypt 记录
    sessions.js  工作台登录、退出和 WebSocket 会话
    auth.js      兼容显式配置管理员令牌的部署
    static.js    静态资源路径归一化与 Public 目录边界判断（工作台入口门禁）
    notes.js     管理员给成员 id 写的备注：校验、JSON 文件持久化（data/notes.json）
    rankings.js  校验并保存设备上报的每日汇总，生成四项排名
  public/
    login.html   工作台密码登录页
    index.html   工作台页面（管理员）
    download.html 公开下载页（给朋友看的静态页，数据走 /download-info）
    app-icon.png 下载页用的应用图标
    status.js    状态渲染 + WebSocket 订阅（轮询兜底）
    rankings.js  管理员日榜弹窗及日期、项目切换
    tester.js    虚拟用户测试入口
    memberCard.js 成员卡渲染（状态页和测试台共用）
    mirror.js    工作台「镜像」虚拟用户：跟随某个源用户的操作
    peerCard.js  虚拟用户卡片（独立连接，走和真实客户端一样的帧）
    shared.js    两边共用：常量、格式化、escapeHtml、socketUrl
    style.css
  scripts/
    password.js  在本机设置或重设密码
    bundle.js    为 WorkBuddy 生成单独的发布目录
    admin.js     验收工作台和兼容令牌部署
```

### 客户端与中继如何配合

桌面端代码在 [src-tauri/src/net/](../src-tauri/src/net/)。上游入口仍通过 `net` 调用陪伴功能。

| 模块 | 职责 |
|---|---|
| `config.rs` | 读取旧配置，保存房间和昵称草稿。只有显式开启自动加入，启动时才会进入已保存的房间 |
| `session.rs` | 一个连接循环处理握手、收发、断线重试和切房。切换时旧会话的通道和成员一起失效 |
| `peers.rs` | 按成员 ID 合并增量状态，释放锁后再通知窗口。旧客户端省略的字段保留原值 |
| `client.rs` | 采集本机状态，生成握手与首帧，分发收到的消息 |
| `commands.rs` | 处理桌面端命令，决定何时只存草稿、何时切换会话 |

桌宠在输入法确认文字后才保存房间号和昵称草稿。加入和退出房间只通过鼠标点击。加入时固定本次身份，修改草稿不会切房，断线后仍按原身份重连。退出时清空会话中的房间码，保留本地草稿。

改协议时，先更新 [共享样例](test/contract.json)，再修改 `protocol.js` 和桌面端的收发逻辑。
中继在 `hub.js` 的 `HANDLERS` 注册新帧。会改变成员状态的帧还要加入 `MUTATING`。

桌面端的 [peerBridge.ts](../src/companion/peerBridge.ts) 在画布就绪前暂存联机事件，[peerHeadphones.ts](../src/companion/peerHeadphones.ts) 兼容旧客户端的耳机状态。快捷菜单的耳机选项和窗口滑条分别由 [headphoneMenu.ts](../src/companion/headphoneMenu.ts) 和 [menuSliders.ts](../src/companion/menuSliders.ts) 管理。

使用 Node.js 22.12 以上版本，安装中继依赖和桌面构建环境后，在仓库根目录执行回归。前端单测覆盖事件顺序、按键释放和滑条连续输入。中继测试核对实际转发的 JSON，Rust 测试读取同一份 JSON，核对合并后的成员状态。

```sh
node --experimental-strip-types --test tests/*.test.mjs
npm --prefix relay test
cargo test --locked --manifest-path src-tauri/Cargo.toml net:: -- --include-ignored
```

默认的 Rust 单测不要求安装 Node。加上 `--include-ignored` 会额外启动临时中继，
用三个客户端验证两个房间之间的切换和重新加入。测试只连接 `127.0.0.1`，不读取部署令牌。

## 协议

方向以客户端（c）和中继（s）区分。所有帧都是 JSON 文本，字段长度有上限
（见 `protocol.js` 的 `LIMITS`）。`to` 按完整成员 ID 匹配，最长 64 位。指定无效接收者时丢弃消息。
独立帧和状态帧采用同样的标识符校验，过长的标识符不会截断转发。

| 方向 | 类型 | 字段 | 说明 |
|---|---|---|---|
| c→s | `hello` | `room, id, nickname, character, keyboardLayout, hat?, selection?, headphones?` | 连接后第一帧；`room` 为空 = 只在线、不进任何房间 |
| c→s | `state` | `character, keyboardLayout, hat, selection?, headphones?, idle?, anim?` | 角色、配列、帽子、角色包选择、耳机、长待机状态、正在演的动作 |
| c→s | `inputStats` | `stats: {date, keys, clicks, scrolls, mousePx}` | 本地日期和四项累计值，已握手的客户端都可以上报，仅中继接收 |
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

**外部角色包的动作**：内置动作和外部角色包都用动作 ID 作为 `anim.kind` 透传。`entrance` 和 `exit` 留给进出场。中继只校验 kind 是否是安全标识符
（`[A-Za-z0-9_-]{1,64}`、首字符字母数字），不合法的仍按「未知动作」丢弃并记事件。
`ms` 带固定时长（循环待机不带），对端按 `kind` 在自己的角色包索引里找同名动作重播，
收到 `off` 停掉。这样外部角色包的菜单动作、待机/随机动作都能同步给对方。

房间的 `state` 和操作流水只保存在内存，进程重启即清空。`op` 包含物理键码和鼠标动作，不含输入的文字。

工作台按在线成员显示房间。最后一人离开后，若本页没有测试员或镜像，房间就会收起。点「创建」后，新房间显示「待加入」，可直接添加测试员或镜像。刷新页面不会恢复空房。手动关闭的房间在本页暂时隐藏，可从「＋ 房间」重新选择。

**测试动作**。在房间里添加测试员并让它加入，打开「动作」。点击名称单独播放，点「开始」依次播放，随时可暂停或结束。按钮来自同房在线客户端，按动作 ID 去重。房间里没有客户端提供动作时，这一栏会隐藏。旧版客户端可能只提供短动作，混合版本房间里各端只能播放自己支持的动作。普通联机转发不依赖动作目录。

主窗初始化和重新进房时发送 `actionCatalog`。每项包含 `kind`、`label` 和可选的专属角色 `character`。短动作使用 `ms`，持续动作使用 `holdMs`，两者只能选一个，范围为 100 至 60000 毫秒。后者只控制测试员多久后发出 `animOff`，不限制真实桌宠的动作时长。目录最多 64 项，整帧不超过 8192 字节。中继按连接保存在内存中，仅供登录后的工作台读取，不向同房桌宠或镜像转发。客户端离开后，其他成员没有提供的入口随之消失。

点成员卡上的「备注」或已有备注即可编辑。用输入法选词时，回车确认文字，Esc 取消候选。输入完成后再按回车或点「保存」提交。

### 键鼠日榜

登录工作台后，点击「键鼠日榜」可按日期查看按键、点击、滚轮和鼠标移动距离。打开时每 15 秒刷新一次。桌面设置页只显示自己的今日数据。

- 新版桌宠在首次连接、重连和切房后上报当日汇总，此后每 15 秒检查一次，只发送有变化的值。未进房也计入。连续运行跨过午夜时补发前一天的最终汇总，首次启动不回传历史。当天掉线后重连会补齐，跨日离线或退出前尚未同步的增量可能缺失。
- 统计使用与设置页相同的四个数值。点击包含左键、右键和其他点击。鼠标距离按 4,000 个移动单位约合 1 米显示，按原始值排序。日榜不使用会限频或合并的房间 `op` 帧。旧版客户端没有汇总时不上榜。
- 身份取自 `hello.id`。桌宠首次启动时在本机 `companion.json` 中保存随机 ID，已有 ID 继续使用。相同 ID 同一天的每项取最大值，换房、重连和重发不重复加分。每项只列出有用量的设备，同分并列。多台设备分别排名。ID 和数值由客户端提供，仅供趣味比较。
- 按客户端的本地日期 `YYYY-MM-DD` 归档。工作台默认显示北京时间今天，保留今天和此前 6 天，另接受快一天的时区。仅接受与北京时间相差不超过一天的上报，每个日期最多 1,000 台设备。
- 日榜文件只保存日期、ID、昵称和四项汇总。默认路径为 `relay/data/rankings.json`，可用 `RELAY_RANKINGS_FILE` 指定持久卷。变动后合并写盘，正常停止时保存，启动时恢复。发布包不包含该文件，重新部署前需另行保留。按键分布、每小时明细和统计文件留在桌宠本机。汇总不进入房间、镜像、流水或 `watch` 快照。

## 版本与发版

中继与桌面客户端同仓库同分支，但版本号和发版节奏独立：

- 版本号在 `relay/package.json`（`package-lock.json` 同步），`/health` 与 `/status` 的 `version` 即它（可用 `RELAY_VERSION` 覆盖）；
- 改动记录写在 `relay/CHANGELOG.md`；
- 部署新版本前更新版本号与 CHANGELOG，提交后打附注 tag `relay-vX.Y.Z` 并推送；`relay-v*` 不会触发客户端 Release workflow（只匹配 `v*`）；
- 客户端更新日志只写客户端可见变化，不写中继改动（见 `docs/release-guide.md`）。

## 运行

使用 Node.js 22.12 或更高版本（锁定的 `ip2region` 依赖要求）。只用联机和公开下载时，无需设置密码。

```sh
cd relay
npm ci
npm test             # 使用本机临时端口和临时数据目录
npm start            # 默认 3000，可用 PORT 改
```

服务默认绑定 `0.0.0.0`，仅本机调试时可用 `RELAY_HOST=127.0.0.1 npm start`。房间、成员和事件流水只在内存里。
备注默认写入 `relay/data/notes.json`，进程重启时从原文件恢复。跨部署保留备注需要把 `RELAY_NOTES_FILE`
指向平台确认的持久卷，或在重新部署前备份、部署后恢复。WorkBuddy 是否保留应用目录有待实测。

### 升级与回归

**设置密码**。在 Mac 上双击 [设置工作台密码.command](./设置工作台密码.command)，输入两次相同的密码（6 至 128 个字符，可用中文短句）。
看到「工作台密码已保存在本机」后点「好」，访达会选中校验文件。长度不符合要求或两次输入不一致时，按窗口提示重新输入即可。
也可以在 `relay/` 运行 `npm run password`。忘记密码时重新设置并发布。旧内置令牌仍在 Git 历史中，请清除旧书签的 `admin` / `token` 和旧 `relay_admin` Cookie。

**换机迁移**。`feat/companion` 跟踪 `relay/data/admin-password.json`。在新机器检出同一提交即可沿用原密码打包。
该文件只包含版本、随机盐和 scrypt 校验值。公开仓库的读者可以离线猜测密码，轮换后旧记录仍留在 Git 历史中。
独立部署请先设置自己的密码。切换到令牌模式时，请将 `RELAY_ADMIN_PASSWORD_FILE` 指向不存在的路径，以免同时加载两种配置。
备注和日榜不随 Git 迁移，换机或重新部署前请单独备份 `notes.json` 和 `rankings.json`。

**发布到 WorkBuddy**。在设置过密码的电脑上，从 `relay/` 运行 `npm run --silent bundle`。
选用命令输出的临时目录作为发布根目录，安装命令用 `npm ci`，启动命令用 `npm start`。无需填写令牌。
发布目录包含服务端、公开资源、依赖声明和密码校验文件，缺少校验文件时启动失败。不要公开发布目录或上传本机的整个数据目录。
每次发布都重新打包，发布完成后清理临时目录。已在运行的服务要重启或重新部署才会读取新密码。

**验收**。先在 WorkBuddy 测试应用用 HTTPS 打开工作台，确认密码登录、刷新保持登录、备注读取、实时订阅和退出都正常，
再更新正式中继。网关需转发 `POST /admin/session` 的 JSON 请求体、`Set-Cookie`、`Cookie`、`X-Relay-Action` 和 WebSocket。
也可将本机 `RELAY_BASE_URL` 设为目标 HTTPS 根地址（可带 `?sharecode=...`，本机回环可用 HTTP），执行 `npm run check:admin`。
脚本核对 `/health` 版本，检查匿名访问限制，提示输入密码，用独立会话检查工作台、`GET /notes`、`/rankings`、`/status` 和 `watch` 后退出。
验收不会写备注或推送更新。根路径返回 200 本身不能证明管理员可用。
若提示「密码与当前中继不匹配」，请核对打包时使用的校验文件。若提示登录请求被拒绝或请求异常，先检查分享链接、网关转发及中继版本。

**旧部署兼容**。也支持单独配置 `RELAY_ADMIN_TOKEN`，或用 `--admin-sha256` 传入高强度随机令牌的摘要
（本机设置 64 位十六进制随机令牌后用 `npm run --silent admin:digest` 计算）。密码模式和令牌模式互斥。
普通源码目录下 `npm start` 允许只提供公开功能，`npm run start:admin` 要求配置管理员。

`feat/companion` 分支上涉及 `relay/**` 或中继工作流的推送、以该分支为目标的相关 PR，以及
`relay-v*` 标签会触发独立测试。测试自行提供临时令牌和备注目录，无需部署凭据，也不会发布或部署。

## HTTP 接口

| 路径 | 用途 |
|---|---|
| `/` | 密码模式下未登录时显示登录页，登录后显示工作台。未启用密码的部署对匿名访问返回空白 HTML（200） |
| `POST /admin/session`、`GET /admin/logout` | 密码模式专用。登录成功时返回 204 和 HttpOnly 会话 Cookie，退出需带 `X-Relay-Action: logout` |
| `/download` | 公开下载页：给朋友打开的静态页，按平台列出最近可用的安装包，不涉及任何成员信息 |
| `/download-info` | 公开下载页的数据：`{ok, version, pubDate, files:[{id,label,arch,version,hint,fileName,url}]}`；安装包地址走中继 `/updater/<别名>.bin?sharecode=...`；按平台探测，结果缓存 60 秒 |
| `/health` | `{ok, version, startedAt, rooms, online, members}`，给健康检查（`online` 含没进房间的；`version` 取 `package.json` 或 `RELAY_VERSION`，`startedAt` 为进程启动时间 ISO 字符串，用来确认线上部署是否已更新） |
| `GET /rankings` | 仅管理员可读。可选参数 `date=YYYY-MM-DD` 和 `metric=keys`（默认）、`clicks`、`scrolls` 或 `mousePx`。返回 `{ok, today, date, dates, metric, rows}`，行内包含排名、设备 ID、昵称、管理员备注和四项累计值 |
| `/status` | 完整快照 JSON，给轮询兜底（含每个成员的 `ip`/`region` 与事件流水，只给管理员工作台用；也带 `version`/`startedAt`，工作台右上角据此显示中继版本与启动时间）；需要管理员权限 |
| `/release` | 最新客户端发布信息：`{ok, version, pubDate, minSupportedVersion, notes, platforms, checkedAt, stale}`；回源 GitHub 最新 Release 的 `latest.json`，服务端缓存 60 秒（失败 10 秒后重试）；仓库还没发过 Release 时 `version` 为 `null`，回源失败且无历史结果时返回 `502`。工作台右上角「客户端 vX.Y.Z · MM-DD」读的就是它；需要管理员权限 |
| `/push-update` | 向所有在线客户端广播最新版本提示；需要管理员权限 |
| `/notes` | 管理员给成员 `id` 写的备注：`GET /notes` 读 `{ok, notes: {id: {note, updatedAt}}, maxLength}`；`GET /notes?id=<id>&note=<文本>` 或 `POST /notes`（JSON `{id, note}`）写入，`note` 为空即删除；写入后推一次快照。需要管理员权限 |
| `/updater/latest.json` | 桌面端自动更新清单（Tauri updater）：实时回源 GitHub 最新 Release；仓库还没发过 Release 时返回 `204`（客户端视为暂无更新）。清单里的下载地址会改写成中继自身 origin，优先取非回环的 `Host` / `X-Forwarded-Host`；两者都是回环地址时回退到 `https://pet-companion-relay.app.workbuddy.host`，也可用 `RELAY_PUBLIC_ORIGIN` 显式覆盖 |
| `/updater/<文件名>.bin` | 自动更新安装包、`.sig` 与下载页安装包的对外别名；`GET`/`HEAD` 公开下载，本地无缓存时回源 GitHub 并落盘缓存；响应带 `Content-Disposition`（真实文件名，不带 `.bin`） |

## 公开下载页与工作台登录

**下载页 `/download`** 给拿到链接的朋友用：页面只有静态壳，脚本请求 `/download-info` 拿到最新版本号和各平台可用安装包的
中继下载地址（`/updater/<别名>.bin?sharecode=...`），点下载走中继代理缓存，不需要访问 GitHub；页面不链接工作台，
也不展示任何在线成员信息。设置页「推荐给朋友」复制的就是 `https://<中继域名>/download?sharecode=<分享码>`。

工作台顶栏的客户端版本在新标签页打开下载页，仅保留分享码。缺包时从 GitHub Releases 查找该平台较早的正式版本，API 限流时使用近期发布订阅。低于最低支持版本的包不展示。卡片标出安装包实际版本，按对应标签下载，自动更新清单保持不变。

**工作台单独校验管理员身份**。每个客户端都带有中继域名和分享码，供联机与自动更新使用。
成员 IP、归属地、操作流水和「推送更新」仅对管理员开放。

- 工作台和验收脚本通过 HTTPS 在登录请求的 JSON 正文中提交密码。中继仍兼容旧版的 GET 登录请求和 Basic 请求头，两种方式共用 60 秒内连续输错 6 次的限制。
  会话最长 12 小时，保存在单个中继进程内。退出会撤销当前浏览器的会话和订阅，进程重启后所有设备都需重新登录。
- 未授权时，`/status`、`/rankings`、`/push-update`、`/release` 和 `/notes` 返回 401，`watch` 订阅以 4401 关闭。
  密码模式下写备注和推送更新需要 `X-Relay-Action: write`，工作台自动附带。普通客户端仍可加入房间。
- 仅在令牌模式下接受 `x-relay-admin` 请求头、`relay_admin` Cookie 和旧 HTTP 调试参数。不要把密码放进链接。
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
