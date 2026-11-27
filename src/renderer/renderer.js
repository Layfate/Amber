/* global Terminal, FitAddon, WebLinksAddon, WebglAddon */
const $ = (s) => document.querySelector(s);
/* global api — exposed by preload.js */
let settings = {};

const toast = (() => {
  let t;
  return (msg) => {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(t);
    t = setTimeout(() => el.classList.remove('show'), 2200);
  };
})();

const escapeHtml = (s) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function timeAgo(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 604800) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}

/* ========================================================================
   AGENTS
   ======================================================================== */
// Logos come from logos.js (official brand marks).
const AGENTS = [
  { kind: 'claude', name: 'Claude Code' },
  { kind: 'codex', name: 'Codex' },
  { kind: 'grok', name: 'Grok' },
  { kind: 'ollama', name: 'Ollama' },
  { kind: 'openrouter', name: 'OpenRouter' },
  { kind: 'shell', name: 'Terminal' },
  { kind: 'cmd', name: 'Command Prompt', windowsOnly: true },
];
const agentOf = (kind) => AGENTS.find((a) => a.kind === kind) || AGENTS.find((a) => a.kind === 'shell');

function renderAgentPickers() {
  $('#agentGrid').innerHTML = AGENTS.map((a) => `
    <button class="agent-card" data-kind="${a.kind}">
      ${logoSvg(a.kind, 40)}
      <span class="a-name">${escapeHtml(a.name)}</span>
    </button>`).join('');
  $('#agentMenu').innerHTML = AGENTS.map((a) => `
    <button class="menu-item" data-kind="${a.kind}">
      ${logoSvg(a.kind, 18)}
      <span>${escapeHtml(a.name)}</span>
    </button>`).join('');
  for (const el of document.querySelectorAll('[data-kind]')) {
    el.addEventListener('click', () => { closeMenu(); openTab(el.dataset.kind); });
  }
  updateAccessNote();
}

function updateAccessNote() {
  $('#accessNote').innerHTML = settings.fullAccess
    ? `<b>● Full access</b> · agents act without asking`
    : `<b class="safe">● Safe mode</b> · agents ask before acting`;
}

/* ========================================================================
   NOTES
   ======================================================================== */
const titleInput = $('#noteTitle');
const notes = { list: [], current: null, dirty: false, timer: null, lastSaved: '' };

// Relative image paths in a note (assets/x.png) resolve against the notes folder.
function noteImageUrl(src) {
  if (/^(https?:|data:|file:)/i.test(src)) return src;
  const abs = `${settings.notesDir}/${src}`.replace(/\\/g, '/');
  return 'file:///' + encodeURI(abs).replace(/#/g, '%23').replace(/\?/g, '%3F');
}
const isLocalAsset = (src) => !/^(https?:|data:)/i.test(src);

async function copyNoteImage(src) {
  if (!isLocalAsset(src)) { api.clipboard.write(src); toast('Image link copied'); return; }
  try { await api.clipboard.writeImage(src); toast('Image copied'); } catch { toast('Could not copy that image'); }
}

const editor = new NoteEditor($('#editor'), {
  resolveSrc: noteImageUrl,
  filePath: (file) => api.filePath(file),
  saveImage: async (file) => {
    if (!notes.current) throw new Error('no note open');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = (file.type.split('/')[1] || 'png').replace('svg+xml', 'svg');
    const rel = await api.notes.saveImage(notes.current, bytes, ext);
    toast('Image added');
    return rel;
  },
  onCopyImage: copyNoteImage,
  onImageContextMenu: (src, x, y, block) => {
    const local = isLocalAsset(src);
    showContextMenu(x, y, [
      { label: 'Copy image', icon: 'M9 9h10v12H9zM5 15V3h10', action: () => copyNoteImage(src) },
      ...(local ? [
        { label: 'Open image', icon: 'M14 3h7v7M21 3l-9 9M19 14v6H4V5h6', action: () => api.notes.openAsset(src) },
        { label: 'Show in folder', icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', action: () => api.notes.showAsset(src) },
      ] : []),
      { sep: true },
      { label: 'Remove from note', icon: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', danger: true, action: () => editor.removeBlock(block) },
    ]);
  },
});

function setSaveState(text) { $('#saveState').textContent = text; }

function updateStats() {
  const v = editor.value;
  const textOnly = v.replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, '');
  const images = (v.match(/^!\[[^\]]*\]\([^)]*\)\s*$/gm) || []).length;
  const words = (textOnly.match(/\S+/g) || []).length;
  const sel = editor.selectionEnd - editor.selectionStart;
  $('#stats').textContent = `${words.toLocaleString()} words · ${textOnly.length.toLocaleString()} chars` +
    `${images ? ` · ${images} image${images > 1 ? 's' : ''}` : ''}${sel > 0 ? ` · ${sel} selected` : ''}`;
}

