/* NoteEditor — the notepad's editing surface.
 *
 * Shows images inline but reads and writes plain Markdown, so notes stay simple
 * .md files that AI agents can read and edit. Model: one top-level <div> per line;
 * a line that is exactly ![alt](src) renders as an image block.
 *
 * It mirrors the parts of the <textarea> API the app uses — value, selectionStart,
 * selectionEnd, setSelectionRange, focus, scrollTop, addEventListener — so the rest
 * of the app (autosave, stats, Send to AI, live sync) works unchanged.
 *
 * Undo/redo is Amber's own: image inserts, removals and multi-line pastes rebuild the
 * DOM, which wipes the browser's native undo stack, so every edit is recorded here
 * as a (text, selection) snapshot and Ctrl+Z / Ctrl+Y walk through those.
 */
const IMG_LINE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/;
const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

export interface NoteEditorOptions {
  /** URL to show for an image path written in the note. */
  resolveSrc: (src: string) => string;
  /** Save pasted image data; returns the path to write into the note. */
  saveImage: (file: File) => Promise<string>;
  /** Import an image file dropped from disk; returns the path to write into the note. */
  importImage: (path: string) => Promise<string>;
  onImageContextMenu?: (src: string, x: number, y: number, block: HTMLElement) => void;
  onCopyImage?: (src: string) => void;
}

type Pos = { node: Node; off: number };
type Snapshot = { value: string; sel: [number, number] };
interface History { stack: Snapshot[]; index: number; lastAt: number; lastKind: string }

const HISTORY_MAX = 500;
const COALESCE_MS = 900;   // typing closer together than this undoes as one step

export class NoteEditor {
  readonly el: HTMLElement;
  private opts: NoteEditorOptions;
  private _sel: [number, number] = [0, 0];
  private _hist: History = NoteEditor._freshHistory('');
  private _docs = new Map<string, History>();
  private _docKey: string | null = null;
  private _restoring = false;

