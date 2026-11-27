//! Clipboard access for the terminal's smart paste and for copying note images.
//! One long-lived `arboard::Clipboard`: on Linux the owner must stay alive to serve
//! what it copied.

use crate::AppState;
use serde::Serialize;
use std::borrow::Cow;
use std::path::PathBuf;
use tauri::State;

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Payload {
    Files { paths: Vec<String> },
    Text { text: String },
    Image { #[serde(skip_serializing_if = "Option::is_none")] path: Option<String> },
    Empty,
}

fn with_clipboard<T>(state: &AppState, f: impl FnOnce(&mut arboard::Clipboard) -> Result<T, String>) -> Result<T, String> {
    let mut guard = state.clipboard.lock().unwrap();
    if guard.is_none() {
        *guard = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
    }
    f(guard.as_mut().unwrap())
}

/// What a paste in the terminal should insert: file paths, text, or an image.
/// The image is saved to a temporary PNG when the receiving tab needs a path.
#[tauri::command]
pub fn clipboard_payload(state: State<AppState>, save_image: Option<bool>) -> Result<Payload, String> {
    with_clipboard(&state, |cb| {
        // Files copied in Explorer / Finder / a file manager.
        if let Ok(files) = cb.get().file_list() {
            let paths: Vec<String> = files.iter().map(|p| p.to_string_lossy().into_owned()).collect();
            if !paths.is_empty() {
                return Ok(Payload::Files { paths });
            }
        }
        if let Ok(text) = cb.get_text() {
            if !text.is_empty() {
                return Ok(Payload::Text { text });
            }
        }
        let Ok(img) = cb.get_image() else { return Ok(Payload::Empty) };
        if !save_image.unwrap_or(false) {
            return Ok(Payload::Image { path: None });
        }
        let buf = image::RgbaImage::from_raw(img.width as u32, img.height as u32, img.bytes.into_owned())
            .ok_or("clipboard image has an unexpected size")?;
        let dir = std::env::temp_dir().join("amber-paste");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(format!("paste-{}.png", chrono::Local::now().format("%Y-%m-%dT%H-%M-%S-%3f")));
        buf.save(&file).map_err(|e| e.to_string())?;
        Ok(Payload::Image { path: Some(file.to_string_lossy().into_owned()) })
    })
}

#[tauri::command]
pub fn clipboard_write(state: State<AppState>, text: String) -> Result<(), String> {
    with_clipboard(&state, |cb| cb.set_text(text).map_err(|e| e.to_string()))
}

/// Copy an image from the notes folder to the clipboard (as a bitmap every app accepts).
#[tauri::command]
pub fn clipboard_write_image(state: State<AppState>, rel: String) -> Result<(), String> {
    let dir = PathBuf::from(&state.settings.lock().unwrap().notes_dir);
    let path = crate::notes::asset_abs(&dir, &rel)?;
    let img = image::open(&path).map_err(|_| "could not read image".to_string())?.to_rgba8();
    let (w, h) = img.dimensions();
    let data = arboard::ImageData { width: w as usize, height: h as usize, bytes: Cow::Owned(img.into_raw()) };
    with_clipboard(&state, |cb| cb.set_image(data).map_err(|e| e.to_string()))
}
