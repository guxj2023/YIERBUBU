<div align="center">
  <img src="src-tauri/icons/icon.png" alt="YIERBUBU 一二和布布" width="88" height="88" />
  <h1>YIERBUBU · 一二和布布</h1>
  <p>
    <strong>轻量透明置顶的「一二和布布」桌面敲键盘宠物</strong><br />
    <sub>Rust + Tauri v2 + TypeScript Canvas 2D 打造 · 双角色交接换班 · 3D 透视按键投影 · 揉头捏脸互动 · 丰富生态摸鱼彩蛋</sub>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Version-v0.5.0-f28ba6?style=flat-square" alt="Version v0.5.0" />
    <img src="https://img.shields.io/badge/Tauri-v2%20%2B%20Rust-c98660?style=flat-square&logo=tauri&logoColor=fff" alt="Tauri v2 + Rust" />
    <img src="https://img.shields.io/badge/Frontend-TypeScript%20%2B%20Canvas%202D-583a2e?style=flat-square&logo=typescript&logoColor=fff" alt="TypeScript + Canvas 2D" />
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%2010%2F11%20%7C%20Ubuntu%20Xorg%20%7C%20Web%20%E9%A2%84%E8%A7%88-818cf8?style=flat-square" alt="Platform macOS, Windows, Ubuntu Xorg & Web" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" /></a>
  </p>

  <p>
    <a href="#demos"><strong>🎬 动态演示</strong></a> &nbsp;·&nbsp;
    <a href="#features"><strong>✨ 核心特性与彩蛋</strong></a> &nbsp;·&nbsp;
    <a href="#interactions"><strong>🎮 交互与待机机制</strong></a> &nbsp;·&nbsp;
    <a href="#settings"><strong>⚙️ 设置与系统托盘</strong></a> &nbsp;·&nbsp;
    <a href="#character-packs"><strong>🎨 外置角色包</strong></a> &nbsp;·&nbsp;
    <a href="#quickstart"><strong>🛠️ 运行与打包安装</strong></a>
  </p>
</div>

<br />

<a id="demos"></a>

## 🎬 动态演示

以下动画由项目内置 Canvas 渲染器逐帧生成，使用模拟输入展示动作。演示中的部分等待时间经过压缩，便于直接观看。

<table>
  <tr>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/hero-yier-typing.webp" alt="一二敲键冒汗、粉光按键投影、揉头与捏脸动画" width="100%" />
      <br />
      <strong>🐼 一二 · 实时敲键 × 爆汗 × 揉头 &amp; 捏脸</strong>
      <br />
      <sub>敲键与按键投影 · 连续速打爆汗 · 拖头揉头 / 拖脸颊捏脸</sub>
    </td>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/hero-character-switch.webp" alt="一二与布布双向交接换班动画" width="100%" />
      <br />
      <strong>🔄 一二 ↔ 布布 · 4.7s 专属交接换班动画</strong>
      <br />
      <sub>跳下转椅、跑动击掌 · 一二与布布双向交班</sub>
    </td>
  </tr>
</table>

---

<a id="features"></a>

## ✨ 核心特性与动态彩蛋

