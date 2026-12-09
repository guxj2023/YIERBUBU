# 把上游 main 合进陪伴模式分支

`feat/companion` 相对 main 多出三样东西：`relay/`（中继服务）、`src/peer.ts`（对方窗口）、
以及把 `main.ts` 的渲染层抽成的 `src/petScene.ts`。

前两样是纯新增，合并时不会冲突。**麻烦全在第三样**：`petScene.ts` 是 `main.ts` 的分叉副本，
而 `main.ts` 是上游改动最频繁的文件（最近 12 个提交里 12 个都碰了它）。

## 一次合并的固定流程

```bash
cd ~/Developer/Repos/YIERBUBU
git fetch origin
git log --oneline HEAD..origin/main          # 先看上游加了什么
git merge origin/main --no-commit --no-ff    # 用 merge，不用 rebase
```

### 1. 简单冲突（先解，减少干扰）

- `vite.config.ts` → 两个 input 列表取并集
- `src-tauri/tauri.conf.json` → capability 的 windows 取并集；窗口尺寸取上游
- `src-tauri/Cargo.toml` → 依赖取并集
- `src-tauri/Cargo.lock` → `git checkout --theirs`，之后 `cargo check` 会自己补齐
- `src-tauri/src/main.rs` → 模块声明和命令注册取并集

### 2. desktop.rs

以上游为准，然后补回三处陪伴改动：

| 位置 | 补什么 |
|---|---|
| `setup()` 末尾 | `crate::net::setup(app.handle())` |
| `set_visible()` | 对方窗口跟随显隐的循环 |
| `setup_context_menu` / `menu_action_for_id` | 菜单动作（摸鱼/玩手机/趴着睡） |

对端窗口管理（`peer_label` / `sync_peer_windows` / `relayout_peers` / `show_peer_window` /
`begin_group_drag` 等）都在独立函数里，git 一般能自动合。

### 3. petScene.ts（唯一需要手工判断的地方）

```bash
git show origin/main:src/main.ts > /tmp/theirs.ts
git show <上一次合并的 main 提交>:src/main.ts > /tmp/base.ts
git show HEAD:src/petScene.ts > /tmp/mine.ts
git merge-file -p /tmp/theirs.ts /tmp/base.ts /tmp/mine.ts > /tmp/merged.ts
```

三个输入是「上游新版 / 上游旧版 / 我的重构版」，git 会把上游的改动自动落到重构版上，
只留下真正打架的地方。上一轮 38 个改动块里只有 13 处冲突，这一轮 5 处。

解冲突的判据只有一条：**上游改了行为，我要保留的是「本地输入」这一层**。

- `document.hidden` → 上游换成了 `isHidden()`（多了窗口显隐），用 `isHidden()`
- 自动待机的条件 → 上游的条件 + `options.local`
- `triggerInteraction` → 保留我的签名（吃 `IdleKind`、用 `isPlayableKind` 校验），
  可见性判断换成 `isHidden()`
- 离场、进场这类要广播给对端的 → 在上游的分支里补 `options.onAnim?.(...)`

### 4. 收尾核对

```bash
npx tsc --noEmit
cd src-tauri && cargo check
cd src-tauri && cargo test          # check 不编测试，CI 就是在这挂的
npx tauri build --bundles app       # 不要用默认 build，会连带打 dmg
```

`cargo test` 这一步不能省：测试模块里的结构体字面量不会被 `cargo check` 编译，
字段删了也发现不了，CI 才会报 E0560。

另外三方合并有一种静默失败：**我这边缺了上游新加的一行**（比如 keydown 里的
`isManualInteractionActive()` 守卫），git 不认为这是冲突，直接就不见了。
合并后拿 `diff <(grep -A12 "addEventListener('keydown'" 上游) <(同段我的)` 逐段比一遍，
输入入口（keydown / keyup / pointerdown / pointermove / contextmenu）都要看。

装到 `/Applications` 后确认有**两个**窗口（主窗 + 对方窗口）。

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
`index.html`，副本消失。在那之前，这份文档就是每次合并的作业指导书。
