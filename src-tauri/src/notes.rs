//! Notes are plain .md (or .txt) files in the notes folder. Images pasted or dropped
//! into a note live in <notes>/assets and are referenced as ![](assets/<file>), so
//! agents see them as ordinary files.
//!
//! Notes link to each other with [[Note name]] (also [[Note name|label]] and
//! [[Note name#heading]]). The list reports each note's links so the UI can show
//! backlinks and draw them in the galaxy view, and renaming a note rewrites the
//! links that point at it.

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
/// [[target]], [[target#heading]], [[target|label]]: group 1 is the target, group 2 the rest.
static LINK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[\[([^\[\]\n|#]+)((?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?)\]\]").unwrap());
/// Notes bigger than this are skipped when reading links and searching.
const MAX_SCAN: u64 = 4 * 1024 * 1024;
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
    /// Notes this one links to with [[...]], as written, each once.
    links: Vec<String>,
}

/// Is this a note file (.md or .txt)? Returns the name without the extension.
fn note_stem(file: &str) -> Option<&str> {
    let lower = file.to_lowercase();
    if lower.ends_with(".md") { Some(&file[..file.len() - 3]) } else if lower.ends_with(".txt") { Some(&file[..file.len() - 4]) } else { None }
}

fn read_text(p: &Path, size: u64) -> Option<String> {
    if size > MAX_SCAN {
        return None;
    }
    fs::read(p).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}

pub fn links_in(text: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    LINK.captures_iter(text)
        .map(|c| c[1].trim().to_string())
        .filter(|t| !t.is_empty() && seen.insert(t.to_lowercase()))
        .collect()
}

/// Point every [[old]] link at `new` instead, keeping any #heading and |label.
pub fn relink(text: &str, old: &str, new: &str) -> Option<String> {
    let old = old.to_lowercase();
    let mut changed = false;
    let out = LINK.replace_all(text, |c: &regex::Captures| {
        if c[1].trim().to_lowercase() == old {
            changed = true;
            format!("[[{new}{}]]", &c[2])
        } else {
            c[0].to_string()
        }
    });
    changed.then(|| out.into_owned())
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
            let name = note_stem(&file)?.to_string();
            let meta = e.metadata().ok().filter(|m| m.is_file())?;
            let mtime = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs_f64() * 1000.0;
            let links = read_text(&e.path(), meta.len()).map(|t| links_in(&t)).unwrap_or_default();
            Some(NoteInfo { name, preview: preview_of(&e.path()), file, mtime, size: meta.len(), links })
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Renamed {
    name: String,
    /// How many notes had [[links]] to the old name rewritten.
    relinked: usize,
}

#[tauri::command]
pub fn notes_rename(state: State<AppState>, old_name: String, new_name: String) -> Res<Renamed> {
    let dir = notes_dir(&state);
    let target = safe_name(&new_name);
    if target == old_name {
        return Ok(Renamed { name: old_name, relinked: 0 });
    }
    let from = existing_note(&dir, &old_name);
    // A case-only rename is the same file on Windows and macOS: rename in place.
    let name = if target.to_lowercase() == old_name.to_lowercase() { target } else { unique_name(&dir, &target) };
    let ext = from.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|| "md".into());
    fs::rename(&from, dir.join(format!("{name}.{ext}"))).map_err(err)?;
    let relinked = relink_all(&dir, &old_name, &name);
    Ok(Renamed { name, relinked })
}

/// Rewrite [[old]] links in every note. A note that can't be read or written is left as it was.
fn relink_all(dir: &Path, old: &str, new: &str) -> usize {
    let Ok(entries) = fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .filter(|e| note_stem(&e.file_name().to_string_lossy()).is_some())
        .filter(|e| {
            let size = e.metadata().map(|m| m.len()).unwrap_or(u64::MAX);
            let Some(text) = read_text(&e.path(), size) else { return false };
            match relink(&text, old, new) {
                Some(out) => fs::write(e.path(), out).is_ok(),
                None => false,
            }
        })
        .count()
}

#[derive(Serialize)]
pub struct Snippet {
    /// 1-based line number.
    line: usize,
    text: String,
}

#[derive(Serialize)]
pub struct SearchHit {
    name: String,
    /// Matches in the note (in its text, not counting image lines).
    count: usize,
    /// Up to three matching lines.
    snippets: Vec<Snippet>,
}

/// Cut a long line down to about `width` characters around the match at char index `at`.
fn snippet_around(line: &str, at: usize, len: usize, width: usize) -> String {
    let chars: Vec<char> = line.trim_end().chars().collect();
    if chars.len() <= width {
        return chars.iter().collect::<String>().trim_start().to_string();
    }
    let start = at.saturating_sub(width.saturating_sub(len) / 3).min(chars.len().saturating_sub(width));
    let end = (start + width).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    if start > 0 { s = format!("…{}", s.trim_start()); }
    if end < chars.len() { s.push('…'); }
    s
}

/// Search the text of every note, case-insensitively. Notes with the most matches come first.
#[tauri::command]
pub fn notes_search(state: State<AppState>, query: String) -> Res<Vec<SearchHit>> {
    search_dir(&notes_dir(&state), &query)
}

fn search_dir(dir: &Path, query: &str) -> Res<Vec<SearchHit>> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let nlen = needle.chars().count();
    let mut hits: Vec<SearchHit> = fs::read_dir(dir)
        .map_err(err)?
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_string_lossy().into_owned();
            let name = note_stem(&file)?.to_string();
            let size = e.metadata().ok().filter(|m| m.is_file())?.len();
            let text = read_text(&e.path(), size)?;
            let (mut count, mut snippets) = (0, Vec::new());
            for (i, line) in text.lines().enumerate() {
                if IMG_MD.is_match(line) && IMG_MD.replace_all(line, "").trim().is_empty() {
                    continue;   // an image line: its path isn't text the user wrote
                }
                let hay = line.to_lowercase();
                let n = hay.matches(&needle).count();
                if n == 0 {
                    continue;
                }
                count += n;
                if snippets.len() < 3 {
                    let at = hay.find(&needle).map(|b| hay[..b].chars().count()).unwrap_or(0);
                    snippets.push(Snippet { line: i + 1, text: snippet_around(line, at, nlen, 110) });
                }
            }
            (count > 0).then_some(SearchHit { name, count, snippets })
        })
        .collect();
    hits.sort_by_key(|h| std::cmp::Reverse(h.count));
    Ok(hits)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_links_once_each() {
        let t = "See [[Trip to Kyoto]] and [[trip to kyoto|the trip]], [[Ideas#Later]], [[ ]] and [not a link].";
        assert_eq!(links_in(t), vec!["Trip to Kyoto", "Ideas"]);
    }

    #[test]
    fn relinks_keeping_heading_and_label() {
        let t = "[[Old]] [[old|label]] [[Old#Part]] [[Other]]";
        assert_eq!(relink(t, "Old", "New").unwrap(), "[[New]] [[New|label]] [[New#Part]] [[Other]]");
        assert!(relink("[[Other]]", "Old", "New").is_none());
    }

    fn temp_notes(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("amber-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn searches_note_text_but_not_image_paths() {
        let dir = temp_notes("search");
        fs::write(dir.join("Trip.md"), "Kyoto in spring
![kyoto](assets/kyoto.png)
Temples of KYOTO").unwrap();
        fs::write(dir.join("Other.txt"), "nothing here").unwrap();
        fs::write(dir.join("image.png"), "kyoto").unwrap();
        let hits = search_dir(&dir, " kyoto ").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].name.as_str(), hits[0].count), ("Trip", 2));
        assert_eq!(hits[0].snippets.iter().map(|s| s.line).collect::<Vec<_>>(), vec![1, 3]);
        assert!(search_dir(&dir, "  ").unwrap().is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rename_rewrites_links_in_every_note() {
        let dir = temp_notes("relink");
        fs::write(dir.join("A.md"), "see [[Old name]] and [[old name|it]]").unwrap();
        fs::write(dir.join("B.md"), "no links").unwrap();
        assert_eq!(relink_all(&dir, "Old name", "New name"), 1);
        assert_eq!(fs::read_to_string(dir.join("A.md")).unwrap(), "see [[New name]] and [[New name|it]]");
        assert_eq!(fs::read_to_string(dir.join("B.md")).unwrap(), "no links");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn snippet_keeps_the_match_visible() {
        let line = format!("{}needle{}", "a".repeat(200), "b".repeat(200));
        let s = snippet_around(&line, 200, 6, 60);
        assert!(s.contains("needle") && s.starts_with('…') && s.ends_with('…'));
    }
}
