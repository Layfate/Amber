//! Amber built-in terminal agent.
//!
//! Talks to any OpenAI-compatible endpoint (OpenRouter, Ollama) and can use tools on
//! this computer: run shell commands, read / write / edit files, list folders.
//! Amber starts it inside a pseudo-terminal and passes its settings in AGENT_* variables.

mod term;

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};
use term::{c, line, nl, out, Input, LineResult};

const IS_WIN: bool = cfg!(windows);
const MAX_STEPS: usize = 40;

struct Config {
    provider: String,
    base_url: String,
    api_key: String,
    model: String,
    full_access: bool,
    notes_dir: String,
}

impl Config {
    fn from_env() -> Self {
        let env = |k: &str| std::env::var(k).unwrap_or_default();
        let provider = Some(env("AGENT_PROVIDER")).filter(|s| !s.is_empty()).unwrap_or_else(|| "openrouter".into());
        let base_url = Some(env("AGENT_BASE_URL")).filter(|s| !s.is_empty()).unwrap_or_else(|| "https://openrouter.ai/api/v1".into());
        Config {
            provider,
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key: env("AGENT_API_KEY"),
            model: env("AGENT_MODEL"),
            full_access: env("AGENT_FULL_ACCESS") == "1",
            notes_dir: env("AGENT_NOTES_DIR"),
        }
    }
    fn provider_name(&self) -> &str {
        if self.provider == "openrouter" { "OpenRouter" } else { "Ollama" }
    }
}

/* -------------------------------------------------------------------- tools */

fn tool_specs() -> Value {
    let shell = if IS_WIN { "Windows PowerShell" } else { "bash" };
    json!([
        { "type": "function", "function": {
            "name": "run_command",
            "description": format!("Run a shell command on the user's computer ({shell}). Returns stdout, stderr and exit code."),
            "parameters": { "type": "object", "properties": {
                "command": { "type": "string", "description": "The command to run." },
                "cwd": { "type": "string", "description": "Working directory (optional, defaults to current)." },
                "timeout_seconds": { "type": "number", "description": "Timeout in seconds (default 120)." }
            }, "required": ["command"] } } },
        { "type": "function", "function": {
            "name": "read_file",
            "description": "Read a text file and return its contents.",
            "parameters": { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] } } },
        { "type": "function", "function": {
            "name": "write_file",
            "description": "Create or overwrite a text file with the given content. Creates parent folders.",
            "parameters": { "type": "object", "properties": { "path": { "type": "string" }, "content": { "type": "string" } }, "required": ["path", "content"] } } },
        { "type": "function", "function": {
            "name": "edit_file",
            "description": "Replace an exact snippet of text in a file with new text. old_text must appear exactly once.",
            "parameters": { "type": "object", "properties": {
                "path": { "type": "string" }, "old_text": { "type": "string" }, "new_text": { "type": "string" }
            }, "required": ["path", "old_text", "new_text"] } } },
        { "type": "function", "function": {
            "name": "list_dir",
            "description": "List files and folders in a directory.",
            "parameters": { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] } } }
    ])
}

fn home() -> PathBuf {
    std::env::var_os(if IS_WIN { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default()
}

fn resolve(p: &str) -> PathBuf {
    let p = if p.is_empty() { "." } else { p };
    let expanded = if p == "~" {
        home()
    } else if let Some(rest) = p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        home().join(rest)
    } else {
        PathBuf::from(p)
    };
    if expanded.is_absolute() { expanded } else { std::env::current_dir().unwrap_or_default().join(expanded) }
}

fn clip(s: String, n: usize) -> String {
    let count = s.chars().count();
    if count <= n {
        return s;
    }
    let mut t: String = s.chars().take(n).collect();
    t.push_str(&format!("\n…[truncated {} chars]", count - n));
    t
}

fn str_arg<'a>(a: &'a Value, k: &str) -> &'a str {
    a.get(k).and_then(Value::as_str).unwrap_or("")
}

