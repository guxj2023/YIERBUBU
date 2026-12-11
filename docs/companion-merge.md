# 把上游 main rebase 进陪伴模式分支

`feat/companion` 相对 main 多出三样东西：`relay/`（中继服务）、`src/peer.ts`（对方窗口）、
以及把 `main.ts` 的渲染层抽成的 `src/petScene.ts`。

前两样是纯新增，不会冲突。**麻烦全在第三样**：`petScene.ts` 是 `main.ts` 的分叉副本，
而 `main.ts` 是上游改动最频繁的文件（最近 12 个提交里 12 个都碰了它）。

## 一次 rebase 的固定流程

```bash
cd ~/Developer/Repos/YIERBUBU
git fetch origin
git log --oneline HEAD..origin/main          # 先看上游加了什么
git branch backup-before-rebase-$(date +%m%d) # 先留后路
git rebase origin/main
```

**注意：rebase 对上游客改一个动作的白名单补一行就够，但对我这边每条相关提交都会重放一次。**
实测 16 个提交里只有 2 个冲突（第 1 个 petScene 抽取、第 13/14/16 个都集中在 `startIdle`
那几行），其余自动过。

### 1. 第 1 个提交必冲突：petScene 抽取

上游往 `main.ts` 加的任何东西，都在我删掉的那个文件里。这个提交一冲突，
解法和 merge 时一样：**`main.ts` 用我的薄包装，上游的增量靠三路合并落进 `petScene.ts`**。

```bash
git show origin/main:src/main.ts > /tmp/theirs.ts
git show <分叉点>:src/main.ts > /tmp/base.ts
cp src/petScene.ts /tmp/mine.ts
git merge-file -p /tmp/mine.ts /tmp/base.ts /tmp/theirs.ts > /tmp/merged.ts
```

三个输入是「上游新版 / 分叉点旧版 / 我的重构版」。上一轮实测：24 个改动块只留下 8 处冲突，
且全是「两边都要」——imports、状态声明、`startIdle`、`drawFrame`、`selectCharacter`、偏好监听、离场。

**三路合并有静默重复**：上游那两块（`passThroughHoverOpacity`、整个状态声明块）如果
我这边已有，`merge-file` 会当成「上游新增」再贴一遍，`tsc` 会报重复声明。
解冲突时只挑**真正的增量行**，别整块照抄。

### 2. 后续提交：只有 `startIdle` 会反复撞

第 13/14/16 个提交都在改 `startIdle` 的手动时长，而上游在那里插了休息计时重置。
固定解法：**取本提交的版本，把上游那几行补回去**。

```ts
    if ((kind === 'fishing' || kind === 'phone') && restPreferences.enabled && restPreferences.condition === 'noFishing') {
      restartRestTimer(now);
    }
```

`src/localPrefs.ts` 和 `src/touchRelay.ts` 是**我独有的文件**（main 上没有），
上游改 `PetPreferences` 加字段时它们不会冲突，只会报类型缺失 —— `tsc` 会指出来，按提示补。


### 3. 解冲突的判据

只有一条：**上游改了行为，我要保留的是「本地输入」这一层**。

- `document.hidden` → 上游换成了 `isHidden()`（多了窗口显隐），用 `isHidden()`
- 自动待机的条件 → 上游的条件 + `options.local`
- `triggerInteraction` → 保留我的签名（吃 `IdleKind`、用 `isPlayableKind` 校验），
  可见性判断换成 `isHidden()`
- 离场、进场这类要广播给对端的 → 在上游的分支里补 `options.onAnim?.(...)`

### 4. 简单冲突（先解，减少干扰）

- `vite.config.ts` → 两个 input 列表取并集
- `src-tauri/tauri.conf.json` → capability 的 windows 取并集；窗口尺寸取上游
- `src-tauri/Cargo.toml` → 依赖取并集
- `src-tauri/Cargo.lock` → `git checkout --theirs`，之后 `cargo check` 会自己补齐
- `src-tauri/src/main.rs` → 模块声明和命令注册取并集

### 5. desktop.rs

以上游为准，然后补回三处陪伴改动：

| 位置 | 补什么 |
|---|---|
| `setup()` 末尾 | `crate::net::setup(app.handle())` |
| `set_visible()` | 对方窗口跟随显隐的循环 |
| `setup_context_menu` / `menu_action_for_id` | 菜单动作（摸鱼/玩手机/趴着睡） |

对端窗口管理（`peer_label` / `sync_peer_windows` / `relayout_peers` / `show_peer_window` /
`begin_group_drag` 等）都在独立函数里，git 一般能自动合。

### 6. 收尾核对

```bash
npx tsc --noEmit
cd src-tauri && cargo check
cd src-tauri && cargo test          # check 不编测试，CI 就是在这挂的
npx tauri build --bundles app       # 不要用默认 build，会连带打 dmg
git push --force-with-lease origin feat/companion   # rebase 改写了历史，只能强推
```

**中间提交编译不过是可以接受的**：`AnimKind` 那个类型错误在 `633fef4` 就有，
要等第 6 个提交 `a8acc43` 才修掉 —— 那是原历史本来的样子，rebase 忠实重放即可，
只要**最后一个提交** `tsc` 干净。

`cargo test` 这一步不能省：测试模块里的结构体字面量不会被 `cargo check` 编译，
字段删了也发现不了，CI 才会报 E0560。

