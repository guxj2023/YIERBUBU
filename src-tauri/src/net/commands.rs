//! 陪伴模式的 Tauri 命令入口（前端 invoke 的落点）。

use super::*;

#[tauri::command]
pub fn get_companion(app: AppHandle, hub: State<'_, Hub>) -> CompanionView {
    let _ = app;
    hub.view()
}

/// 存下配置并按需重连。`restart_client` 为假时只落盘 —— 改「记住」开关不用断线。
fn apply_companion(
    app: &AppHandle,
    hub: &Hub,
    next: Companion,
    restart_client: bool,
) -> Result<CompanionView, String> {
    let next = next.normalized();
    next.valid()?;
    let previous = {
        let mut config = hub.config.lock().unwrap();
        std::mem::replace(&mut *config, next.clone())
    };
    if let Err(error) = hub.save(&next) {
        *hub.config.lock().unwrap() = previous;
        return Err(error);
    }
    if restart_client {
        restart(app);
    }
    Ok(hub.view())
}

/// 加入房间：房间码 + 昵称 + 是否记住下次自动加入。
/// 加进去才协同；不加也照样在线（中继那边看得到人）。
#[tauri::command]
pub fn join_companion(
    app: AppHandle,
    hub: State<'_, Hub>,
    room: String,
    nickname: String,
    auto_join: bool,
) -> Result<CompanionView, String> {
    let mut next = hub.config.lock().unwrap().clone();
    next.room = room.trim().to_owned();
    if next.room.is_empty() {
        return Err("房间码不能为空".into());
    }
    next.nickname = nickname.trim().to_owned();
    next.auto_join = auto_join;
    // 先落盘、再改「在不在房间」、最后只重连一次 —— 否则会先以大厅身份连一遍。
    apply_companion(&app, &hub, next, false)?;
    *hub.joined.lock().unwrap() = true;
    restart(&app);
    Ok(hub.view())
}

/// 退出房间：不再和这间房协同，但**不断线** —— 只是从房间里退到「在线」。
/// 房间码和「自动加入」的勾选都留着，方便再点回去。
#[tauri::command]
pub fn leave_companion(app: AppHandle, hub: State<'_, Hub>) -> Result<CompanionView, String> {
    *hub.joined.lock().unwrap() = false;
    restart(&app);
    Ok(hub.view())
}

/// 只改「下次自动加入」，不断线。
#[tauri::command]
pub fn set_companion_auto_join(
    app: AppHandle,
    hub: State<'_, Hub>,
    auto_join: bool,
) -> Result<CompanionView, String> {
    let mut next = hub.config.lock().unwrap().clone();
    next.auto_join = auto_join;
    apply_companion(&app, &hub, next, false)
}

/// 自动记住输入框里的房间码 / 昵称：只落盘，不重连、不影响当前已连上的会话
/// （会话身份是 `restart` 时拍下的快照，草稿随便改，断线重连也不会被带进别的房间）。
#[tauri::command]
pub fn save_companion_draft(
    app: AppHandle,
    hub: State<'_, Hub>,
    room: String,
    nickname: String,
) -> Result<(), String> {
    let mut next = hub.config.lock().unwrap().clone();
    next.room = room.trim().to_owned();
    next.nickname = nickname.trim().to_owned();
    apply_companion(&app, &hub, next, false)?;
    Ok(())
}

/// 长待机状态。`elapsed_ms` 为 None 表示不再待机。
///
/// 和 `send_companion_anim` 分开：待机是状态，不是动作。协议里传的是
/// 「这段待机已经持续多久」，对端按自己的规则决定用什么动作来演。
#[tauri::command]
pub fn set_companion_idle(app: AppHandle, elapsed_ms: Option<u64>) -> Result<(), String> {
    let Some(hub) = app.try_state::<Hub>() else {
        return Ok(());
    };
    // 按 elapsed 回推起始时刻：对端拿到的 elapsedMs 才和真实「已经待机多久」一致。
    *hub.my_idle.lock().unwrap() = elapsed_ms.map(|elapsed| {
        let elapsed = std::time::Duration::from_millis(elapsed.min(86_400_000));
        std::time::Instant::now().checked_sub(elapsed).unwrap_or_else(std::time::Instant::now)
    });
    // 不用独立帧：state 里带 idle 就够了，广播一次让在场的人收到，
    // 中继也会把它存成「最后一帧 state」，新人进房间直接补上。
    broadcast_state(&app);
    Ok(())
}