<table>
  <tr>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-entrance-exit.webp" alt="开机从键盘后粗现出场与托盘退出一脚蹬桌下班动画演示" width="100%" />
      <br />
      <strong>✨ 开机「粗现」出场 × 🚪 托盘「蹬桌下班」退场</strong>
      <br />
      <sub>启动时从键盘后探头粗现就座 · 托盘退出时皱眉一脚蹬飞键盘，手写「下班」潇洒离场</sub>
    </td>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-idle-fishing-phone.webp" alt="长待机自动轮换：一二转椅摸鱼与布布左右放风偷偷玩手机演示" width="100%" />
      <br />
      <strong>🐟 长待机轮换：转椅摸鱼 × 📱 偷偷玩手机</strong>
      <br />
      <sub>无操作满 2 分钟自动轮换：滑离工位翘脚拍大鱼「摸鱼中…」，或左右放风偷偷低头刷手机</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-idle-drinks.webp" alt="一二喝热茶、布布喝珍珠奶茶及一二喝可乐动画" width="100%" />
      <br />
      <strong>🎲 短待机小憩：茶 × 奶茶 × 可乐</strong>
      <br />
      <sub>热茶、珍珠奶茶与可乐 · 还有伸懒腰、揉脸、吹口哨等随机动作</sub>
    </td>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-eat-snacks.webp" alt="一二吃泡面、布布吃鸡腿与一二吃饼干动画" width="100%" />
      <br />
      <strong>🍜 右键点播干饭</strong>
      <br />
      <sub>吃泡面 · 吃鸡腿 · 吃饼干</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-sleep-settings.webp" alt="布布趴桌打瞌睡并被键鼠唤醒的动画" width="100%" />
      <br />
      <strong>💤 深夜趴睡与键鼠唤醒</strong>
      <br />
      <sub>深度待机时趴桌飘 Zzz · 键鼠输入唤醒回工位</sub>
    </td>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-rest-mouse.webp" alt="揉脸休息提醒与鼠标移动、按键动画" width="100%" />
      <br />
      <strong>⏰ 久坐休息提醒 × 🖱️ 鼠标反馈</strong>
      <br />
      <sub>到点揉脸提示 · 鼠标移动与按键反馈</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-music.webp" alt="一二和布布戴耳机随音乐摇头律动" width="100%" />
      <br />
      <strong>🎧 听歌律动</strong>
      <br />
      <sub>戴上 BearPods Max 后随节拍摇头 · 支持双角色</sub>
    </td>
    <td align="center" width="50%" valign="top">
      <img src="docs/demos/demo-team.webp" alt="一二和布布双人协作入场、敲键、思考与击掌动画" width="100%" />
      <br />
      <strong>🤝 双人协作</strong>
      <br />
      <sub>伙伴入场 · 并排敲键 · 协作思考 · 击掌庆祝</sub>
    </td>
  </tr>
</table>

- **🐼🐻 一二 & 布布双角色 + 交接换班**：依据标准三视图精细绘制，两只角色拥有专属配色键帽、小鼠与办公转椅；切换角色时完整播放 4.7 秒跳椅击掌换班动画，并支持导入 `.ybpack` 外置双人角色包。
- **⌨️ 全局键鼠同步 + 视线追踪 + 疾速爆汗**：即使焦点在其他应用，桌宠依然实时跟敲按键、响应鼠标左右/滚轮按键、滑动鼠标并随键位方向转动视线；连续快速敲击超过 3 秒还会努力冒汗。
- **✨ 3D 透视按键投影 & 自定义外设**：支持 `87 / 98 / 104 / 108` 键布局与键鼠正反方向切换；开启按键投影（默认关闭）后，敲击键帽会沿原透视向上浮起并伴随立体光柱淡出——**一二**为粉光，**布布**为清爽白光。
- **🫶 揉头捏脸互动 + 右键点播动作**　左键拖头软弹揉头、拖左侧脸颊拉扯捏脸、拖身体或键盘自由挪位。右键菜单可随时投喂吃泡面/吃鸡腿、喝热茶/珍珠奶茶，或点播叠叠乐、揉脸、伸懒腰、吹口哨及角色专属动作。
- **🎧 听歌律动（Windows 10 1809+ / macOS 14.2+ / Linux MPRIS2）**　在设置里给一二或布布戴上 BearPods Max、BearPods 或北海巨熊耳机，播放音乐时会自动轻摇、点头，身旁飘出音符，打字时动作减小。使用预设节奏，不采集音频，也不读取曲名。
- **省电模式（Windows）**　在「设置 → 交互」中开启，默认关闭。常规模式下交互动画以 60 帧/秒为目标，听歌约 30 帧/秒，打瞌睡约 15 帧/秒。开启后分别约为 30、15、8 帧/秒，保持画布分辨率和动作时长。设置即时生效，重启后保留。
- **🎲 11 种生态待机彩蛋 + 久坐休息提醒**　随闲置时间自然触发小憩、转椅摸鱼、放风玩手机、深夜趴桌打盹，以及开机「粗现」与退出「蹬桌下班」。支持自定义休息提醒，到点揉脸提示并一键陪你伸懒腰。
- **🪶 轻量原生跨平台体验**：基于 Rust + Tauri v2 打造，支持 **Windows 10/11、macOS 与 Ubuntu（Xorg）**；透明无边框、不占任务栏、多屏位置记忆、防越界缩放、透明度调节、鼠标穿透悬停淡化、开机自启动与应用内更新一应俱全。