/// Decodes a byte stream as UTF-8 for display, holding back a character split across chunks.
#[derive(Default)]
struct Utf8Carry(Vec<u8>);
impl Utf8Carry {
    fn push(&mut self, bytes: &[u8]) -> String {
        self.0.extend_from_slice(bytes);
        match std::str::from_utf8(&self.0) {
            Ok(s) => {
                let s = s.to_string();
                self.0.clear();
                s
            }
            Err(e) if e.error_len().is_none() => {
                let valid = e.valid_up_to();
                let s = String::from_utf8_lossy(&self.0[..valid]).into_owned();
                self.0.drain(..valid);
                s
            }
            Err(_) => String::from_utf8_lossy(&std::mem::take(&mut self.0)).into_owned(),
        }
    }
}

enum Pipe {
    Out(Vec<u8>),
    Err(Vec<u8>),
}

fn run_command(args: &Value, input: &mut Input) -> String {
    let command = str_arg(args, "command");
    let timeout = args.get("timeout_seconds").and_then(Value::as_f64).filter(|t| *t > 0.0).unwrap_or(120.0);
    let cwd = match str_arg(args, "cwd") {
        "" => std::env::current_dir().unwrap_or_default(),
        p => resolve(p),
    };

    let mut cmd = if IS_WIN {
        let mut c = Command::new("powershell.exe");
        // UTF-8 output, so non-ASCII text survives the pipe.
        let script = format!("[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; {command}");
        c.args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &script]);
        c
    } else {
        let sh = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        let mut c = Command::new(sh);
        c.args(["-lc", command]);
        c
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: keep it off the agent's console
    }
    cmd.current_dir(&cwd).env_remove("AGENT_API_KEY").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(ch) => ch,
        Err(e) => return format!("error: {e}"),
    };
    let (tx, rx) = mpsc::channel::<Pipe>();
    let mut readers = Vec::new();
    if let Some(mut so) = child.stdout.take() {
        let tx = tx.clone();
        readers.push(std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = so.read(&mut buf) {
                if n == 0 || tx.send(Pipe::Out(buf[..n].to_vec())).is_err() {
                    break;
                }
            }
        }));
    }
    if let Some(mut se) = child.stderr.take() {
        let tx = tx.clone();
        readers.push(std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = se.read(&mut buf) {
                if n == 0 || tx.send(Pipe::Err(buf[..n].to_vec())).is_err() {
                    break;
                }
            }
        }));
    }
    drop(tx);

    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    let (mut show_out, mut show_err) = (Utf8Carry::default(), Utf8Carry::default());
    let deadline = Instant::now() + Duration::from_secs_f64(timeout);
    let mut note = String::new();
    loop {
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(Pipe::Out(b)) => {
                out(&format!("{}{}{}", c::GRAY, nl(&show_out.push(&b)), c::RESET));
                stdout.extend(b);
            }
            Ok(Pipe::Err(b)) => {
                out(&format!("{}{}{}", c::RED, nl(&show_err.push(&b)), c::RESET));
                stderr.extend(b);
            }
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        if input.ctrl_c_pressed() {
            let _ = child.kill();
            note = "\n[stopped by the user]".into();
        } else if Instant::now() > deadline {
            let _ = child.kill();
            note = format!("\n[timed out after {timeout}s]");
        }
    }
    for r in readers {
        let _ = r.join();
    }
    let code = child.wait().ok().and_then(|s| s.code()).map(|c| c.to_string()).unwrap_or_else(|| "none".into());
    let stdout = String::from_utf8_lossy(&stdout);
    let stderr = String::from_utf8_lossy(&stderr);
    clip(format!("exit code: {code}\n--- stdout ---\n{stdout}\n--- stderr ---\n{stderr}{note}"), 20000)
}

