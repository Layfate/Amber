import '@fontsource-variable/geist';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/cascadia-code';
import '@fontsource-variable/fira-code';
import '@fontsource-variable/geist-mono';
import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/poppins/400.css';
import '@fontsource/poppins/500.css';
import '@fontsource/poppins/600.css';
import '@xterm/xterm/css/xterm.css';
import './styles.css';

import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { api, type NoteFont, type TermFont, type NoteInfo, type NoteSort, type SearchHit, type Settings, type ThemeSetting } from './api';
import { Galaxy, type GalaxyNote } from './galaxy';
import { logoSvg } from './logos';
import { NoteEditor } from './note-editor';
import { FindBar } from './find-bar';
import { LinkLayer, linkKey } from './links';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
let settings = {} as Settings;

const toast = (() => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (msg: string) => {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(t);
    t = setTimeout(() => el.classList.remove('show'), 2200);
  };
})();

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));

function timeAgo(ms: number): string {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 604800) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}

const isMac = () => settings.platform === 'darwin';
const isWin = () => settings.platform === 'win32';
const trashName = () => (isWin() ? 'Recycle Bin' : 'Trash');

/* ========================================================================
   AGENTS
   ======================================================================== */
interface Agent { kind: string; name: string; windowsOnly?: boolean }
const AGENTS: Agent[] = [
  { kind: 'claude', name: 'Claude Code' },
  { kind: 'codex', name: 'Codex' },
  { kind: 'grok', name: 'Grok' },
  { kind: 'ollama', name: 'Ollama' },
  { kind: 'openrouter', name: 'OpenRouter' },
  { kind: 'shell', name: 'Terminal' },
  { kind: 'cmd', name: 'Command Prompt', windowsOnly: true },
];
const agentOf = (kind: string): Agent => AGENTS.find((a) => a.kind === kind) || AGENTS.find((a) => a.kind === 'shell')!;

function renderAgentPickers(): void {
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
  for (const el of document.querySelectorAll<HTMLElement>('[data-kind]')) {
    el.addEventListener('click', () => { closeMenu(); void openTab(el.dataset.kind!); });
  }
  updateAccessNote();
}

function updateAccessNote(): void {
  $('#accessNote').innerHTML = settings.fullAccess
    ? `<b>● Full access</b> · agents act without asking`
    : `<b class="safe">● Safe mode</b> · agents ask before acting`;
}

/* ========================================================================
   NOTES
   ======================================================================== */
const titleInput = $<HTMLInputElement>('#noteTitle');
const notes: {
  list: NoteInfo[]; current: string | null; dirty: boolean;
  timer?: ReturnType<typeof setTimeout>; lastSaved: string; renaming?: boolean; dragging?: boolean;
} = { list: [], current: null, dirty: false, lastSaved: '' };

// Relative image paths in a note (assets/x.png) are served from the notes folder.
const isLocalAsset = (src: string) => !/^(https?:|data:)/i.test(src);
const noteImageUrl = (src: string) => (isLocalAsset(src) ? api.notes.assetUrl(src) : src);

async function copyNoteImage(src: string): Promise<void> {
  if (!isLocalAsset(src)) { await api.clipboard.write(src); toast('Image link copied'); return; }
  try { await api.clipboard.writeImage(src); toast('Image copied'); } catch { toast('Could not copy that image'); }
}

const editor = new NoteEditor($('#editor'), {
  resolveSrc: noteImageUrl,
  saveImage: async (file) => {
    if (!notes.current) throw new Error('no note open');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = (file.type.split('/')[1] || 'png').replace('svg+xml', 'svg');
    const rel = await api.notes.saveImage(notes.current, bytes, ext);
    toast('Image added');
    return rel;
  },
  importImage: async (path) => {
    if (!notes.current) throw new Error('no note open');
    const rel = await api.notes.importImage(notes.current, path);
    toast('Image added');
    return rel;
  },
  onCopyImage: (src) => void copyNoteImage(src),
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

// Ctrl+F: find words in the open note.
const findBar = new FindBar($('#findBar'), editor.el);
function openFind(): void {
  if (workspace.classList.contains('notes-hidden')) togglePane('notes');
  closeGalaxy();
  findBar.open();
}

/* ------------------------------------------------ links between notes */
// [[Note name]] links: painted in the editor, Ctrl+click to follow, [[ to pick a note.
function findNote(target: string): NoteInfo | undefined {
  const k = linkKey(target);
  return notes.list.find((n) => linkKey(n.name) === k);
}
const linkLayer = new LinkLayer(editor, {
  exists: (target) => !!findNote(target),
  names: () => notes.list.map((n) => n.name),   // newest first
  current: () => notes.current,
  onOpen: (target) => void openLink(target),
  isMac,
});

/** Follow a link: open the note, or create it if it doesn't exist yet. */
async function openLink(target: string): Promise<void> {
  closeGalaxy();
  const hit = findNote(target);
  if (hit) { if (hit.name !== notes.current) await openNote(hit.name); return; }
  await flushSave();
  const name = await api.notes.create(target);
  await refreshList();
  await openNote(name);
  toast(`Created "${name}"`);
}

/** Notes that link to `name`. */
function backlinksOf(name: string): NoteInfo[] {
  const k = linkKey(name);
  return notes.list.filter((n) => n.name !== name && (n.links || []).some((l) => linkKey(l) === k));
}

function renderBacklinks(): void {
  const el = $('#backlinks');
  const from = notes.current ? backlinksOf(notes.current) : [];
  el.hidden = !from.length;
  el.innerHTML = !from.length ? '' :
    `<span class="bl-label"><svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>Linked from</span>` +
    from.map((n) => `<button class="bl-chip" data-name="${escapeHtml(n.name)}" title="Open ${escapeHtml(n.name)}">${escapeHtml(n.name)}</button>`).join('');
}
$('#backlinks').addEventListener('click', (e) => {
  const chip = (e.target as Element).closest<HTMLElement>('.bl-chip');
  if (chip) void openNote(chip.dataset.name!);
});

/* ------------------------------------------------------ full-text search */
// The sidebar search matches titles at once and note contents shortly after (in Rust).
const search: { q: string; hits: Map<string, SearchHit>; seq: number; timer?: ReturnType<typeof setTimeout> } =
  { q: '', hits: new Map(), seq: 0 };
const searchQuery = () => $<HTMLInputElement>('#search').value.trim();

function scheduleSearch(): void {
  clearTimeout(search.timer);
  const q = searchQuery();
  if (!q) { search.seq++; search.q = ''; search.hits = new Map(); return; }
  search.timer = setTimeout(async () => {
    const seq = ++search.seq;
    let hits: SearchHit[] = [];
    try { hits = await api.notes.search(q); } catch { /* folder gone: no content matches */ }
    if (seq !== search.seq) return;
    search.q = q.toLowerCase();
    search.hits = new Map(hits.map((h) => [h.name, h]));
    renderNoteList();
  }, 140);
}

/** Content matches for the query in the search box (empty until the search comes back). */
const contentHits = (): Map<string, SearchHit> => (search.q && search.q === searchQuery().toLowerCase() ? search.hits : new Map());

/** Escape `text` and wrap each case-insensitive occurrence of `q` in <mark>. */
function markHtml(text: string, q: string): string {
  if (!q) return escapeHtml(text);
  const lower = text.toLowerCase(), needle = q.toLowerCase();
  if (lower.length !== text.length) return escapeHtml(text);
  let out = '', i = 0;
  for (let j = lower.indexOf(needle); j !== -1; j = lower.indexOf(needle, i)) {
    out += escapeHtml(text.slice(i, j)) + `<mark>${escapeHtml(text.slice(j, j + needle.length))}</mark>`;
    i = j + needle.length;
  }
  return out + escapeHtml(text.slice(i));
}

/** After opening a note from a search, show where the words are. */
function revealSearch(name: string): void {
  const q = searchQuery();
  if (q && contentHits().has(name)) findBar.openWith(q);
}

function setSaveState(text: string): void { $('#saveState').textContent = text; }

function updateStats(): void {
  const v = editor.value;
  const textOnly = v.replace(/^!\[[^\]]*\]\([^)]*\)\s*$/gm, '');
  const images = (v.match(/^!\[[^\]]*\]\([^)]*\)\s*$/gm) || []).length;
  const words = (textOnly.match(/\S+/g) || []).length;
  const sel = editor.selectionEnd - editor.selectionStart;
  $('#stats').textContent = `${words.toLocaleString()} words · ${textOnly.length.toLocaleString()} chars` +
    `${images ? ` · ${images} image${images > 1 ? 's' : ''}` : ''}${sel > 0 ? ` · ${sel} selected` : ''}`;
}

/* ------------------------------------------------- pins, order and sorting */
const PIN_ICON = 'M8 3h8M10 3v6l-3.5 4h11L14 9V3M12 13v8';
const isPinned = (name: string) => (settings.pinnedNotes || []).includes(name);