---

<a id="interactions"></a>

## 🎮 交互操作与生态待机机制

### 听歌律动

桌宠戴好耳机后，会在以下平台自动监听受支持桌面音乐播放器的播放状态（不采集音频，也不读取曲名；浏览器与视频播放器不会触发律动）：

- **Windows（10 1809 及以上）** 优先通过 Windows 系统媒体会话识别网易云音乐、QQ 音乐、酷狗、酷我、Spotify、Apple Music 和 iTunes 等播放器。对于没有提供媒体会话的受支持播放器（如部分版本的网易云音乐），空闲时复用输出设备列表，收到设备变化或新音频会话通知后立即检查，同时保留每秒一次的状态检查。播放时每 0.15 秒检查当前音频流，不读取音频内容。播放器明确报告暂停或播放视频时，以该状态为准。
- **macOS（14.2 Sonoma 及以上）**：通过官方 CoreAudio 进程对象接口事件驱动监听 Apple Music、Spotify、网易云音乐、QQ 音乐、酷狗、酷我、汽水音乐、YesPlayMusic、SPlayer、LX Music、Cider 等播放器的音频输出活跃状态，不创建音频捕获 Tap，无需额外系统隐私授权。
- **Linux（Ubuntu / D-Bus MPRIS2）**：通过用户会话总线订阅 MPRIS2 播放状态事件，识别 Spotify、网易云音乐 / YesPlayMusic / SPlayer / MusicFox、QQ 音乐、LX Music、Cider、GNOME Music、Rhythmbox、Amberol、Lollypop、Elisa、Audacious、Strawberry、Clementine、MPD (`mpDris2`) 等桌面音乐播放器，X11 与 Wayland 下均支持。

静音播放或播客也可能触发。检测到连续播放 0.8 秒后开始律动。通过音频输出识别时，首次检测可能额外花费约 1 秒。检测到暂停后，先留出 0.2 秒的切歌间隔，再用 0.28 秒回正。回正期间恢复播放会直接接上律动。摸头、捏脸和专属动作优先，听歌不会重置待机或休息提醒。摘耳机或隐藏桌宠时停止监听。无需给电脑连接实体耳机。

### 桌面交互一览

| 操作方式 | 触发效果 |
| --- | --- |
| **左键按住头顶拖动** | 揉一二 / 布布的头，脑袋随拖动方向软弹摇摆 |
| **左键按住左侧脸颊拖动** | 捏一二 / 布布的脸，脸颊随拖动方向与距离拉扯，松手后软弹回正 |
| **左键拖动身体或键盘** | 自由移动透明桌宠窗口，自动记住跨屏位置 |
| **轻点桌宠键帽** | 直接触发对应键帽敲击与按键投影 |
| **全局敲键盘 / 移鼠标 / 按鼠标三键 / 滚轮** | 前台应用照常接收输入，桌宠实时同步敲键、按键动效、握鼠与唤醒待机 |
| **右键点击角色（Windows / macOS / Linux）** | 打开快捷菜单：设置、让另一位角色交班、让另一位角色帮忙 / 先撤、点播互动、隐藏、暂停键鼠响应、开启鼠标穿透或退出 |
| **点击托盘 / 菜单栏图标** | 呼出系统快捷菜单（Windows 右键托盘，macOS 点击菜单栏，Linux 点击托盘） |
| **点击或右键 macOS 程序坞图标** | 快速重新显示桌宠、关闭鼠标穿透、打开设置或重置位置 |