/// 主窗耳机可见状态变化：是否戴着 + 型号 + 配色（空串 = 按角色默认/该型号无配色）。
/// 状态机在主窗前端（待机/退场等会先摘下），这里只记下来并广播 state；
/// 对端窗口据此播放戴/摘过渡、按同型号绘制，中继也会把最新 state 留给后进房间的人。
#[tauri::command]
pub fn set_companion_headphones(
    app: AppHandle,
    on: bool,
    color: String,
    model: String,
) -> Result<(), String> {
    let Some(hub) = app.try_state::<Hub>() else {
        return Ok(());
    };
    let next = HeadphonesView {
        on,
        color: color.chars().take(16).collect(),
        model: model.chars().take(16).collect(),
    };
    {
        let mut current = hub.my_headphones.lock().unwrap();
        if current.as_ref() == Some(&next) {
            return Ok(());
        }
        *current = Some(next);
    }
    broadcast_state(&app);
    Ok(())
}

/// 主窗听歌状态变化（戴着耳机正在放音乐）：对端窗口据此摇摆并画音符。
/// 状态机在主窗前端（媒体监听），这里只记下来并广播 state；
/// 中继会把最新 state 留给后进房间的人，新进房间的人也能看到对方在听歌。
#[tauri::command]
pub fn set_companion_music(app: AppHandle, playing: bool) -> Result<(), String> {
    let Some(hub) = app.try_state::<Hub>() else {
        return Ok(());
    };
    {
        let mut current = hub.my_music.lock().unwrap();
        if *current == Some(playing) {
            return Ok(());
        }
        *current = Some(playing);
    }
    broadcast_state(&app);
    Ok(())
}

/// 动画名是否合法：和中继 protocol.js 的 ACTION_ID 完全一致
/// （`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`），两边规则漂移会出现「本地发得出去、
/// 中继当未知动作丢掉」的静默丢帧。
fn valid_anim_kind(kind: &str) -> bool {
    if kind.is_empty() || kind.len() > 64 {
        return false;
    }
    let mut bytes = kind.bytes();
    match bytes.next() {
        Some(first) if first.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// 摸鱼、睡觉、进场、离场，以及外部角色包的时间线动作（action id 直接当 kind）。
/// 只在起止时各发一次。
#[tauri::command]
pub fn send_companion_anim(
    app: AppHandle,
    hub: State<'_, Hub>,
    kind: String,
    on: bool,
    ms: Option<u64>,
) -> Result<(), String> {
    // 不在这里维护白名单：调用方是引擎的 onAnim 回调，kind 已经被 isPlayableKind
    // 筛过；外部角色包的动作 id 由校验器保证是安全标识符。这里只做和中继一致的
    // 格式校验，不合法的直接拒绝，不发出去让中继静默丢帧。
    if kind.len() > 64 {
        return Err("动画名过长".into());
    }
    if !valid_anim_kind(&kind) {
        return Err("动画名不合法".into());
    }
    hub.send_anim(&app, &kind, on, ms.map(|v| v.min(60_000)))
}

#[cfg(test)]
mod tests {
    use super::valid_anim_kind;

    #[test]
    fn anim_kind_matches_relay_identifier_rule() {
        for ok in ["fishing", "entrance", "exit", "nod", "hold_pose", "sway-2", "a"] {
            assert!(valid_anim_kind(ok), "{ok}");
        }
        for bad in ["", "-bad", "_bad", "a b", "a.b", "中文", &"a".repeat(65)] {
            assert!(!valid_anim_kind(bad), "{bad}");
        }
        assert!(valid_anim_kind(&"a".repeat(64)));
    }
}

/// 揉头 / 捏脸的连续手势。拖拽时前端大约 30 Hz 调一次。
#[tauri::command]
pub fn send_companion_touch(
    hub: State<'_, Hub>,
    target: String,
    kind: String,
    x: f64,
    y: f64,
    on: bool,
    to: Option<String>,
) -> Result<(), String> {
    if !matches!(kind.as_str(), "rub" | "pinch") {
        return Err("不认识的手势".into());
    }
    if !matches!(target.as_str(), "self" | "peer") {
        return Err("不认识的目标".into());
    }
    // 偏移量本来就只会落在 ±78 以内，超出说明数据不对，别让它把对端画面拉飞。
    let x = if x.is_finite() { x.clamp(-200.0, 200.0) } else { 0.0 };
    let y = if y.is_finite() { y.clamp(-200.0, 200.0) } else { 0.0 };
    // to 只接受房间里真有的人，防止前端传个乱七八糟的 id 出去。
    let to = to.filter(|id| hub.peers.lock().unwrap().iter().any(|p| &p.id == id));
    hub.send_touch(&target, &kind, x, y, on, to.as_deref())
}