function renderNoteList() {
  if (notes.renaming) return;   // don't wipe an inline rename that's in progress
  const q = $('#search').value.trim().toLowerCase();
  const items = notes.list.filter((n) => !q || n.name.toLowerCase().includes(q) || n.preview.toLowerCase().includes(q));
  $('#noteList').innerHTML = items.length
    ? items.map((n) => `
      <div class="note-item ${n.name === notes.current ? 'active' : ''}" data-name="${escapeHtml(n.name)}" title="Double-click to rename · right-click for options">
        <div class="n-title">${escapeHtml(n.name)}</div>
        <div class="n-meta">${timeAgo(n.mtime)} · ${escapeHtml(n.preview || 'Empty note')}</div>
      </div>`).join('')
    : `<div class="empty-list">${q ? 'No matches' : 'No notes yet'}</div>`;
}

// One set of listeners on the list itself, so re-renders never drop a click.
(() => {
  const list = $('#noteList');
  const itemOf = (e) => e.target.closest('.note-item');
  list.addEventListener('click', (e) => {
    const el = itemOf(e);
    if (el && !e.target.closest('.n-rename') && el.dataset.name !== notes.current) openNote(el.dataset.name);
  });
  list.addEventListener('dblclick', (e) => {
    const el = itemOf(e);
    if (el && !e.target.closest('.n-rename')) { e.preventDefault(); startInlineRename(el.dataset.name); }
  });
  list.addEventListener('contextmenu', (e) => {
    const el = itemOf(e);
    if (!el) return;
    e.preventDefault();
    const name = el.dataset.name;
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Rename', icon: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4', action: () => startInlineRename(name) },
      { label: 'Copy file path', icon: 'M9 9h10v12H9zM5 15V3h10', action: async () => { api.clipboard.write(await api.notes.path(name)); toast('Path copied'); } },
      { sep: true },
      { label: 'Delete', icon: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', danger: true, action: () => deleteNote(name) },
    ]);
  });
})();

// Turn a card's title into a text field. Enter or clicking away saves, Escape cancels.
function startInlineRename(name) {
  const el = [...document.querySelectorAll('.note-item')].find((n) => n.dataset.name === name);
  if (!el) return;
  const titleEl = el.querySelector('.n-title');
  const input = document.createElement('input');
  input.className = 'n-rename';
  input.value = name;
  input.spellcheck = false;
  titleEl.replaceWith(input);
  notes.renaming = true;
  input.focus();
  input.select();
  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    notes.renaming = false;
    const wanted = input.value.trim();
    if (commit && wanted && wanted !== name) await renameNote(name, wanted);
    else renderNoteList();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

async function renameNote(oldName, wanted) {
  if (oldName === notes.current) await flushSave();
  const name = await api.notes.rename(oldName, wanted);
  if (oldName === notes.current) {
    notes.current = name;
    titleInput.value = name;
    $('#titleCenter').textContent = name;
  }
  await refreshList();
  return name;
}

async function deleteNote(name) {
  const wasCurrent = name === notes.current;
  if (wasCurrent) { clearTimeout(notes.timer); notes.dirty = false; }
  await api.notes.remove(name);
  if (wasCurrent) notes.current = null;
  await refreshList();
  if (wasCurrent) {
    if (notes.list.length) await openNote(notes.list[0].name);
    else await newNote();
  }
  toast(`Moved "${name}" to the Recycle Bin`);
}

/* ---------------------------------------------------------- context menu */
function showContextMenu(x, y, items) {
  const menu = $('#ctxMenu');
  menu.innerHTML = items.map((it, i) => it.sep
    ? '<div class="ctx-sep"></div>'
    : `<button class="ctx-item ${it.danger ? 'danger' : ''}" data-i="${i}"><svg viewBox="0 0 24 24"><path d="${it.icon}"/></svg>${escapeHtml(it.label)}</button>`).join('');
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
  menu.onclick = (e) => {
    const b = e.target.closest('.ctx-item');
    if (!b) return;
    hideContextMenu();
    items[Number(b.dataset.i)].action();
  };
}
function hideContextMenu() { $('#ctxMenu').hidden = true; }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctxMenu')) hideContextMenu(); });
window.addEventListener('blur', hideContextMenu);
window.addEventListener('resize', hideContextMenu);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideContextMenu(); });