function saveListPrefs(patch: Partial<Pick<Settings, 'pinnedNotes' | 'noteOrder' | 'noteSort'>>): void {
  settings = { ...settings, ...patch };
  void api.settings.set(patch);
}

/** Notes in display order: pinned first, then the rest, each by the chosen sort. */
function orderedNotes(): NoteInfo[] {
  const sort = settings.noteSort || 'recent';
  const list = [...notes.list];   // arrives newest first
  if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  else if (sort === 'custom') {
    // Notes that aren't in the saved order yet (new ones) go on top, newest first.
    const pos = new Map((settings.noteOrder || []).map((n, i) => [n, i]));
    list.sort((a, b) => (pos.get(a.name) ?? -1) - (pos.get(b.name) ?? -1));
  }
  const pinOrder = new Map((settings.pinnedNotes || []).map((n, i) => [n, i]));
  const pinned = list.filter((n) => pinOrder.has(n.name));
  if (sort === 'custom') pinned.sort((a, b) => pinOrder.get(a.name)! - pinOrder.get(b.name)!);
  return [...pinned, ...list.filter((n) => !pinOrder.has(n.name))];
}

function togglePin(name: string): void {
  const pins = (settings.pinnedNotes || []).filter((n) => n !== name);
  const pinning = pins.length === (settings.pinnedNotes || []).length;
  saveListPrefs({ pinnedNotes: pinning ? [...pins, name] : pins });
  renderNoteList();
  toast(pinning ? `Pinned "${name}"` : `Unpinned "${name}"`);
}

function noteItemHtml(n: NoteInfo, pinned: boolean, q = '', hit?: SearchHit): string {
  const snip = hit?.snippets[0];
  const meta = q && snip
    ? `<div class="n-meta n-hit" title="${hit!.count} match${hit!.count === 1 ? '' : 'es'} in this note"><span class="n-count">${hit!.count}</span>${markHtml(snip.text, q)}</div>`
    : `<div class="n-meta">${timeAgo(n.mtime)} · ${q ? markHtml(n.preview || 'Empty note', q) : escapeHtml(n.preview || 'Empty note')}</div>`;
  return `
      <div class="note-item ${n.name === notes.current ? 'active' : ''} ${pinned ? 'pinned' : ''}" data-name="${escapeHtml(n.name)}" title="Drag to reorder · double-click to rename · right-click for options">
        <div class="n-row">
          <div class="n-title">${q ? markHtml(n.name, q) : escapeHtml(n.name)}</div>
          <button class="n-pin" tabindex="-1" title="${pinned ? 'Unpin' : 'Pin to top'}"><svg viewBox="0 0 24 24"><path d="${PIN_ICON}"/></svg></button>
        </div>
        ${meta}
      </div>`;
}

function renderNoteList(): void {
  // Don't wipe an inline rename or a drag that's in progress.
  if (notes.renaming || notes.dragging) return;
  const raw = searchQuery();
  const q = raw.toLowerCase();
  const hits = contentHits();
  const items = orderedNotes().filter((n) => !q || n.name.toLowerCase().includes(q) || n.preview.toLowerCase().includes(q) || hits.has(n.name));
  const pinned = items.filter((n) => isPinned(n.name));
  const rest = items.filter((n) => !isPinned(n.name));
  const item = (n: NoteInfo, pin: boolean) => noteItemHtml(n, pin, raw, hits.get(n.name));
  $('#noteList').innerHTML = !items.length
    ? `<div class="empty-list">${q ? (search.q === q ? 'No matches' : 'Searching…') : 'No notes yet'}</div>`
    : pinned.length
      ? `<div class="list-section" data-sec="pinned">Pinned</div>${pinned.map((n) => item(n, true)).join('')}` +
        `<div class="list-section" data-sec="rest">Notes</div>${rest.map((n) => item(n, false)).join('')}`
      : rest.map((n) => item(n, false)).join('');
  renderBacklinks();
  linkLayer.refresh();
  if (galaxy.isOpen) syncGalaxy();
}

function showSortMenu(): void {
  const r = $('#sortNotes').getBoundingClientRect();
  const cur = settings.noteSort || 'recent';
  const opt = (sort: NoteSort, label: string) => ({
    label, icon: cur === sort ? 'M5 12l5 5L20 7' : '',
    action: () => { saveListPrefs({ noteSort: sort }); renderNoteList(); },
  });
  showContextMenu(r.left, r.bottom + 4, [
    opt('recent', 'Recently edited'),
    opt('name', 'Name (A–Z)'),
    opt('custom', 'Custom order (drag)'),
    ...((settings.pinnedNotes || []).length ? [
      { sep: true } as const,
      { label: 'Unpin all', icon: PIN_ICON, action: () => { saveListPrefs({ pinnedNotes: [] }); renderNoteList(); } },
    ] : []),
  ]);
}

// One set of listeners on the list itself, so re-renders never drop a click.
(() => {
  const list = $('#noteList');
  const itemOf = (e: Event) => (e.target as Element).closest<HTMLElement>('.note-item');
  const isRename = (e: Event) => !!(e.target as Element).closest('.n-rename');
  list.addEventListener('click', (e) => {
    const el = itemOf(e);
    if (!el || isRename(e)) return;
    if ((e.target as Element).closest('.n-pin')) { togglePin(el.dataset.name!); return; }
    const name = el.dataset.name!;
    if (name !== notes.current) void openNote(name).then(() => revealSearch(name));
    else revealSearch(name);
  });
  list.addEventListener('dblclick', (e) => {
    const el = itemOf(e);
    if (el && !isRename(e)) { e.preventDefault(); startInlineRename(el.dataset.name!); }
  });
  list.addEventListener('contextmenu', (e) => {
    const el = itemOf(e);
    if (!el) return;
    e.preventDefault();
    const name = el.dataset.name!;
    showContextMenu(e.clientX, e.clientY, [
      { label: isPinned(name) ? 'Unpin' : 'Pin to top', icon: PIN_ICON, action: () => togglePin(name) },
      { label: 'Rename', icon: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4', action: () => startInlineRename(name) },
      { label: 'Copy file path', icon: 'M9 9h10v12H9zM5 15V3h10', action: async () => { await api.clipboard.write(await api.notes.path(name)); toast('Path copied'); } },
      { sep: true },
      { label: 'Delete', icon: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3', danger: true, action: () => deleteNote(name) },
    ]);
  });
})();

// Drag a note to reorder the list; drop it under "Pinned" to pin it, under "Notes" to unpin.
// Pointer events rather than HTML drag-and-drop, which the webview reserves for file drops.
(() => {
  const list = $('#noteList');
  let press: { el: HTMLElement; x: number; y: number; id: number } | null = null;
  let drag: { el: HTMLElement; ghost: HTMLElement; offY: number; y: number; frame: number; added: HTMLElement[] } | null = null;
  let swallowClick = false;

  // Animate the cards that moved (FLIP) so the list slides instead of jumping.
  const flip = (move: () => void) => {
    const kids = [...list.children] as HTMLElement[];
    const before = new Map(kids.map((k) => [k, k.getBoundingClientRect().top]));
    move();
    for (const k of kids) {
      if (k === drag?.el) continue;
      const dy = before.get(k)! - k.getBoundingClientRect().top;
      if (!dy) continue;
      k.style.transition = 'none';
      k.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => { k.style.transition = 'transform 160ms ease'; k.style.transform = ''; });
    }
  };

  const place = () => {
    if (!drag) return;
    const { el, y } = drag;
    const kids = ([...list.children] as HTMLElement[]).filter((k) => k !== el);
    let target: HTMLElement | null = null;
    for (const k of kids) {
      const r = k.getBoundingClientRect();
      if (y < r.top + r.height / 2) { target = k; break; }
    }
    // The "Pinned" heading always stays first.
    if (target && target === kids[0] && target.dataset.sec === 'pinned') target = kids[1] ?? null;
    if (target ? el.nextElementSibling !== target : list.lastElementChild !== el) {
      flip(() => list.insertBefore(el, target));
    }
  };

  const tick = () => {
    if (!drag) return;
    const r = list.getBoundingClientRect();
    const edge = 36;
    if (drag.y < r.top + edge) list.scrollTop -= Math.ceil((r.top + edge - drag.y) / 4);
    else if (drag.y > r.bottom - edge) list.scrollTop += Math.ceil((drag.y - (r.bottom - edge)) / 4);
    place();
    drag.frame = requestAnimationFrame(tick);
  };

  const start = (e: PointerEvent) => {
    const el = press!.el;
    const r = el.getBoundingClientRect();
    notes.dragging = true;
    hideContextMenu();
    const added: HTMLElement[] = [];
    // With nothing pinned yet, show a drop zone for pinning.
    if (!list.querySelector('.list-section')) {
      const pin = document.createElement('div');
      pin.className = 'list-section pin-zone';
      pin.dataset.sec = 'pinned';
      pin.textContent = 'Pinned · drop here to pin';
      const rest = document.createElement('div');
      rest.className = 'list-section';
      rest.dataset.sec = 'rest';
      rest.textContent = 'Notes';
      flip(() => { list.prepend(rest); list.prepend(pin); });
      added.push(pin, rest);
    }
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.classList.add('note-ghost');
    ghost.style.width = `${r.width}px`;
    ghost.style.left = `${r.left}px`;
    ghost.style.top = `${r.top}px`;
    document.body.appendChild(ghost);
    el.classList.add('drag-placeholder');
    document.body.classList.add('note-dragging');
    window.getSelection()?.removeAllRanges();
    drag = { el, ghost, offY: press!.y - r.top, y: e.clientY, frame: 0, added };
    drag.frame = requestAnimationFrame(tick);
  };

  const finish = (commit: boolean) => {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    const { el, ghost } = drag;
    ghost.remove();
    el.classList.remove('drag-placeholder');
    document.body.classList.remove('note-dragging');
    if (commit) {
      const pinned: string[] = [], rest: string[] = [];
      let sec = 'rest';
      for (const k of list.children as HTMLCollectionOf<HTMLElement>) {
        if (k.dataset.sec) sec = k.dataset.sec;
        else if (k.dataset.name) (sec === 'pinned' ? pinned : rest).push(k.dataset.name);
      }
      const wasPinned = isPinned(el.dataset.name!);
      const nowPinned = pinned.includes(el.dataset.name!);
      saveListPrefs({ pinnedNotes: pinned, noteOrder: [...pinned, ...rest], noteSort: 'custom' });
      if (wasPinned !== nowPinned) toast(nowPinned ? `Pinned "${el.dataset.name}"` : `Unpinned "${el.dataset.name}"`);
    }
    drag = null;
    notes.dragging = false;
    renderNoteList();
  };

  list.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || notes.renaming) return;
    const el = (e.target as Element).closest<HTMLElement>('.note-item');
    if (!el || (e.target as Element).closest('.n-rename, .n-pin')) return;
    if ($<HTMLInputElement>('#search').value.trim()) return;   // no reordering a filtered list
    press = { el, x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  window.addEventListener('pointermove', (e) => {
    if (press && !drag && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) start(e);
    if (!drag) return;
    drag.y = e.clientY;
    drag.ghost.style.top = `${e.clientY - drag.offY}px`;
  });
  window.addEventListener('pointerup', () => {
    if (drag) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); finish(true); }
    press = null;
  });
  window.addEventListener('pointercancel', () => { finish(false); press = null; });
  window.addEventListener('blur', () => { finish(false); press = null; });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drag) { e.stopPropagation(); finish(false); press = null; } }, true);
  // The click that ends a drag shouldn't also open the note.
  list.addEventListener('click', (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; } }, true);
})();

