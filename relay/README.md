# 陪伴模式中继（relay）

按房间号转发帧的 WebSocket 中继，另带一个状态页工作台。桌面端的陪伴模式
（`src-tauri/src/net.rs`）按这里的协议收发。

## 结构

```
relay/
  src/
    server.js    HTTP + WebSocket 入口：静态页、/health、/status、心跳
    hub.js       帧分发：HANDLERS 表驱动，每种帧一个 handler
    rooms.js     房间与成员：加入、离开、广播、操作流水、快照
    protocol.js  协议字段表与解析/整理，net.rs 和这里必须对齐
  public/
    index.html   工作台页面
    status.js    状态渲染 + WebSocket 订阅（轮询兜底）
    tester.js    虚拟用户测试入口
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
| c→s | `hello` | `room, id, nickname, character, keyboardLayout` | 连接后第一帧，room 不能为空 |
| c→s | `state` | `character, keyboardLayout` | 角色与键盘配列 |
| c→s | `op` | `op` | 协作事件（`按 KeyA` / `左键` / `移动鼠标 +12,-4`），广播 + 记进状态页 |
| c→s | `anim` | `kind, on` | 摸鱼/睡觉/进场离场，接收端按本机时钟起算 |
| c→s | `animOff` | — | 结束当前动作（测试入口用） |
| c→s | `touch` | `target, kind, x, y, on, to?` | 揉头/捏脸，带 `to` 只投给那个人 |
| c→s | `watch` | — | 状态页订阅快照，不进房间 |
| s→c | `peer` | `id, nickname, character, keyboardLayout` | 房间里有新人 |
| s→c | `peerState` | `id, character, keyboardLayout` | 有人换角色或配列 |
| s→c | `peerOp` | `id, op` | |
| s→c | `peerAnim` | `id, kind, on` | |
| s→c | `peerTouch` | `id, target, kind, x, y, on, to` | |
| s→c | `peerBye` | `id` | 有人离开 |
| s→c | `snapshot` | `data` | 给 `watch` 的完整快照 |

**键盘配列必须跟着 state 走**：对方窗口要按**对端**的配列画键盘，否则对端按下的键
在这边画面上会落在错误的位置。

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
| `/health` | `{ok, rooms, members}`，给健康检查 |
| `/status` | 完整快照 JSON，给轮询兜底 |

## 工作台

- **顶栏**：房间数、在线成员、虚拟用户数、运行时长
- **虚拟用户**：每张卡片是一条独立连接，走和真实客户端一样的帧。可选角色、键盘配列，
  「遍历按键」会按配列把画面上的键依次按一遍（260ms 一个）
- **房间里的人**：谁连着、当前在演什么、最近 20 条操作
- **最近事件**：所有成员的操作汇总，按时间倒序留 40 条

房间码要和桌宠那边一致（默认 `yierbubu`），否则互相看不见。