async function refreshList() {
  notes.list = await api.notes.list();
  renderNoteList();
}

async function flushSave() {
  if (!notes.current || !notes.dirty) return;
  clearTimeout(notes.timer);
  const content = editor.value;
  await api.notes.write(notes.current, content);
  notes.lastSaved = content;
  notes.dirty = false;
  setSaveState('Saved');
}

async function openNote(name) {
  await flushSave();
  notes.current = name;
  const content = await api.notes.read(name);
  editor.value = content;
  editor.scrollTop = 0;
  notes.lastSaved = content;
  notes.dirty = false;
  titleInput.value = name;
  setSaveState('');
  updateStats();
  renderNoteList();
  $('#titleCenter').textContent = name;
}

async function newNote() {
  await flushSave();
  const name = await api.notes.create('Untitled');
  await refreshList();
  await openNote(name);
  titleInput.focus();
  titleInput.select();
}

editor.addEventListener('input', () => {
  notes.dirty = true;
  setSaveState('Editing…');
  updateStats();
  clearTimeout(notes.timer);
  notes.timer = setTimeout(flushSave, 500);
});
editor.addEventListener('select', updateStats);
editor.addEventListener('keyup', updateStats);
editor.addEventListener('mouseup', updateStats);
editor.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.ctrlKey) {
    e.preventDefault();
    document.execCommand('insertText', false, '\t');
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendToAI(); }
});

async function commitTitle() {
  if (!notes.current) return;
  const wanted = titleInput.value.trim() || 'Untitled';
  if (wanted === notes.current) return;
  await renameNote(notes.current, wanted);
}
titleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); editor.focus(); }
  if (e.key === 'Escape') { titleInput.value = notes.current || ''; editor.focus(); }
});
titleInput.addEventListener('blur', commitTitle);

$('#newNote').addEventListener('click', newNote);
$('#search').addEventListener('input', renderNoteList);
$('#openFolder').addEventListener('click', () => api.notes.openFolder());
$('#deleteNote').addEventListener('click', async () => {
  if (!notes.current) return;
  if (!confirm(`Move "${notes.current}" to the Recycle Bin?`)) return;
  await deleteNote(notes.current);
});

// Agents may edit note files directly — keep the editor in sync.
api.notes.onChanged(async () => {
  await refreshList();
  if (!notes.current) return;
  if (!notes.list.some((n) => n.name === notes.current)) {
    if (notes.list.length) openNote(notes.list[0].name);
    return;
  }
  if (notes.dirty) return;
  const disk = await api.notes.read(notes.current);
  if (disk !== editor.value) {
    const { selectionStart: s, selectionEnd: e, scrollTop } = editor;
    const typing = document.activeElement === editor.el;
    editor.value = disk;
    notes.lastSaved = disk;
    if (typing) editor.setSelectionRange(Math.min(s, disk.length), Math.min(e, disk.length));
    editor.scrollTop = scrollTop;
    updateStats();
    setSaveState('Updated from disk');
  }
});

const WELCOME = `Welcome to Amber ✦

The left side is your notepad. Notes save automatically as Markdown files in your notes folder (click the folder link at the bottom-left to open it).

The right side is a real terminal running AI agents:
• Claude Code: runs the claude CLI
• Codex: runs the codex CLI
• Grok: runs the grok CLI
• Ollama: local models through the built-in agent
• OpenRouter: any model with your API key (set it in Settings ⚙)
• __SHELL__: a plain shell

Agents start in your notes folder, so you can ask things like "summarize all my notes" or "turn this note into a todo list" and watch this page update live.

Shortcuts
• Ctrl+Enter: send the selection (or the whole note) to the active AI
• Ctrl+N: new note
• Ctrl+T: new agent terminal
• Ctrl+Tab: next terminal tab
• Ctrl+1 / Ctrl+2: show or hide the notepad / terminal
• Drag the bar in the middle to resize, double-click it to reset
`;

/* ========================================================================
   TERMINALS
   ======================================================================== */
const tabs = new Map();      // localKey -> tab
let activeKey = null;
let keySeq = 0;
const ptyToKey = new Map();
const earlyData = new Map(); // pty data that arrived before registration

