/* Links between notes: [[Note name]], [[Note name|label]] and [[Note name#heading]].
 *
 * LinkLayer sits on top of the NoteEditor without changing its DOM:
 *  - links are painted with the CSS Custom Highlight API (dimmer when the note doesn't
 *    exist yet), so the saved Markdown and the undo history stay plain text;
 *  - Ctrl+click (Cmd+click on macOS) on a link opens that note, or creates it;
 *  - typing [[ opens a list of notes to link to (arrows, Enter or Tab, Esc).
 */
import type { NoteEditor } from './note-editor';

/** Group 1 is the target note, group 2 any #heading and |label. */
const LINK_SRC = String.raw`\[\[([^\[\]\n|#]+)((?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?)\]\]`;

export interface LinkSpan { start: number; end: number; target: string }

export function linksIn(text: string): LinkSpan[] {
  const re = new RegExp(LINK_SRC, 'g');
  const out: LinkSpan[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const target = m[1].trim();
    if (target) out.push({ start: m.index, end: m.index + m[0].length, target });
  }
  return out;
}

/** The same normalisation the back end uses for file names, compared case-insensitively. */
export const linkKey = (name: string) => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().toLowerCase();

const hasHighlights = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

export interface LinkLayerOptions {
  /** Is there a note with this name? */
  exists: (target: string) => boolean;
  /** Note names to suggest, most relevant (e.g. most recent) first. */
  names: () => string[];
  /** The open note, left out of the suggestions. */
  current: () => string | null;
  onOpen: (target: string) => void;
  isMac: () => boolean;
}

type Suggestion = { name: string; create: boolean };

export class LinkLayer {
  private editor: NoteEditor;
  private el: HTMLElement;
  private opts: LinkLayerOptions;
  private frame = 0;
  private pop: HTMLElement;
  private items: Suggestion[] = [];
  private index = 0;
  private start = -1;          // offset just after the "[[" being completed
  private dismissed = -1;      // Esc pressed for the "[[" at this offset
  private pointer: { x: number; y: number } | null = null;

