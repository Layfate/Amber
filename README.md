<p align="center"><img src="assets/icon.png" width="128" alt="Amber logo"></p>

# Amber

A simple, modern notepad with AI agent terminals built in.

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

The built-in agent (`src/agent/agent.js`) can run shell commands and read, write, edit and list files.

## Screenshots

| Pick an agent | Settings |
|---|---|
| <img src="assets/screenshots/launcher.png" alt="The Start an agent screen with Claude Code, Codex, Grok, Ollama, OpenRouter and shell tiles"> | <img src="assets/screenshots/settings.png" alt="The settings dialog in the light theme"> |

Screenshots come from the real app at 2x (`npm run screenshots`, uses throwaway demo notes).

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
- **Linux:** `sudo apt install ./Amber-*.deb`, or `chmod +x Amber-*.AppImage` and run it. On Ubuntu 24.04+ an AppImage may need `--no-sandbox`.

On macOS and Linux, Amber reads your login shell's `PATH` at startup, so CLIs installed with Homebrew, nvm or `npm i -g` are found even when Amber is started from the Dock or an app launcher.

## Run from source

```
npm install
npm start
```

If `npm install` can't download Electron, see the troubleshooting note below.

## Build

```
npm run dist        # builds for the system you're on, into dist/
npm run smoke       # opens a window, runs a command in a terminal, then quits (exit code 0 = OK)
```

Each OS builds its own installers: on Windows you get the NSIS installer and a portable zip, on macOS a `.dmg` and `.zip`, and on Linux an AppImage and a `.deb`.
`.github/workflows/release.yml` builds all of them on GitHub Actions, smoke-tests every build, and publishes a release when you push a tag that matches `version` in `package.json`:

```
git tag v1.0.0 && git push origin v1.0.0
```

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

## Troubleshooting

If Electron's download fails with `fetch failed` while `curl` still works, download the zip yourself:

```powershell
$v = (Get-Content node_modules\electron\package.json | ConvertFrom-Json).version
curl.exe -L -o electron.zip "https://github.com/electron/electron/releases/download/v$v/electron-v$v-win32-x64.zip"
Expand-Archive electron.zip node_modules\electron\dist -Force
Set-Content -NoNewline node_modules\electron\path.txt electron.exe
```