另外三方合并有一种静默失败：**我这边缺了上游新加的一行**（比如 keydown 里的
`isManualInteractionActive()` 守卫），git 不认为这是冲突，直接就不见了。
合并后拿 `diff <(grep -A12 "addEventListener('keydown'" 上游) <(同段我的)` 逐段比一遍，
输入入口（keydown / keyup / pointerdown / pointermove / contextmenu）都要看。

装到 `/Applications` 后确认有**两个**窗口（主窗 + 对方窗口）。

## 上游新增的功能必须能在对方窗口里跑

对方窗口用的是同一个 `petScene.ts`，只是 `options.local = false`。上游每加一个功能，
都要问一遍：**它在对方窗口里成立吗？**

最近的实例：休息提醒在上游的 `main.ts` 里直接

```ts
const restButton = document.querySelector<HTMLButtonElement>('#rest-reminder-acknowledge')!;
let projectionEnabled = projectionControl.checked;
```

搬进 `petScene.ts` 后，对方窗口里这两样都不存在 —— `positionRestReminderButton(null)`
直接抛异常，整个场景起不来。

固定做法：

| 拿不准的东西 | 怎么处理 |
|---|---|
| 只有设置页 / 主窗才有的 DOM | `options.local ? querySelector(...) : null`，下游每处判空 |
| 定时器、动画推进 | 函数开头 `if (!options.local) return;` |
| 只属于「本机」的偏好（尺寸、透明度、配比） | 已经在 `applyLocalPrefs` 里，别绕过它 |
| 要广播给对端的 | `options.onAnim?.(...)`；对方窗口不传这个回调，天然是空操作 |

实测（无头浏览器跑 `peer.html`，不碰真实光标）：

- 对方窗口零报错，动作能演（8/8 帧变化）
- 主窗 `#rest-reminder-acknowledge` 存在、默认 hidden

## 每次都会忘的四件事

1. **动画白名单**：上游每加一个动作（noodle / drumstick），`net.rs` 的
   `send_companion_anim` 白名单就要跟着加，否则那个动作发不出去，对端永远看不到。
2. **工作台动作表**：`relay/public/tester.js` 的 `ANIMS` + `ANIM_DURATIONS` 要同步补，
   时长按「入场 + 节拍×次数 + 退场」算，不要拍脑袋。
3. **中继流水文案**：`relay/src/protocol.js` 的 `IDLE_TEXT` 少一条，状态页那一行就是空的。
4. **菜单动作**：上游的 `pet-menu.html` 若新增入口，`menu_action_for_id` 和
   `PetInteraction` 枚举要能接住；反过来我加的动作（摸鱼/玩手机/趴着睡）也要补回去。

## 签名与输入监控权限

`tauri.macos.conf.json` 里 `signingIdentity` 必须是 `YIERBUBU Dev`（钥匙串里的自签名证书），
**不能用 `-`（ad-hoc）**。原因：macOS 的「输入监控」授权按签名身份记，ad-hoc 每次构建
签名都变，权限就掉，表现是主窗完全不响应键鼠——看起来像代码坏了，其实钩子没起来。

这个文件曾经被当成「无关改动」还原过一次，结果就是这个坑。它不是可选项。

## 配 cfg 的清单最容易出错

`main.rs` 的 `generate_handler!` 里每条命令前面都有一条 `#[cfg(...)]`。插新命令时如果
把上一行的属性"吃掉"，macOS 上照样能编（函数存在），Linux 上就会报
`cannot find __tauri_command_name_xxx` —— 而 CI 恰恰只跑 Linux。

已经踩过两次（`pet-menu.html` 的菜单分支、`pet_menu_state` 的注册）。
插入后用这段核对一遍：命令的定义 cfg 和注册 cfg 必须一致。

### 平台 cfg 的快速自查

改完 `desktop.rs` / `main.rs` 后跑这一条，看有没有「只在 mac/win 存在的东西被全平台用」：

```bash
for fn in $(grep -oE '^(pub )?(async )?fn [a-z_]+' src-tauri/src/desktop.rs | awk '{print $NF}'); do
  if sed -n "/^\s*\(pub \)\?\(async \)\?fn $fn/,/^}/p" src-tauri/src/desktop.rs | grep -q 'pet_menu_'; then
    printf "%-34s " "$fn"
    grep -B 3 "^\s*\(pub \)\?\(async \)\?fn $fn" src-tauri/src/desktop.rs | grep -q 'cfg(any(windows' && echo ok || echo "缺 cfg"
  fi
done
```

## 不要再做的事

- **不要自己另做一套菜单**。做过一次（摸鱼二级菜单），和上游的三级菜单正面撞车，
  最后整套删掉。上游有交互入口就往上加一条，别平行实现。
- **不要用 `options.local` 到处判断**。对方窗口只需要渲染，本地输入（键鼠、手势、拖动）
  本该在适配层。现在这个判断散在 25 处，漏一处就是「对方窗口自己吃指针」这类 bug。
- **不要在事件钩子线程里调窗口 API**。`outer_position()` 在 macOS 上只能主线程调，
  后台线程调用会失败且不报错。

## 长期方向

`petScene.ts` 是一份 2000 行的分叉副本，每次上游改引擎都要移植一次。真正的解法是
让 `main.ts` 只多一个十几行的接缝（暴露场景 API + `?peer=` 模式），对方窗口复用同一个
`index.html`，副本消失。在那之前，这份文档就是每次 rebase 的作业指导书。
