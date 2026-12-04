//! OS integrations - reveal a project in the system file manager or a terminal,
//! open a URL in the default browser, or restart PADE.

use crate::util;
use crate::util::off_worker;
use crate::util::validated::{checked_text, PathText, Refusal};
use std::path::Path;
use std::process::Command;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// Restart the process so launch-only preferences, including `WebView2` browser
/// arguments, take effect. The normal exit event still tears down child PTYs.
#[tauri::command]
pub(crate) fn restart(app: AppHandle) {
    app.request_restart();
}

/// Open a URL in the default browser.
///
/// Hands the URL to the platform opener (`ShellExecute` / `open` / `xdg-open`) via
/// the Tauri opener plugin, which passes it through untouched. Shelling out to
/// `cmd /C start` instead would let a `&` in the URL - every OAuth sign-in link
/// has several (`?code=true&client_id=…`) - split it into commands, so the browser
/// only ever received the URL up to the first `&`.
#[tauri::command]
pub(crate) async fn open_url(app: AppHandle, url: WebUrl) -> Result<(), String> {
    off_worker(move || {
        app.opener()
            .open_url(String::from(url), None::<&str>)
            .map_err(|error| error.to_string())
    })
    .await
}

/// The only URL prefixes [`open_url`] hands to the OS.
const WEB_URL_SCHEMES: [&str; 2] = ["https://", "http://"];

/// This is the one seam that hands a string to the OS, so anything that isn't a
/// plain web URL is refused (no `file:`, `javascript:`, custom handlers, etc.).
fn check_web_url(url: &str) -> Result<(), Refusal> {
    let is_web_url = WEB_URL_SCHEMES.iter().any(|scheme| url.starts_with(scheme));
    if !is_web_url {
        return Err(Refusal::ForbiddenCharacter);
    }
    Ok(())
}

checked_text!(
    /// An http(s) URL, passed on exactly as written.
    #[derive(Debug, Clone)]
    WebUrl,
    check_web_url
);

/// The platform file manager's launcher: Explorer, Finder (via `open`), or the
/// desktop's default through `xdg-open`.
const FILE_MANAGER: &str = if cfg!(windows) {
    "explorer"
} else if cfg!(target_os = "macos") {
    "open"
} else {
    "xdg-open"
};

/// Open `path` in the platform file manager.
#[tauri::command]
pub(crate) async fn open_in_explorer(path: PathText) -> Result<(), String> {
    off_worker(move || {
        Command::new(FILE_MANAGER)
            .arg(path.as_str())
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    })
    .await
}

/// Show `path` selected in the platform file manager without opening it - the
/// safe way to surface a binary, since an `.exe` handed to Explorer would run.
#[tauri::command]
pub(crate) async fn reveal_in_explorer(path: PathText) -> Result<(), String> {
    off_worker(move || {
        let target = Path::new(path.as_str());
        if !target.exists() {
            return Err(format!("{path} no longer exists"));
        }
        reveal_command(target)
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string())
    })
    .await
}

#[cfg(windows)]
fn reveal_command(target: &Path) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = util::command(FILE_MANAGER);
    // Explorer parses `/select,` itself and wants the path quoted after the
    // comma, which std's argument quoting cannot express - hence the raw arg.
    // It also rejects forward slashes there.
    let windows_path = target.display().to_string().replace('/', "\\");
    command.raw_arg(format!("/select,\"{windows_path}\""));
    command
}

#[cfg(target_os = "macos")]
fn reveal_command(target: &Path) -> Command {
    let mut command = util::command(FILE_MANAGER);
    command.arg("-R").arg(target);
    command
}

/// Linux file managers share no "select this file" flag, so open its folder.
#[cfg(all(unix, not(target_os = "macos")))]
fn reveal_command(target: &Path) -> Command {
    let mut command = util::command(FILE_MANAGER);
    command.arg(target.parent().unwrap_or(target));
    command
}

/// Open a terminal rooted at `path`. Prefers Windows Terminal, falling back to
/// the classic console; Terminal.app on macOS; `x-terminal-emulator` on Linux.
#[tauri::command]
pub(crate) async fn open_in_terminal(path: PathText) -> Result<(), String> {
    off_worker(move || {
        let directory = std::fs::canonicalize(path.as_str()).map_err(|error| error.to_string())?;
        if !directory.is_dir() {
            return Err("terminal path must be an existing directory".into());
        }
        let spawn = if cfg!(windows) {
            Command::new("wt")
                .arg("-d")
                .arg(&directory)
                .spawn()
                .or_else(|_| {
                    Command::new("cmd")
                        .arg("/K")
                        .current_dir(&directory)
                        .spawn()
                })
        } else if cfg!(target_os = "macos") {
            Command::new("open")
                .args(["-a", "Terminal"])
                .arg(&directory)
                .spawn()
        } else {
            Command::new("x-terminal-emulator")
                .current_dir(&directory)
                .spawn()
        };
        spawn.map(|_| ()).map_err(|error| error.to_string())
    })
    .await
}
