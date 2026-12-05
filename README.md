<p align="center"><img src="assets/icon.png" width="112" alt="Amber logo"></p>

<h1 align="center">Amber</h1>

<p align="center">
  <b>A fast, local-first notepad with AI coding agents built in.</b><br>
  Write in plain Markdown on the left. Run Claude Code, Codex, Grok, Ollama or OpenRouter in a real terminal on the right.<br>
  The agents can read and edit your notes, and the editor updates while they work.
</p>

<p align="center">
  <a href="https://github.com/Layfate/Amber/releases/latest"><img src="https://img.shields.io/github/v/release/Layfate/Amber?color=f5a524&label=release" alt="Latest release"></a>
  <a href="https://github.com/Layfate/Amber/actions/workflows/release.yml"><img src="https://github.com/Layfate/Amber/actions/workflows/release.yml/badge.svg" alt="Build and smoke tests"></a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-555" alt="Windows, macOS and Linux">
  <img src="https://img.shields.io/badge/built%20with-Rust%20%2B%20Tauri%202-b7410e" alt="Built with Rust and Tauri 2">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea44f" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://github.com/Layfate/Amber/releases/latest"><b>Download</b></a> ·
  <a href="#demo">Demo</a> ·
  <a href="#ai-agents">AI agents</a> ·
  <a href="#agent-permissions">Permissions</a> ·
  <a href="#galaxy-view">Galaxy view</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/claude-light.png">
  <img src="assets/screenshots/claude-dark.png" alt="Amber with a launch plan note on the left and Claude Code on the right. Claude Code has just added a Timeline section to the note, and the note shows it.">
</picture>

<p align="center"><sub>Claude Code reads the note, adds a week-by-week Timeline section, and the note on the left updates as the file changes.</sub></p>

## Contents