// Turn a card's title into a text field. Enter or clicking away saves, Escape cancels.
function startInlineRename(name: string): void {
  const el = [...document.querySelectorAll<HTMLElement>('.note-item')].find((n) => n.dataset.name === name);
  const titleEl = el?.querySelector('.n-title');
  if (!titleEl) return;
  const input = document.createElement('input');
  input.className = 'n-rename';
  input.value = name;
  input.spellcheck = false;
  titleEl.replaceWith(input);
  notes.renaming = true;
  input.focus();
  input.select();
  let done = false;
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    notes.renaming = false;
    const wanted = input.value.trim();
    if (commit && wanted && wanted !== name) await renameNote(name, wanted);
    else renderNoteList();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); void finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); void finish(false); }
  });
  input.addEventListener('blur', () => void finish(true));
}

async function renameNote(oldName: string, wanted: string): Promise<string> {
  await flushSave();   // the open note may link to the renamed one: save it before links are rewritten
  const { name, relinked } = await api.notes.rename(oldName, wanted);
  editor.renameDoc(oldName, name);
  if (name !== oldName) {
    const swap = (arr: string[] = []) => arr.map((n) => (n === oldName ? name : n));
    saveListPrefs({ pinnedNotes: swap(settings.pinnedNotes), noteOrder: swap(settings.noteOrder) });
  }
  if (oldName === notes.current) {
    notes.current = name;
    titleInput.value = name;
    $('#titleCenter').textContent = name;
  }
  await refreshList();
  if (relinked) {
    await syncFromDisk();
    toast(`Renamed to "${name}" · updated links in ${relinked} note${relinked === 1 ? '' : 's'}`);
  }
  return name;
}

async function deleteNote(name: string): Promise<void> {
  const wasCurrent = name === notes.current;
  if (wasCurrent) { clearTimeout(notes.timer); notes.dirty = false; }
  await api.notes.remove(name);
  editor.forgetDoc(name);
  if (isPinned(name) || (settings.noteOrder || []).includes(name)) {
    const drop = (arr: string[] = []) => arr.filter((n) => n !== name);
    saveListPrefs({ pinnedNotes: drop(settings.pinnedNotes), noteOrder: drop(settings.noteOrder) });
  }
  if (wasCurrent) notes.current = null;
  await refreshList();
  if (wasCurrent) {
    if (notes.list.length) await openNote(orderedNotes()[0].name);
    else await newNote();
  }
  toast(`Moved "${name}" to the ${trashName()}`);
}

/* ---------------------------------------------------------- context menu */
type MenuItem = { sep: true } | { sep?: false; label: string; icon: string; danger?: boolean; action: () => unknown };

function showContextMenu(x: number, y: number, items: MenuItem[]): void {
  const menu = $('#ctxMenu');
  menu.innerHTML = items.map((it, i) => it.sep
    ? '<div class="ctx-sep"></div>'
    : `<button class="ctx-item ${it.danger ? 'danger' : ''}" data-i="${i}"><svg viewBox="0 0 24 24"><path d="${it.icon}"/></svg>${escapeHtml(it.label)}</button>`).join('');
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
  menu.onclick = (e) => {
    const b = (e.target as Element).closest<HTMLElement>('.ctx-item');
    if (!b) return;
    hideContextMenu();
    const it = items[Number(b.dataset.i)];
    if (!it.sep) void it.action();
  };
}
function hideContextMenu(): void { $('#ctxMenu').hidden = true; }
document.addEventListener('mousedown', (e) => { if (!(e.target as Element).closest('#ctxMenu')) hideContextMenu(); });
window.addEventListener('blur', hideContextMenu);
window.addEventListener('resize', hideContextMenu);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideContextMenu(); });

/* --------------------------------------------------------- confirm dialog */
// An in-app dialog: native confirm() isn't available in every system webview.
function confirmDialog(message: string, okLabel: string): Promise<boolean> {
  const modal = $('#confirmModal');
  $('#confirmText').textContent = message;
  const ok = $<HTMLButtonElement>('#confirmOk');
  const cancel = $<HTMLButtonElement>('#confirmCancel');
  ok.textContent = okLabel;
  modal.hidden = false;
  ok.focus();
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      modal.hidden = true;
      ok.onclick = cancel.onclick = modal.onmousedown = modal.onkeydown = null;
      resolve(v);
    };
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    modal.onmousedown = (e) => { if (e.target === modal) done(false); };
    modal.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      if (e.key === 'Enter') { e.preventDefault(); done(document.activeElement !== cancel); }
    };
  });
}

async function refreshList(): Promise<void> {
  notes.list = await api.notes.list();
  renderNoteList();
  if (searchQuery()) scheduleSearch();   // contents may have changed
}

async function flushSave(): Promise<void> {
  if (!notes.current || !notes.dirty) return;
  clearTimeout(notes.timer);
  const content = editor.value;
  await api.notes.write(notes.current, content);
  notes.lastSaved = content;
  notes.dirty = false;
  setSaveState('Saved');
}

async function openNote(name: string): Promise<void> {
  await flushSave();
  notes.current = name;
  linkLayer.close();
  if (findBar.isOpen) findBar.close(false);
  const content = await api.notes.read(name);
  editor.load(content, name);
  editor.scrollTop = 0;
  notes.lastSaved = content;
  notes.dirty = false;
  titleInput.value = name;
  setSaveState('');
  updateStats();
  renderNoteList();
  $('#titleCenter').textContent = name;
}

async function newNote(): Promise<void> {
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
  notes.timer = setTimeout(() => void flushSave(), 500);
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

async function commitTitle(): Promise<void> {
  if (!notes.current) return;
  const wanted = titleInput.value.trim() || 'Untitled';
  if (wanted === notes.current) return;
  await renameNote(notes.current, wanted);
}
titleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); editor.focus(); }
  if (e.key === 'Escape') { titleInput.value = notes.current || ''; editor.focus(); }
});
titleInput.addEventListener('blur', () => void commitTitle());

$('#newNote').addEventListener('click', () => void newNote());
$('#sortNotes').addEventListener('click', (e) => { e.stopPropagation(); showSortMenu(); });
$('#search').addEventListener('input', () => { renderNoteList(); scheduleSearch(); });
$('#openFolder').addEventListener('click', () => void api.notes.openFolder());
$('#deleteNote').addEventListener('click', async () => {
  const name = notes.current;
  if (!name) return;
  if (!(await confirmDialog(`Move "${name}" to the ${trashName()}?`, 'Move to ' + trashName()))) return;
  await deleteNote(name);
});

