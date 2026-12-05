// Amber: a notepad with AI agent terminals. Tauri 2 back end.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clipboard;
mod notes;
mod settings;
mod terminal;

use serde_json::{json, Value};
use settings::{Settings, Store};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::window::Color;
use tauri::{AppHandle, Manager, RunEvent, State, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    pub settings: Mutex<Settings>,
    store: Mutex<Option<Store>>,
    pub watcher: Mutex<Option<notify::RecommendedWatcher>>,
    pub terms: Arc<terminal::Terms>,
    pub clipboard: Mutex<Option<arboard::Clipboard>>,
    smoke: bool,
}

/* -------------------------------------------------------------------- theme */

const DARK_BG: Color = Color(0x0e, 0x0f, 0x11, 0xff);
const LIGHT_BG: Color = Color(0xf4, 0xf3, 0xf0, 0xff);

fn theme_of(name: &str) -> Option<Theme> {
    match name {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None, // follow the system
    }
}

fn is_dark(win: &WebviewWindow, name: &str) -> bool {
    match name {
        "dark" => true,
        "light" => false,
        _ => win.theme().map(|t| t == Theme::Dark).unwrap_or(true),
    }
}

/// Window chrome (native theme + the colour shown behind the page) follows the setting.
fn apply_theme(win: &WebviewWindow, name: &str) {
    let _ = win.set_theme(theme_of(name));
    let _ = win.set_background_color(Some(if is_dark(win, name) { DARK_BG } else { LIGHT_BG }));
}

/* ----------------------------------------------------------------- settings */

fn platform() -> &'static str {
    if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" }
}

fn settings_view(s: &Settings, smoke: bool) -> Value {
    let mut v = serde_json::to_value(s).unwrap_or(json!({}));
    v["platform"] = json!(platform());
    v["home"] = json!(terminal::home_dir().to_string_lossy());
    v["version"] = json!(env!("CARGO_PKG_VERSION"));
    v["smoke"] = json!(smoke);
    v
}

#[tauri::command]
fn settings_get(state: State<AppState>) -> Value {
    settings_view(&state.settings.lock().unwrap(), state.smoke)
}

#[tauri::command]
fn settings_set(app: AppHandle, state: State<AppState>, patch: Value) -> Value {
    let theme_changed = patch.get("theme").is_some();
    let (next, dir_changed) = {
        let mut s = state.settings.lock().unwrap();
        let next = settings::apply_patch(&s, patch);
        let dir_changed = next.notes_dir != s.notes_dir;
        *s = next.clone();
        (next, dir_changed)
    };
    if dir_changed {
        let _ = std::fs::create_dir_all(&next.notes_dir);
        notes::watch(&app);
    }
    if theme_changed {
        if let Some(win) = app.get_webview_window("main") {
            apply_theme(&win, &next.theme);
        }
    }
    if let Some(store) = state.store.lock().unwrap().as_mut() {
        store.save(&next);
    }
    settings_view(&next, state.smoke)
}