const TERM_FONT = '"JetBrains Mono Variable", "JetBrains Mono", "Cascadia Mono", Consolas, monospace';

// xterm rounds the cell width down to whole device pixels. JetBrains Mono is 0.6em
// wide, so at e.g. 13px (7.8px) the cell would lose most of a pixel and glyphs crowd.
// Add 1px of spacing whenever rounding loses half a pixel or more.
function cellSpacing(fontSize) {
  const w = fontSize * 0.6 * (window.devicePixelRatio || 1);
  return w - Math.floor(w) >= 0.5 ? 1 : 0;
}

// Terminal palettes matched to the app themes. In light mode "white" ANSI colors are
// mapped to dark grays so CLIs that print bold white stay readable on a light background.
const XTERM_THEMES = {
  dark: {
    background: '#111214', foreground: '#e4e4e7', cursor: '#ffb948', cursorAccent: '#111214',
    selectionBackground: 'rgba(245,165,36,0.30)',
    black: '#2a2b2f', red: '#f27272', green: '#62d39b', yellow: '#f0c674', blue: '#71a7f5', magenta: '#c19bf5', cyan: '#5ccfcf', white: '#d4d4d8',
    brightBlack: '#6e7178', brightRed: '#ff8f8f', brightGreen: '#83e6b4', brightYellow: '#ffd98f', brightBlue: '#93bdff', brightMagenta: '#d4b8ff', brightCyan: '#86e3e3', brightWhite: '#fafafa',
  },
  light: {
    background: '#fbfaf7', foreground: '#2a2825', cursor: '#d9890b', cursorAccent: '#fbfaf7',
    selectionBackground: 'rgba(240,160,30,0.26)',
    black: '#2a2825', red: '#c63d36', green: '#2c8a4e', yellow: '#a86800', blue: '#2a66c9', magenta: '#8a4fc9', cyan: '#1d8686', white: '#6b675f',
    brightBlack: '#8f8b83', brightRed: '#d9473f', brightGreen: '#35a05d', brightYellow: '#c27c00', brightBlue: '#3a78e0', brightMagenta: '#9d62dc', brightCyan: '#239c9c', brightWhite: '#3a3732',
  },
};

/* ----------------------------------------------------------------- theme */
// settings.theme: 'system' | 'light' | 'dark'. The main process sets nativeTheme from
// it, so prefers-color-scheme in this page always reflects the effective theme.
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function currentTheme() {
  const t = settings.theme || 'system';
  return t === 'system' ? (darkQuery.matches ? 'dark' : 'light') : t;
}
function termThemeOptions() {
  const t = currentTheme();
  // Light backgrounds: let xterm lift low-contrast colors (e.g. CLIs built for dark terminals).
  return { theme: XTERM_THEMES[t], minimumContrastRatio: t === 'light' ? 4.5 : 1 };
}
function applyTheme(animate) {
  const root = document.documentElement;
  const t = currentTheme();
  if (animate && root.dataset.theme && root.dataset.theme !== t) {
    root.classList.add('theme-switching');
    setTimeout(() => root.classList.remove('theme-switching'), 320);
  }
  root.dataset.theme = t;
  for (const tab of tabs.values()) Object.assign(tab.term.options, termThemeOptions());
  const btn = document.getElementById('themeToggle');
  if (btn) {
    btn.title = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
    btn.querySelector('.sun').style.display = t === 'dark' ? '' : 'none';
    btn.querySelector('.moon').style.display = t === 'dark' ? 'none' : '';
  }
  for (const b of document.querySelectorAll('[data-theme-opt]')) b.classList.toggle('active', b.dataset.themeOpt === (settings.theme || 'system'));
}
async function setTheme(theme) {
  settings.theme = theme;
  applyTheme(true);
  await api.settings.set({ theme });
}
darkQuery.addEventListener('change', () => applyTheme(true));

function renderTabs() {
  $('#tabs').innerHTML = [...tabs.values()].map((t) => {
    const a = agentOf(t.kind);
    return `<div class="tab ${t.key === activeKey ? 'active' : ''} ${t.exited ? 'exited' : ''}" data-key="${t.key}" title="${escapeHtml(t.cwd || '')}">
      ${logoSvg(t.kind, 14)}${escapeHtml(t.title)}
      <span class="x" data-close="${t.key}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></span>
    </div>`;
  }).join('');
  for (const el of document.querySelectorAll('.tab')) {
    el.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(Number(el.dataset.key)); }
    });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) closeTab(Number(el.dataset.key));
      else activateTab(Number(el.dataset.key));
    });
  }
  $('#launcher').hidden = tabs.size > 0;
}