在陪伴版中，右键角色还可以加入房间、调整帽子和耳机、设置尺寸与透明度。右键好友的角色可直接互动。

> macOS 开启「在全屏应用上方显示」后，程序坞图标会隐藏，请改用菜单栏图标操作。

### 右键点播互动

| 互动分类 | 可点播动作 |
| --- | --- |
| **吃点啥** | 吃泡面、吃鸡腿、吃饼干 |
| **喝点啥** | 喝热茶、喝珍珠奶茶、喝可乐 |
| **做点啥** | 叠叠乐（另一只趴到当前角色头上）、亲亲（一二在工位时，布布跑来亲脸）、贴贴（布布在工位时，一二从左侧跑来蹭脸）、揉脸、伸懒腰、吹口哨、角色专属动作（一二补妆 / 布布抠鼻屎） |
| **工作态** | 托腮思考、专注敲键、举爪提醒、开心庆祝、懊恼抓狂（不依赖 AI 工具，戴耳机时也可直接播放） |

内置角色右键菜单的「让布布帮忙 / 让一二帮忙」同样不依赖 AI 工具：触发后伙伴入场并排协作 90 秒，从第 40 秒起每 20 秒触发一次协作思考（第 40 / 60 / 80 秒），满 90 秒后击掌庆祝并蹬桌退场；协作期间该菜单项变为「让布布先撤 / 让一二先撤」，手动点击可直接退场、不触发击掌。

点播动作播放期间，前台应用照常接收键鼠输入。无论是点播还是随机触发，「叠叠乐」「亲亲」和「贴贴」都会完整播到同伴退场。期间点播的动作只保留最后一次，退场后再播放；佩戴或摘下耳机过渡期间点播兼容动作，也会等耳机过渡结束后再从首帧完整计时播放。选择交班时，退场后优先交班。「亲亲」和「贴贴」期间，坐在工位上的角色会继续佩戴已选的耳机。

### 多会话提醒（默认关闭）

开启「合并多会话提醒」后，两个任务同时运行或有子任务加入时，桌宠会汇总会话和待确认数量。子任务退出不会提前结束主任务。

同时开启「使用当前角色的动作」时，内置角色会播放完整双人协作画面：协作开始或子任务加入时同伴滑入右侧工位并排敲键（`teamCode`），首次发起测试时对齐节拍托腮思考（`teamReview`），最后一个主会话正常结束时双方转身击掌出 `YES` 后同伴蹬桌退场（`teamHighFive`）。协作期间收到权限确认按「等待确认」设置处理：默认的「自动 · 提醒」由左侧主角原地举爪提醒而不赶走同伴，「不播放」仅保留文字/角标提醒，手选的可播放短动作则切回单人执行所选动作。关闭角色动作不会影响多会话文字汇总，但不会启动双人动画，已在播放的协作画面也会立即停止。失败、取消或会话过期时不播放正常收尾。原有「叠叠乐」仍可随时点播。

### 生态待机时间轴

| 待机阶段 | 触发条件 | 演出动作 |
| --- | --- | --- |
| **短待机小憩** | 闲置 25–45 秒（总触发概率 50%，3 分钟冷却） | 随机播放 **☕ 喝热茶**、**🧋 喝珍珠奶茶**、**🥤 喝可乐**、**🍪 吃饼干**、**💕 叠叠乐**、**🥰 揉脸**、**🙌 伸懒腰**、**🎵 吹口哨**（权重减半）或角色专属动作（**🎀 一二补妆、亲亲** / **布布抠鼻屎、贴贴**） |
| **长待机摸鱼** | 常规时段连续无操作满 2 分钟 | 自动轮换 **🐟 转椅摸鱼** 与 **📱 偷偷玩手机** |
| **深夜 / 深度打盹** | 深夜 `23:00–05:00` 满 2 分钟，或任意时段满 8 分钟 | 进入 **💤 趴桌打瞌睡**（飘 Zzz），任意键鼠输入即刻惊醒回工位 |