fn exec_tool(name: &str, a: &Value, input: &mut Input) -> Result<String, String> {
    let e = |e: std::io::Error| e.to_string();
    match name {
        "run_command" => Ok(run_command(a, input)),
        "read_file" => {
            let bytes = std::fs::read(resolve(str_arg(a, "path"))).map_err(e)?;
            Ok(clip(String::from_utf8_lossy(&bytes).into_owned(), 60000))
        }
        "write_file" => {
            let p = resolve(str_arg(a, "path"));
            let content = str_arg(a, "content");
            if let Some(dir) = p.parent() {
                std::fs::create_dir_all(dir).map_err(e)?;
            }
            std::fs::write(&p, content).map_err(e)?;
            Ok(format!("wrote {} bytes to {}", content.len(), p.display()))
        }
        "edit_file" => {
            let p = resolve(str_arg(a, "path"));
            let src = std::fs::read_to_string(&p).map_err(e)?;
            let old = str_arg(a, "old_text");
            let count = if old.is_empty() { 0 } else { src.matches(old).count() };
            if count != 1 {
                return Ok(format!("error: old_text found {count} times (must be exactly 1)"));
            }
            std::fs::write(&p, src.replacen(old, str_arg(a, "new_text"), 1)).map_err(e)?;
            Ok(format!("edited {}", p.display()))
        }
        "list_dir" => {
            let p = resolve(str_arg(a, "path"));
            let mut names: Vec<String> = std::fs::read_dir(&p)
                .map_err(e)?
                .flatten()
                .map(|d| {
                    let n = d.file_name().to_string_lossy().into_owned();
                    if d.file_type().map(|t| t.is_dir()).unwrap_or(false) { n + "/" } else { n }
                })
                .collect();
            names.sort();
            Ok(if names.is_empty() { "(empty)".into() } else { names.join("\n") })
        }
        _ => Ok(format!("error: unknown tool {name}")),
    }
}

fn describe_tool(name: &str, a: &Value) -> String {
    let p = str_arg(a, "path");
    match name {
        "run_command" => {
            let cwd = str_arg(a, "cwd");
            let in_dir = if cwd.is_empty() { String::new() } else { format!("{}  (in {cwd}){}", c::GRAY, c::RESET) };
            format!("{}${} {}{in_dir}", c::YELLOW, c::RESET, str_arg(a, "command"))
        }
        "read_file" => format!("{}read{} {p}", c::BLUE, c::RESET),
        "write_file" => format!("{}write{} {p} {}({} chars){}", c::GREEN, c::RESET, c::GRAY, str_arg(a, "content").chars().count(), c::RESET),
        "edit_file" => format!("{}edit{} {p}", c::GREEN, c::RESET),
        "list_dir" => format!("{}ls{} {p}", c::BLUE, c::RESET),
        _ => name.to_string(),
    }
}

/* --------------------------------------------------------------------- chat */

fn system_prompt(cfg: &Config) -> String {
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut lines = vec![
        "You are an AI agent running inside \"Amber\", a notepad app with a built-in terminal.".to_string(),
        "You have tools that act directly on the user's computer: run shell commands, read, write and edit files, list folders.".into(),
        format!(
            "Platform: {} {} ({}). User home: {}.",
            std::env::consts::OS,
            std::env::consts::ARCH,
            if IS_WIN { "PowerShell" } else { "bash" },
            home().display()
        ),
        format!("Current working directory: {}.", cwd.display()),
    ];
    if !cfg.notes_dir.is_empty() {
        lines.push(format!(
            "The user's notes are Markdown files in: {} (one .md file per note; editing them updates the notepad live).",
            cfg.notes_dir
        ));
    }
    lines.push(format!("Today is {}.", chrono::Local::now().format("%a %b %d %Y")));
    lines.push("Be concise. Use tools when they help instead of guessing. Explain briefly what you did.".into());
    lines.join("\n")
}

enum Ev {
    Reasoning(String),
    Content(String),
    Done(Vec<Value>),
    Failed(String),
    /// Non-2xx response: status and body.
    Http(u16, String),
}

enum StreamError {
    Aborted,
    Failed(String),
}

struct Agent {
    cfg: Config,
    client: reqwest::blocking::Client,
    messages: Vec<Value>,
    tools_enabled: bool,
}

