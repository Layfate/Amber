//! Notes are plain .md (or .txt) files in the notes folder. Images pasted or dropped
//! into a note live in <notes>/assets and are referenced as ![](assets/<file>), so
//! agents see them as ordinary files.

use crate::AppState;
use regex::Regex;
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::sync::LazyLock;
use std::time::{Duration, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

type Res<T> = Result<T, String>;
fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

static UNSAFE_CHARS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[<>:"/\\|?*\x00-\x1f]"#).unwrap());
static IMG_MD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").unwrap());
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];

pub fn safe_name(n: &str) -> String {
    let s: String = UNSAFE_CHARS.replace_all(n, "").trim().chars().take(120).collect();
    let s = s.trim().to_string();
    if s.is_empty() { "Untitled".into() } else { s }
}

fn notes_dir(state: &AppState) -> PathBuf {
    PathBuf::from(&state.settings.lock().unwrap().notes_dir)
}

fn note_path(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{}.md", safe_name(name)))
}

/// The note's file on disk: the .md, or a .txt with the same name.
fn existing_note(dir: &Path, name: &str) -> PathBuf {
    let md = note_path(dir, name);
    if md.exists() {
        return md;
    }
    let txt = md.with_extension("txt");
    if txt.exists() { txt } else { md }
}

fn unique_name(dir: &Path, base: &str) -> String {
    let base = safe_name(base);
    let mut name = base.clone();
    let mut i = 2;
    while note_path(dir, &name).exists() || note_path(dir, &name).with_extension("txt").exists() {
        name = format!("{base} {i}");
        i += 1;
    }
    name
}

/// Resolve a path relative to the notes folder, refusing anything that leaves it.
pub fn asset_abs(dir: &Path, rel: &str) -> Res<PathBuf> {
    let rel = Path::new(rel);
    if rel.is_absolute() || rel.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err("path outside notes folder".into());
    }
    Ok(dir.join(rel))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInfo {
    name: String,
    file: String,
    mtime: f64,
    /// File size in bytes.
    size: u64,
    preview: String,
}

fn preview_of(p: &Path) -> String {
    let mut buf = Vec::with_capacity(1600);
    if let Ok(f) = fs::File::open(p) {
        let _ = f.take(1600).read_to_end(&mut buf);
    }
    let text: String = String::from_utf8_lossy(&buf).chars().take(400).collect();
    let text = IMG_MD.replace_all(&text, "[image]");
    let text = SPACES.replace_all(&text, " ");
    text.trim().chars().take(160).collect()
}

#[tauri::command]
pub fn notes_list(state: State<AppState>) -> Res<Vec<NoteInfo>> {
    let dir = notes_dir(&state);
    let mut out: Vec<NoteInfo> = fs::read_dir(&dir)
        .map_err(err)?
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_string_lossy().into_owned();
            let lower = file.to_lowercase();
            let stem_len = if lower.ends_with(".md") { file.len() - 3 } else if lower.ends_with(".txt") { file.len() - 4 } else { return None };
            let meta = e.metadata().ok().filter(|m| m.is_file())?;
            let mtime = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs_f64() * 1000.0;
            Some(NoteInfo { name: file[..stem_len].to_string(), preview: preview_of(&e.path()), file, mtime, size: meta.len() })
        })
        .collect();
    out.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    Ok(out)
}

#[tauri::command]
pub fn notes_read(state: State<AppState>, name: String) -> Res<String> {
    let p = existing_note(&notes_dir(&state), &name);
    if !p.exists() {
        return Ok(String::new());
    }
    let bytes = fs::read(&p).map_err(err)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub fn notes_write(state: State<AppState>, name: String, content: String) -> Res<bool> {
    fs::write(existing_note(&notes_dir(&state), &name), content).map_err(err)?;
    Ok(true)
}

#[tauri::command]
pub fn notes_create(state: State<AppState>, base: Option<String>) -> Res<String> {
    let dir = notes_dir(&state);
    let name = unique_name(&dir, base.as_deref().unwrap_or("Untitled"));
    fs::write(note_path(&dir, &name), "").map_err(err)?;
    Ok(name)
}

#[tauri::command]
pub fn notes_rename(state: State<AppState>, old_name: String, new_name: String) -> Res<String> {
    let dir = notes_dir(&state);
    let target = safe_name(&new_name);
    if target == old_name {
        return Ok(old_name);
    }
    let from = existing_note(&dir, &old_name);
    // A case-only rename is the same file on Windows and macOS: rename in place.
    let name = if target.to_lowercase() == old_name.to_lowercase() { target } else { unique_name(&dir, &target) };
    let ext = from.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|| "md".into());
    fs::rename(&from, dir.join(format!("{name}.{ext}"))).map_err(err)?;
    Ok(name)
}

#[tauri::command]
pub fn notes_delete(state: State<AppState>, name: String) -> Res<bool> {
    let p = existing_note(&notes_dir(&state), &name);
    if trash::delete(&p).is_err() {
        fs::remove_file(&p).map_err(err)?;
    }
    Ok(true)
}

#[tauri::command]
pub fn notes_path(state: State<AppState>, name: String) -> String {
    existing_note(&notes_dir(&state), &name).to_string_lossy().into_owned()
}