// Agents may edit note files directly — keep the editor in sync.
void api.notes.onChanged(async () => {
  await refreshList();
  await syncFromDisk();
});

/** Reload the open note if its file changed on disk (and it has no unsaved edits). */
async function syncFromDisk(): Promise<void> {
  if (!notes.current) return;
  if (!notes.list.some((n) => n.name === notes.current)) {
    if (notes.list.length) void openNote(orderedNotes()[0].name);
    return;
  }
  if (notes.dirty) return;
  const disk = await api.notes.read(notes.current);
  if (disk !== editor.value) {
    const { selectionStart: s, selectionEnd: e, scrollTop } = editor;
    const typing = document.activeElement === editor.el;
    editor.replaceAll(disk, typing ? [s, e] : undefined);   // undoable, like any other edit
    notes.lastSaved = disk;
    editor.scrollTop = scrollTop;
    updateStats();
    setSaveState('Updated from disk');
  }
}

/* ---------------------------------------------------------- galaxy view */
const galaxy = new Galaxy($('#galaxy'), {
  onOpen: (name) => {
    closeGalaxy();
    if (name !== notes.current) void openNote(name).then(() => revealSearch(name));
    else revealSearch(name);
  },
  onClose: () => closeGalaxy(),
});
function galaxyNotes(): GalaxyNote[] {
  return orderedNotes().map((n) => ({
    name: n.name, size: n.size || 0, pinned: isPinned(n.name), active: n.name === notes.current, mtime: n.mtime,
    meta: `${timeAgo(n.mtime)} · ${n.preview ? (n.preview.length > 70 ? n.preview.slice(0, 69) + '…' : n.preview) : 'Empty note'}`,
    links: (n.links || []).map((l) => findNote(l)?.name).filter((l): l is string => !!l),
  }));
}
function syncGalaxy(): void {
  galaxy.setNotes(galaxyNotes());
  galaxy.setHits(new Set(contentHits().keys()));
  galaxy.setQuery(searchQuery());
}
function openGalaxy(): void {
  if (workspace.classList.contains('notes-hidden')) togglePane('notes');
  findBar.close(false);
  syncGalaxy();
  galaxy.open();
  $('#openGalaxy').classList.add('active');
}
function closeGalaxy(): void {
  if (!galaxy.isOpen) return;
  galaxy.close();
  $('#openGalaxy').classList.remove('active');
  editor.focus();
}
$('#openGalaxy').addEventListener('click', () => (galaxy.isOpen ? closeGalaxy() : openGalaxy()));

const WELCOME = `Welcome to Amber ✦

The left side is your notepad. Notes save automatically as Markdown files in your notes folder (click the folder link at the bottom-left to open it).

The right side is a real terminal running AI agents:
• Claude Code: runs the claude CLI
• Codex: runs the codex CLI
• Grok: runs the grok CLI
• Ollama: local models through the built-in agent
• OpenRouter: any model with your API key (set it in Settings ⚙)
• __SHELL__: a plain shell

Link notes together by typing [[ and picking a note, like [[Ideas]]. Ctrl+click a link to open it (or create it), and each note lists the notes that link to it underneath. The search box at the top-left looks inside every note, not just the titles.

Agents start in your notes folder, so you can ask things like "summarize all my notes" or "turn this note into a todo list" and watch this page update live.

Agents start in safe mode: Claude Code, Codex and the built-in agent keep their permission prompts and ask before acting. You can turn on full access in Settings ⚙, but read the warning there first.

Shortcuts
• Ctrl+Enter: send the selection (or the whole note) to the active AI
• Ctrl+N: new note
• Ctrl+F: find words in the note (Enter / Shift+Enter for next / previous)
• Ctrl+G: galaxy view, a map of all your notes; gold lines are your [[links]]
• [[: link to another note · Ctrl+click a link to open it
• Drag notes in the list to reorder them, or pin one to keep it on top
• Ctrl+T: new agent terminal
• Ctrl+Tab: next terminal tab
• Drag terminal tabs to move them; scroll the wheel over them to see the rest
• Ctrl+1 / Ctrl+2: show or hide the notepad / terminal (Amber remembers a hidden terminal)
• Drag the bar in the middle to resize, double-click it to reset
`;

/* ========================================================================
   TERMINALS
   ======================================================================== */
interface Tab {
  key: number; kind: string; title: string;
  term: Terminal; fit: FitAddon; host: HTMLElement;
  ptyId: number | null; cwd?: string; exited: boolean;
  /** Input produced while the process is starting (e.g. xterm answering ConPTY's cursor query). */
  early: string[] | null;
}
const tabs = new Map<number, Tab>();
let activeKey: number | null = null;
let keySeq = 0;

// Terminal typefaces, all bundled so they work offline. Terminals need a monospace font.
const TERM_FALLBACK = '"Cascadia Mono", Consolas, ui-monospace, monospace';
const TERM_FONTS: Record<TermFont, string> = {
  'jetbrains-mono': `"JetBrains Mono Variable", "JetBrains Mono", ${TERM_FALLBACK}`,
  'cascadia-code': `"Cascadia Code Variable", "Cascadia Code", ${TERM_FALLBACK}`,
  'fira-code': `"Fira Code Variable", "Fira Code", ${TERM_FALLBACK}`,
  'geist-mono': `"Geist Mono Variable", "Geist Mono", ${TERM_FALLBACK}`,
  'ibm-plex-mono': `"IBM Plex Mono", ${TERM_FALLBACK}`,
};
const TERM_FONT_NAMES: Record<TermFont, string> = {
  'jetbrains-mono': 'JetBrains Mono', 'cascadia-code': 'Cascadia Code', 'fira-code': 'Fira Code',
  'geist-mono': 'Geist Mono', 'ibm-plex-mono': 'IBM Plex Mono',
};
const termFontKey = (): TermFont => (settings.termFont in TERM_FONTS ? settings.termFont : 'jetbrains-mono');
const termFamily = (): string => TERM_FONTS[termFontKey()];
// xterm measures the font when a terminal opens or its font changes, so load it first.
const loadTermFont = (): Promise<unknown> =>
  document.fonts.load(`400 13px ${termFamily()}`).then(() => document.fonts.load(`600 13px ${termFamily()}`)).catch(() => undefined);

// xterm rounds the cell width down to whole device pixels. At e.g. 13px JetBrains Mono
// (7.8px wide) the cell would lose most of a pixel and glyphs crowd, so add 1px of
// spacing whenever rounding loses half a pixel or more. Measured, since fonts differ.
const measureCtx = document.createElement('canvas').getContext('2d');
function cellSpacing(fontSize: number): number {
  const dpr = window.devicePixelRatio || 1;
  let w = fontSize * 0.6 * dpr;
  if (measureCtx) {
    measureCtx.font = `${fontSize * dpr}px ${termFamily()}`;
    w = measureCtx.measureText('W').width || w;
  }
  return w - Math.floor(w) >= 0.5 ? 1 : 0;
}

// Terminal palettes matched to the app themes. In light mode "white" ANSI colors are
// mapped to dark grays so CLIs that print bold white stay readable on a light background.
const XTERM_THEMES: Record<'dark' | 'light', ITheme> = {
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
// settings.theme is 'system' | 'light' | 'dark'; 'system' follows the OS.
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function currentTheme(): 'dark' | 'light' {
  const t = settings.theme || 'system';
  return t === 'system' ? (darkQuery.matches ? 'dark' : 'light') : t;
}
function termThemeOptions() {
  const t = currentTheme();
  // Light backgrounds: let xterm lift low-contrast colors (e.g. CLIs built for dark terminals).
  return { theme: XTERM_THEMES[t], minimumContrastRatio: t === 'light' ? 4.5 : 1 };
}
function applyTheme(animate: boolean): void {
  const root = document.documentElement;
  const t = currentTheme();
  if (animate && root.dataset.theme && root.dataset.theme !== t) {
    root.classList.add('theme-switching');
    setTimeout(() => root.classList.remove('theme-switching'), 320);
  }
  root.dataset.theme = t;
  for (const tab of tabs.values()) Object.assign(tab.term.options, termThemeOptions());
  const btn = $('#themeToggle');
  btn.title = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  $('#themeToggle .sun').style.display = t === 'dark' ? '' : 'none';
  $('#themeToggle .moon').style.display = t === 'dark' ? 'none' : '';
  for (const b of document.querySelectorAll<HTMLElement>('[data-theme-opt]')) b.classList.toggle('active', b.dataset.themeOpt === (settings.theme || 'system'));
}
async function setTheme(theme: ThemeSetting): Promise<void> {
  settings.theme = theme;
  applyTheme(true);
  await api.settings.set({ theme });
}
darkQuery.addEventListener('change', () => applyTheme(true));

/* ------------------------------------------------------------- note font */
const NOTE_FONTS: Record<NoteFont, string> = {
  geist: 'Geist', inter: 'Inter', poppins: 'Poppins', 'jetbrains-mono': 'JetBrains Mono', 'ibm-plex-mono': 'IBM Plex Mono',
};
function applyNoteFont(): void {
  const f: NoteFont = settings.noteFont in NOTE_FONTS ? settings.noteFont : 'geist';
  document.documentElement.dataset.noteFont = f;
  for (const o of document.querySelectorAll<HTMLElement>('[data-font-opt]')) {
    const on = o.dataset.fontOpt === f;
    o.classList.toggle('active', on);
    o.setAttribute('aria-checked', String(on));
  }
}
async function setNoteFont(font: NoteFont): Promise<void> {
  if (settings.noteFont === font) return;
  settings.noteFont = font;
  applyNoteFont();
  await api.settings.set({ noteFont: font });
  toast(`Note font: ${NOTE_FONTS[font]}`);
}
for (const o of document.querySelectorAll<HTMLElement>('[data-font-opt]')) {
  o.addEventListener('click', (e) => { if (!(e.target as Element).closest('.font-link')) void setNoteFont(o.dataset.fontOpt as NoteFont); });
  o.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void setNoteFont(o.dataset.fontOpt as NoteFont); }
  });
}