/// Runs one streaming request on a worker thread, so the main thread can keep
/// printing and notice Ctrl+C while the network is slow.
fn stream_worker(client: reqwest::blocking::Client, url: String, key: String, openrouter: bool, body: Value, tx: mpsc::Sender<Ev>) {
    let mut req = client.post(url).bearer_auth(key).json(&body);
    if openrouter {
        req = req.header("HTTP-Referer", "https://github.com/Layfate/Amber").header("X-Title", "Amber");
    }
    let res = match req.send() {
        Ok(r) => r,
        Err(e) => {
            let _ = tx.send(Ev::Failed(error_chain(&e)));
            return;
        }
    };
    let status = res.status();
    if !status.is_success() {
        let _ = tx.send(Ev::Http(status.as_u16(), res.text().unwrap_or_default()));
        return;
    }
    let mut calls: Vec<Value> = Vec::new();
    let mut reader = BufReader::new(res);
    let mut raw = String::new();
    loop {
        raw.clear();
        match reader.read_line(&mut raw) {
            Ok(0) => break,
            Ok(_) => {}
            Err(e) => {
                let _ = tx.send(Ev::Failed(e.to_string()));
                return;
            }
        }
        let Some(data) = raw.trim().strip_prefix("data:").map(str::trim) else { continue };
        if data == "[DONE]" {
            continue;
        }
        let Ok(j) = serde_json::from_str::<Value>(data) else { continue };
        if let Some(err) = j.get("error") {
            let msg = err.get("message").and_then(Value::as_str).map(String::from).unwrap_or_else(|| err.to_string());
            let _ = tx.send(Ev::Failed(msg));
            return;
        }
        let Some(d) = j.pointer("/choices/0/delta") else { continue };
        let reasoning = d.get("reasoning").or_else(|| d.get("reasoning_content")).and_then(Value::as_str).unwrap_or("");
        if !reasoning.is_empty() && tx.send(Ev::Reasoning(reasoning.into())).is_err() {
            return;
        }
        if let Some(text) = d.get("content").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            if tx.send(Ev::Content(text.into())).is_err() {
                return;
            }
        }
        for tc in d.get("tool_calls").and_then(Value::as_array).into_iter().flatten() {
            let k = tc.get("index").and_then(Value::as_u64).map(|i| i as usize).unwrap_or(calls.len());
            while calls.len() <= k {
                calls.push(json!({ "id": "", "type": "function", "function": { "name": "", "arguments": "" } }));
            }
            let call = &mut calls[k];
            if let Some(id) = tc.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                call["id"] = json!(id);
            }
            for field in ["name", "arguments"] {
                if let Some(part) = tc.pointer(&format!("/function/{field}")).and_then(Value::as_str) {
                    let joined = format!("{}{part}", call["function"][field].as_str().unwrap_or(""));
                    call["function"][field] = json!(joined);
                }
            }
        }
    }
    let _ = tx.send(Ev::Done(calls));
}

fn error_chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut src = e.source();
    while let Some(inner) = src {
        s.push_str(&format!(": {inner}"));
        src = inner.source();
    }
    s
}

impl Agent {
    fn new(cfg: Config) -> Self {
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(None::<Duration>)
            .build()
            .expect("http client");
        let messages = vec![json!({ "role": "system", "content": system_prompt(&cfg) })];
        Agent { cfg, client, messages, tools_enabled: true }
    }

    fn reset(&mut self) {
        self.messages = vec![json!({ "role": "system", "content": system_prompt(&self.cfg) })];
    }