fn image_file_name(dir: &Path, note: &str, ext: &str) -> PathBuf {
    let slug: String = safe_name(if note.is_empty() { "note" } else { note })
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .to_lowercase()
        .chars()
        .take(40)
        .collect();
    let slug = if slug.is_empty() { "note".to_string() } else { slug };
    let stamp = chrono::Local::now().format("%Y%m%d%H%M%S");
    let mut file = dir.join(format!("{slug}-{stamp}.{ext}"));
    let mut i = 2;
    while file.exists() {
        file = dir.join(format!("{slug}-{stamp}-{i}.{ext}"));
        i += 1;
    }
    file
}

fn clean_ext(ext: &str) -> String {
    let e = ext.to_lowercase().replace("jpeg", "jpg").replace("svg+xml", "svg");
    if IMAGE_EXTS.contains(&e.as_str()) { e } else { "png".into() }
}

fn header(req: &Request, key: &str) -> String {
    let raw = req.headers().get(key).and_then(|v| v.to_str().ok()).unwrap_or("");
    percent_encoding::percent_decode_str(raw).decode_utf8_lossy().into_owned()
}

/// Save pasted image bytes (sent as the raw request body) into <notes>/assets.
#[tauri::command]
pub fn notes_save_image(state: State<AppState>, request: Request) -> Res<String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("expected image bytes".into()) };
    let note = header(&request, "x-note");
    let ext = clean_ext(&header(&request, "x-ext"));
    let dir = notes_dir(&state).join("assets");
    fs::create_dir_all(&dir).map_err(err)?;
    let file = image_file_name(&dir, &note, &ext);
    fs::write(&file, bytes).map_err(err)?;
    Ok(format!("assets/{}", file.file_name().unwrap().to_string_lossy()))
}

/// Copy an image file dropped onto the editor into <notes>/assets.
#[tauri::command]
pub fn notes_import_image(state: State<AppState>, note: String, path: String) -> Res<String> {
    let src = PathBuf::from(&path);
    let ext = clean_ext(&src.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default());
    let dir = notes_dir(&state).join("assets");
    fs::create_dir_all(&dir).map_err(err)?;
    let file = image_file_name(&dir, &note, &ext);
    fs::copy(&src, &file).map_err(err)?;
    Ok(format!("assets/{}", file.file_name().unwrap().to_string_lossy()))
}

#[tauri::command]
pub fn notes_asset_path(state: State<AppState>, rel: String) -> Res<String> {
    Ok(asset_abs(&notes_dir(&state), &rel)?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn notes_show_asset(app: AppHandle, state: State<AppState>, rel: String) -> Res<()> {
    app.opener().reveal_item_in_dir(asset_abs(&notes_dir(&state), &rel)?).map_err(err)
}

#[tauri::command]
pub fn notes_open_asset(app: AppHandle, state: State<AppState>, rel: String) -> Res<()> {
    let p = asset_abs(&notes_dir(&state), &rel)?;
    app.opener().open_path(p.to_string_lossy(), None::<&str>).map_err(err)
}

#[tauri::command]
pub fn notes_open_folder(app: AppHandle, state: State<AppState>) -> Res<()> {
    app.opener().open_path(notes_dir(&state).to_string_lossy(), None::<&str>).map_err(err)
}

/* ------------------------------------------------------------------ watcher */

/// Watch the notes folder; agents edit note files directly and the page follows.
pub fn watch(app: &AppHandle) {
    let state = app.state::<AppState>();
    let dir = notes_dir(&state);
    let (tx, rx) = mpsc::channel::<()>();
    let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if res.is_ok() {
            let _ = tx.send(());
        }
    });
    let Ok(mut watcher) = watcher else { return };
    use notify::Watcher;
    if watcher.watch(&dir, notify::RecursiveMode::NonRecursive).is_err() {
        return;
    }
    // Replacing the old watcher drops its sender, which ends the old debounce thread.
    *state.watcher.lock().unwrap() = Some(watcher);

    let app = app.clone();
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            // Coalesce bursts (an editor save is often several events).
            while rx.recv_timeout(Duration::from_millis(150)).is_ok() {}
            let _ = app.emit("notes-changed", ());
        }
    });
}

/* ------------------------------------------------------- note:// protocol */

fn mime_of(p: &Path) -> &'static str {
    match p.extension().map(|e| e.to_string_lossy().to_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

/// Serves images referenced by notes: note://localhost/<path relative to the notes folder>.
pub fn protocol(app: &AppHandle, req: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let state = app.state::<AppState>();
    let rel = percent_encoding::percent_decode_str(req.uri().path().trim_start_matches('/'))
        .decode_utf8_lossy()
        .into_owned();
    let found = asset_abs(&notes_dir(&state), &rel).ok().and_then(|p| fs::read(&p).ok().map(|b| (p, b)));
    let builder = tauri::http::Response::builder().header("Cache-Control", "no-cache");
    match found {
        Some((p, bytes)) => builder.header("Content-Type", mime_of(&p)).status(200).body(bytes),
        None => builder.status(404).body(Vec::new()),
    }
    .unwrap()
}
