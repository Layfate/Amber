//! Pseudo-terminals for the agent tabs. Output goes to the page over a Tauri channel
//! as raw bytes (xterm.js decodes UTF-8 itself, so split characters are fine), and the
//! exit code follows on the same channel, so it always arrives after the last output.

use crate::settings::Settings;
use crate::AppState;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

pub const IS_WIN: bool = cfg!(windows);
pub const IS_MAC: bool = cfg!(target_os = "macos");

struct Term {
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

#[derive(Default)]
pub struct Terms {
    map: Mutex<HashMap<u32, Arc<Term>>>,
    next: AtomicU32,
}

impl Terms {
    fn get(&self, id: u32) -> Option<Arc<Term>> {
        self.map.lock().unwrap().get(&id).cloned()
    }
    /// End every terminal (window closed, or the page reloaded).
    pub fn kill_all(&self) {
        let all: Vec<_> = self.map.lock().unwrap().drain().map(|(_, t)| t).collect();
        for t in all {
            let _ = t.killer.lock().unwrap().kill();
        }
    }
}

pub fn user_shell() -> String {
    if IS_WIN {
        "powershell.exe".into()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| if IS_MAC { "/bin/zsh".into() } else { "/bin/bash".into() })
    }
}

struct Spec {
    file: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
}

impl Spec {
    fn new(file: impl Into<String>, args: &[&str]) -> Self {
        Spec { file: file.into(), args: args.iter().map(|s| s.to_string()).collect(), env: vec![] }
    }
}

/// Run a CLI inside an interactive shell so the tab stays usable after it exits,
/// and print an install hint when the CLI is missing.
fn cli_in_shell(bin: &str, args: &[&str], install_hint: &str) -> Spec {
    let full = std::iter::once(bin).chain(args.iter().copied()).collect::<Vec<_>>().join(" ");
    if IS_WIN {
        let script = format!(
            "if (Get-Command {bin} -ErrorAction SilentlyContinue) {{ {full} }} \
             else {{ Write-Host ''; Write-Host '  {bin} is not installed.' -ForegroundColor Yellow; \
             Write-Host '  Install it with:  {install_hint}' -ForegroundColor Cyan; Write-Host '' }}"
        );
        return Spec::new("powershell.exe", &["-NoLogo", "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", &script]);
    }
    let sh = user_shell();
    let script = format!(
        "if command -v {bin} >/dev/null 2>&1; then {full}; else printf '\\n  {bin} is not installed.\\n  Install it with:  {install_hint}\\n\\n'; fi; exec {sh} -i"
    );
    Spec::new(sh, &["-ic", &script])
}

/// The built-in agent ships next to the app's executable (a Tauri sidecar).
fn agent_bin() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let name = if IS_WIN { "amber-agent.exe" } else { "amber-agent" };
    let p = exe.parent()?.join(name);
    p.exists().then_some(p)
}

fn builtin_agent(provider: &str, s: &Settings) -> Result<Spec, String> {
    let bin = agent_bin().ok_or("The built-in agent (amber-agent) is missing from this install.")?;
    let mut spec = Spec::new(bin.to_string_lossy(), &[]);
    let (base, key, model) = if provider == "openrouter" {
        ("https://openrouter.ai/api/v1".to_string(), s.openrouter_key.clone(), s.openrouter_model.clone())
    } else {
        (format!("{}/v1", s.ollama_url.trim_end_matches('/')), "ollama".to_string(), s.ollama_model.clone())
    };
    spec.env = vec![
        ("AGENT_PROVIDER".into(), provider.into()),
        ("AGENT_FULL_ACCESS".into(), if s.full_access { "1" } else { "0" }.into()),
        ("AGENT_NOTES_DIR".into(), s.notes_dir.clone()),
        ("AGENT_BASE_URL".into(), base),
        ("AGENT_API_KEY".into(), key),
        ("AGENT_MODEL".into(), model),
    ];
    Ok(spec)
}

fn launch_spec(kind: &str, s: &Settings) -> Result<Spec, String> {
    let fa = s.full_access;
    Ok(match kind {
        "claude" => cli_in_shell("claude", if fa { &["--dangerously-skip-permissions"] } else { &[] }, "npm i -g @anthropic-ai/claude-code"),
        "codex" => cli_in_shell("codex", if fa { &["--dangerously-bypass-approvals-and-sandbox"] } else { &[] }, "npm i -g @openai/codex"),
        "grok" => cli_in_shell("grok", &[], "npm i -g @vibe-kit/grok-cli"),
        "ollama" | "openrouter" => builtin_agent(kind, s)?,
        "cmd" if IS_WIN => Spec::new("cmd.exe", &[]),
        // Terminal.app opens login shells too.
        _ => Spec::new(user_shell(), if IS_WIN { &["-NoLogo"] } else if IS_MAC { &["-l"] } else { &[] }),
    })
}