    fn stream_completion(&mut self, input: &mut Input) -> Result<Value, StreamError> {
        loop {
            let mut body = json!({ "model": self.cfg.model, "messages": self.messages, "stream": true });
            if self.tools_enabled {
                body["tools"] = tool_specs();
            }
            let (tx, rx) = mpsc::channel();
            let (client, url, key) = (self.client.clone(), format!("{}/chat/completions", self.cfg.base_url), self.cfg.api_key.clone());
            let openrouter = self.cfg.provider == "openrouter";
            std::thread::spawn(move || stream_worker(client, url, key, openrouter, body, tx));

            let mut content = String::new();
            let mut in_reasoning = false;
            let result = loop {
                if input.ctrl_c_pressed() {
                    if in_reasoning {
                        out(c::RESET);
                    }
                    return Err(StreamError::Aborted); // dropping rx ends the worker
                }
                match rx.recv_timeout(Duration::from_millis(30)) {
                    Ok(Ev::Reasoning(r)) => {
                        if !in_reasoning {
                            out(&format!("{}{}", c::GRAY, c::ITALIC));
                            in_reasoning = true;
                        }
                        out(&nl(&r));
                    }
                    Ok(Ev::Content(t)) => {
                        if in_reasoning {
                            out(&format!("{}\r\n", c::RESET));
                            in_reasoning = false;
                        }
                        out(&nl(&t));
                        content.push_str(&t);
                    }
                    Ok(Ev::Done(calls)) => break Ok(calls),
                    Ok(Ev::Failed(msg)) => break Err((0, msg)),
                    Ok(Ev::Http(status, text)) => break Err((status, text)),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break Err((0, "connection closed".into())),
                }
            };
            if in_reasoning {
                out(c::RESET);
            }
            match result {
                Ok(calls) => {
                    if !content.is_empty() && !content.ends_with('\n') {
                        line("");
                    }
                    let mut msg = json!({ "role": "assistant", "content": if content.is_empty() { Value::Null } else { json!(content) } });
                    let stamp = chrono::Local::now().timestamp_millis();
                    let valid: Vec<Value> = calls
                        .into_iter()
                        .enumerate()
                        .map(|(n, mut tc)| {
                            if tc["id"].as_str().unwrap_or("").is_empty() {
                                tc["id"] = json!(format!("call_{stamp}_{n}"));
                            }
                            tc
                        })
                        .collect();
                    if !valid.is_empty() {
                        msg["tool_calls"] = json!(valid);
                    }
                    return Ok(msg);
                }
                // status 0: the request never got an HTTP answer
                Err((0, msg)) => return Err(StreamError::Failed(msg)),
                Err((status, text)) => {
                    if self.tools_enabled && status == 400 && text.to_lowercase().contains("tool") {
                        self.tools_enabled = false;
                        line(&format!(
                            "{}! {} doesn't support tools — continuing as plain chat (no computer access).{}",
                            c::YELLOW,
                            self.cfg.model,
                            c::RESET
                        ));
                        continue;
                    }
                    let short: String = text.chars().take(600).collect();
                    return Err(StreamError::Failed(format!("HTTP {status}: {short}")));
                }
            }
        }
    }

    fn turn(&mut self, user_text: &str, input: &mut Input) -> Result<(), StreamError> {
        self.messages.push(json!({ "role": "user", "content": user_text }));
        for _ in 0..MAX_STEPS {
            out(&format!("{}● {}", c::AMBER, c::RESET));
            let msg = self.stream_completion(input)?;
            let calls = msg.get("tool_calls").and_then(Value::as_array).cloned().unwrap_or_default();
            self.messages.push(msg);
            if calls.is_empty() {
                return Ok(());
            }
            for tc in calls {
                let id = tc["id"].as_str().unwrap_or("").to_string();
                let name = tc.pointer("/function/name").and_then(Value::as_str).unwrap_or("").to_string();
                let args: Value = tc
                    .pointer("/function/arguments")
                    .and_then(Value::as_str)
                    .and_then(|s| serde_json::from_str(if s.trim().is_empty() { "{}" } else { s }).ok())
                    .unwrap_or_else(|| json!({}));
                line(&format!("  {}↳{} {}", c::GRAY, c::RESET, describe_tool(&name, &args)));

                let needs_approval = !self.cfg.full_access && matches!(name.as_str(), "run_command" | "write_file" | "edit_file");
                if needs_approval {
                    let answer = match input.read_line(&format!("    {}allow? [y/N] {}", c::YELLOW, c::RESET), false) {
                        LineResult::Line(s) => s,
                        _ => String::new(),
                    };
                    let a = answer.trim().to_lowercase();
                    if a != "y" && a != "yes" {
                        self.messages.push(json!({ "role": "tool", "tool_call_id": id, "content": "The user denied this action." }));
                        continue;
                    }
                }
                let result = exec_tool(&name, &args, input).unwrap_or_else(|e| format!("error: {e}"));
                if name != "run_command" {
                    let preview: String = result.lines().take(3).collect::<Vec<_>>().join(" · ").chars().take(140).collect();
                    line(&format!("    {}{preview}{}", c::GRAY, c::RESET));
                }
                self.messages.push(json!({ "role": "tool", "tool_call_id": id, "content": result }));
            }
        }
        line(&format!("{}! stopped after {MAX_STEPS} steps{}", c::YELLOW, c::RESET));
        Ok(())
    }