> 暂停键鼠响应后，桌宠仍会按时间轴正常播放待机动画；系统关闭动画效果时，桌宠动作同样不受影响。

### AI 编程联动（可选）

在「设置 → 交互 → AI 编程联动」分别启用 Codex 或 Claude Code，按 [本地 Hook 说明](docs/ai-hooks.md) 接入工具。两项默认关闭。开启后可将鼠标移到桌宠上查看会话摘要。

- 授权提醒不会切换窗口。回到原工具确认。只有能匹配处理结果的请求才会保留计数。
- 「本轮已结束」不代表任务成功。「清除所有提醒」只清理桌宠状态，不取消原任务。
- 打开「使用当前角色的动作」后，8 项状态可分别设置为自动选择、9 个已有短动作之一或「不播放」。本轮结束默认使用「自动 · 提醒」（与等待确认一致）。验收结果需要单独接入。
- 「自动」优先使用内置角色已接入的 5 项专属矢量动作（托腮思考、专注敲键、举爪提醒、开心庆祝、懊恼抓狂；详见 [AI 动作接口说明](docs/ai-actions.md)）。已保存的选择继续生效，手选的菜单动作不会随专属动画更新而改变。
- 开启「只显示动作」后，气泡、角标和悬停摘要都会隐藏。真实输入、点播、听歌、省电、减少动态效果或配饰冲突时会跳过动作。请在原工具中留意授权请求。
- 关闭角色动作后恢复文字提醒和角标。「合并多会话提醒」可独立开关。

### 久坐休息提醒

在「设置 → 休息提醒」中开启，默认间隔 30 分钟，支持「未触发摸鱼动作（摸鱼/玩手机自动重置计时）」和「到时间就提醒」两种策略。到点后桌宠会揉脸提示「休息时间到」，3 秒后弹出「点我伸懒腰」气泡，60 秒内点击即可一起伸懒腰，超时自动收起。

---

<a id="settings"></a>

## ⚙️ 独立设置与系统托盘

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>🎛️ 独立设置窗口（右键角色 →「设置…」）</strong>
      <ul>
        <li><strong>角色与配饰</strong>：导入、切换、卸载外置角色包并配置其自定义配饰；内置角色的帽子、耳机（型号与配色）、尺寸（<code>25%–150%</code> 预设档）与透明度（<code>10%–100%</code> 预设档，鼠标穿透时悬停自动淡化至最高 <code>50%</code>）以及陪伴房间（在菜单里输入房间号与昵称直接加入，输入自动记忆、可勾选下次启动自动加入；新装默认只在线、不自动进任何房间）都在桌宠右键菜单里调整；设置页「版本与更新」里可一键复制中继下载页链接或直接打开下载页，把桌宠推荐给朋友</li>
        <li><strong>窗口与启动</strong>：一键开关始终置顶、开机自启动；macOS 支持「在全屏应用上方显示」，Windows 支持以管理员身份运行与自启的<strong>游戏模式</strong></li>
        <li><strong>键鼠与交互</strong>：开关 3D 按键投影（默认关闭），自定义 <code>87 / 98 / 104 / 108</code> 键布局与键鼠正反方向</li>
        <li><strong>休息提醒</strong>：自定义提醒间隔与触发条件</li>
        <li><strong>使用统计</strong>　查看今日按键、点击、滚轮次数和估算的鼠标移动距离。</li>
        <li><strong>版本与更新</strong>：支持手动或启动自动检查更新（优先 GitCode，回退 GitHub），确认后安装；自建发布见 <a href="docs/release-guide.md">三平台发版指南</a></li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <strong>📌 系统托盘 / 菜单栏菜单（一二头像）</strong>
      <ul>
        <li><strong>设置</strong>：快速唤起独立设置窗口</li>
        <li><strong>隐藏 / 显示桌宠</strong>：随时收起或恢复桌宠画面</li>
        <li><strong>暂停 / 恢复键鼠响应</strong>：临时停止监听键鼠动作</li>
        <li><strong>开启 / 关闭鼠标穿透</strong>：穿透点击下方窗口（记住开关状态），办公游戏零遮挡</li>
        <li><strong>重置位置 / 退出</strong>：一键归位主屏右下角，或播放「蹬桌下班」动画后退出</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **使用统计与联机同步**　统计数据保存在与 `desktop.json` 同目录的 `stats.json`，最多保留 400 个有记录的日期。文件只包含每日汇总、各键位次数和每小时按键总数，不保存输入文本、按键顺序或鼠标轨迹。各键位和每小时的明细只保存在本机。
