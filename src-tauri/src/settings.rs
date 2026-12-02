//! Settings: a JSON file in the app's config folder. The OpenRouter key lives in the
//! OS credential store (Windows Credential Manager, macOS Keychain, Secret Service on
//! Linux); if that store isn't available it falls back to the settings file.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const KEYRING_SERVICE: &str = "com.amber.notes";
const KEYRING_USER: &str = "openrouter";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub notes_dir: String,
    /// Working directory for terminals (empty: the notes folder).
    pub cwd: String,
    /// Agents may run commands / edit files without asking. Off by default.
    pub full_access: bool,
    /// Set once the safe-mode default has been applied. Builds before 1.0.4 saved
    /// `fullAccess: true` for everyone, so those settings are moved to safe mode once.
    pub access_reviewed: bool,
    pub openrouter_key: String,
    pub openrouter_model: String,
    pub ollama_url: String,
    pub ollama_model: String,
    pub font_size: f64,
    /// "system" | "light" | "dark"
    pub theme: String,
    pub split: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sidebar_width: Option<f64>,
    /// Notes pinned to the top of the list, in their pinned order.
    pub pinned_notes: Vec<String>,
    /// The note list's hand-arranged order (used when note_sort is "custom").
    pub note_order: Vec<String>,
    /// "recent" | "name" | "custom"
    pub note_sort: String,
    /// Typeface of the note editor: "geist" | "inter" | "poppins" | "jetbrains-mono" | "ibm-plex-mono"
    pub note_font: String,
    /// Typeface of the terminals: "jetbrains-mono" | "cascadia-code" | "fira-code" | "geist-mono" | "ibm-plex-mono"
    pub term_font: String,
    /// The AI terminal panel is closed, for people who only use the notepad.
    pub term_hidden: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            notes_dir: String::new(),
            cwd: String::new(),
            full_access: false,
            access_reviewed: true,
            openrouter_key: String::new(),
            openrouter_model: "anthropic/claude-sonnet-4.5".into(),
            ollama_url: "http://localhost:11434".into(),
            ollama_model: "qwen2.5-coder:7b".into(),
            font_size: 13.0,
            theme: "system".into(),
            split: 0.5,
            sidebar_width: None,
            pinned_notes: Vec::new(),
            note_order: Vec::new(),
            note_sort: "recent".into(),
            note_font: "geist".into(),
            term_font: "jetbrains-mono".into(),
            term_hidden: false,
        }
    }
}

pub struct Store {
    file: PathBuf,
    /// Off with AMBER_DATA_DIR, so test runs never touch the real credential.
    use_keyring: bool,
    /// The key as last written to the credential store, so saves only touch it on change.
    stored_key: Option<String>,
}

fn keyring_entry() -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()
}

fn read_json(p: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(p).ok()?).ok()
}

impl Store {
    pub fn load(app: &AppHandle) -> (Store, Settings) {
        // AMBER_DATA_DIR keeps settings somewhere else (screenshots, tests).
        let custom = std::env::var_os("AMBER_DATA_DIR").map(PathBuf::from);
        let dir = custom.clone().unwrap_or_else(|| app.path().app_config_dir().expect("no config dir"));
        let file = dir.join("settings.json");

        // First run: pick up the settings the earlier Electron build of Amber saved.
        let raw = read_json(&file).or_else(|| {
            if custom.is_some() {
                return None;
            }
            let legacy = app.path().config_dir().ok()?.join("Amber").join("settings.json");
            read_json(&legacy)
        });

        let mut s: Settings = raw
            .and_then(|v| {
                let mut s: Settings = serde_json::from_value(v.clone()).ok()?;
                // Settings from before 1.0.4 have no accessReviewed: start them in safe mode.
                if v.get("accessReviewed").is_none() {
                    s.full_access = false;
                    s.access_reviewed = true;
                }
                Some(s)
            })
            .unwrap_or_default();

        // Electron's safeStorage blobs can't be read here; the key has to be entered again.
        if s.openrouter_key.starts_with("enc:") {
            s.openrouter_key.clear();
        }
        let mut stored_key = None;
        let use_keyring = custom.is_none();
        if use_keyring && s.openrouter_key.is_empty() {
            if let Some(k) = keyring_entry().and_then(|e| e.get_password().ok()) {
                s.openrouter_key = k.clone();
                stored_key = Some(k);
            }
        }

        if s.notes_dir.is_empty() {
            let docs = app
                .path()
                .document_dir()
                .or_else(|_| app.path().home_dir())
                .unwrap_or_else(|_| PathBuf::from("."));
            s.notes_dir = docs.join("Amber").to_string_lossy().into_owned();
        }
        let _ = fs::create_dir_all(&s.notes_dir);
        if !(6.0..=40.0).contains(&s.font_size) {
            s.font_size = 13.0;
        }

        let mut store = Store { file, use_keyring, stored_key };
        store.save(&s);
        (store, s)
    }

    pub fn save(&mut self, s: &Settings) {
        let mut out = s.clone();
        if self.use_keyring && self.stored_key.as_deref() != Some(s.openrouter_key.as_str()) {
            let ok = keyring_entry()
                .map(|e| {
                    if s.openrouter_key.is_empty() {
                        matches!(e.delete_credential(), Ok(()) | Err(keyring::Error::NoEntry))
                    } else {
                        e.set_password(&s.openrouter_key).is_ok()
                    }
                })
                .unwrap_or(false);
            if ok {
                self.stored_key = Some(s.openrouter_key.clone());
            }
        }
        if self.stored_key.as_deref() == Some(s.openrouter_key.as_str()) {
            out.openrouter_key.clear(); // safely in the credential store
        }
        if let Some(dir) = self.file.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_string_pretty(&out) {
            let _ = fs::write(&self.file, json);
        }
    }
}

/// Merge a partial update from the page into the settings.
pub fn apply_patch(s: &Settings, patch: Value) -> Settings {
    let mut v = serde_json::to_value(s).unwrap_or(Value::Null);
    if let (Value::Object(base), Value::Object(p)) = (&mut v, patch) {
        for (k, val) in p {
            base.insert(k, val);
        }
    }
    serde_json::from_value(v).unwrap_or_else(|_| s.clone())
}