function fitTab(t) {
  if (!t || !t.host.classList.contains('active')) return;
  try {
    t.fit.fit();
    if (t.ptyId) api.term.resize(t.ptyId, t.term.cols, t.term.rows);
  } catch {}
}

function activateTab(key) {
  activeKey = key;
  for (const t of tabs.values()) t.host.classList.toggle('active', t.key === key);
  renderTabs();
  const t = tabs.get(key);
  if (t) requestAnimationFrame(() => { fitTab(t); t.term.focus(); });
}

async function spawnPty(t) {
  t.exited = false;
  const { id, cwd } = await api.term.create({ kind: t.kind, cols: t.term.cols, rows: t.term.rows });
  t.ptyId = id;
  t.cwd = cwd;
  ptyToKey.set(id, t.key);
  const buffered = earlyData.get(id);
  if (buffered) { t.term.write(buffered.join('')); earlyData.delete(id); }
  renderTabs();
}

/* ---------------------------------------------------------- copy / paste */
const quotePath = (p) => (/[\s'"&()]/.test(p) ? `"${p}"` : p);

function copySelection(t) {
  const sel = t.term.getSelection();
  if (!sel) return;
  api.clipboard.write(sel);
  t.term.clearSelection();
  toast('Copied');
}

// Ctrl+V / Alt+V / right-click: paste text, file paths, or an image.
// Claude Code and Codex read clipboard images themselves, so they get their
// own image-paste key; other tabs get the image saved to a file and its path.
const IS_WIN = navigator.userAgent.includes('Windows');
const NATIVE_IMAGE_KEY = { claude: IS_WIN ? '\x1bv' : '\x16', codex: '\x16' };

async function smartPaste(t) {
  if (!t.ptyId || t.exited) return;
  const native = NATIVE_IMAGE_KEY[t.kind];
  const p = await api.clipboard.payload({ saveImage: !native });
  if (p.type === 'text') t.term.paste(p.text);
  else if (p.type === 'files') t.term.paste(p.paths.map(quotePath).join(' ') + ' ');
  else if (p.type === 'image') {
    if (native) api.term.write(t.ptyId, native);
    else { t.term.paste(quotePath(p.path) + ' '); toast('Pasted image as a file path'); }
  }
  t.term.focus();
}

async function openTab(kind) {
  const a = agentOf(kind);
  const key = ++keySeq;
  const host = document.createElement('div');
  host.className = 'term-host';
  $('#termStack').appendChild(host);

  const term = new Terminal({
    fontFamily: TERM_FONT,
    fontSize: settings.fontSize || 13,
    fontWeight: '400',
    fontWeightBold: '600',
    lineHeight: 1.25,
    letterSpacing: cellSpacing(settings.fontSize || 13),
    cursorBlink: true,
    cursorStyle: 'bar',
    allowTransparency: false,   // keeps subpixel-quality glyphs in the WebGL renderer
    scrollback: 10000,
    ...termThemeOptions(),
    windowsPty: settings.platform === 'win32' ? { backend: 'conpty' } : undefined,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, uri) => api.openExternal(uri)));
  term.open(host);
  try {
    const gl = new WebglAddon.WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    term.loadAddon(gl);
  } catch { /* falls back to the DOM renderer */ }

  const sameKind = [...tabs.values()].filter((x) => x.kind === kind).length;
  const t = { key, kind, term, fit, host, ptyId: null, exited: false, title: sameKind ? `${a.name} ${sameKind + 1}` : a.name };
  tabs.set(key, t);

  term.attachCustomKeyEventHandler((e) => {
    const k = e.key.toLowerCase();
    const ctrl = e.ctrlKey || e.metaKey;
    const pasteKey = k === 'v' && ((ctrl && !e.altKey) || (e.altKey && !ctrl));   // Ctrl+V, Ctrl+Shift+V, Alt+V
    const copyKey = k === 'c' && ctrl && (term.hasSelection() || e.shiftKey);      // Ctrl+C with selection, Ctrl+Shift+C
    if (pasteKey || copyKey) e.preventDefault();  // also on keyup/keypress, so nothing leaks through
    if (e.type !== 'keydown') return !(pasteKey || copyKey);
    if (copyKey) { copySelection(t); return false; }
    if (pasteKey) { smartPaste(t); return false; }
    if (ctrl && e.key === 'Tab') return false;
    if (ctrl && (e.key === 't' || e.key === '1' || e.key === '2') && !e.shiftKey && !e.altKey) return false;
    if (t.exited && e.key === 'Enter') { term.clear(); spawnPty(t); return false; }
    return true;
  });
  term.onData((d) => { if (t.ptyId && !t.exited) api.term.write(t.ptyId, d); });
  // Right-click like Windows Terminal: copy when something is selected, otherwise paste.
  host.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (term.hasSelection()) copySelection(t); else smartPaste(t);
  });

  activateTab(key);
  fit.fit();
  await spawnPty(t);
  fitTab(t);
}