const tabStrip = $('#tabs');
let tabDragKey: number | null = null;   // tab being dragged, so a re-render mid-drag keeps its placeholder

// Fade the strip's edges while there are more tabs scrolled off that side.
function updateTabFades(): void {
  const s = tabStrip;
  const more = s.scrollWidth - s.clientWidth;
  s.style.setProperty('--fade-l', s.scrollLeft > 1 ? '28px' : '0px');
  // Tabs hidden off to the left: show a ‹ before the strip that pages back to them.
  const left = $('#tabsLeftBtn');
  const moreLeft = s.scrollLeft > 1;
  if (left.hidden === moreLeft) left.hidden = !moreLeft;
  const moreRight = more - s.scrollLeft > 1;
  s.style.setProperty('--fade-r', moreRight ? '28px' : '0px');
  const btn = $('#newTabBtn');
  if (btn.classList.contains('more') !== moreRight) {
    btn.classList.toggle('more', moreRight);
    btn.title = moreRight ? 'Show more tabs' : 'New agent terminal (Ctrl+T)';
    if (moreRight) closeMenu();
  }
}

// Smooth, frame-synced scrolling for the tab strip. It eases toward a target on every
// display frame (requestAnimationFrame runs at the monitor's rate, so 120/144 Hz screens
// get 120/144 steps a second), and the easing is time-based so speed doesn't depend on
// the frame rate. Wheel notches add to the target, so fast spins glide instead of jumping.
const tabScroll = { pos: 0, target: 0, frame: 0, last: 0 };
function tabScrollMax(): number { return Math.max(0, tabStrip.scrollWidth - tabStrip.clientWidth); }
function stepTabScroll(now: number): void {
  const st = tabScroll;
  const dt = st.last ? Math.min(now - st.last, 48) : 1000 / 120;
  st.last = now;
  const d = st.target - st.pos;
  if (Math.abs(d) < 0.25) {
    tabStrip.scrollLeft = st.pos = st.target;
    st.frame = 0; st.last = 0;
    return;
  }
  st.pos += d * (1 - Math.exp(-dt / 60));   // ~60 ms time constant: quick but soft
  tabStrip.scrollLeft = st.pos;
  st.frame = requestAnimationFrame(stepTabScroll);
}
function scrollTabsTo(left: number): void {
  const st = tabScroll;
  if (!st.frame) st.pos = tabStrip.scrollLeft;   // start from where the strip really is
  st.target = Math.min(Math.max(left, 0), tabScrollMax());
  if (!st.frame) st.frame = requestAnimationFrame(stepTabScroll);
}
function scrollTabsBy(dx: number): void {
  scrollTabsTo((tabScroll.frame ? tabScroll.target : tabStrip.scrollLeft) + dx);
}
function stopTabScroll(): void {
  if (tabScroll.frame) cancelAnimationFrame(tabScroll.frame);
  tabScroll.frame = 0; tabScroll.last = 0;
}

// Scroll the strip just enough to show a tab.
function revealTab(key: number | null, smooth = true): void {
  const el = key == null ? null : tabStrip.querySelector<HTMLElement>(`.tab[data-key="${key}"]`);
  if (!el) return;
  const pad = 28;
  const s = tabStrip;
  let to = s.scrollLeft;
  if (el.offsetLeft - pad < s.scrollLeft) to = el.offsetLeft - pad;
  else if (el.offsetLeft + el.offsetWidth + pad > s.scrollLeft + s.clientWidth) to = el.offsetLeft + el.offsetWidth + pad - s.clientWidth;
  if (to === s.scrollLeft) return;
  if (smooth) scrollTabsTo(to); else { stopTabScroll(); s.scrollLeft = to; }
}

/* --------------------------------------------------------- terminal font */
function applyTermFontUI(): void {
  const f = termFontKey();
  for (const o of document.querySelectorAll<HTMLElement>('[data-term-font-opt]')) {
    const on = o.dataset.termFontOpt === f;
    o.classList.toggle('active', on);
    o.setAttribute('aria-checked', String(on));
  }
}
async function setTermFont(font: TermFont): Promise<void> {
  if (termFontKey() === font) return;
  settings.termFont = font;
  applyTermFontUI();
  await loadTermFont();
  for (const t of tabs.values()) {
    t.term.options.fontFamily = termFamily();
    t.term.options.letterSpacing = cellSpacing(t.term.options.fontSize || 13);
    fitTab(t);
  }
  await api.settings.set({ termFont: font });
  toast(`Terminal font: ${TERM_FONT_NAMES[font]}`);
}
for (const o of document.querySelectorAll<HTMLElement>('[data-term-font-opt]')) {
  const name = o.querySelector<HTMLElement>('.font-name');
  if (name) name.style.fontFamily = TERM_FONTS[o.dataset.termFontOpt as TermFont];
  o.addEventListener('click', (e) => { if (!(e.target as Element).closest('.font-link')) void setTermFont(o.dataset.termFontOpt as TermFont); });
  o.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void setTermFont(o.dataset.termFontOpt as TermFont); }
  });
}

function renderTabs(): void {
  const scroll = tabScroll.frame ? tabScroll.pos : tabStrip.scrollLeft;
  tabStrip.innerHTML = [...tabs.values()].map((t) => `<div class="tab ${t.key === activeKey ? 'active' : ''} ${t.exited ? 'exited' : ''} ${t.key === tabDragKey ? 'drag-placeholder' : ''}" data-key="${t.key}" title="${escapeHtml(t.cwd ? `${t.cwd} · drag to move` : 'Drag to move')}">
      ${logoSvg(t.kind, 14)}${escapeHtml(t.title)}
      <span class="x" data-close="${t.key}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></span>
    </div>`).join('');
  tabStrip.scrollLeft = scroll;
  updateTabFades();
  for (const el of tabStrip.querySelectorAll<HTMLElement>('.tab')) {
    el.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(Number(el.dataset.key)); }
    });
    el.addEventListener('click', (e) => {
      if ((e.target as Element).closest('[data-close]')) closeTab(Number(el.dataset.key));
      else activateTab(Number(el.dataset.key));
    });
  }
  $('#launcher').hidden = tabs.size > 0;
}

// Mouse wheel scrolls the tab strip sideways and glides; touchpad swipes follow the
// fingers 1:1, since they already arrive as many small, smooth steps.
tabStrip.addEventListener('wheel', (e) => {
  if (tabStrip.scrollWidth <= tabStrip.clientWidth) return;
  const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (!d) return;
  e.preventDefault();
  const px = e.deltaMode === 1 ? d * 32 : e.deltaMode === 2 ? d * tabStrip.clientWidth : d;
  const notch = e.deltaMode !== 0 || (Math.abs(px) >= 50 && Number.isInteger(px));
  if (notch) scrollTabsBy(px * 1.2);
  else { stopTabScroll(); tabStrip.scrollLeft += px; }
}, { passive: false });
tabStrip.addEventListener('scroll', updateTabFades, { passive: true });
new ResizeObserver(updateTabFades).observe(tabStrip);