  constructor(el: HTMLElement, opts: NoteEditorOptions) {
    this.el = el;
    this.opts = opts;
    el.contentEditable = 'true';
    el.spellcheck = false;
    document.execCommand('defaultParagraphSeparator', false, 'div');

    document.addEventListener('selectionchange', () => {
      if (!this._hasFocusSelection()) return;
      this._sel = this._readSelection();
      el.dispatchEvent(new Event('select'));
    });
    el.addEventListener('input', (e) => {
      this._normalize();
      this._updateEmpty();
      if (!this._restoring) this._record((e as InputEvent).inputType || 'structural');
    });
    // Browser-initiated undo (e.g. from a menu) goes through Amber's history too.
    el.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'historyUndo') { e.preventDefault(); this.undo(); }
      else if (e.inputType === 'historyRedo') { e.preventDefault(); this.redo(); }
    });
    el.addEventListener('keydown', (e) => this._onKeyDown(e));
    el.addEventListener('paste', (e) => void this._onPaste(e));
    el.addEventListener('copy', (e) => this._onCopy(e, false));
    el.addEventListener('cut', (e) => this._onCopy(e, true));
    el.addEventListener('mousedown', (e) => this._onMouseDown(e));
    el.addEventListener('contextmenu', (e) => {
      const block = (e.target as Element).closest?.<HTMLElement>('.img-line');
      if (!block || !this.opts.onImageContextMenu) return;
      e.preventDefault();
      this._selectBlock(block);
      this.opts.onImageContextMenu(block.dataset.src || '', e.clientX, e.clientY, block);
    });
    this.value = '';
  }

  /* --------------------------------------------------------- textarea-like API */
  get value(): string { return this._lines().join('\n'); }
  set value(text: string) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    this.el.innerHTML = lines.map((l) => this._lineHtml(l)).join('');
    this._wireImages();
    this._updateEmpty();
  }
  get selectionStart(): number { return this._currentSel()[0]; }
  get selectionEnd(): number { return this._currentSel()[1]; }
  setSelectionRange(start: number, end = start): void {
    const a = this._posAt(start), b = this._posAt(end);
    const sel = window.getSelection();
    try { sel?.setBaseAndExtent(a.node, a.off, b.node, b.off); } catch { /* out of range: ignore */ }
    this._sel = [Math.min(start, end), Math.max(start, end)];
  }
  get scrollTop(): number { return this.el.scrollTop; }
  set scrollTop(v: number) { this.el.scrollTop = v; }
  focus(): void { this.el.focus(); }
  addEventListener<K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void): void {
    this.el.addEventListener(type, fn);
  }
  get selectedText(): string { const [s, e] = this._currentSel(); return this.value.slice(s, e); }

  /* ---------------------------------------------------------------- history */
  /** Show a document; `key` keeps each note's undo history while switching notes. */
  load(text: string, key: string | null = null): void {
    if (this._docKey !== null) this._docs.set(this._docKey, this._hist);
    this.value = text;
    const value = this.value;
    const kept = key !== null ? this._docs.get(key) : undefined;
    this._hist = kept && kept.stack[kept.index].value === value ? kept : NoteEditor._freshHistory(value);
    this._hist.lastKind = '';
    this._docKey = key;
  }
  /** A note was renamed: carry its history over to the new name. */
  renameDoc(oldKey: string, newKey: string): void {
    if (this._docKey === oldKey) this._docKey = newKey;
    const h = this._docs.get(oldKey);
    if (h) { this._docs.delete(oldKey); this._docs.set(newKey, h); }
  }
  forgetDoc(key: string): void {
    this._docs.delete(key);
    if (this._docKey === key) this._docKey = null;
  }
  /** Replace the text from outside (e.g. an agent edited the file) as one undoable step. */
  replaceAll(text: string, sel?: [number, number]): void {
    this.value = text;
    if (sel) this.setSelectionRange(Math.min(sel[0], text.length), Math.min(sel[1], text.length));
    this._record('external');
  }
  undo(): boolean { return this._go(-1); }
  redo(): boolean { return this._go(1); }

  private static _freshHistory(value: string): History {
    return { stack: [{ value, sel: [0, 0] }], index: 0, lastAt: 0, lastKind: '' };
  }
  private _record(kind: string): void {
    const h = this._hist;
    const value = this.value;
    const sel = this._readSelection();
    const cur = h.stack[h.index];
    if (value === cur.value) { cur.sel = sel; return; }
    const now = Date.now();
    // A run of plain typing (or of plain deleting) undoes as one step; typing the first
    // space after a word starts a new step, like most editors.
    const typing = kind === 'insertText' || kind.startsWith('deleteContent');
    const startsWord = kind === 'insertText' && /\s/.test(value.charAt(sel[0] - 1)) && !/\s/.test(cur.value.charAt(cur.sel[0] - 1));
    const coalesce = typing && kind === h.lastKind && now - h.lastAt < COALESCE_MS &&
      h.index > 0 && h.index === h.stack.length - 1 && !startsWord;
    h.stack.length = h.index + 1;           // a new edit drops the redo branch
    if (coalesce) h.stack[h.index] = { value, sel };
    else {
      h.stack.push({ value, sel });
      if (h.stack.length > HISTORY_MAX) h.stack.splice(0, h.stack.length - HISTORY_MAX);
      h.index = h.stack.length - 1;
    }
    h.lastAt = now;
    h.lastKind = typing ? kind : '';
  }
  private _go(dir: -1 | 1): boolean {
    const h = this._hist;
    const to = h.index + dir;
    if (to < 0 || to >= h.stack.length) return false;
    const from = h.stack[h.index];
    const snap = h.stack[to];
    h.index = to;
    h.lastKind = '';
    const top = this.el.scrollTop;
    this.value = snap.value;
    this.el.scrollTop = top;
    this.focus();
    // Undo leaves the caret at the end of what came back; redo restores that edit's selection.
    if (dir < 0) this.setSelectionRange(this._changeEnd(from.value, snap.value));
    else this.setSelectionRange(snap.sel[0], snap.sel[1]);
    this._revealCaret();
    this._restoring = true;
    try { this._emitInput(); } finally { this._restoring = false; }
    return true;
  }
  /** Where the changed region ends in `b`, comparing it with `a`. */
  private _changeEnd(a: string, b: string): number {
    let i = 0;
    const n = Math.min(a.length, b.length);
    while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    let ea = a.length, eb = b.length;
    while (ea > i && eb > i && a.charCodeAt(ea - 1) === b.charCodeAt(eb - 1)) { ea--; eb--; }
    return eb;
  }
  private _revealCaret(): void {
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    const r = sel.getRangeAt(0);
    let rect = r.getBoundingClientRect();
    if (!rect.height) {
      const c = r.startContainer;
      const node = c.nodeType === 1 ? ((c as Element).childNodes[r.startOffset] ?? c) : c.parentElement;
      if (node && node.nodeType === 1) rect = (node as Element).getBoundingClientRect();
    }
    if (!rect.height) return;
    const box = this.el.getBoundingClientRect();
    if (rect.top < box.top + 8) this.el.scrollTop -= box.top + 8 - rect.top;
    else if (rect.bottom > box.bottom - 8) this.el.scrollTop += rect.bottom - (box.bottom - 8);
  }

  /** Insert an image line at the caret (splitting the current line if needed). */
  insertImage(src: string, alt = ''): void {
    const v = this.value;
    const [s, e] = this._currentSel();
    const before = v.slice(0, s), after = v.slice(e);
    const needNl = before.length > 0 && !before.endsWith('\n');
    const md = `![${alt}](${src})`;
    const next = before + (needNl ? '\n' : '') + md + '\n' + after;
    const caret = before.length + (needNl ? 1 : 0) + md.length + 1;
    const top = this.el.scrollTop;
    this.value = next;
    this.el.scrollTop = top;
    this.focus();
    this.setSelectionRange(caret);
    this._emitInput();
  }

  /** Replace the current selection with (possibly multi-line) text. */
  insertText(text: string): void {
    text = String(text).replace(/\r\n?/g, '\n');
    if (!text.includes('\n')) { document.execCommand('insertText', false, text); return; }  // keeps native undo
    const v = this.value;
    const [s, e] = this._currentSel();
    const top = this.el.scrollTop;
    this.value = v.slice(0, s) + text + v.slice(e);
    this.el.scrollTop = top;
    this.focus();
    this.setSelectionRange(s + text.length);
    this._emitInput();
  }

  removeBlock(block: HTMLElement): void {
    const lines = [...this.el.children];
    const i = lines.indexOf(block);
    if (i < 0) return;
    let off = 0;
    for (let k = 0; k < i; k++) off += this._lineLen(lines[k]) + 1;
    block.remove();
    if (!this.el.children.length) this.el.innerHTML = '<div><br></div>';
    this.focus();
    this.setSelectionRange(Math.max(0, Math.min(off, this.value.length)));
    this._emitInput();
  }

  /** Files dropped from the desktop at (x, y): images go into the note, other files as their path. */
  async dropPaths(paths: string[], x: number, y: number): Promise<void> {
    const r = document.caretRangeFromPoint?.(x, y);
    if (r && this.el.contains(r.startContainer)) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
      this._sel = this._readSelection();
    }
    this.focus();
    for (const p of paths) {
      if (IMAGE_FILE_RE.test(p)) this.insertImage(await this.opts.importImage(p));
      else this.insertText(`"${p}" `);
    }
  }

  /* --------------------------------------------------------------- rendering */
  private _lineHtml(line: string): string {
    const m = IMG_LINE_RE.exec(line);
    if (m) {
      const alt = this._esc(m[1]), src = this._esc(m[2]);
      return `<div class="img-line" contenteditable="false" data-alt="${alt}" data-src="${src}">` +
        `<img src="${this._esc(this.opts.resolveSrc(m[2]))}" alt="${alt}" draggable="false"></div>`;
    }
    return line ? `<div>${this._esc(line)}</div>` : '<div><br></div>';
  }
  private _wireImages(): void {
    for (const img of this.el.querySelectorAll<HTMLImageElement>('.img-line img')) {
      img.onerror = () => img.parentElement?.classList.add('broken');
    }
  }
  private _esc(s: string): string {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
  }
  private _md(block: HTMLElement): string { return `![${block.dataset.alt || ''}](${block.dataset.src})`; }
  private _updateEmpty(): void { this.el.classList.toggle('is-empty', this.value === ''); }
  private _emitInput(): void { this.el.dispatchEvent(new Event('input', { bubbles: true })); }
  private _isImg(n: Node | null | undefined): n is HTMLElement {
    return !!n && n.nodeType === 1 && (n as Element).classList.contains('img-line');
  }

  /* ----------------------------------------------------------- serialization */
  // Text of a line element; inner <br>s count as line breaks, a trailing one doesn't.
  private _textOf(node: Node): string {
    let out = '';
    const walk = (n: Node) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) out += (c as Text).data;
        else if (c.nodeName === 'BR') { if (c !== n.lastChild || n !== node) out += '\n'; }
        else if (c.nodeType === 1 && !this._isImg(c)) walk(c);
      }
    };
    walk(node);
    return out;
  }
  private _lines(): string[] {
    const lines: string[] = [];
    let inline: string | null = null;
    const flush = () => { if (inline !== null) { lines.push(...inline.split('\n')); inline = null; } };
    for (const node of this.el.childNodes) {
      if (this._isImg(node)) { flush(); lines.push(this._md(node)); continue; }
      if (node.nodeType === 1 && (node.nodeName === 'DIV' || node.nodeName === 'P')) {
        flush();
        const nested = (node as Element).querySelectorAll('.img-line');
        if (!nested.length) { lines.push(...this._textOf(node).split('\n')); continue; }
        // Rare: an image block ended up inside a text line — split around it.
        let text = '';
        for (const c of node.childNodes) {
          if (this._isImg(c)) {
            if (text) lines.push(...text.split('\n'));
            text = '';
            lines.push(this._md(c));
          } else text += c.nodeType === 3 ? (c as Text).data : this._textOf(c);
        }
        if (text) lines.push(...text.split('\n'));
        continue;
      }
      if (node.nodeName === 'BR') { flush(); lines.push(''); continue; }
      inline = (inline ?? '') + (node.nodeType === 3 ? (node as Text).data : this._textOf(node));
    }
    flush();
    return lines.length ? lines : [''];
  }

  // Keep the DOM in "one clean <div> per line" shape; rebuild if editing broke it.
  private _normalize(): void {
    const kids = [...this.el.childNodes];
    const clean = kids.length > 0 && kids.every((n) => n.nodeType === 1 && n.nodeName === 'DIV' && (
      this._isImg(n) ||
      (!(n as Element).querySelector('div, p, .img-line') && [...(n as Element).querySelectorAll('br')].every((br) => br === n.lastChild))
    ));
    if (clean) return;
    const [s, e] = this._readSelection();
    const top = this.el.scrollTop;
    this.value = this.value;
    this.el.scrollTop = top;
    this.setSelectionRange(s, e);
  }

  /* ----------------------------------------------------------------- offsets */
  private _lineLen(el: Node): number { return this._isImg(el) ? this._md(el).length : this._textOf(el).length; }
  private _hasFocusSelection(): boolean {
    const sel = window.getSelection();
    return !!sel && sel.rangeCount > 0 && this.el.contains(sel.anchorNode);
  }
  private _currentSel(): [number, number] { return this._hasFocusSelection() ? this._readSelection() : this._sel; }
  private _readSelection(): [number, number] {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !this.el.contains(sel.anchorNode)) return this._sel;
    const r = sel.getRangeAt(0);
    const a = this._offsetOf(r.startContainer, r.startOffset);
    const b = this._offsetOf(r.endContainer, r.endOffset);
    return [Math.min(a, b), Math.max(a, b)];
  }
  private _offsetOf(node: Node, off: number): number {
    const lines = [...this.el.childNodes];
    const lenBefore = (idx: number) => { let o = 0; for (let i = 0; i < idx; i++) o += this._lineLen(lines[i]) + 1; return o; };
    if (node === this.el) return off >= lines.length ? Math.max(0, lenBefore(lines.length) - 1) : lenBefore(off);
    let line: Node | null = node;
    while (line && line.parentNode !== this.el) line = line.parentNode;
    if (!line) return 0;
    const base = lenBefore(lines.indexOf(line as ChildNode));
    if (this._isImg(line)) return base + (off > 0 ? this._lineLen(line) : 0);
    const r = document.createRange();
    r.selectNodeContents(line);
    try { r.setEnd(node, off); } catch { return base; }
    return base + r.toString().length;
  }
  private _posAt(offset: number): Pos {
    const lines = [...this.el.children];
    let rem = Math.max(0, offset);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const len = this._lineLen(line);
      if (rem <= len) {
        if (this._isImg(line)) return { node: this.el, off: i + (rem > 0 ? 1 : 0) };
        const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let t: Node | null;
        while ((t = w.nextNode())) {
          const data = (t as Text).data;
          if (rem <= data.length) return { node: t, off: rem };
          rem -= data.length;
        }
        return { node: line, off: 0 };
      }
      rem -= len + 1;
    }
    const last = lines[lines.length - 1];
    return last ? { node: last, off: last.childNodes.length } : { node: this.el, off: 0 };
  }

  /* ------------------------------------------------------------------ events */
  private _selectedBlock(): HTMLElement | null { return this.el.querySelector<HTMLElement>('.img-line.selected'); }
  private _selectBlock(block: HTMLElement | null): void {
    for (const b of this.el.querySelectorAll('.img-line.selected')) b.classList.remove('selected');
    if (block) block.classList.add('selected');
  }
  private _onMouseDown(e: MouseEvent): void {
    const block = (e.target as Element).closest?.<HTMLElement>('.img-line') ?? null;
    this._selectBlock(block && e.button === 0 ? block : (e.button === 2 ? block : null));
    if (block && e.button === 0) {
      // Park the caret right after the image so typing continues below it.
      e.preventDefault();
      this.focus();
      const lines = [...this.el.children];
      const idx = lines.indexOf(block);
      let off = 0;
      for (let i = 0; i <= idx; i++) off += this._lineLen(lines[i]) + (i < idx ? 1 : 0);
      this.setSelectionRange(off);
      this._selectBlock(block);
    }
  }
  private _onKeyDown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && !e.altKey && (k === 'z' || k === 'y')) {
      e.preventDefault();
      this._selectBlock(null);
      if (k === 'y' || e.shiftKey) this.redo(); else this.undo();
      return;
    }
    const block = this._selectedBlock();
    if (block) {
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); this.removeBlock(block); return; }
      if (mod && k === 'c' && this.opts.onCopyImage) { e.preventDefault(); this.opts.onCopyImage(block.dataset.src || ''); return; }
      if (mod && k === 'x' && this.opts.onCopyImage) { e.preventDefault(); this.opts.onCopyImage(block.dataset.src || ''); this.removeBlock(block); return; }
      if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) this._selectBlock(null);
    }
    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      document.execCommand('insertParagraph');
    }
  }
  private async _onPaste(e: ClipboardEvent): Promise<void> {
    const dt = e.clipboardData;
    if (!dt) return;
    e.preventDefault();
    const images = [...dt.items]
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f);
    const text = dt.getData('text/plain');
    // Prefer text when both exist (e.g. copying from a document gives a picture of the text too),
    // unless the "text" is just a file name.
    if (images.length && (!text || /^[^\n]*\.(png|jpe?g|gif|webp|bmp)$/i.test(text.trim()))) {
      for (const f of images) this.insertImage(await this.opts.saveImage(f));
      return;
    }
    if (text) this.insertText(text);
  }
  private _onCopy(e: ClipboardEvent, cut: boolean): void {
    if (this._selectedBlock()) return;   // handled in keydown
    const [s, end] = this._currentSel();
    if (s === end || !e.clipboardData) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', this.value.slice(s, end));
    const sel = window.getSelection();
    if (sel?.rangeCount) {
      const box = document.createElement('div');
      box.appendChild(sel.getRangeAt(0).cloneContents());
      e.clipboardData.setData('text/html', box.innerHTML);
    }
    if (cut) document.execCommand('delete');
  }
}