function closeTab(key) {
  const t = tabs.get(key);
  if (!t) return;
  if (t.ptyId) { api.term.kill(t.ptyId); ptyToKey.delete(t.ptyId); }
  t.term.dispose();
  t.host.remove();
  tabs.delete(key);
  if (activeKey === key) {
    const rest = [...tabs.keys()];
    activeKey = rest.length ? rest[rest.length - 1] : null;
    if (activeKey) activateTab(activeKey);
  }
  renderTabs();
}

api.term.onData((id, data) => {
  const key = ptyToKey.get(id);
  if (key == null) {
    if (!earlyData.has(id)) earlyData.set(id, []);
    earlyData.get(id).push(data);
    return;
  }
  tabs.get(key)?.term.write(data);
});
api.term.onExit((id) => {
  const key = ptyToKey.get(id);
  ptyToKey.delete(id);
  const t = tabs.get(key);
  if (!t) return;
  t.exited = true;
  t.ptyId = null;
  t.term.write('\r\n\x1b[2m[process exited — press Enter to restart]\x1b[0m\r\n');
  renderTabs();
});

new ResizeObserver(() => fitTab(tabs.get(activeKey))).observe($('#termStack'));

/* ---------------------------------------------------------- send to AI */
function activeTab() { return tabs.get(activeKey); }

function sendToTerminal(text, submit) {
  const t = activeTab();
  if (!t || t.exited) { toast('Open an agent on the right first'); openMenu(); return false; }
  t.term.paste(text);
  if (submit && t.kind !== 'shell') setTimeout(() => api.term.write(t.ptyId, '\r'), 150);
  t.term.focus();
  return true;
}

function sendToAI() {
  const { selectionStart: s, selectionEnd: e, value } = editor;
  const text = (s !== e ? value.slice(s, e) : value).trim();
  if (!text) { toast('Nothing to send — the note is empty'); return; }
  if (sendToTerminal(text, true)) toast(s !== e ? 'Sent selection to AI' : 'Sent note to AI');
}
$('#sendToAI').addEventListener('click', sendToAI);
$('#sendPath').addEventListener('click', async () => {
  if (!notes.current) return;
  await flushSave();
  const p = await api.notes.path(notes.current);
  sendToTerminal(`"${p}" `, false);
});

/* ---------------------------------------------------------- agent menu */
// The + sits right after the last tab, so open the menu toward whichever side has room.
function openMenu() {
  const menu = $('#agentMenu');
  const btn = $('#newTabBtn').getBoundingClientRect();
  const pane = $('#termPane').getBoundingClientRect();
  const alignRight = btn.left + 200 > pane.right - 8;
  menu.style.left = alignRight ? 'auto' : '0';
  menu.style.right = alignRight ? '0' : 'auto';
  menu.classList.add('open');
}
function closeMenu() { $('#agentMenu').classList.remove('open'); }
$('#newTabBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  if ($('#agentMenu').classList.contains('open')) closeMenu(); else openMenu();
});
document.addEventListener('click', (e) => { if (!e.target.closest('.new-tab')) closeMenu(); });

/* ========================================================================
   LAYOUT: splitter + pane toggles
   ======================================================================== */
const workspace = $('#workspace');
const notesPane = $('#notesPane');

function applySplit(frac) {
  frac = Math.min(0.8, Math.max(0.2, frac));
  notesPane.style.flexBasis = `${frac * 100}%`;
  return frac;
}