/// Session markers that must not leak into child CLIs if Amber was itself started by an agent.
fn is_session_marker(k: &str) -> bool {
    matches!(k, "CLAUDECODE" | "CLAUDE_PID" | "CLAUDE_CODE_ENTRYPOINT")
        || k.starts_with("CLAUDE_CODE_CHILD_")
        || k.starts_with("CLAUDE_CODE_MESSAGING_")
        || k.starts_with("CLAUDE_CODE_SESSION_")
}

#[derive(Serialize)]
pub struct Created {
    id: u32,
    cwd: String,
}

/// Spawn `spec` in a new pseudo-terminal and stream it to `out`.
fn spawn(terms: &Arc<Terms>, spec: Spec, cwd: &Path, cols: u16, rows: u16, dark: bool, out: Channel<InvokeResponseBody>) -> Result<u32, String> {
    let size = PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).map_err(|e| e.to_string())?;

    let mut cmd = CommandBuilder::new(&spec.file);
    cmd.args(&spec.args);
    cmd.cwd(cwd);
    for (k, _) in std::env::vars_os() {
        if is_session_marker(&k.to_string_lossy()) {
            cmd.env_remove(k);
        }
    }
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    // Lets CLIs detect a light or dark background.
    cmd.env("COLORFGBG", if dark { "15;0" } else { "0;15" });

    let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("could not start {}: {e}", spec.file))?;
    drop(pair.slave); // otherwise the reader never sees EOF on Unix
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    let id = terms.next.fetch_add(1, Ordering::Relaxed) + 1;
    let term = Arc::new(Term {
        writer: Mutex::new(writer),
        master: Mutex::new(pair.master),
        killer: Mutex::new(child.clone_killer()),
    });
    terms.map.lock().unwrap().insert(id, term);

    // Reader → chunks. A second thread coalesces whatever has piled up into one
    // message, so heavy output (a build log, `cat` of a big file) isn't one IPC call per read.
    let (chunk_tx, chunk_rx) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if chunk_tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let (exit_tx, exit_rx) = mpsc::channel::<i64>();
    std::thread::spawn(move || {
        while let Ok(mut data) = chunk_rx.recv() {
            while data.len() < 1 << 20 {
                match chunk_rx.try_recv() {
                    Ok(more) => data.extend_from_slice(&more),
                    Err(_) => break,
                }
            }
            if out.send(InvokeResponseBody::Raw(data)).is_err() {
                break;
            }
        }
        let code = exit_rx.recv().unwrap_or(-1);
        let _ = out.send(InvokeResponseBody::Json(format!("{{\"exit\":{code}}}")));
    });

    // Waiter: when the process ends, drop the pty. On Windows that closes the
    // pseudo console, which flushes the last output and ends the reader.
    let terms = Arc::clone(terms);
    std::thread::spawn(move || {
        let code = child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1);
        let t = terms.map.lock().unwrap().remove(&id);
        drop(t);
        let _ = exit_tx.send(code);
    });

    Ok(id)
}

#[tauri::command]
pub fn term_create(
    state: State<AppState>,
    kind: String,
    cols: Option<u16>,
    rows: Option<u16>,
    dark: Option<bool>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<Created, String> {
    let s = state.settings.lock().unwrap().clone();
    let spec = launch_spec(&kind, &s)?;
    let mut cwd = PathBuf::from(if s.cwd.is_empty() { &s.notes_dir } else { &s.cwd });
    if !cwd.is_dir() {
        cwd = home_dir();
    }
    let id = spawn(&state.terms, spec, &cwd, cols.unwrap_or(80), rows.unwrap_or(24), dark.unwrap_or(true), on_data)?;
    Ok(Created { id, cwd: cwd.to_string_lossy().into_owned() })
}

#[tauri::command]
pub fn term_write(state: State<AppState>, id: u32, data: String) {
    if let Some(t) = state.terms.get(id) {
        let mut w = t.writer.lock().unwrap();
        let _ = w.write_all(data.as_bytes());
        let _ = w.flush();
    }
}

#[tauri::command]
pub fn term_resize(state: State<AppState>, id: u32, cols: u16, rows: u16) {
    if cols == 0 || rows == 0 {
        return;
    }
    if let Some(t) = state.terms.get(id) {
        let _ = t.master.lock().unwrap().resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
    }
}

#[tauri::command]
pub fn term_kill(state: State<AppState>, id: u32) {
    let t = state.terms.map.lock().unwrap().remove(&id);
    if let Some(t) = t {
        let _ = t.killer.lock().unwrap().kill();
    }
}

pub fn home_dir() -> PathBuf {
    std::env::var_os(if IS_WIN { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}
