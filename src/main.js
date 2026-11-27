const {
  app, BrowserWindow, ipcMain, shell, safeStorage, dialog, clipboard, nativeTheme, nativeImage, ClipboardItem,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { fileURLToPath } = require('url');
const pty = require('@lydell/node-pty');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const SMOKE = process.argv.includes('--smoke-test');   // CI: open a window and a terminal, then quit
let win = null;

// Apps started from Finder or a Linux desktop launcher get a bare PATH
// (/usr/bin:/bin...), so CLIs installed with Homebrew, nvm or npm -g are missing.
// Ask the user's login shell for its PATH once at startup.
function loadLoginShellPath() {
  if (isWin) return;
  try {
    const { execFileSync } = require('child_process');
    const sh = process.env.SHELL || (isMac ? '/bin/zsh' : '/bin/bash');
    const mark = '__AMBER_PATH__';
    const out = execFileSync(sh, ['-ilc', `printf '${mark}%s${mark}' "$PATH"`], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = out.match(new RegExp(`${mark}(.*?)${mark}`, 's'));
    if (m && m[1]) process.env.PATH = m[1];
  } catch {}
}
loadLoginShellPath();

/* ---------------------------------------------------------------- settings */

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

const DEFAULTS = {
  notesDir: '',               // filled in on first run
  cwd: '',                    // working directory for terminals (default: notes folder)
  fullAccess: true,           // agents may run commands / edit files without asking
  openrouterKey: '',
  openrouterModel: 'anthropic/claude-sonnet-4.5',
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: 'qwen2.5-coder:7b',
  fontSize: 13,
  theme: 'system',            // 'system' | 'light' | 'dark'
  split: 0.5,
};

function encrypt(str) {
  if (!str) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(str).toString('base64');
  } catch {}
  return str;
}
function decrypt(str) {
  if (!str || !str.startsWith('enc:')) return str || '';
  try { return safeStorage.decryptString(Buffer.from(str.slice(4), 'base64')); } catch { return ''; }
}

function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch {}
  s = { ...DEFAULTS, ...s };
  s.openrouterKey = decrypt(s.openrouterKey);
  if (!s.notesDir) s.notesDir = path.join(app.getPath('documents'), 'Amber');
  fs.mkdirSync(s.notesDir, { recursive: true });
  return s;
}

function saveSettings(s) {
  const out = { ...s, openrouterKey: encrypt(s.openrouterKey) };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(out, null, 2));
}

let settings;

/* ------------------------------------------------------------------- notes */

const safeName = (n) => String(n).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 120) || 'Untitled';
const notePath = (name) => {
  const p = path.join(settings.notesDir, safeName(name) + '.md');
  if (!p.startsWith(path.resolve(settings.notesDir))) throw new Error('bad path');
  return p;
};

function listNotes() {
  return fs.readdirSync(settings.notesDir, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.(md|txt)$/i.test(d.name))
    .map((d) => {
      const full = path.join(settings.notesDir, d.name);
      const st = fs.statSync(full);
      let preview = '';
      try {
        preview = fs.readFileSync(full, 'utf8').slice(0, 400)
          .replace(/!\[[^\]]*\]\([^)]*\)/g, '[image]')
          .replace(/\s+/g, ' ').trim().slice(0, 160);
      } catch {}
      return { name: d.name.replace(/\.(md|txt)$/i, ''), file: d.name, mtime: st.mtimeMs, preview };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

function uniqueName(base) {
  let name = safeName(base), i = 2;
  while (fs.existsSync(notePath(name))) name = `${safeName(base)} ${i++}`;
  return name;
}

let watcher = null, watchTimer = null;
function watchNotes() {
  if (watcher) watcher.close();
  try {
    watcher = fs.watch(settings.notesDir, () => {
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => win && !win.isDestroyed() && win.webContents.send('notes:changed'), 150);
    });
  } catch {}
}

ipcMain.handle('notes:list', () => listNotes());
ipcMain.handle('notes:read', (_e, name) => {
  const p = notePath(name);
  if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  const txt = p.replace(/\.md$/, '.txt');
  return fs.existsSync(txt) ? fs.readFileSync(txt, 'utf8') : '';
});
ipcMain.handle('notes:write', (_e, name, content) => { fs.writeFileSync(notePath(name), content, 'utf8'); return true; });
ipcMain.handle('notes:create', (_e, base) => {
  const name = uniqueName(base || 'Untitled');
  fs.writeFileSync(notePath(name), '', 'utf8');
  return name;
});
ipcMain.handle('notes:rename', (_e, oldName, newName) => {
  const target = safeName(newName);
  if (target === oldName) return oldName;
  const name = uniqueName(target);
  fs.renameSync(notePath(oldName), notePath(name));
  return name;
});
ipcMain.handle('notes:delete', async (_e, name) => {
  await shell.trashItem(notePath(name)).catch(() => fs.unlinkSync(notePath(name)));
  return true;
});
ipcMain.handle('notes:path', (_e, name) => notePath(name));