- [Why Amber](#why-amber)
- [Demo](#demo)
- [Features](#features)
- [AI agents](#ai-agents)
- [Agent permissions](#agent-permissions)
- [Galaxy view](#galaxy-view)
- [Benchmarks](#benchmarks)
- [Install](#install)
- [Quick start](#quick-start)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Settings](#settings)
- [Privacy and security](#privacy-and-security)
- [Build from source](#build-from-source)
- [Architecture](#architecture)
- [Upgrading from the Electron build](#upgrading-from-the-electron-build)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

## Why Amber

Notes and AI agents usually live in different apps. You copy text from your notes into a chat window, then copy the answer back. Amber puts both in one window:

- **Your notes are plain files.** Every note is a Markdown file in a folder you choose. There is no database and no account, and nothing is locked in.
- **Agents work on the real file.** Every AI agent runs in a real terminal, starting in your notes folder. Ask it to rewrite, summarize, reorganize or extend a note, and the editor picks up the change right away.
- **Small and native.** Amber is built with Rust and Tauri 2. The Windows installer is 4.8 MB, the app takes 11 MB on disk, and it opens in under half a second ([benchmarks](#benchmarks)).

## Demo

<p align="center"><img src="assets/demo.gif" width="880" alt="Clicking @ note file, asking Claude Code to add a Timeline section, and the note updating with the new section"></p>

<p align="center"><sub>Recorded from the real app: <b>@ note file</b> hands Claude Code the note, it adds a Timeline section, and the note updates live. Claude's thinking time is sped up.</sub></p>

## Features

| | |
|---|---|
| **Markdown notes** | Notes save automatically as `.md` files. Paste or drop images straight into a note. |
| **AI agent terminals** | Claude Code, Codex, Grok, Ollama, OpenRouter, PowerShell or your login shell, and Command Prompt, each in its own tab. |
| **Send to AI** | <kbd>Ctrl</kbd>+<kbd>Enter</kbd> sends the selection (or the whole note) to the active agent. **@ note file** gives the agent the note's path so it can edit it. |
| **Live updates** | When an agent changes a note on disk, the editor reloads it. The change goes into the note's undo history like any other edit. |
| **Links between notes** | Type `[[` to link another note. <kbd>Ctrl</kbd>+click a link to open it (or create it). Each note lists the notes that link to it, and renaming a note updates the links that point at it. |
| **Full-text search** | The search box looks inside every note, not just titles, and shows the matching line. Opening a result highlights the words in the note. |
| **Galaxy view** | Every note as a star, in two looks: Constellations and Galaxy. Your `[[links]]` are drawn as gold lines between stars, and search lights up matching stars. |
| **Organize** | Pin notes to the top. Sort by last edited, by name, or by your own drag-and-drop order. |
| **Tabs that keep up** | Drag terminal tabs to reorder them. Scroll the tab strip when many tabs are open. |
| **Fonts and themes** | Five note fonts and five terminal fonts, all bundled so they work offline. Light, dark, or follow the system. |
| **Full undo** | <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd> cover typing, pastes, image inserts and agent edits. Each note keeps its own history. |
| **Cross-platform** | Windows 10/11, macOS 11+ (Apple Silicon and Intel) and Linux (x64 and ARM64). |

## AI agents

Click **+** (or press <kbd>Ctrl</kbd>+<kbd>T</kbd>) and pick an agent. Each one runs in a real pseudo-terminal, so it behaves exactly as it does in your usual terminal.

| Agent | What runs | What you need |
|---|---|---|
| **Claude Code** | the `claude` CLI | `npm i -g @anthropic-ai/claude-code` |
| **Codex** | the `codex` CLI | `npm i -g @openai/codex` |
| **Grok** | the `grok` CLI | `npm i -g @vibe-kit/grok-cli` |
| **Ollama** | Amber's built-in agent, using a local model | [Ollama](https://ollama.com) and a model that supports tools |
| **OpenRouter** | Amber's built-in agent, using any OpenRouter model | an API key from [openrouter.ai/keys](https://openrouter.ai/keys), entered in Settings |
| **Terminal** | PowerShell on Windows; your login shell (`$SHELL`, such as zsh or bash) on macOS and Linux | nothing |
| **Command Prompt** | `cmd.exe` (Windows only) | nothing |

If a CLI isn't installed, its tab shows the command that installs it.

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/launcher.png" alt="The Start an agent screen with Claude Code, Codex, Grok, Ollama, OpenRouter, PowerShell and Command Prompt"></td>
    <td width="50%"><img src="assets/screenshots/codex.png" alt="Codex running in a tab next to Claude Code and PowerShell tabs"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Start an agent.</b> Pick an agent; it starts in your notes folder.</sub></td>
    <td align="center"><sub><b>Several agents side by side.</b> Codex, Claude Code and PowerShell, each in its own tab.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/screenshots/claude-dark.png" alt="Claude Code explaining the Timeline section it added to the note"></td>
    <td width="50%"><img src="assets/screenshots/terminal.png" alt="A PowerShell tab listing the Markdown files in the notes folder"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Claude Code edits a note.</b> The diff shows in the terminal; the result shows in the note.</sub></td>
    <td align="center"><sub><b>A plain shell</b> in the notes folder, for everything else.</sub></td>
  </tr>
</table>

### The built-in agent

The Ollama and OpenRouter tabs run `amber-agent`, a small Rust program that ships with Amber. It needs no Node.js or Python. It talks to any OpenAI-compatible chat endpoint, streams the reply into the terminal, and can use five tools:

| Tool | What it does |
|---|---|
| `run_command` | runs a shell command in the notes folder |
| `read_file` | reads a file |
| `write_file` | creates or replaces a file |
| `edit_file` | replaces one exact piece of text in a file |
| `list_dir` | lists a folder |

## Agent permissions

Agents start in **safe mode**: Amber starts each agent with its normal safety checks turned on, so it asks you before it acts beyond what you have already allowed.

| | Safe mode (default) | Full computer access |
|---|---|---|
| **Claude Code** | its normal permission prompts: asks before it edits files or runs commands you haven't allowed | started with `--dangerously-skip-permissions`: no prompts |
| **Codex** | its normal approvals and sandbox: works inside the working folder and asks before going further | started with `--dangerously-bypass-approvals-and-sandbox`: no prompts and no sandbox |
| **Ollama / OpenRouter** (built-in agent) | `allow? [y/N]` before `run_command`, `write_file` and `edit_file`; reading files and listing folders don't ask | runs every tool right away |
| **Grok, Terminal, Command Prompt** | not changed by this setting: Grok follows its own settings, and a shell runs what you type | not changed |

The current mode shows under **Start an agent**, and the built-in agent prints it when it starts. The setting applies to tabs opened after you change it.

### The risks of full access

Full access is useful when you trust the task and don't want to approve every step, but it removes the last check between the model and your computer. With full access on, an agent can, without asking:

- **delete or overwrite files** anywhere your user account can reach, not only in the notes folder. Starting in the notes folder is not a sandbox.
- **run any program**, install packages, push to git, and change system settings.
- **read private files** such as SSH keys, browser profiles and `.env` secrets, and send them over the network.
- **follow instructions hidden in what it reads.** A note, web page or file can contain text written to steer the agent (prompt injection), and nobody gets asked before it acts on it.

Models make mistakes even without an attacker: a wrong path or a too-broad command can do real damage. If you turn full access on, keep your notes folder in git or backed up, give the agent narrow tasks, and turn it off again when you're done. Settings shows these risks whenever the switch is on.

Updating from 1.0.3 or earlier, where full access was on by default: Amber 1.0.4 switches it off once. Turn it back on in Settings if you want it.

## Galaxy view

<p align="center"><img src="assets/galaxy.gif" width="720" alt="The galaxy view switching between Constellations, Orbits and Galaxy, then searching for Kyoto"></p>

Press <kbd>Ctrl</kbd>+<kbd>G</kbd> (or the eye icon) to see all your notes at once:

- **Constellations** groups notes into Pinned, Today, This week, This month and Earlier.
- **Galaxy** places notes on the arms of a turning spiral galaxy. Pinned notes sit near the core, and bigger notes shine brighter.

Links between notes are drawn as gold arcs, with light running along them, and hovering a star shows how many notes it's linked with. Type to search (titles and note contents) and matching stars light up. Click a star to open its note, scroll to zoom, drag to pan, and press <kbd>Esc</kbd> to go back.

## Benchmarks

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/benchmarks-light.png">
  <img src="assets/benchmarks-dark.png" alt="Bar charts. Start-up: Amber 433 ms, Windows Notepad 514 ms, VS Code 202 ms (window shown before the editor loads). Memory in Task Manager: Amber 94 MB, Notepad 100 MB, VS Code 928 MB. Size on disk: Amber 11 MB, Notepad 18 MB, VS Code 1,159 MB.">
</picture>

Amber 1.0.3 compared with the Notepad that comes with Windows 11 and with VS Code, an editor with a built-in terminal. Lower is better.

| | Amber 1.0.3 | Windows Notepad 11.2609 | VS Code 1.147 |
|---|---:|---:|---:|
| Start-up, until the window is shown | **433 ms** | 514 ms | 202 ms\* |
| Memory, as Task Manager shows it | **94 MB** | 100 MB | 928 MB |
| Committed memory | 224 MB | **166 MB** | 1,312 MB |
| Processes | 7 | **1** | 12 |
| Size on disk | **11.3 MB** | 18.5 MB | 1,159 MB |

\* VS Code shows its window before the editor has finished loading. Amber keeps its window hidden until your notes are listed, so its time includes reading the notes folder.

**What this means:** Amber opens about as fast as Notepad and uses about the same memory, while also running AI agent terminals. It commits more memory than Notepad because its interface runs in the system web view (WebView2), which ships with Windows and isn't counted in the size above. The agent CLIs you start in tabs are separate programs and aren't included.

**Compared with Amber's earlier Electron build:** the Windows installer went from 104 MB to 4.8 MB (about 22× smaller) and the size on disk from 313 MB to 11.3 MB (about 28× smaller).

<details>
<summary><b>How it was measured</b></summary>

- **Machine:** Windows 11 Pro (build 26300), AMD Ryzen 7 5700X, 32 GB RAM, WebView2 158.
- **Runs:** each app was started once to warm the disk cache, then 5 more times. The table shows the median.
- **Start-up:** from starting the process until a visible top-level window (at least 300×200) appeared.
- **Memory:** read after 5 seconds idle, summed over every process the app started. "Memory" is the private working set (Task Manager's Memory column); "committed" is private committed memory.
- **Contents:** Amber opened a folder of 26 notes with no terminal tabs open. Notepad opened an empty document. VS Code opened an empty window with a fresh profile and extensions disabled.
- **Size on disk:** Amber is the two files in the portable zip (`Amber.exe` and `amber-agent.exe`). Notepad is its app package folder. VS Code is its install folder.

Run it yourself on Windows after a release build: `powershell -ExecutionPolicy Bypass -File scripts/bench.ps1`

</details>

## Install

Download the latest version from [**Releases**](https://github.com/Layfate/Amber/releases/latest). Every release is built and smoke-tested by [GitHub Actions](.github/workflows/release.yml) from the tagged commit, so you can see exactly what went into each file.

| System | File | Size |
|---|---|---:|
| Windows 10/11 (x64) | `Amber-<version>-Windows-x64-Setup.exe` (installer) | 4.8 MB |
| | `Amber-<version>-Windows-x64-Portable.zip` (no install) | 5.7 MB |
| macOS, Apple Silicon | `Amber-<version>-macOS-arm64.dmg` | 7.8 MB |
| macOS, Intel | `Amber-<version>-macOS-x64.dmg` | 8.2 MB |
| Linux x64 | `Amber-<version>-Linux-amd64.deb` or `…-Linux-x86_64.AppImage` | 7.4 MB / 86 MB |
| Linux ARM64 | `Amber-<version>-Linux-arm64.deb` or `…-Linux-arm64.AppImage` | 7.2 MB / 83 MB |

The AppImages are larger because they bundle WebKitGTK; the `.deb` packages use the system's copy.

The builds aren't code-signed yet, so your system may ask before opening Amber the first time:

- **Windows:** if SmartScreen appears, click *More info* → *Run anyway*.
- **macOS:** drag Amber to Applications, run `xattr -cr /Applications/Amber.app` once in Terminal, then open it.
- **Linux:** `sudo apt install ./Amber-*.deb`, or `chmod +x Amber-*.AppImage` and run it.

### Step by step

<details>
<summary><b>Windows</b></summary>

1. Download `Amber-<version>-Windows-x64-Setup.exe`.
2. Run it. If SmartScreen says *Windows protected your PC*, click *More info* → *Run anyway*.
3. The installer adds Amber to the Start menu. It installs for your user only, so it doesn't need administrator rights.

No install: unzip `Amber-<version>-Windows-x64-Portable.zip` anywhere and run `Amber.exe`. Keep `amber-agent.exe` next to it.

To uninstall, use *Settings → Apps → Installed apps → Amber*. Your notes stay in `Documents\Amber`.

</details>

<details>
<summary><b>macOS</b></summary>

1. Download the `.dmg` for your Mac: `arm64` for Apple Silicon (M1 and later), `x64` for Intel. Apple menu → *About This Mac* shows which you have.
2. Open the `.dmg` and drag Amber to Applications.
3. Because the app isn't signed yet, run this once in Terminal: `xattr -cr /Applications/Amber.app`
4. Open Amber from Applications or Spotlight.

</details>

<details>
<summary><b>Linux</b></summary>

- **Debian, Ubuntu and derivatives:** `sudo apt install ./Amber-<version>-Linux-amd64.deb` (or `arm64`). Amber then appears in your app launcher, and `sudo apt remove amber` removes it.
- **Any distribution:** `chmod +x Amber-<version>-Linux-x86_64.AppImage && ./Amber-<version>-Linux-x86_64.AppImage`

</details>

### Check your download

From 1.0.4, each release includes `SHA256SUMS.txt`. Compare it with the file you downloaded:

```sh
sha256sum -c SHA256SUMS.txt --ignore-missing      # Linux
shasum -a 256 Amber-*.dmg                         # macOS: compare with the line in SHA256SUMS.txt
```

```powershell
Get-FileHash .\Amber-*-Setup.exe                  # Windows PowerShell: compare with SHA256SUMS.txt
```

Amber uses the system web view: WebView2 on Windows (built into Windows 10 and 11), WebKit on macOS, and WebKitGTK on Linux (the `.deb` installs it).

On macOS and Linux, Amber reads your login shell's `PATH` when it starts, so CLIs installed with Homebrew, nvm or `npm i -g` are found even when you open Amber from the Dock or an app launcher.

## Quick start

1. **Install an agent** (optional): for example `npm i -g @anthropic-ai/claude-code`, then run `claude` once in a terminal to sign in.
2. **Open Amber** and write a note. It saves on its own to `Documents/Amber`.
3. **Press <kbd>Ctrl</kbd>+<kbd>T</kbd>** and choose **Claude Code**.
4. **Click @ note file**, type what you want (for example *"turn this into a checklist"*), and press <kbd>Enter</kbd>. Watch the note change.

To send text instead of the file, select it and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>.

## Keyboard shortcuts

On macOS, use <kbd>⌘</kbd> wherever <kbd>Ctrl</kbd> is listed.

| Keys | Action |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Send the selection (or the whole note) to the active agent |
| <kbd>Ctrl</kbd>+<kbd>N</kbd> | New note |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | Find words in the note: <kbd>Enter</kbd> / <kbd>Shift</kbd>+<kbd>Enter</kbd> for the next / previous match, <kbd>Esc</kbd> to close |
| <kbd>Ctrl</kbd>+<kbd>G</kbd> | Galaxy view |
| <kbd>[</kbd><kbd>[</kbd> | Link to another note (pick it with the arrow keys, <kbd>Enter</kbd> or <kbd>Tab</kbd>) |
| <kbd>Ctrl</kbd>+click a link | Open the linked note, or create it if it doesn't exist yet |
| <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd> | Undo / redo in the note |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> | New agent terminal |
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd> | Next terminal tab |
| <kbd>Ctrl</kbd>+<kbd>1</kbd> / <kbd>Ctrl</kbd>+<kbd>2</kbd> | Show or hide the notepad / the terminal (a hidden terminal stays hidden after a restart) |
| <kbd>Ctrl</kbd>+<kbd>V</kbd> | Paste in the terminal: text as text, copied files as their paths, images as attachments\* |
| <kbd>Ctrl</kbd>+<kbd>C</kbd> | Copy when text is selected, otherwise interrupt |
| Right-click | In the terminal: copy if text is selected, otherwise paste |
| <kbd>F12</kbd> | Developer tools |

\* Claude Code and Codex receive pasted images through their own image-paste key; other tabs get the path of a temporary PNG. <kbd>Alt</kbd>+<kbd>V</kbd> and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> work too.

Drag the bar between the panes to resize them; double-click it to reset. To use Amber as a plain notepad, close the AI panel with the button at the right of its tab bar; agents keep running, and the titlebar button or <kbd>Ctrl</kbd>+<kbd>2</kbd> brings it back.

## Settings

<p align="center"><img src="assets/screenshots/settings.png" width="880" alt="The Settings dialog: full computer access, terminal working folder, notes folder, OpenRouter and Ollama"></p>

Open Settings with the gear icon.

| Setting | What it does | Default |
|---|---|---|
| **Full computer access** | Off: agents keep their normal permission prompts. On: they act without asking (see [Agent permissions](#agent-permissions) for exactly what changes and the risks). Applies to newly opened tabs. | Off |
| **Terminal working folder** | Where new terminals start | the notes folder |
| **Notes folder** | Where notes are stored | `Documents/Amber` |
| **OpenRouter API key and model** | Used by the OpenRouter tab. The key is kept in the system credential store. | `anthropic/claude-sonnet-4.5` |
| **Ollama server and model** | Used by the Ollama tab | `http://localhost:11434`, `qwen2.5-coder:7b` |
| **Appearance** | Theme, note font, terminal font and terminal font size | System theme, Geist, JetBrains Mono |

Settings are stored as JSON in the app's config folder (`%APPDATA%\com.amber.notes` on Windows, `~/Library/Application Support/com.amber.notes` on macOS, `~/.config/com.amber.notes` on Linux). Set the `AMBER_DATA_DIR` environment variable to keep them in another folder, which is handy for testing; the OpenRouter key is then stored in that folder instead of the credential store.

## Privacy and security

- **Local first.** Notes are files on your disk. Amber has no account, no cloud sync and no telemetry.
- **Network use.** Amber itself only connects to the endpoint you configure for the built-in agent (Ollama on your machine, or OpenRouter). The CLIs you start in tabs (Claude Code, Codex, Grok) connect to their own services, exactly as they do in any other terminal.
- **Secrets.** The OpenRouter key is kept in Windows Credential Manager, the macOS Keychain or the Secret Service on Linux, not in a plain file.
- **Safe by default.** Agents keep their own permission prompts and sandboxes. *Full computer access* removes those prompts; it is off unless you turn it on, and Settings explains the risks first ([Agent permissions](#agent-permissions)).

## Build from source

You need [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system. On Debian and Ubuntu that means `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libxdo-dev libdbus-1-dev`.

```sh
git clone https://github.com/Layfate/Amber.git
cd Amber
npm install
npm start           # development: builds the agent, starts Vite and opens the app
```

| Command | What it does |
|---|---|
| `npm start` | Runs Amber in development mode with hot reload |
| `npm run dist` | Release build plus installers for the system you're on (`target/release/bundle/`) |
| `npm run smoke` | Starts the release build, runs a command in a terminal tab, and quits (exit code 0 means it works) |
| `npm run check` | TypeScript type check and `cargo clippy` with warnings as errors |
| `scripts/bench.ps1` | The Windows benchmark from [Benchmarks](#benchmarks) |

Each system builds its own installers: an NSIS installer on Windows (releases also include a portable zip), a `.dmg` and `.app` on macOS, and an AppImage and `.deb` on Linux.

### Releases and CI

[`.github/workflows/release.yml`](.github/workflows/release.yml) builds Amber for Windows x64, macOS (arm64 and x64) and Linux (x64 and arm64) on every push to `main` and every pull request, and smoke-tests every build by starting it and running a command in a terminal tab. When you push a tag that matches `version` in `package.json` and `Cargo.toml`, it also publishes a GitHub release with all the files:

```sh
git tag v1.0.3 && git push origin v1.0.3
```

## Architecture

```
┌──────────────────────── Amber window (system web view) ────────────────────────┐
│  Notepad (TypeScript)                  │  Terminal tabs (xterm.js + WebGL)      │
│  editor · note list · galaxy view      │  one tab per agent or shell            │
└───────────────┬────────────────────────┴───────────────┬────────────────────────┘
                │ Tauri commands and events               │ PTY output stream
┌───────────────┴─────────────────────────────────────────┴────────────────────────┐
│  Rust core (src-tauri)                                                           │
│  notes on disk + file watcher · pseudo-terminals (portable-pty) · clipboard ·    │
│  settings + credential store · window                                            │
└───────────────┬──────────────────────────────────────────────────────────────────┘
                │ spawns, in a PTY
      claude · codex · grok · your shell · amber-agent (Rust, for Ollama / OpenRouter)
```

| Path | What it is |
|---|---|
| `src/` | The interface: TypeScript (`main.ts`, `note-editor.ts`, `galaxy.ts`, `api.ts`), HTML and CSS, bundled by Vite |
| `src-tauri/` | The Rust app: notes and file watching (`notes.rs`), terminals (`terminal.rs`), clipboard, settings, window |
| `agent/` | The built-in Ollama / OpenRouter agent (Rust), shipped as a Tauri sidecar |
| `scripts/` | Builds the agent sidecar, runs the smoke test, runs the benchmark |
| `assets/` | Icon, screenshots, demo GIFs and benchmark charts for this README |

## Upgrading from the Electron build

Amber was first built with Electron. When you install the Rust + Tauri version, your notes stay where they are and your settings are picked up from the old install on first start. Enter your OpenRouter API key once more: Amber now keeps it in the system credential store instead of Electron's encrypted file.

## Roadmap

What's planned next, and why, is in [ROADMAP.md](ROADMAP.md). The short version: code-signed builds and auto-updates, finer agent permissions, note search and links, and more agents.

## Contributing

Bug reports, ideas and pull requests are welcome. Please [open an issue](https://github.com/Layfate/Amber/issues) to discuss larger changes first. Before sending a pull request, run `npm run check`, and `npm run smoke` after a release build.

## License

[MIT](LICENSE) © 2026 Zense