    fn banner(&self) {
        let cwd = std::env::current_dir().unwrap_or_default();
        let model = if self.cfg.model.is_empty() { "(no model)" } else { &self.cfg.model };
        line("");
        line(&format!(
            "  {}{}◆ Amber Agent{}  {}·{} {} {}·{} {}{model}{}",
            c::BOLD, c::AMBER, c::RESET, c::GRAY, c::RESET, self.cfg.provider_name(), c::GRAY, c::RESET, c::CYAN, c::RESET
        ));
        line(&format!("  {}cwd {}{}", c::GRAY, cwd.display(), c::RESET));
        if self.cfg.full_access {
            line(&format!("  {}● full access{}{} — commands and file edits run without asking{}", c::RED, c::RESET, c::GRAY, c::RESET));
        } else {
            line(&format!("  {}● safe mode{}{} — asks before running commands or editing files{}", c::GREEN, c::RESET, c::GRAY, c::RESET));
        }
        line(&format!("  {}/help for commands · Ctrl+C to stop a reply{}", c::GRAY, c::RESET));
        line("");
    }

    /// Returns false when the user asked to quit.
    fn handle(&mut self, text: &str, input: &mut Input) -> bool {
        let t = text.trim();
        if t.is_empty() {
            return true;
        }
        match t {
            "/exit" | "/quit" => return false,
            "/help" => {
                line(&format!("  {}/clear{}          start a new conversation", c::CYAN, c::RESET));
                line(&format!("  {}/model <id>{}     switch model (e.g. /model openai/gpt-4o)", c::CYAN, c::RESET));
                line(&format!("  {}/exit{}           quit the agent", c::CYAN, c::RESET));
                return true;
            }
            "/clear" => {
                self.reset();
                out("\x1bc");
                self.banner();
                return true;
            }
            _ => {}
        }
        if let Some(rest) = t.strip_prefix("/model") {
            if rest.is_empty() || rest.starts_with(char::is_whitespace) {
                let m = rest.trim();
                if !m.is_empty() {
                    self.cfg.model = m.to_string();
                    self.tools_enabled = true;
                }
                line(&format!("  model: {}{}{}", c::CYAN, self.cfg.model, c::RESET));
                return true;
            }
        }
        match self.turn(text, input) {
            Ok(()) => {}
            Err(StreamError::Aborted) => line(&format!("\r\n{}(stopped){}", c::GRAY, c::RESET)),
            Err(StreamError::Failed(msg)) => {
                line(&format!("\r\n{}✖ {msg}{}", c::RED, c::RESET));
                let lower = msg.to_lowercase();
                if self.cfg.provider == "ollama" && (lower.contains("connect") || lower.contains("refused")) {
                    line(&format!(
                        "{}  Is Ollama running? Install from https://ollama.com, then: ollama pull {}{}",
                        c::GRAY, self.cfg.model, c::RESET
                    ));
                }
            }
        }
        true
    }
}

fn main() {
    let _guard = term::enter_raw();
    let mut input = Input::spawn();
    let mut agent = Agent::new(Config::from_env());

    agent.banner();
    if agent.cfg.api_key.is_empty() && agent.cfg.provider == "openrouter" {
        line(&format!(
            "  {}No OpenRouter API key set.{} Open {}Settings{} (gear icon) and paste your key from https://openrouter.ai/keys",
            c::YELLOW, c::RESET, c::BOLD, c::RESET
        ));
        line("");
    }
    let prompt = format!("{}❯{} ", c::CYAN, c::RESET);
    loop {
        match input.read_line(&prompt, true) {
            LineResult::Line(text) => {
                if !agent.handle(&text, &mut input) {
                    break;
                }
                line("");
            }
            LineResult::Interrupted => line(&format!("{}  (type /exit to quit){}", c::GRAY, c::RESET)),
            LineResult::Eof => break,
        }
    }
}