// Images pasted or dropped into a note live in <notes>/assets and are referenced
// from the Markdown as ![](assets/<file>), so agents can see them as plain files.
const IMAGE_EXT = /^(png|jpe?g|gif|webp|bmp|svg)$/i;
function assetAbs(rel) {
  const root = path.resolve(settings.notesDir);
  const p = path.resolve(root, String(rel));
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('path outside notes folder');
  return p;
}
ipcMain.handle('notes:saveImage', (_e, noteName, bytes, ext) => {
  ext = String(ext || 'png').toLowerCase().replace('jpeg', 'jpg');
  if (!IMAGE_EXT.test(ext)) ext = 'png';
  const dir = path.join(settings.notesDir, 'assets');
  fs.mkdirSync(dir, { recursive: true });
  const slug = safeName(noteName || 'note').replace(/\s+/g, '-').toLowerCase().slice(0, 40) || 'note';
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  let file = `${slug}-${stamp}.${ext}`;
  for (let i = 2; fs.existsSync(path.join(dir, file)); i++) file = `${slug}-${stamp}-${i}.${ext}`;
  fs.writeFileSync(path.join(dir, file), Buffer.from(bytes));
  return `assets/${file}`;
});
ipcMain.handle('notes:assetPath', (_e, rel) => assetAbs(rel));
ipcMain.handle('notes:showAsset', (_e, rel) => shell.showItemInFolder(assetAbs(rel)));
ipcMain.handle('notes:openAsset', (_e, rel) => shell.openPath(assetAbs(rel)));
ipcMain.handle('notes:openFolder', () => shell.openPath(settings.notesDir));

/* ---------------------------------------------------------------- settings */

ipcMain.handle('settings:get', () => ({ ...settings, platform: process.platform, home: os.homedir() }));
ipcMain.handle('settings:set', (_e, patch) => {
  const prevDir = settings.notesDir;
  settings = { ...settings, ...patch };
  if (settings.notesDir !== prevDir) { fs.mkdirSync(settings.notesDir, { recursive: true }); watchNotes(); }
  if (patch.theme) nativeTheme.themeSource = settings.theme;   // fires 'updated' → window chrome follows
  saveSettings(settings);
  return settings;
});

/* ------------------------------------------------------------------- theme */
// settings.theme is 'system' | 'light' | 'dark'. nativeTheme resolves 'system'
// and drives prefers-color-scheme in the page, so both sides always agree.
const CHROME = {
  dark: { bg: '#0e0f11', symbol: '#a5a7ad' },
  light: { bg: '#f4f3f0', symbol: '#5a5751' },
};
const effectiveTheme = () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
const themeChrome = () => CHROME[effectiveTheme()];
function applyChromeTheme() {
  if (!win || win.isDestroyed()) return;
  const c = themeChrome();
  win.setBackgroundColor(c.bg);
  if (!isMac) { try { win.setTitleBarOverlay({ color: c.bg, symbolColor: c.symbol }); } catch {} }
}
ipcMain.handle('dialog:pickFolder', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: current });
  return r.canceled ? null : r.filePaths[0];
});

/* --------------------------------------------------------------- terminals */

const terms = new Map();
let nextId = 1;

function shellCmd() {
  return isWin ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
}

// Run a CLI inside an interactive shell so the tab stays usable after it exits,
// and show a friendly install hint when the CLI is missing.
function cliInShell(bin, args, installHint) {
  const full = [bin, ...args].join(' ');
  if (isWin) {
    const script =
      `if (Get-Command ${bin} -ErrorAction SilentlyContinue) { ${full} } ` +
      `else { Write-Host ''; Write-Host '  ${bin} is not installed.' -ForegroundColor Yellow; ` +
      `Write-Host '  Install it with:  ${installHint}' -ForegroundColor Cyan; Write-Host '' }`;
    return { file: 'powershell.exe', args: ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', script] };
  }
  const sh = process.env.SHELL || '/bin/bash';
  const script = `if command -v ${bin} >/dev/null 2>&1; then ${full}; else printf '\\n  ${bin} is not installed.\\n  Install it with:  ${installHint}\\n\\n'; fi; exec ${sh} -i`;
  return { file: sh, args: ['-ic', script] };
}

// electron.exe is a GUI-subsystem binary on Windows and gets no console inside a
// pseudo-terminal, so prefer a real `node` from PATH for the built-in agent.
let nodeBin;
function findNode() {
  if (nodeBin !== undefined) return nodeBin;
  nodeBin = null;
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync(isWin ? 'where.exe' : 'which', ['node'], { encoding: 'utf8', windowsHide: true });
    nodeBin = out.split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s)) || null;
  } catch {}
  return nodeBin;
}

