//! 推荐给朋友：复制邀请文案到系统剪贴板、在默认浏览器打开下载页。

use tauri::WebviewWindow;

/// 好友下载安装入口：中继公开下载页（列出最新版本三端安装包，下载走中继代理，国内不用访问 GitHub）。
pub const DOWNLOAD_URL: &str = "https://pet-companion-relay.app.workbuddy.host/download?sharecode=VCYXUQH3BT";

/// 复制文本到系统剪贴板。
///
/// macOS 走原生 NSPasteboard（WKWebView 的 Clipboard API 在自定义协议下不稳定）；
/// 其他平台返回 Err，由前端退回 `navigator.clipboard` / `execCommand('copy')`。
#[tauri::command]
pub fn copy_text(window: WebviewWindow, text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        crate::dock_menu::copy_text(&window, &text)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, text);
        Err("当前平台暂不提供原生剪贴板".into())
    }
}

/// 在默认浏览器里打开下载页（URL 固定为中继下载页，不接受前端传参）。
#[tauri::command]
pub fn open_download_page() -> Result<(), String> {
    open_url(DOWNLOAD_URL)
}

fn open_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(url).spawn();
    #[cfg(windows)]
    let result = std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn();
    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("xdg-open").arg(url).spawn();
    result
        .map(|_| ())
        .map_err(|error| format!("无法打开默认浏览器：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_url_points_to_relay_download_page() {
        assert_eq!(
            DOWNLOAD_URL,
            "https://pet-companion-relay.app.workbuddy.host/download?sharecode=VCYXUQH3BT"
        );
    }
}