>
> 连接中继后，即使没有加入房间，桌宠也会同步本地日期和当天四项累计值，供管理员查看键鼠日榜。首次连接和重连时发送一次，之后每 15 秒检查变化。中继按 `companion.json` 中的 ID 归账。其他桌宠收不到这些汇总。
>
> 加入陪伴房间时，桌宠还会通过中继同步实时键鼠动作，包括物理键码。退出房间后，实时动作同步停止，每日汇总仍会同步。
>
> **配置文件**　桌宠偏好与窗口坐标保存在以下位置。
> - Windows：`%APPDATA%\local.yierbubu.app\desktop.json`
> - macOS：`~/Library/Application Support/local.yierbubu.desktop/desktop.json`
> - Linux：`~/.config/local.yierbubu.app/desktop.json`（支持 `XDG_CONFIG_HOME`）

---

<a id="character-packs"></a>

## 🎨 外置角色包（`.ybpack`）

桌面版支持离线导入符合 v1 矢量格式的双人外置角色包（`.ybpack`），可在设置页随时导入、切换成员、切回内置的一二 / 布布或卸载，不影响原有内置动画与配置：

- **用户导入与作者制作教程**：[外置角色包用户与作者指南](docs/character-pack-guide.md)
- **v1 数据格式与错误码规范**：[外置角色包格式规范](docs/character-pack-format.md)
- **可复制样包目录**：[examples/character-packs/sprouts-starter/](examples/character-packs/sprouts-starter/)
- **离线校验与打包命令**：`node scripts/ybpack.mjs validate <目录或.ybpack>` / `node scripts/ybpack.mjs pack <目录> -o <输出.ybpack>`

---

<a id="quickstart"></a>

## 🛠️ 本地运行与打包安装

前置环境：**Node.js 18+**（Linux 推荐 Node.js 22）、**Rust (`cargo`)**（仅桌面端构建需要；纯浏览器预览只需 Node.js）。

```bash
# 1. 安装依赖
npm install

# 2. 启动桌面透明桌宠（Tauri v2 开发模式，默认占用 1420 端口）
npm run tauri:dev

# 或：仅在浏览器中快速预览（与桌面开发模式共用 1420 端口）
npm run dev

# 3. 打包当前平台桌面安装程序（单独校验前端可执行 npm run build）
npm run tauri:build
```

<details>
<summary><b>🖼️ 维护 README 动态演示图</b></summary>

演示图使用内置角色运行时与 Canvas 绘图代码生成，包含统一的卡片背景和动作标注。当前采用键鼠朝向角色的摆放方向。需要 **Node.js 22+**、Chromium / Chrome / Edge，以及带 `libwebp_anim` 编码器的 FFmpeg。

```bash
node scripts/render-readme-demos.mjs

# 仅重新生成听歌演示
node scripts/render-readme-demos.mjs --only demo-music
```

