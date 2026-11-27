<p align="center"><img src="assets/icon.png" width="128" alt="Amber logo"></p>

# Amber

A simple, modern notepad with AI agent terminals built in.
Built with **Rust and Tauri 2**: a small native app, about a 3 MB download.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/claude-light.png">
  <img src="assets/screenshots/claude-dark.png" alt="Amber with a travel note on the left and Claude Code on the right, planning the trip and editing the note live">
</picture>

<p align="center"><sub>Claude Code reads the note, plans the trip and writes a "Day by day" section into it. The note updates live.</sub></p>

- **Left:** the notepad. Notes autosave as Markdown files in `Documents\Amber`. Pin notes to the top, sort the list (recently edited, name, or your own drag-and-drop order), and open the **galaxy view** to see every note as a star.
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

## The notepad

- **Pin and sort:** click the pin on a note (or right-click → *Pin to top*) to keep it in a *Pinned* section. The sort button next to the search box switches between *Recently edited*, *Name (A–Z)* and *Custom order*.
- **Drag to reorder:** drag a note to move it; drop it under *Pinned* to pin it, under *Notes* to unpin it. Dragging switches the list to the custom order, which is saved.
- **Galaxy view (Ctrl+G):** a map of all your notes, in three looks: *Constellations* (grouped into Pinned, Today, This week, This month, Earlier), *Orbits* (planets circling a drifting sun) and *Galaxy* (stars on a turning spiral; bigger notes shine brighter). Type to search and matching stars light up; click a star to open the note, Escape to close.
- **Five note fonts:** pick the typeface of your notes in Settings → Appearance: [Geist](https://vercel.com/font) (default), [Inter](https://rsms.me/inter/), [Poppins](https://fonts.google.com/specimen/Poppins), [JetBrains Mono](https://www.jetbrains.com/lp/mono/) or [IBM Plex Mono](https://www.ibm.com/plex/). All five ship with Amber, so they work offline.
- **Five terminal fonts:** JetBrains Mono (default), Cascadia Code, Fira Code, Geist Mono or IBM Plex Mono, in Settings → Appearance. Switching applies to open terminals too.
- **Undo that keeps up:** Ctrl+Z / Ctrl+Y undo and redo every edit, including image inserts, pastes and changes an agent made to the file, and each note keeps its own history while you switch between notes.

## Screenshots

| Pick an agent | Settings |
|---|---|
| <img src="assets/screenshots/launcher.png" alt="The Start an agent screen with Claude Code, Codex, Grok, Ollama, OpenRouter and shell tiles"> | <img src="assets/screenshots/settings.png" alt="The settings dialog in the light theme"> |

Screenshots come from the real app at 2x.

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
git tag v1.0.2 && git push origin v1.0.2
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
| Ctrl+G | Galaxy view: all your notes as stars |
| Ctrl+Z / Ctrl+Y | Undo / redo in the note |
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