// Drag a tab sideways to move it. Same approach as the notes list: pointer events
// (the webview reserves HTML drag-and-drop for file drops), a floating ghost, and a
// placeholder that slides into place.
(() => {
  const strip = tabStrip;
  let press: { key: number; x: number; y: number; id: number } | null = null;
  let drag: { ghost: HTMLElement; offX: number; x: number; frame: number } | null = null;
  let landing = false;   // the ghost is gliding into its slot after a drop
  let swallowClick = false;

  // Where the ghost's left edge goes for the pointer at x: it slides along the strip only.
  const ghostX = (x: number) => {
    const r = strip.getBoundingClientRect();
    return Math.min(Math.max(x - drag!.offX, r.left), r.right - drag!.ghost.offsetWidth);
  };
  const placeholder = () => strip.querySelector<HTMLElement>(`.tab[data-key="${tabDragKey}"]`);

  const flip = (move: () => void) => {
    const kids = [...strip.children] as HTMLElement[];
    const before = new Map(kids.map((k) => [k, k.getBoundingClientRect().left]));
    move();
    for (const k of kids) {
      if (k.dataset.key === String(tabDragKey)) continue;
      const dx = before.get(k)! - k.getBoundingClientRect().left;
      if (!dx) continue;
      k.style.transition = 'none';
      k.style.transform = `translateX(${dx}px)`;
      requestAnimationFrame(() => { k.style.transition = 'transform 220ms cubic-bezier(.2, .9, .25, 1)'; k.style.transform = ''; });
    }
  };

  const place = () => {
    const el = placeholder();
    if (!drag || !el) return;
    const kids = ([...strip.children] as HTMLElement[]).filter((k) => k !== el);
    let target: HTMLElement | null = null;
    for (const k of kids) {
      const r = k.getBoundingClientRect();
      if (drag.x < r.left + r.width / 2) { target = k; break; }
    }
    if (target ? el.nextElementSibling === target : strip.lastElementChild === el) return;
    flip(() => strip.insertBefore(el, target));
    // Keep the tab map in the on-screen order so re-renders and Ctrl+Tab follow it.
    const order = ([...strip.children] as HTMLElement[]).map((k) => Number(k.dataset.key));
    const entries = order.map((k) => [k, tabs.get(k)] as const).filter((p): p is readonly [number, Tab] => !!p[1]);
    if (entries.length === tabs.size) { tabs.clear(); for (const [k, t] of entries) tabs.set(k, t); }
  };

  // Near either end of the strip, scroll it so tabs further along can be reached.
  const tick = () => {
    if (!drag) return;
    const r = strip.getBoundingClientRect();
    const edge = 40;
    if (drag.x < r.left + edge) strip.scrollLeft -= (r.left + edge - drag.x) / 4;
    else if (drag.x > r.right - edge) strip.scrollLeft += (drag.x - (r.right - edge)) / 4;
    drag.ghost.style.transform = `translate3d(${ghostX(drag.x)}px, 0, 0)`;
    place();
    drag.frame = requestAnimationFrame(tick);
  };

  const start = (e: PointerEvent) => {
    const el = strip.querySelector<HTMLElement>(`.tab[data-key="${press!.key}"]`);
    if (!el) { press = null; return; }
    const r = el.getBoundingClientRect();
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.classList.add('tab-ghost');
    ghost.style.width = `${r.width}px`;
    ghost.style.left = '0px';
    ghost.style.top = `${r.top}px`;
    ghost.style.transform = `translate3d(${r.left}px, 0, 0)`;
    document.body.appendChild(ghost);
    stopTabScroll();
    tabDragKey = press!.key;
    el.classList.add('drag-placeholder');
    document.body.classList.add('tab-dragging');
    drag = { ghost, offX: press!.x - r.left, x: e.clientX, frame: 0 };
    drag.frame = requestAnimationFrame(tick);
  };

  const finish = () => {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    const { ghost } = drag;
    document.body.classList.remove('tab-dragging');
    drag = null;
    // Glide the ghost into the tab's new slot, then swap the real tab back in.
    const slot = placeholder()?.getBoundingClientRect();
    const land = () => {
      if (!landing) return;
      landing = false;
      ghost.remove();
      const key = tabDragKey;
      tabDragKey = null;
      renderTabs();
      revealTab(key);
    };
    landing = true;
    if (slot) {
      ghost.classList.add('landing');
      ghost.style.transform = `translate3d(${slot.left}px, 0, 0)`;
      ghost.addEventListener('transitionend', land, { once: true });
      setTimeout(land, 260);   // in case transitionend never fires (it was already in place)
    } else land();
  };

  strip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const el = (e.target as Element).closest<HTMLElement>('.tab');
    if (!el || (e.target as Element).closest('[data-close]')) return;
    press = { key: Number(el.dataset.key), x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  window.addEventListener('pointermove', (e) => {
    if (press && !drag && !landing && e.pointerId === press.id && Math.abs(e.clientX - press.x) > 5) start(e);
    if (drag) drag.x = e.clientX;   // the frame loop moves the ghost, once per display frame
  });
  window.addEventListener('pointerup', () => {
    if (drag) { swallowClick = true; setTimeout(() => { swallowClick = false; }, 0); finish(); }
    press = null;
  });
  window.addEventListener('pointercancel', () => { finish(); press = null; });
  window.addEventListener('blur', () => { finish(); press = null; });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drag) { e.stopPropagation(); finish(); press = null; } }, true);
  // The click that ends a drag shouldn't also switch tabs.
  strip.addEventListener('click', (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; } }, true);
})();

function fitTab(t: Tab | undefined): void {
  if (!t || !t.host.classList.contains('active')) return;
  try {
    t.fit.fit();
    if (t.ptyId) api.term.resize(t.ptyId, t.term.cols, t.term.rows);
  } catch { /* not laid out yet */ }
}

function activateTab(key: number): void {
  activeKey = key;
  for (const t of tabs.values()) t.host.classList.toggle('active', t.key === key);
  renderTabs();
  revealTab(key);
  const t = tabs.get(key);
  if (t) requestAnimationFrame(() => { fitTab(t); t.term.focus(); });
}

function onTermExit(t: Tab, id: number): void {
  if (t.ptyId !== id) return;   // an older process of a restarted tab
  t.exited = true;
  t.ptyId = null;
  t.term.write('\r\n\x1b[2m[process exited — press Enter to restart]\x1b[0m\r\n');
  renderTabs();
}

