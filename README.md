<p align="center"><img src="assets/icon.png" width="128" alt="Amber logo"></p>

# Amber

A simple, modern notepad with AI agent terminals built in.
Built with **Rust and Tauri 2**: about a 3 MB download, with the AI agent written in Rust too.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/claude-light.png">
  <img src="assets/screenshots/claude-dark.png" alt="Amber with a travel note on the left and Claude Code on the right, planning the trip and editing the note live">
</picture>

<p align="center"><sub>Claude Code reads the note, plans the trip and writes a "Day by day" section into it. The note updates live.</sub></p>

- **Left:** the notepad. Notes autosave as Markdown files in `Documents\Amber`.
- **Right:** real terminals running AI agents with access to your computer:

| Agent | What runs | Needs |
|---|---|---|
| Claude Code | `claude` CLI | `npm i -g @anthropic-ai/claude-code` |
| Codex | `codex` CLI | `npm i -g @openai/codex` |
| Grok | `grok` CLI | `npm i -g @vibe-kit/grok-cli` |
| Ollama | built-in agent → local model | [Ollama](https://ollama.com) + a model that supports tools |
| OpenRouter | built-in agent → any model | API key from openrouter.ai/keys (Settings) |
| Terminal | plain shell: PowerShell on Windows, your login shell (`$SHELL`, e.g. zsh or bash) on macOS and Linux | – |
| Command Prompt | `cmd.exe` (Windows only) | – |

The built-in agent (`agent/`, a small Rust program bundled with Amber) can run shell commands and read, write, edit and list files. It talks to any OpenAI-compatible endpoint and needs no Node.js.

## Screenshots

| Pick an agent | Settings |
|---|---|
| <img src="assets/screenshots/launcher.png" alt="The Start an agent screen with Claude Code, Codex, Grok, Ollama, OpenRouter and shell tiles"> | <img src="assets/screenshots/settings.png" alt="The settings dialog in the light theme"> |

Screenshots come from the real app at 2x.

## Benchmarks

<p align="center"><img src="assets/benchmarks.gif" width="900" alt="Bar charts comparing the Electron build and the Rust + Tauri build of Amber on Windows: download 104 MB vs 3.2 MB, size on disk 313 MB vs 9.5 MB, start-up 311 ms vs 401 ms, private memory 175 MB vs 211 MB"></p>

Amber's earlier Electron build against this Rust + Tauri build, on Windows 11 (median of 5 runs, lower is better):

| | Electron build | Rust + Tauri build |
|---|---|---|
| Windows installer | 104 MB | **3.2 MB** |
| Size on disk | 313 MB | **9.5 MB** |
| Launch until the notes list is ready | **311 ms** | 401 ms |
| Memory, private, idle | **175 MB** | 211 MB |
| Memory, private, with a PowerShell tab | 283 MB | **279 MB** |

The big win is size: about 30x smaller to download and keep. Start-up and memory are close, because on Windows
both builds run Chromium (Tauri uses the WebView2 runtime that ships with Windows instead of bundling its own).
Memory is the private memory of the whole process tree (app, web view and helper processes).
Both builds used the same two demo notes and throwaway settings; start-up was timed from launching the
executable until the page showed the notes list, polled over the DevTools protocol.

## Download

Get the latest build from [Releases](https://github.com/Layfate/Amber/releases/latest):

| System | File |
|---|---|
| Windows 10/11 (x64) | `Amber-<version>-Windows-x64-Setup.exe` (installer) or `…-Windows-x64-Portable.zip` |
| macOS, Apple Silicon | `Amber-<version>-macOS-arm64.dmg` |
| macOS, Intel | `Amber-<version>-macOS-x64.dmg` |
| Linux x64 | `Amber-<version>-Linux-x86_64.AppImage` or `…-Linux-amd64.deb` |
| Linux ARM64 | `Amber-<version>-Linux-arm64.AppImage` or `…-Linux-arm64.deb` |

The builds aren't code-signed:

- **Windows:** if SmartScreen warns, click *More info* → *Run anyway*.
- **macOS:** drag Amber to Applications, run `xattr -cr /Applications/Amber.app` once in Terminal, then open it.
- **Linux:** `sudo apt install ./Amber-*.deb`, or `chmod +x Amber-*.AppImage` and run it.

Amber uses the system web view: WebView2 on Windows (built into Windows 10/11), WebKit on macOS and WebKitGTK on Linux (the `.deb` installs it).

On macOS and Linux, Amber reads your login shell's `PATH` at startup, so CLIs installed with Homebrew, nvm or `npm i -g` are found even when Amber is started from the Dock or an app launcher.

## Run from source

You need [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system
(on Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libxdo-dev libdbus-1-dev`).

```
npm install
npm start           # tauri dev: builds the agent, starts Vite and opens the app
```

## Build

```
npm run dist        # release build + installers for the system you're on (target/release/bundle/)
npm run smoke       # starts the release build, runs a command in a terminal tab, quits (exit code 0 = OK)
npm run check       # TypeScript + clippy
```

Each OS builds its own installers: on Windows an NSIS installer (the release also has a portable zip), on macOS a `.dmg` and `.app`, and on Linux an AppImage and a `.deb`.
`.github/workflows/release.yml` builds all of them on GitHub Actions, smoke-tests every build, and publishes a release when you push a tag that matches `version` in `package.json` and `Cargo.toml`:

```
git tag v1.0.0 && git push origin v1.0.0
```

### Project layout

| Path | What it is |
|---|---|
| `src/` | The page: TypeScript (`main.ts`, `note-editor.ts`, `api.ts`), HTML and CSS, bundled by Vite |
| `src-tauri/` | The Rust app: notes and file watching, terminals (`portable-pty`), clipboard, settings, window |
| `agent/` | The built-in Ollama / OpenRouter agent (Rust), shipped as a Tauri sidecar |
| `scripts/` | Builds the agent sidecar; runs the smoke test |

Set `AMBER_DATA_DIR` to keep settings in another folder (handy for testing; the OpenRouter key is then stored in that folder instead of the system credential store).

## Full access

**Full computer access** is on by default (Settings ⚙). With it on, agents act without asking:
Claude gets `--dangerously-skip-permissions`, Codex gets `--dangerously-bypass-approvals-and-sandbox`,
and the built-in agent runs commands and edits files right away. Turn it off and they ask before each action.
The change applies to newly opened tabs.

## Shortcuts

On macOS, ⌘ works wherever Ctrl is listed.

| Key | Action |
|---|---|
| Ctrl+Enter | Send the selection (or the whole note) to the active AI tab |
| Ctrl+N | New note |
| Ctrl+T | New agent terminal |
| Ctrl+Tab | Next terminal tab |
| Ctrl+1 / Ctrl+2 | Show or hide the notepad / terminal |
| Ctrl+V / Alt+V / Ctrl+Shift+V | Paste in the terminal: text as text, copied files as their paths, images as attachments (Claude Code and Codex get their own image-paste key; other tabs get a temp PNG path) |
| Right-click | Copy if text is selected, otherwise paste |
| Ctrl+C | Copy when text is selected, otherwise interrupt |
| F12 | DevTools |

Drag the middle bar to resize; double-click it to reset. **@ note file** pastes the current note's path into the terminal, so you can ask an agent to edit that note. The editor updates live when an agent changes it.

## Upgrading from the Electron build

Amber was first built with Electron. Notes stay where they are, and settings are picked up from that install on first start.
The OpenRouter API key has to be entered once more: Amber now keeps it in the system credential store
(Windows Credential Manager, macOS Keychain, or Secret Service on Linux) instead of Electron's encrypted file.