  constructor(editor: NoteEditor, opts: LinkLayerOptions) {
    this.editor = editor;
    this.el = editor.el;
    this.opts = opts;

    this.pop = document.createElement('div');
    this.pop.className = 'link-suggest';
    this.pop.hidden = true;
    this.pop.setAttribute('role', 'listbox');
    document.body.appendChild(this.pop);
    // Clicking a suggestion must not take focus (or the caret) away from the note.
    this.pop.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const item = (e.target as Element).closest<HTMLElement>('[data-i]');
      if (item) this.pick(Number(item.dataset.i));
    });

    new MutationObserver(() => this.schedule()).observe(this.el, { childList: true, subtree: true, characterData: true });

    this.el.addEventListener('input', () => this.suggest(true));
    this.el.addEventListener('select', () => { if (!this.pop.hidden) this.suggest(false); });
    this.el.addEventListener('blur', () => this.close());
    this.el.addEventListener('keydown', (e) => this.onKey(e), true);   // before the app's Tab / Enter handlers
    this.el.addEventListener('mousedown', (e) => this.onMouseDown(e), true);
    this.el.addEventListener('mousemove', (e) => { this.pointer = { x: e.clientX, y: e.clientY }; this.hover(e); });
    this.el.addEventListener('mouseleave', () => { this.pointer = null; this.setHover(null, false); });
    window.addEventListener('keydown', (e) => { if (e.key === 'Control' || e.key === 'Meta') this.hover(e); });
    window.addEventListener('keyup', (e) => { if (e.key === 'Control' || e.key === 'Meta') this.hover(e); });
    window.addEventListener('resize', () => this.close());
    this.el.addEventListener('scroll', () => this.close());
  }

  /** Repaint, e.g. after notes were added or removed (a link can turn from missing to found). */
  refresh(): void { this.schedule(); }

  close(): void {
    this.pop.hidden = true;
    this.items = [];
    this.start = -1;
  }

  /* ------------------------------------------------------------- painting */
  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.paint(); });
  }

  private paint(): void {
    if (!hasHighlights) return;
    const found: Range[] = [], missing: Range[] = [];
    for (const line of this.el.children) {
      if (line.classList.contains('img-line')) continue;
      const { text, at } = this.lineText(line);
      if (!text.includes('[[')) continue;
      for (const l of linksIn(text)) {
        const r = document.createRange();
        r.setStart(...at(l.start));
        r.setEnd(...at(l.end));
        (this.opts.exists(l.target) ? found : missing).push(r);
      }
    }
    CSS.highlights.set('amber-link', new Highlight(...found));
    CSS.highlights.set('amber-link-missing', new Highlight(...missing));
  }

  /** A line's text, and a way to turn an offset in it into a DOM position. */
  private lineText(line: Element): { text: string; at: (pos: number) => [Node, number] } {
    const nodes: Text[] = [];
    const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n as Text);
    const text = nodes.map((n) => n.data).join('');
    const at = (pos: number): [Node, number] => {
      for (const n of nodes) {
        if (pos <= n.data.length) return [n, pos];
        pos -= n.data.length;
      }
      const last = nodes[nodes.length - 1];
      return last ? [last, last.data.length] : [line, 0];
    };
    return { text, at };
  }

  /* ------------------------------------------------------ clicking links */
  private modDown(e: MouseEvent | KeyboardEvent): boolean { return this.opts.isMac() ? e.metaKey : e.ctrlKey; }

  /** The link under the pointer, if the pointer is really over its text. */
  private linkAt(x: number, y: number): LinkSpan | null {
    const caret = document.caretRangeFromPoint?.(x, y);
    if (!caret || !this.el.contains(caret.startContainer)) return null;
    let line: Node | null = caret.startContainer;
    while (line && line.parentNode !== this.el) line = line.parentNode;
    if (!line || line.nodeType !== 1 || (line as Element).classList.contains('img-line')) return null;
    const { text, at } = this.lineText(line as Element);
    const pre = document.createRange();
    pre.selectNodeContents(line);
    try { pre.setEnd(caret.startContainer, caret.startOffset); } catch { return null; }
    const off = pre.toString().length;
    for (const l of linksIn(text)) {
      if (off < l.start || off > l.end) continue;
      const r = document.createRange();
      r.setStart(...at(l.start));
      r.setEnd(...at(l.end));
      for (const b of r.getClientRects()) {
        if (x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 1 && y <= b.bottom + 1) return l;
      }
    }
    return null;
  }

  private onMouseDown(e: MouseEvent): void {
    if (e.button !== 0 || !this.modDown(e)) return;
    const link = this.linkAt(e.clientX, e.clientY);
    if (!link) return;
    e.preventDefault();
    e.stopPropagation();
    this.setHover(null, false);
    this.opts.onOpen(link.target);
  }

  private hover(e: MouseEvent | KeyboardEvent): void {
    const p = this.pointer;
    const link = p ? this.linkAt(p.x, p.y) : null;
    this.setHover(link, this.modDown(e));
  }

  private setHover(link: LinkSpan | null, mod: boolean): void {
    this.el.classList.toggle('over-link', !!link && mod);
    const key = this.opts.isMac() ? 'Cmd' : 'Ctrl';
    const tip = link ? `${key}+click to ${this.opts.exists(link.target) ? 'open' : 'create'} "${link.target}"` : '';
    if (this.el.title !== tip) this.el.title = tip;
  }

  /* --------------------------------------------------------- autocomplete */
  // `typed`: the user just typed, so a fresh "[[" may open the list; otherwise
  // (the caret moved) only keep an open list up to date or close it.
  private suggest(typed: boolean): void {
    const s = this.editor.selectionStart;
    if (document.activeElement !== this.el || this.editor.selectionEnd !== s) { this.close(); return; }
    const v = this.editor.value;
    const before = v.slice(v.lastIndexOf('\n', s - 1) + 1, s);
    const m = /\[\[([^\[\]|#\n]*)$/.exec(before);
    if (!m) { this.dismissed = -1; this.close(); return; }
    const start = s - m[1].length;
    if (start === this.dismissed || (!typed && this.pop.hidden)) return;
    this.dismissed = -1;
    const fresh = start !== this.start;
    this.start = start;
    this.items = this.rank(m[1]);
    if (fresh) this.index = 0;
    this.index = Math.min(this.index, this.items.length - 1);
    this.render();
  }

  private rank(query: string): Suggestion[] {
    const q = query.trim().toLowerCase();
    const cur = this.opts.current();
    const names = this.opts.names().filter((n) => n !== cur);
    let picked: string[];
    if (!q) picked = names.slice(0, 8);
    else {
      const score = (n: string) => {
        const l = n.toLowerCase();
        if (l === q) return 0;
        if (l.startsWith(q)) return 1;
        if (l.split(/[\s\-_.]+/).some((w) => w.startsWith(q))) return 2;
        return l.includes(q) ? 3 : 9;
      };
      picked = names.map((n) => [n, score(n)] as const).filter(([, sc]) => sc < 9)
        .sort((a, b) => a[1] - b[1]).slice(0, 8).map(([n]) => n);
    }
    const items: Suggestion[] = picked.map((name) => ({ name, create: false }));
    if (q && !this.opts.exists(query.trim())) items.push({ name: query.trim(), create: true });
    return items;
  }

  private render(): void {
    if (!this.items.length) { this.pop.hidden = true; return; }
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
    this.pop.innerHTML =
      `<div class="ls-head">Link to a note</div>` +
      this.items.map((it, i) => `
        <div class="ls-item${i === this.index ? ' active' : ''}${it.create ? ' create' : ''}" data-i="${i}" role="option" aria-selected="${i === this.index}">
          <svg viewBox="0 0 24 24"><path d="${it.create ? 'M12 5v14M5 12h14' : 'M7 3h7l5 5v13H7zM14 3v5h5'}"/></svg>
          <span>${it.create ? `New note “${esc(it.name)}”` : esc(it.name)}</span>
        </div>`).join('') +
      `<div class="ls-foot">↑↓ choose · Enter or Tab to link · Esc</div>`;
    this.pop.hidden = false;
    this.place();
  }

  private place(): void {
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    let rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect.height) {
      const c = sel.getRangeAt(0).startContainer;
      const host = c.nodeType === 1 ? c as Element : c.parentElement;
      if (host) rect = host.getBoundingClientRect();
    }
    const pw = this.pop.offsetWidth, ph = this.pop.offsetHeight;
    let x = rect.left - 12, y = rect.bottom + 6;
    if (y + ph > window.innerHeight - 8) y = rect.top - ph - 6;
    x = Math.max(8, Math.min(x, window.innerWidth - pw - 8));
    this.pop.style.transform = `translate(${Math.round(x)}px, ${Math.round(Math.max(8, y))}px)`;
  }

  private onKey(e: KeyboardEvent): void {
    if (this.pop.hidden || !this.items.length) return;
    const n = this.items.length;
    let handled = true;
    if (e.key === 'ArrowDown') this.index = (this.index + 1) % n;
    else if (e.key === 'ArrowUp') this.index = (this.index - 1 + n) % n;
    else if ((e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) || (e.key === 'Tab' && !e.shiftKey)) { this.pick(this.index); }
    else if (e.key === 'Escape') { this.dismissed = this.start; this.close(); }
    else handled = false;
    if (!handled) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!this.pop.hidden) this.render();
  }

  private pick(i: number): void {
    const it = this.items[i];
    if (!it || this.start < 0) return;
    const v = this.editor.value;
    const caret = this.editor.selectionStart;
    const lineEnd = v.indexOf('\n', caret) === -1 ? v.length : v.indexOf('\n', caret);
    // Completing inside an existing [[...]]: replace its target and keep what follows.
    const tail = /^([^\[\]\n|#]*)((?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?)\]\]/.exec(v.slice(caret, lineEnd));
    const end = tail ? caret + tail[1].length : caret;
    const start = this.start;
    this.close();
    this.dismissed = start;   // don't reopen while the caret is still inside the new link
    this.editor.setSelectionRange(start, end);
    this.editor.insertText(tail ? it.name : `${it.name}]]`);
    const after = start + it.name.length + (tail ? tail[2].length : 0) + 2;
    this.editor.setSelectionRange(after);
  }
}