// Claude Code paints its "⏵⏵ bypass permissions on" footer in its error red. In Amber that
// mode is a setting you chose on purpose, so recolor it green. Only that phrase is touched:
// a green foreground goes in front of it, and any color change inside it is dropped.
const SGR_FG = /\x1b\[38;[0-9;]*m|\x1b\[3[0-79]m|\x1b\[9[0-7]m/g;
const BYPASS = /(?:[⏵▶►▸»>]{2}(?:\x1b\[[0-9;]*m)*\s?(?:\x1b\[[0-9;]*m)*)?bypass permissions on/g;
function bypassGreen(): string {
  return currentTheme() === 'dark' ? '\x1b[38;2;98;211;155m' : '\x1b[38;2;44;138;78m';
}
function claudeOutputFilter(): (bytes: Uint8Array) => string | Uint8Array {
  const dec = new TextDecoder('utf-8');
  return (bytes) => {
    const s = dec.decode(bytes, { stream: true });
    return s.includes('bypass permissions on') ? s.replace(BYPASS, (m) => bypassGreen() + m.replace(SGR_FG, '')) : s;
  };
}

async function spawnPty(t: Tab): Promise<void> {
  t.exited = false;
  const filter = t.kind === 'claude' ? claudeOutputFilter() : null;
  t.early = [];
  let myId = -1;
  try {
    const { id, cwd } = await api.term.create(
      { kind: t.kind, cols: t.term.cols, rows: t.term.rows, dark: currentTheme() === 'dark' },
      {
        onData: (bytes) => { if (tabs.has(t.key)) t.term.write(filter ? filter(bytes) : bytes); },
        onExit: () => onTermExit(t, myId),
      },
    );
    myId = id;
    t.ptyId = id;
    t.cwd = cwd;
    if (t.early?.length) api.term.write(id, t.early.join(''));
  } catch (e) {
    t.term.write(`\r\n\x1b[31m${String(e)}\x1b[0m\r\n`);
    t.exited = true;
  }
  t.early = null;
  renderTabs();
}

/* ---------------------------------------------------------- copy / paste */
const quotePath = (p: string) => (/[\s'"&()]/.test(p) ? `"${p}"` : p);

function copySelection(t: Tab): void {
  const sel = t.term.getSelection();
  if (!sel) return;
  void api.clipboard.write(sel);
  t.term.clearSelection();
  toast('Copied');
}

// Ctrl+V / Alt+V / right-click: paste text, file paths, or an image.
// Claude Code and Codex read clipboard images themselves, so they get their
// own image-paste key; other tabs get the image saved to a file and its path.
function nativeImageKey(kind: string): string | undefined {
  if (kind === 'claude') return isWin() ? '\x1bv' : '\x16';
  if (kind === 'codex') return '\x16';
  return undefined;
}

async function smartPaste(t: Tab): Promise<void> {
  if (!t.ptyId || t.exited) return;
  const native = nativeImageKey(t.kind);
  let p;
  try { p = await api.clipboard.payload({ saveImage: !native }); } catch { toast('Could not read the clipboard'); return; }
  if (p.type === 'text') t.term.paste(p.text);
  else if (p.type === 'files') t.term.paste(p.paths.map(quotePath).join(' ') + ' ');
  else if (p.type === 'image') {
    if (native) api.term.write(t.ptyId, native);
    else if (p.path) { t.term.paste(quotePath(p.path) + ' '); toast('Pasted image as a file path'); }
  }
  t.term.focus();
}

async function openTab(kind: string): Promise<void> {
  await loadTermFont();
  const a = agentOf(kind);
  const key = ++keySeq;
  const host = document.createElement('div');
  host.className = 'term-host';
  $('#termStack').appendChild(host);

  const term = new Terminal({
    fontFamily: termFamily(),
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
    windowsPty: isWin() ? { backend: 'conpty' } : undefined,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => api.openExternal(uri)));
  term.open(host);
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    term.loadAddon(gl);
  } catch { /* falls back to the DOM renderer */ }

  const sameKind = [...tabs.values()].filter((x) => x.kind === kind).length;
  const t: Tab = { key, kind, term, fit, host, ptyId: null, exited: false, early: null, title: sameKind ? `${a.name} ${sameKind + 1}` : a.name };
  tabs.set(key, t);

  term.attachCustomKeyEventHandler((e) => {
    const k = e.key.toLowerCase();
    const ctrl = e.ctrlKey || e.metaKey;
    const pasteKey = k === 'v' && ((ctrl && !e.altKey) || (e.altKey && !ctrl));   // Ctrl+V, Ctrl+Shift+V, Alt+V
    const copyKey = k === 'c' && ctrl && (term.hasSelection() || e.shiftKey);      // Ctrl+C with selection, Ctrl+Shift+C
    if (pasteKey || copyKey) e.preventDefault();  // also on keyup/keypress, so nothing leaks through
    if (e.type !== 'keydown') return !(pasteKey || copyKey);
    if (copyKey) { copySelection(t); return false; }
    if (pasteKey) { void smartPaste(t); return false; }
    if (ctrl && e.key === 'Tab') return false;
    if (ctrl && (e.key === 't' || e.key === '1' || e.key === '2') && !e.shiftKey && !e.altKey) return false;
    if (t.exited && e.key === 'Enter') { term.clear(); void spawnPty(t); return false; }
    return true;
  });
  term.onData((d) => {
    if (t.ptyId && !t.exited) api.term.write(t.ptyId, d);
    else if (t.early) t.early.push(d);
  });
  // Right-click like Windows Terminal: copy when something is selected, otherwise paste.
  host.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (term.hasSelection()) copySelection(t); else void smartPaste(t);
  });

  activateTab(key);
  fit.fit();
  await spawnPty(t);
  fitTab(t);
}

function closeTab(key: number): void {
  const t = tabs.get(key);
  if (!t) return;
  if (t.ptyId) api.term.kill(t.ptyId);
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

new ResizeObserver(() => fitTab(activeTab())).observe($('#termStack'));

/* ---------------------------------------------------------- send to AI */
function activeTab(): Tab | undefined { return activeKey == null ? undefined : tabs.get(activeKey); }

function sendToTerminal(text: string, submit: boolean): boolean {
  showTerm();
  const t = activeTab();
  if (!t || t.exited || !t.ptyId) { toast('Open an agent on the right first'); openMenu(); return false; }
  const id = t.ptyId;
  t.term.paste(text);
  if (submit && t.kind !== 'shell') setTimeout(() => api.term.write(id, '\r'), 150);
  t.term.focus();
  return true;
}

function sendToAI(): void {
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
function openMenu(): void {
  const menu = $('#agentMenu');
  const btn = $('#newTabBtn').getBoundingClientRect();
  const pane = $('#termPane').getBoundingClientRect();
  const alignRight = btn.left + 200 > pane.right - 8;
  menu.style.left = alignRight ? 'auto' : '0';
  menu.style.right = alignRight ? '0' : 'auto';
  menu.classList.add('open');
}
function closeMenu(): void { $('#agentMenu').classList.remove('open'); }
$('#newTabBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  // As a ›, page the tab strip toward its end instead of opening the menu.
  if ($('#newTabBtn').classList.contains('more')) {
    scrollTabsBy(Math.max(120, tabStrip.clientWidth * 0.8));
    return;
  }
  if ($('#agentMenu').classList.contains('open')) closeMenu(); else openMenu();
});
$('#tabsLeftBtn').addEventListener('click', () => {
  scrollTabsBy(-Math.max(120, tabStrip.clientWidth * 0.8));
});
document.addEventListener('click', (e) => { if (!(e.target as Element).closest('.new-tab')) closeMenu(); });

/* ========================================================================
   LAYOUT: splitter + pane toggles
   ======================================================================== */
const workspace = $('#workspace');
const notesPane = $('#notesPane');

function applySplit(frac: number): number {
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
    void api.settings.set({ split: settings.split });
    fitTab(activeTab());
  });
  splitter.addEventListener('dblclick', () => { settings.split = applySplit(0.5); void api.settings.set({ split: 0.5 }); });
})();

/* ---------------------------------------------------- note sidebar width */
const SIDEBAR = { min: 160, max: 420, def: 220, editorMin: 280 };
function clampSidebar(w: number): number {
  const paneW = notesPane.getBoundingClientRect().width || 1000;
  const max = Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, paneW - SIDEBAR.editorMin));
  return Math.round(Math.min(max, Math.max(SIDEBAR.min, w)));
}
function applySidebarWidth(w: number): number {
  const width = clampSidebar(w);
  $('.note-list').style.width = `${width}px`;
  return width;
}
(() => {
  const bar = $('#listSplitter');
  let dragging = false, startX = 0, startW = 0, frame = 0;
  let pending: number | null = null;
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
    void api.settings.set({ sidebarWidth: settings.sidebarWidth });
  };
  bar.addEventListener('pointerup', (e) => { if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId); finish(); });
  bar.addEventListener('pointercancel', finish);
  bar.addEventListener('lostpointercapture', finish);
  bar.addEventListener('dblclick', () => {
    settings.sidebarWidth = applySidebarWidth(SIDEBAR.def);
    void api.settings.set({ sidebarWidth: settings.sidebarWidth });
  });
  // Keep the saved width valid when the notes pane gets narrower (window or center divider).
  new ResizeObserver(() => applySidebarWidth(settings.sidebarWidth || SIDEBAR.def)).observe(notesPane);
})();

// Files dropped from the desktop: onto the editor they go into the note (images inline,
// other files as their path); onto a terminal, their paths are typed in.
void api.onFileDrop((paths, x, y) => {
  const target = document.elementFromPoint(x, y);
  if (!paths.length || !target) return;
  if (target.closest('#editor') && notes.current) { void editor.dropPaths(paths, x, y); return; }
  const t = activeTab();
  if (target.closest('.term-stack') && t?.ptyId && !t.exited) {
    t.term.paste(paths.map(quotePath).join(' ') + ' ');
    t.term.focus();
  }
});

function togglePane(which: 'notes' | 'term'): void {
  const cls = which === 'notes' ? 'notes-hidden' : 'term-hidden';
  const other = which === 'notes' ? 'term-hidden' : 'notes-hidden';
  workspace.classList.remove(other);
  workspace.classList.toggle(cls);
  applyPaneState();
}
function applyPaneState(): void {
  const notesHidden = workspace.classList.contains('notes-hidden');
  const termHidden = workspace.classList.contains('term-hidden');
  if (notesHidden) { closeGalaxy(); findBar.close(false); }
  $('#toggleNotes').classList.toggle('active', !notesHidden);
  $('#toggleTerm').classList.toggle('active', !termHidden);
  // Remember a hidden AI panel, so people who only use the notepad keep it closed.
  if (!!settings.termHidden !== termHidden) {
    settings.termHidden = termHidden;
    void api.settings.set({ termHidden });
  }
  if (!termHidden) requestAnimationFrame(() => fitTab(activeTab()));
}
function showTerm(): void { if (workspace.classList.contains('term-hidden')) togglePane('term'); }
$('#toggleNotes').addEventListener('click', () => togglePane('notes'));
$('#toggleTerm').addEventListener('click', () => togglePane('term'));
$('#hideTerm').addEventListener('click', () => { togglePane('term'); editor.focus(); });

/* ========================================================================
   WINDOW: title bar buttons (Windows / Linux; macOS keeps its traffic lights)
   ======================================================================== */
async function syncMaximized(): Promise<void> {
  document.body.classList.toggle('maximized', await api.win.isMaximized().catch(() => false));
}
$('#winMin').addEventListener('click', () => void api.win.minimize());
$('#winMax').addEventListener('click', () => void api.win.toggleMaximize());
$('#winClose').addEventListener('click', () => void api.win.close());

/* ========================================================================
   SETTINGS
   ======================================================================== */