#[tauri::command]
async fn pick_folder(app: AppHandle, current: Option<String>) -> Option<String> {
    let mut dialog = app.dialog().file();
    if let Some(c) = current.filter(|c| std::path::Path::new(c).is_dir()) {
        dialog = dialog.set_directory(c);
    }
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    let picked = dialog.blocking_pick_folder()?;
    picked.into_path().ok().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn open_external(app: AppHandle, url: String) {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

#[tauri::command]
fn toggle_devtools(win: WebviewWindow) {
    if win.is_devtools_open() { win.close_devtools() } else { win.open_devtools() }
}

/// The page calls this once it has booted.
#[tauri::command]
fn app_ready(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
    }
}

/// `--smoke-test`: the page opens a terminal tab, runs a command through it the way a
/// user would (xterm.js → pty → xterm.js) and reports here.
#[tauri::command]
fn smoke_result(app: AppHandle, state: State<AppState>, ok: bool, message: String) {
    if state.smoke {
        finish_smoke(&app, ok, &message);
    }
}

fn finish_smoke(app: &AppHandle, ok: bool, msg: &str) {
    println!("[smoke] {}: {msg}", if ok { "PASS" } else { "FAIL" });
    app.state::<AppState>().terms.kill_all();
    app.exit(if ok { 0 } else { 1 });
}

/* ------------------------------------------------------------- environment */

/// Apps started from Finder or a Linux desktop launcher get a bare PATH, so CLIs
/// installed with Homebrew, nvm or `npm i -g` are missing. Ask the login shell once.
#[cfg(unix)]
fn load_login_shell_path() {
    use std::process::{Command, Stdio};
    let sh = terminal::user_shell();
    let mark = "__AMBER_PATH__";
    let child = Command::new(&sh)
        .args(["-ilc", &format!("printf '{mark}%s{mark}' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(child) = child else { return };
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    // A slow or broken shell profile must not hold up the app.
    if let Ok(Ok(out)) = rx.recv_timeout(Duration::from_secs(5)) {
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some(path) = text.split(mark).nth(1).filter(|p| !p.is_empty()) {
            std::env::set_var("PATH", path);
        }
    }
}

/* -------------------------------------------------------------------- main */

fn create_window(app: &AppHandle, theme: &str) -> tauri::Result<WebviewWindow> {
    let boot = format!("window.__AMBER_THEME__ = {};", json!(theme));
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Amber")
        .inner_size(1400.0, 860.0)
        .min_inner_size(760.0, 480.0)
        .center()
        .theme(theme_of(theme))
        .visible(false)
        .initialization_script(&boot);
    // macOS keeps its traffic lights over the page; elsewhere the page draws its own buttons.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 13.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    let win = builder.build()?;
    apply_theme(&win, theme);
    Ok(win)
}

fn main() {
    #[cfg(unix)]
    load_login_shell_path();
    // WebKitGTK's DMA-BUF renderer shows a blank window on some GPU drivers.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    let smoke = std::env::args().any(|a| a == "--smoke-test");

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            settings: Mutex::new(Settings::default()),
            store: Mutex::new(None),
            watcher: Mutex::new(None),
            terms: Arc::new(terminal::Terms::default()),
            clipboard: Mutex::new(None),
            smoke,
        })
        .register_uri_scheme_protocol("note", |ctx, req| notes::protocol(ctx.app_handle(), &req))
        .setup(move |app| {
            let handle = app.handle().clone();
            let (store, s) = Store::load(&handle);
            let theme = s.theme.clone();
            {
                let state = handle.state::<AppState>();
                *state.settings.lock().unwrap() = s;
                *state.store.lock().unwrap() = Some(store);
            }
            notes::watch(&handle);
            let win = create_window(&handle, &theme)?;

            // Show the window even if the page never reports in, so a broken page is visible.
            let w = win.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                let _ = w.show();
            });
            if smoke {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(60));
                    finish_smoke(&h, false, "timed out");
                });
            }
            Ok(())
        })
        // A reload starts a fresh page, so end the terminals the old page owned.
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                webview.app_handle().state::<AppState>().terms.kill_all();
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::ThemeChanged(_) = event {
                let app = window.app_handle();
                let theme = app.state::<AppState>().settings.lock().unwrap().theme.clone();
                if let Some(win) = app.get_webview_window(window.label()) {
                    let _ = win.set_background_color(Some(if is_dark(&win, &theme) { DARK_BG } else { LIGHT_BG }));
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            settings_get,
            settings_set,
            pick_folder,
            open_external,
            toggle_devtools,
            app_ready,
            smoke_result,
            notes::notes_list,
            notes::notes_read,
            notes::notes_write,
            notes::notes_create,
            notes::notes_rename,
            notes::notes_delete,
            notes::notes_path,
            notes::notes_search,
            notes::notes_save_image,
            notes::notes_import_image,
            notes::notes_asset_path,
            notes::notes_show_asset,
            notes::notes_open_asset,
            notes::notes_open_folder,
            terminal::term_create,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_kill,
            clipboard::clipboard_payload,
            clipboard::clipboard_write,
            clipboard::clipboard_write_image,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Amber");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<AppState>().terms.kill_all();
        }
    });
}