function builtinAgent(provider) {
  const node = findNode();
  const env = {
    ELECTRON_RUN_AS_NODE: '1',
    AGENT_PROVIDER: provider,
    AGENT_FULL_ACCESS: settings.fullAccess ? '1' : '0',
    AGENT_NOTES_DIR: settings.notesDir,
  };
  if (provider === 'openrouter') {
    Object.assign(env, {
      AGENT_BASE_URL: 'https://openrouter.ai/api/v1',
      AGENT_API_KEY: settings.openrouterKey,
      AGENT_MODEL: settings.openrouterModel,
    });
  } else {
    Object.assign(env, {
      AGENT_BASE_URL: settings.ollamaUrl.replace(/\/+$/, '') + '/v1',
      AGENT_API_KEY: 'ollama',
      AGENT_MODEL: settings.ollamaModel,
    });
  }
  return { file: node || process.execPath, args: [path.join(__dirname, 'agent', 'agent.js')], env };
}

function launchSpec(kind) {
  const fa = settings.fullAccess;
  switch (kind) {
    case 'claude':
      return cliInShell('claude', fa ? ['--dangerously-skip-permissions'] : [], 'npm i -g @anthropic-ai/claude-code');
    case 'codex':
      return cliInShell('codex', fa ? ['--dangerously-bypass-approvals-and-sandbox'] : [], 'npm i -g @openai/codex');
    case 'grok':
      return cliInShell('grok', [], 'npm i -g @vibe-kit/grok-cli');
    case 'ollama':
      return builtinAgent('ollama');
    case 'openrouter':
      return builtinAgent('openrouter');
    case 'cmd':
      return { file: 'cmd.exe', args: [] };
    default:
      return { file: shellCmd(), args: isWin ? ['-NoLogo'] : isMac ? ['-l'] : [] };   // Terminal.app opens login shells too
  }
}

ipcMain.handle('term:create', (_e, { kind, cols, rows }) => {
  const spec = launchSpec(kind);
  let cwd = settings.cwd || settings.notesDir;
  if (!fs.existsSync(cwd)) cwd = os.homedir();
  const env = {
    ...process.env, ...(spec.env || {}), TERM: 'xterm-256color', COLORTERM: 'truecolor',
    COLORFGBG: effectiveTheme() === 'dark' ? '15;0' : '0;15',   // lets CLIs detect a light/dark background
  };
  if (!spec.env || !spec.env.ELECTRON_RUN_AS_NODE) delete env.ELECTRON_RUN_AS_NODE;
  // Don't leak session markers if Amber itself was launched from inside an agent.
  for (const k of Object.keys(env)) {
    if (/^(CLAUDECODE|CLAUDE_PID|CLAUDE_CODE_(ENTRYPOINT|CHILD_.*|MESSAGING_.*|SESSION_.*))$/.test(k)) delete env[k];
  }

  const p = pty.spawn(spec.file, spec.args, {
    name: 'xterm-256color',
    cols: cols || 80,
    rows: rows || 24,
    cwd,
    env,
    useConpty: true,
  });
  const id = nextId++;
  terms.set(id, p);
  p.onData((d) => win && !win.isDestroyed() && win.webContents.send('term:data', id, d));
  p.onExit(({ exitCode }) => {
    terms.delete(id);
    win && !win.isDestroyed() && win.webContents.send('term:exit', id, exitCode);
  });
  return { id, cwd };
});
ipcMain.on('term:write', (_e, id, data) => terms.get(id)?.write(data));
ipcMain.on('term:resize', (_e, id, cols, rows) => {
  try { if (cols > 0 && rows > 0) terms.get(id)?.resize(cols, rows); } catch {}
});
ipcMain.on('term:kill', (_e, id) => {
  try { terms.get(id)?.kill(); } catch {}
  terms.delete(id);
});
ipcMain.on('open:external', (_e, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});