脚本自动查找浏览器。也可通过 `BROWSER_BIN` 和 `FFMPEG_BIN` 环境变量指定可执行文件路径。生成结果写入 `docs/demos/`，动作场景与卡片样式定义在 [readme-demo-scene.ts](scripts/readme-demo-scene.ts)。

</details>

<details>
<summary>🪟 <b>Windows 打包、安装与覆盖升级说明（NSIS 安装包）</b></summary>

<br />

执行 `npm run tauri:build` 后，将在以下路径生成标准 **NSIS 安装包**：

```text
src-tauri/target/release/bundle/nsis/YIERBUBU_<版本>_x64-setup.exe
```

- 安装包会将程序安装至独立目录，自动创建快捷方式，并在 Windows「已安装的应用」中注册标准卸载项。
- 后续版本升级直接运行新版安装程序即可**覆盖升级并完整保留用户配置**（`%APPDATA%\local.yierbubu.app\desktop.json`）。
- 若需在使用管理员权限运行的游戏或应用时同步键鼠，可在设置中开启「游戏模式」。此模式下整个应用以管理员身份运行，自动更新和手动检查均暂停。请以普通权限重新启动后更新。

</details>

<details>
<summary>🍎 <b>macOS 打包、DMG 安装镜像与「输入监控」授权说明</b></summary>

<br />

陪伴版本地测试可运行 `npm run dev:install`，只构建本机架构，校验签名后安装并重启。详见[本地安装与分平台发布](docs/fork-auto-update.md#本地安装-dev)。

在 macOS 上执行 `npm run tauri:build` 后，将在以下路径生成应用包与 DMG 安装镜像（`<架构>` 为 Apple Silicon `aarch64` 或 Intel `x64`，CI 发版产物为通用 `_universal.dmg`）：

```text
src-tauri/target/release/bundle/macos/YIERBUBU.app
src-tauri/target/release/bundle/dmg/YIERBUBU_<版本>_<架构>.dmg
```

- 将 `YIERBUBU.app` 拖入「应用程序」文件夹即可使用。
- 首次开启后台全局键鼠同步时，请打开「设置… → 全局键鼠同步」点击「请求授权」，并在系统设置的 **隐私与安全性 → 输入监控** 中允许 `YIERBUBU`（如系统提示请重新打开应用）。
- 本地构建使用临时（ad-hoc）签名且未经 Apple 公证，适合本机使用；临时签名下每次重新构建或升级后「输入监控」授权会失效，需在系统设置中移除旧条目后重新授权，或执行 `tccutil reset ListenEvent local.yierbubu.desktop`。

</details>

<a id="ubuntu"></a>

<details>
<summary>🐧 <b>Ubuntu 22.04 / 24.04 运行与 .deb 打包说明（Xorg）</b></summary>

<br />

- 全局键鼠同步需登录 **Ubuntu on Xorg（X11）**；Wayland 下仅响应桌宠窗口内的键鼠输入，置顶与位置恢复可能受桌面环境限制。
- 运行或构建桌面版前，请启用 Universe 软件源并安装 WebKitGTK 4.1 等系统依赖；需同时兼容 22.04 与 24.04 时，请在 **Ubuntu 22.04 amd64** 上构建。详见 [Ubuntu 22.04 兼容说明](docs/ubuntu-22.04.md) · [依赖安装、构建和验收步骤](docs/ubuntu-24.04.md)。

```bash
npm ci
npm run tauri:build -- --bundles deb -- --locked
sudo apt install ./src-tauri/target/release/bundle/deb/*.deb
```

安装后可从应用列表启动 **YIERBUBU**，或在终端执行 `yierbubu`。

</details>

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

---

## ☕ 赞赏作者

<p align="center">
  <a href="docs/wechat-appreciation.jpg">
    <img src="docs/wechat-appreciation.jpg" alt="微信赞赏码" width="360" />
  </a>
</p>