(() => {
  const splitter = $('#splitter');
  let dragging = false;
  splitter.addEventListener('mousedown', (e) => {
    dragging = true; e.preventDefault();
    splitter.classList.add('dragging'); document.body.classList.add('resizing');
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const r = workspace.getBoundingClientRect();
    settings.split = applySplit((e.clientX - r.left) / r.width);
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    splitter.classList.remove('dragging'); document.body.classList.remove('resizing');
    api.settings.set({ split: settings.split });
    fitTab(activeTab());
  });
  splitter.addEventListener('dblclick', () => { settings.split = applySplit(0.5); api.settings.set({ split: 0.5 }); });
})();

/* ---------------------------------------------------- note sidebar width */
const SIDEBAR = { min: 160, max: 420, def: 220, editorMin: 280 };
function clampSidebar(w) {
  const paneW = notesPane.getBoundingClientRect().width || 1000;
  const max = Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, paneW - SIDEBAR.editorMin));
  return Math.round(Math.min(max, Math.max(SIDEBAR.min, w)));
}
function applySidebarWidth(w) {
  const width = clampSidebar(w);
  $('.note-list').style.width = `${width}px`;
  return width;
}
(() => {
  const bar = $('#listSplitter');
  let dragging = false, startX = 0, startW = 0, pending = null, frame = 0;
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    pending = null;
    startX = e.clientX;
    startW = $('.note-list').getBoundingClientRect().width;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
    document.body.classList.add('resizing');
  });
  bar.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    pending = startW + (e.clientX - startX);
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (dragging && pending != null) applySidebarWidth(pending); });
  });
  // Finish on release, and also if capture is lost some other way (Alt+Tab, focus change).
  const finish = () => {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove('dragging');
    document.body.classList.remove('resizing');
    settings.sidebarWidth = applySidebarWidth(pending ?? startW);
    pending = null;
    api.settings.set({ sidebarWidth: settings.sidebarWidth });
  };
  bar.addEventListener('pointerup', (e) => { if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId); finish(); });
  bar.addEventListener('pointercancel', finish);
  bar.addEventListener('lostpointercapture', finish);
  bar.addEventListener('dblclick', () => {
    settings.sidebarWidth = applySidebarWidth(SIDEBAR.def);
    api.settings.set({ sidebarWidth: settings.sidebarWidth });
  });
  // Keep the saved width valid when the notes pane gets narrower (window or center divider).
  new ResizeObserver(() => applySidebarWidth(settings.sidebarWidth || SIDEBAR.def)).observe(notesPane);
})();

// Dropping a file anywhere else must never navigate the window away.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

function togglePane(which) {
  const cls = which === 'notes' ? 'notes-hidden' : 'term-hidden';
  const other = which === 'notes' ? 'term-hidden' : 'notes-hidden';
  workspace.classList.remove(other);
  workspace.classList.toggle(cls);
  $('#toggleNotes').classList.toggle('active', !workspace.classList.contains('notes-hidden'));
  $('#toggleTerm').classList.toggle('active', !workspace.classList.contains('term-hidden'));
  requestAnimationFrame(() => fitTab(activeTab()));
}
$('#toggleNotes').addEventListener('click', () => togglePane('notes'));
$('#toggleTerm').addEventListener('click', () => togglePane('term'));

/* ========================================================================
   SETTINGS
   ======================================================================== */
const fields = {
  sFullAccess: 'fullAccess', sCwd: 'cwd', sNotesDir: 'notesDir', sOrKey: 'openrouterKey',
  sOrModel: 'openrouterModel', sOllamaUrl: 'ollamaUrl', sOllamaModel: 'ollamaModel', sFontSize: 'fontSize',
};
function openSettings() {
  for (const [id, k] of Object.entries(fields)) {
    const el = document.getElementById(id);
    if (el.type === 'checkbox') el.checked = !!settings[k]; else el.value = settings[k] ?? '';
  }
  $('#sOrKey').type = 'password'; $('#revealKey').textContent = 'Show';
  $('#settingsModal').hidden = false;
}
function closeSettings() { $('#settingsModal').hidden = true; }
$('#openSettings').addEventListener('click', openSettings);
$('#closeSettings').addEventListener('click', closeSettings);
$('#cancelSettings').addEventListener('click', closeSettings);
$('#settingsModal').addEventListener('mousedown', (e) => { if (e.target.id === 'settingsModal') closeSettings(); });
$('#revealKey').addEventListener('click', () => {
  const el = $('#sOrKey');
  el.type = el.type === 'password' ? 'text' : 'password';
  $('#revealKey').textContent = el.type === 'password' ? 'Show' : 'Hide';
});
for (const b of document.querySelectorAll('[data-pick]')) {
  b.addEventListener('click', async () => {
    const input = document.getElementById(b.dataset.pick);
    const p = await api.settings.pickFolder(input.value || settings.notesDir);
    if (p) input.value = p;
  });
}
for (const a of document.querySelectorAll('[data-href]')) {
  a.addEventListener('click', (e) => { e.preventDefault(); api.openExternal(a.dataset.href); });
}
$('#saveSettings').addEventListener('click', async () => {
  const patch = {};
  for (const [id, k] of Object.entries(fields)) {
    const el = document.getElementById(id);
    patch[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) || 13 : el.value.trim();
  }
  const dirChanged = patch.notesDir !== settings.notesDir;
  await flushSave();
  settings = { ...settings, ...(await api.settings.set(patch)) };
  for (const t of tabs.values()) {
    t.term.options.fontSize = settings.fontSize;
    t.term.options.letterSpacing = cellSpacing(settings.fontSize);
    fitTab(t);
  }
  updateAccessNote();
  $('#folderLabel').textContent = shortPath(settings.notesDir);
  closeSettings();
  if (dirChanged) { notes.current = null; await loadNotes(); }
  toast('Settings saved — new tabs use the new settings');
});

