// The page's bridge to Amber's Rust back end (src-tauri). Same shape as the old
// Electron preload API, so the UI code reads the same.
import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type Platform = 'win32' | 'darwin' | 'linux';
export type ThemeSetting = 'system' | 'light' | 'dark';
export type NoteSort = 'recent' | 'name' | 'custom';
export type TermFont = 'jetbrains-mono' | 'cascadia-code' | 'fira-code' | 'geist-mono' | 'ibm-plex-mono';
export type NoteFont = 'geist' | 'inter' | 'poppins' | 'jetbrains-mono' | 'ibm-plex-mono';

export interface Settings {
  notesDir: string;
  cwd: string;
  fullAccess: boolean;
  openrouterKey: string;
  openrouterModel: string;
  ollamaUrl: string;
  ollamaModel: string;
  fontSize: number;
  theme: ThemeSetting;
  split: number;
  sidebarWidth?: number;
  pinnedNotes: string[];
  noteOrder: string[];
  noteSort: NoteSort;
  noteFont: NoteFont;
  termFont: TermFont;
  /** The AI terminal panel is closed (notepad only). */
  termHidden?: boolean;
  // read-only, added by the back end
  platform: Platform;
  home: string;
  version: string;
  /** Started with --smoke-test (CI). */
  smoke: boolean;
}

export interface NoteInfo {
  name: string; file: string; mtime: number; size: number; preview: string;
  /** Notes this one links to with [[...]], as written. */
  links: string[];
}

export interface SearchHit { name: string; count: number; snippets: { line: number; text: string }[] }

export type ClipboardPayload =
  | { type: 'files'; paths: string[] }
  | { type: 'text'; text: string }
  | { type: 'image'; path?: string }
  | { type: 'empty' };

export interface TermHandlers { onData: (bytes: Uint8Array) => void; onExit: (code: number) => void }

// Keystrokes must reach the pty in order, so writes to each terminal go one at a time;
// whatever is typed meanwhile is sent together with the next write.
const writeQueues = new Map<number, { busy: boolean; pending: string }>();
async function queueWrite(id: number, data: string): Promise<void> {
  let q = writeQueues.get(id);
  if (!q) writeQueues.set(id, (q = { busy: false, pending: '' }));
  q.pending += data;
  if (q.busy) return;
  q.busy = true;
  try {
    while (q.pending) {
      const chunk = q.pending;
      q.pending = '';
      await invoke('term_write', { id, data: chunk }).catch(() => {});
    }
  } finally {
    q.busy = false;
  }
}

export const api = {
  clipboard: {
    write: (text: string) => invoke<void>('clipboard_write', { text }),
    writeImage: (rel: string) => invoke<void>('clipboard_write_image', { rel }),
    payload: (opts: { saveImage?: boolean } = {}) => invoke<ClipboardPayload>('clipboard_payload', { saveImage: !!opts.saveImage }),
  },
  notes: {
    list: () => invoke<NoteInfo[]>('notes_list'),
    read: (name: string) => invoke<string>('notes_read', { name }),
    write: (name: string, content: string) => invoke<boolean>('notes_write', { name, content }),
    create: (base?: string) => invoke<string>('notes_create', { base }),
    /** Also rewrites [[links]] to the old name; `relinked` is how many notes changed. */
    rename: (oldName: string, newName: string) => invoke<{ name: string; relinked: number }>('notes_rename', { oldName, newName }),
    /** Full-text search over every note's contents. */
    search: (query: string) => invoke<SearchHit[]>('notes_search', { query }),
    remove: (name: string) => invoke<boolean>('notes_delete', { name }),
    path: (name: string) => invoke<string>('notes_path', { name }),
    /** Image bytes go as the raw request body, not JSON. */
    saveImage: (noteName: string, bytes: Uint8Array, ext: string) =>
      invoke<string>('notes_save_image', bytes, {
        headers: { 'x-note': encodeURIComponent(noteName), 'x-ext': encodeURIComponent(ext) },
      }),
    importImage: (note: string, path: string) => invoke<string>('notes_import_image', { note, path }),
    assetPath: (rel: string) => invoke<string>('notes_asset_path', { rel }),
    showAsset: (rel: string) => invoke<void>('notes_show_asset', { rel }),
    openAsset: (rel: string) => invoke<void>('notes_open_asset', { rel }),
    openFolder: () => invoke<void>('notes_open_folder'),
    /** URL for an image path relative to the notes folder (served by the note:// protocol). */
    assetUrl: (rel: string) => convertFileSrc(rel, 'note'),
    onChanged: (cb: () => void) => listen('notes-changed', () => cb()),
  },
  settings: {
    get: () => invoke<Settings>('settings_get'),
    set: (patch: Partial<Settings>) => invoke<Settings>('settings_set', { patch }),
    pickFolder: (current?: string) => invoke<string | null>('pick_folder', { current }),
  },
  term: {
    async create(opts: { kind: string; cols: number; rows: number; dark: boolean }, h: TermHandlers) {
      const channel = new Channel<ArrayBuffer | { exit: number }>();
      channel.onmessage = (msg) => {
        if (msg instanceof ArrayBuffer) h.onData(new Uint8Array(msg));
        else if (msg && typeof msg === 'object' && 'exit' in msg) h.onExit(msg.exit);
      };
      return invoke<{ id: number; cwd: string }>('term_create', { ...opts, onData: channel });
    },
    write: (id: number, data: string) => { void queueWrite(id, data); },
    resize: (id: number, cols: number, rows: number) => { void invoke('term_resize', { id, cols, rows }).catch(() => {}); },
    kill: (id: number) => { writeQueues.delete(id); void invoke('term_kill', { id }).catch(() => {}); },
  },
  openExternal: (url: string) => { void invoke('open_external', { url }); },
  toggleDevtools: () => { void invoke('toggle_devtools'); },
  ready: () => invoke<void>('app_ready'),
  smokeResult: (ok: boolean, message: string) => invoke<void>('smoke_result', { ok, message }),
  /** Files dropped on the window: their paths and where (in CSS pixels). */
  onFileDrop: (cb: (paths: string[], x: number, y: number) => void) =>
    getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type !== 'drop') return;
      const dpr = window.devicePixelRatio || 1;
      cb(e.payload.paths, e.payload.position.x / dpr, e.payload.position.y / dpr);
    }),
  win: {
    minimize: () => getCurrentWindow().minimize(),
    toggleMaximize: () => getCurrentWindow().toggleMaximize(),
    close: () => getCurrentWindow().close(),
    isMaximized: () => getCurrentWindow().isMaximized(),
    onResized: (cb: () => void) => getCurrentWindow().onResized(() => cb()),
    /** Runs before the window closes (e.g. to save the open note). */
    onCloseRequested: (cb: () => Promise<void>) => getCurrentWindow().onCloseRequested(async () => { await cb(); }),
  },
};
