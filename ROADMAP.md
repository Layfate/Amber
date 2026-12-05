# Amber roadmap

Amber is a local-first notepad with AI coding agents in real terminals beside it. This page lists what's planned next and why. Plans change as people use Amber and report what they need, so [open an issue](https://github.com/Layfate/Amber/issues) if something here matters to you, or if something is missing.

## Where Amber is now (1.1.0)

- Stable releases for Windows x64, macOS (Apple Silicon and Intel) and Linux (x64 and ARM64), each built and smoke-tested by CI from the tagged commit, with SHA-256 checksums.
- Markdown notes as plain files, live reload when an agent edits a note, per-note undo history, find in note (Ctrl+F), galaxy view.
- `[[Note name]]` links with backlinks, and full-text search across every note.
- Claude Code, Codex, Grok, Ollama, OpenRouter and plain shells in tabs.
- Safe mode by default, with full access as an opt-in that explains its risks.

## Next: trust and safety (1.2)

The goal is that installing Amber and letting an agent work on your notes both feel safe.

- **Code-signed builds.** Sign the Windows installer and sign and notarize the macOS app, so SmartScreen and Gatekeeper stop warning and the `xattr` step goes away.
- **Auto-updates.** Signed in-app updates with the Tauri updater, so security fixes reach people without a manual download.
- **Notes-folder-only mode for the built-in agent.** A middle ground between safe mode and full access: the Ollama / OpenRouter agent may edit files inside the notes folder without asking, but anything outside it, and every shell command, still needs a yes.
- **Diffs before approval.** When the built-in agent wants to change a file, show the exact change before the `allow? [y/N]` prompt.
- **Per-agent access.** Choose safe mode or full access per agent instead of one switch for all.

## Then: a better notepad (1.3)

- **Folders and tags** for larger collections.
- **Saved agent sessions.** Optionally keep a transcript of an agent session next to the note it worked on.

## Later: more agents

- More agent CLIs in the launcher, such as Gemini CLI, opencode and Aider, using the same tab, paste and permission handling.
- Anthropic and OpenAI APIs directly in the built-in agent, next to Ollama and OpenRouter.

## How support helps

Amber is free, MIT-licensed, and built by one developer. Support pays for things the roadmap needs and can't get otherwise:

- **Signing certificates.** Code signing on Windows and an Apple Developer membership for notarization. These are yearly costs, and they're what removes the "unknown publisher" warnings.
- **Agent subscriptions for testing.** Amber's main feature is running other companies' agents well. Keeping Claude Code, Codex and the others working across their updates means using them daily on all three systems, which needs paid plans.
- **Development time.** Most items on this page are a few days to a few weeks of work each. AI agents speed that up a lot; Amber itself is developed with them.

## Done

- **1.1.0:** `[[links]]` between notes (autocomplete, Ctrl+click, backlinks, links updated on rename, drawn in the galaxy view); full-text search with matching lines; the Orbits look removed from the galaxy view.
- **1.0.5:** find in note with Ctrl+F; close the AI panel to use Amber as a plain notepad, remembered across restarts.
- **1.0.4:** safe mode by default with a clear risk warning for full access; SHA-256 checksums on releases; step-by-step install instructions.
- **1.0.3:** movable, scrollable terminal tabs; terminal fonts.
- **1.0.2:** Amber icon on the agent sidecar; four note fonts.
- **1.0.1:** galaxy view, pinned and sorted notes, full undo history.
- **1.0.0:** rewrite from Electron to Rust + Tauri 2 (installer from 104 MB to 4.8 MB).