const shortPath = (p) => (settings.home && p.startsWith(settings.home) ? '~' + p.slice(settings.home.length) : p);

/* ========================================================================
   SHORTCUTS + BOOT
   ======================================================================== */
window.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { closeMenu(); if (!$('#settingsModal').hidden) closeSettings(); }
  if (!ctrl) return;
  const k = e.key.toLowerCase();
  const inTerm = !!document.activeElement?.closest('.term-stack');
  if (k === 'n' && !e.shiftKey && !inTerm) { e.preventDefault(); newNote(); }
  else if (k === 't') { e.preventDefault(); if (workspace.classList.contains('term-hidden')) togglePane('term'); openMenu(); }
  else if (k === 's') { e.preventDefault(); flushSave(); }
  else if (e.key === '1') { e.preventDefault(); togglePane('notes'); }
  else if (e.key === '2') { e.preventDefault(); togglePane('term'); }
  else if (e.key === 'Tab' && tabs.size) {
    e.preventDefault();
    const keys = [...tabs.keys()];
    const i = keys.indexOf(activeKey);
    activateTab(keys[(i + (e.shiftKey ? -1 : 1) + keys.length) % keys.length]);
  }
}, true);

window.addEventListener('beforeunload', () => { if (notes.dirty) api.notes.write(notes.current, editor.value); });

async function loadNotes() {
  await refreshList();
  if (!notes.list.length) {
    const name = await api.notes.create('Welcome');
    await api.notes.write(name, welcomeText());
    await refreshList();
  }
  await openNote(notes.list[0].name);
}

// The welcome note names this platform's shell and modifier key.
function welcomeText() {
  const mac = settings.platform === 'darwin';
  return WELCOME.replace('__SHELL__', agentOf('shell').name).replace(/Ctrl\+(?!Tab)/g, mac ? '⌘' : 'Ctrl+');
}

// The terminal measures its cell size from the font when it opens, so make sure
// the bundled fonts are loaded before any terminal is created.
async function loadFonts() {
  const loads = ['400', '600'].flatMap((w) => [
    document.fonts.load(`${w} 13px "JetBrains Mono Variable"`),
    document.fonts.load(`${w} 13px "Geist Variable"`),
  ]);
  await Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
}

(async function boot() {
  await loadFonts();
  settings = await api.settings.get();
  if (settings.platform === 'darwin') document.body.classList.add('mac');
  const isWin = settings.platform === 'win32';
  agentOf('shell').name = isWin ? 'PowerShell' : 'Terminal';
  if (!isWin) AGENTS.splice(0, AGENTS.length, ...AGENTS.filter((a) => !a.windowsOnly));
  applyTheme(false);
  $('#themeToggle').addEventListener('click', () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark'));
  for (const b of document.querySelectorAll('[data-theme-opt]')) b.addEventListener('click', () => setTheme(b.dataset.themeOpt));
  applySplit(settings.split || 0.5);
  applySidebarWidth(settings.sidebarWidth || SIDEBAR.def);
  $('#folderLabel').textContent = shortPath(settings.notesDir);
  $('#toggleNotes').classList.add('active');
  $('#toggleTerm').classList.add('active');
  renderAgentPickers();
  renderTabs();
  await loadNotes();
  editor.focus();
})();