const fields: Record<string, keyof Settings> = {
  sFullAccess: 'fullAccess', sCwd: 'cwd', sNotesDir: 'notesDir', sOrKey: 'openrouterKey',
  sOrModel: 'openrouterModel', sOllamaUrl: 'ollamaUrl', sOllamaModel: 'ollamaModel', sFontSize: 'fontSize',
};
function openSettings(): void {
  for (const [id, k] of Object.entries(fields)) {
    const el = document.getElementById(id) as HTMLInputElement;
    if (el.type === 'checkbox') el.checked = !!settings[k]; else el.value = String(settings[k] ?? '');
  }
  $<HTMLInputElement>('#sOrKey').type = 'password'; $('#revealKey').textContent = 'Show';
  syncRiskBox();
  $('#settingsModal').hidden = false;
}
// The risks of full access are spelled out whenever the switch is on.
function syncRiskBox(): void {
  $('#fullAccessRisk').hidden = !$<HTMLInputElement>('#sFullAccess').checked;
}
$('#sFullAccess').addEventListener('change', syncRiskBox);
function closeSettings(): void { $('#settingsModal').hidden = true; }
$('#openSettings').addEventListener('click', openSettings);
$('#closeSettings').addEventListener('click', closeSettings);
$('#cancelSettings').addEventListener('click', closeSettings);
$('#settingsModal').addEventListener('mousedown', (e) => { if ((e.target as Element).id === 'settingsModal') closeSettings(); });
$('#revealKey').addEventListener('click', () => {
  const el = $<HTMLInputElement>('#sOrKey');
  el.type = el.type === 'password' ? 'text' : 'password';
  $('#revealKey').textContent = el.type === 'password' ? 'Show' : 'Hide';
});
for (const b of document.querySelectorAll<HTMLElement>('[data-pick]')) {
  b.addEventListener('click', async () => {
    const input = document.getElementById(b.dataset.pick!) as HTMLInputElement;
    const p = await api.settings.pickFolder(input.value || settings.notesDir);
    if (p) input.value = p;
  });
}
for (const a of document.querySelectorAll<HTMLElement>('[data-href]')) {
  a.addEventListener('click', (e) => { e.preventDefault(); api.openExternal(a.dataset.href!); });
}
$('#saveSettings').addEventListener('click', async () => {
  const patch: Record<string, unknown> = {};
  for (const [id, k] of Object.entries(fields)) {
    const el = document.getElementById(id) as HTMLInputElement;
    patch[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) || 13 : el.value.trim();
  }
  const dirChanged = patch.notesDir !== settings.notesDir;
  await flushSave();
  settings = { ...settings, ...(await api.settings.set(patch as Partial<Settings>)) };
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

const shortPath = (p: string) => (settings.home && p.startsWith(settings.home) ? '~' + p.slice(settings.home.length) : p);

/* ========================================================================
   SHORTCUTS + BOOT
   ======================================================================== */
// Browser keys that make no sense in an app (reload, print, find, view source, history…).
// preventDefault stops the webview acting on them; the focused terminal still receives them.
function isBrowserKey(e: KeyboardEvent): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (['F3', 'F5', 'F7'].includes(e.key)) return true;
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !document.activeElement?.closest('.term-stack')) return true;
  return ctrl && (['r', 'p', 'f', 'g', 'u', 'j', 'h', 'o', 's'].includes(k) || (e.shiftKey && ['i', 'j', 'delete'].includes(k)));
}

window.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.key === 'F12' || (ctrl && e.shiftKey && e.key.toLowerCase() === 'i')) { e.preventDefault(); api.toggleDevtools(); return; }
  if (isBrowserKey(e)) e.preventDefault();
  // In the galaxy view, typing goes straight into the note search, which lights up matching stars.
  if (galaxy.isOpen && !ctrl && !e.altKey && e.key.length === 1 && document.activeElement?.closest('#galaxy')) {
    $<HTMLInputElement>('#search').focus();
  }
  if (e.key === 'Escape') {
    closeMenu();
    if (!$('#settingsModal').hidden) closeSettings();
    else if (galaxy.isOpen && $('#ctxMenu').hidden) closeGalaxy();
  }
  if (e.key === 'F3' && findBar.isOpen) { findBar.step(e.shiftKey ? -1 : 1); return; }
  if (!ctrl) return;
  const k = e.key.toLowerCase();
  const inTerm = !!document.activeElement?.closest('.term-stack');
  if (k === 'n' && !e.shiftKey && !inTerm) { e.preventDefault(); void newNote(); }
  // In a terminal, Ctrl+F stays the shell's own key (cursor forward).
  else if (k === 'f' && !e.shiftKey && !e.altKey && !inTerm) { e.preventDefault(); openFind(); }
  else if (k === 't') { e.preventDefault(); showTerm(); openMenu(); }
  else if (k === 's') { e.preventDefault(); void flushSave(); }
  else if (k === 'g' && !e.shiftKey && !inTerm) { e.preventDefault(); if (galaxy.isOpen) closeGalaxy(); else openGalaxy(); }
  else if (e.key === '1') { e.preventDefault(); togglePane('notes'); }
  else if (e.key === '2') { e.preventDefault(); togglePane('term'); }
  else if (e.key === 'Tab' && tabs.size) {
    e.preventDefault();
    const keys = [...tabs.keys()];
    const i = keys.indexOf(activeKey!);
    activateTab(keys[(i + (e.shiftKey ? -1 : 1) + keys.length) % keys.length]);
  }
}, true);

// No browser context menu (Reload, Inspect…); Amber's own menus call preventDefault themselves.
document.addEventListener('contextmenu', (e) => {
  if (!(e.target as Element).closest('input, textarea')) e.preventDefault();
});

// Save the open note before the window goes away.
void api.win.onCloseRequested(flushSave);

async function loadNotes(): Promise<void> {
  await refreshList();
  if (!notes.list.length) {
    const name = await api.notes.create('Welcome');
    await api.notes.write(name, welcomeText());
    await refreshList();
  }
  await openNote(orderedNotes()[0].name);
}

// The welcome note names this platform's shell and modifier key.
function welcomeText(): string {
  return WELCOME.replace('__SHELL__', agentOf('shell').name).replace(/Ctrl\+(?!Tab)/g, isMac() ? '⌘' : 'Ctrl+');
}

// The terminal measures its cell size from the font when it opens, so make sure
// the bundled fonts are loaded before any terminal is created.
async function loadFonts(): Promise<void> {
  const loads = ['400', '600'].flatMap((w) => [
    document.fonts.load(`${w} 13px "JetBrains Mono Variable"`),
    document.fonts.load(`${w} 13px "Geist Variable"`),
  ]);
  await Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
}

(async function boot() {
  await loadFonts();
  settings = await api.settings.get();
  document.body.classList.add(isMac() ? 'mac' : isWin() ? 'win' : 'linux');
  agentOf('shell').name = isWin() ? 'PowerShell' : 'Terminal';
  if (!isWin()) AGENTS.splice(0, AGENTS.length, ...AGENTS.filter((a) => !a.windowsOnly));
  $('#themeHint').textContent = isMac() ? 'Applies instantly. System follows your macOS setting.'
    : isWin() ? 'Applies instantly. System follows your Windows setting.'
      : 'Applies instantly. System follows your desktop setting.';
  applyTheme(false);
  applyNoteFont();
  applyTermFontUI();
  $('#themeToggle').addEventListener('click', () => void setTheme(currentTheme() === 'dark' ? 'light' : 'dark'));
  for (const b of document.querySelectorAll<HTMLElement>('[data-theme-opt]')) {
    b.addEventListener('click', () => void setTheme(b.dataset.themeOpt as ThemeSetting));
  }
  applySplit(settings.split || 0.5);
  applySidebarWidth(settings.sidebarWidth || SIDEBAR.def);
  $('#folderLabel').textContent = shortPath(settings.notesDir);
  workspace.classList.toggle('term-hidden', !!settings.termHidden);
  applyPaneState();
  void syncMaximized();
  void api.win.onResized(() => void syncMaximized());
  renderAgentPickers();
  renderTabs();
  await loadNotes();
  editor.focus();
  await api.ready();
  if (settings.smoke) await smokeTest();
})();

// CI (--smoke-test): open a shell tab and run a command through it exactly as typed
// input would go: xterm.js → pty → shell → pty → xterm.js.
async function smokeTest(): Promise<void> {
  const shell = isWin() ? 'PowerShell' : 'the login shell';
  try {
    await openTab('shell');
    const t = activeTab();
    if (!t?.ptyId) throw new Error('the terminal did not start');
    const cmd = isWin() ? 'echo amber-smoke-$(1+1)' : 'echo amber-smoke-$((1+1))';
    t.term.paste(cmd);
    api.term.write(t.ptyId, '\r');
    let text = '';
    for (const end = Date.now() + 45000; Date.now() < end;) {
      await new Promise((r) => setTimeout(r, 250));
      const buf = t.term.buffer.active;
      text = Array.from({ length: buf.length }, (_, i) => buf.getLine(i)?.translateToString(true) ?? '').join('\n');
      // The echoed command line shows "amber-smoke-$(1+1)"; only the output has "-2".
      if (text.includes('amber-smoke-2')) return void api.smokeResult(true, `page loaded, ${shell} ran in a terminal tab`);
    }
    await api.smokeResult(false, `no output from ${shell}: ${JSON.stringify(text.trim().slice(-300))}`);
  } catch (e) {
    await api.smokeResult(false, String(e));
  }
}