/* --------------------------------------------------------------- clipboard */

// Electron's clipboard is async here: read() gives ClipboardItems (types + getType → Blob).
async function clipboardBytes(items, type) {
  for (const it of items) {
    if (it.types.includes(type)) return Buffer.from(await (await it.getType(type)).arrayBuffer());
  }
  return null;
}

// What a paste in the terminal should insert: file paths, text, or an image.
// Images are saved to a temp PNG when the receiving tab needs a path.
ipcMain.handle('clipboard:payload', async (_e, { saveImage } = {}) => {
  const items = await clipboard.read();

  // Files copied in Explorer / Finder arrive as file:// URLs.
  const uris = await clipboardBytes(items, 'text/uri-list');
  if (uris) {
    const paths = uris.toString('utf8').split(/\r?\n/).map((s) => s.trim())
      .filter((u) => u.startsWith('file:')).map((u) => fileURLToPath(u));
    if (paths.length) return { type: 'files', paths };
  }

  const text = await clipboard.readText();
  if (text) return { type: 'text', text };

  const imageType = items.flatMap((it) => it.types).find((t) => t.startsWith('image/'));
  if (imageType) {
    if (!saveImage) return { type: 'image' };
    const bytes = await clipboardBytes(items, imageType);
    const ext = imageType.split('/')[1].replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
    const dir = path.join(os.tmpdir(), 'amber-paste');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `paste-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`);
    fs.writeFileSync(file, bytes);
    return { type: 'image', path: file };
  }
  return { type: 'empty' };
});
ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(String(text)));
// Copy an image file from the notes folder to the clipboard (as PNG, which every app accepts).
ipcMain.handle('clipboard:writeImage', async (_e, rel) => {
  const img = nativeImage.createFromPath(assetAbs(rel));
  if (img.isEmpty()) throw new Error('could not read image');
  const png = img.toPNG();
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  return true;
});

/* ------------------------------------------------------------------ window */

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: themeChrome().bg,
    title: 'Amber',
    icon: path.join(__dirname, '..', 'assets', isWin ? 'icon.ico' : 'icon.png'),
    titleBarStyle: 'hidden',
    // Windows and Linux draw their min/max/close buttons over the hidden title bar; macOS keeps its traffic lights.
    titleBarOverlay: isMac ? undefined : { color: themeChrome().bg, symbolColor: themeChrome().symbol, height: 40 },
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.removeMenu();
  // A reload starts a fresh UI, so end the terminals the old page owned.
  win.webContents.on('did-start-loading', () => {
    for (const p of terms.values()) { try { p.kill(); } catch {} }
    terms.clear();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key === 'I'))) {
      win.webContents.toggleDevTools();
    }
  });
}

if (isWin) app.setAppUserModelId('com.amber.notes');

app.whenReady().then(() => {
  settings = loadSettings();
  saveSettings(settings);
  nativeTheme.themeSource = settings.theme;
  nativeTheme.on('updated', applyChromeTheme);
  watchNotes();
  createWindow();
  if (SMOKE) smokeTest();
});

// Proves a packaged build works: the page loads and a pseudo-terminal runs a command.
function smokeTest() {
  let finished = false;
  const done = (ok, msg) => { if (finished) return; finished = true; console.log(`[smoke] ${ok ? 'PASS' : 'FAIL'}: ${msg}`); app.exit(ok ? 0 : 1); };
  setTimeout(() => done(false, 'timed out'), 60000);
  win.webContents.once('did-fail-load', (_e, code, desc) => done(false, `page failed to load: ${code} ${desc}`));
  win.webContents.once('did-finish-load', () => {
    let buf = '';
    const p = pty.spawn(shellCmd(), isWin ? ['-NoLogo', '-NoProfile', '-Command', 'echo amber-smoke-$(1+1)'] : ['-c', 'echo amber-smoke-$((1+1))'],
      { name: 'xterm-256color', cols: 80, rows: 24, cwd: os.homedir(), env: process.env, useConpty: true });
    p.onData((d) => { buf += d; if (buf.includes('amber-smoke-2')) { try { p.kill(); } catch {} done(true, `page loaded, pty ran ${shellCmd()}`); } });
    p.onExit(({ exitCode }) => setTimeout(() => done(false, `shell exited (${exitCode}) without output: ${JSON.stringify(buf.slice(-300))}`), 500));
  });
}

app.on('window-all-closed', () => {
  for (const p of terms.values()) { try { p.kill(); } catch {} }
  app.quit();
});
