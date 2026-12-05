/* FindBar — Ctrl+F search inside the open note.
 *
 * Matches are painted with the CSS Custom Highlight API, so the editor's DOM is never
 * touched (no wrapper <mark>s that would end up in the saved Markdown or the undo
 * history). Where that API is missing, the current match is shown as the selection.
 *
 * Matches are found per line: the editor keeps one <div> per line, and image lines
 * are skipped, so a search never hits the ![alt](path) text behind a picture.
 */

type Match = { range: Range; text: string };

const hasHighlights = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

export class FindBar {
  readonly el: HTMLElement;
  private editor: HTMLElement;
  private input: HTMLInputElement;
  private count: HTMLElement;
  private caseBtn: HTMLButtonElement;
  private matches: Match[] = [];
  private index = -1;
  private matchCase = false;
  private frame = 0;
  private observer: MutationObserver;

  constructor(el: HTMLElement, editor: HTMLElement) {
    this.el = el;
    this.editor = editor;
    el.innerHTML = `
      <svg class="find-icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>
      <input class="find-input" placeholder="Find in note" spellcheck="false" aria-label="Find in note" />
      <span class="find-count" aria-live="polite"></span>
      <button class="icon-btn find-case" type="button" title="Match case" aria-pressed="false">Aa</button>
      <button class="icon-btn find-prev" type="button" title="Previous match (Shift+Enter)">
        <svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg>
      </button>
      <button class="icon-btn find-next" type="button" title="Next match (Enter)">
        <svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>
      </button>
      <button class="icon-btn find-close" type="button" title="Close (Esc)">
        <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>`;
    this.input = el.querySelector('.find-input')!;
    this.count = el.querySelector('.find-count')!;
    this.caseBtn = el.querySelector('.find-case')!;

    this.input.addEventListener('input', () => this.search(true));
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.step(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(true); }
    });
    this.caseBtn.addEventListener('click', () => {
      this.matchCase = !this.matchCase;
      this.caseBtn.classList.toggle('active', this.matchCase);
      this.caseBtn.setAttribute('aria-pressed', String(this.matchCase));
      this.search(true);
      this.input.focus();
    });
    el.querySelector('.find-prev')!.addEventListener('click', () => { this.step(-1); this.input.focus(); });
    el.querySelector('.find-next')!.addEventListener('click', () => { this.step(1); this.input.focus(); });
    el.querySelector('.find-close')!.addEventListener('click', () => this.close(true));
    // Keep the bar's buttons from stealing the editor selection on mousedown.
    el.addEventListener('mousedown', (e) => { if (e.target !== this.input) e.preventDefault(); });

    // Typing in the note, switching notes or an agent editing the file all change the
    // editor's DOM: search again so the matches stay right.
    this.observer = new MutationObserver(() => {
      if (!this.isOpen || this.frame) return;
      this.frame = requestAnimationFrame(() => { this.frame = 0; this.search(false); });
    });
    this.observer.observe(editor, { childList: true, subtree: true, characterData: true });
  }

  get isOpen(): boolean { return !this.el.hidden; }

  /** Open (or re-focus) the bar, starting from the selected text if there is one. */
  open(): void {
    const sel = window.getSelection();
    const picked = sel && sel.rangeCount && this.editor.contains(sel.anchorNode) ? sel.toString() : '';
    if (picked && !picked.includes('\n') && picked.length <= 200) this.input.value = picked;
    this.el.hidden = false;
    this.editor.classList.add('finding');
    this.input.focus();
    this.input.select();
    this.search(true);
  }

  /** Open the bar searching for `query` from the top of the note (e.g. a search result was opened). */
  openWith(query: string): void {
    this.input.value = query;
    this.el.hidden = false;
    this.editor.classList.add('finding');
    this.matches = this.find(query);
    this.index = this.matches.length ? 0 : -1;
    this.el.classList.toggle('no-match', !this.matches.length);
    this.paint(true);
  }

  /** Close the bar; with `focusEditor`, the current match is left selected in the note. */
  close(focusEditor: boolean): void {
    if (!this.isOpen) return;
    const current = this.matches[this.index];
    this.el.hidden = true;
    this.editor.classList.remove('finding');
    this.clearHighlights();
    this.matches = [];
    this.index = -1;
    if (!focusEditor) return;
    this.editor.focus();
    if (current) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(current.range);
    }
  }

  /** Next (1) or previous (-1) match, wrapping around. F3 / Shift+F3 call this too. */
  step(dir: 1 | -1): void {
    if (!this.isOpen) { this.open(); return; }
    if (!this.matches.length) return;
    this.index = (this.index + dir + this.matches.length) % this.matches.length;
    this.paint(true);
  }

  // `fromCaret`: pick the first match at or after the caret (new query); otherwise keep
  // the current match number (the note changed under us).
  private search(fromCaret: boolean): void {
    const query = this.input.value;
    const prev = this.index;
    this.matches = query ? this.find(query) : [];
    if (!this.matches.length) this.index = -1;
    else if (fromCaret) this.index = this.firstAfterCaret();
    else this.index = Math.min(Math.max(prev, 0), this.matches.length - 1);
    this.el.classList.toggle('no-match', !!query && !this.matches.length);
    this.paint(fromCaret);
  }

  private find(query: string): Match[] {
    const out: Match[] = [];
    const needle = this.matchCase ? query : query.toLowerCase();
    for (const line of this.editor.children) {
      if (line.classList.contains('img-line')) continue;
      // The line's text and, for each character, the text node and offset it sits at.
      const nodes: Text[] = [];
      const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n as Text);
      if (!nodes.length) continue;
      const text = nodes.map((n) => n.data).join('');
      const hay = this.matchCase ? text : text.toLowerCase();
      // Lowercasing changes the length of a few characters (e.g. "İ"); offsets would drift, so skip those lines.
      if (hay.length !== text.length) continue;
      const at = (pos: number): [Text, number] => {
        for (const n of nodes) {
          if (pos <= n.data.length) return [n, pos];
          pos -= n.data.length;
        }
        const last = nodes[nodes.length - 1];
        return [last, last.data.length];
      };
      for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
        const r = document.createRange();
        const [sn, so] = at(i);
        const [en, eo] = at(i + needle.length);
        r.setStart(sn, so);
        r.setEnd(en, eo);
        out.push({ range: r, text: text.slice(i, i + needle.length) });
      }
    }
    return out;
  }

  private firstAfterCaret(): number {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !this.editor.contains(sel.anchorNode)) return 0;
    const caret = sel.getRangeAt(0);
    const i = this.matches.findIndex((m) => m.range.compareBoundaryPoints(Range.START_TO_START, caret) >= 0);
    return i === -1 ? 0 : i;
  }

  private paint(reveal: boolean): void {
    const n = this.matches.length;
    this.count.textContent = !this.input.value ? '' : n ? `${this.index + 1} of ${n}` : 'No results';
    const current = this.matches[this.index];
    if (hasHighlights) {
      CSS.highlights.set('amber-find', new Highlight(...this.matches.filter((m) => m !== current).map((m) => m.range)));
      if (current) CSS.highlights.set('amber-find-current', new Highlight(current.range));
      else CSS.highlights.delete('amber-find-current');
    } else if (current && reveal) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(current.range);
    }
    if (current && reveal) this.reveal(current.range);
  }

  private reveal(range: Range): void {
    const rect = range.getBoundingClientRect();
    const box = this.editor.getBoundingClientRect();
    if (!rect.height) return;
    // Keep the match clear of the find bar floating over the editor's top edge.
    const top = box.top + this.el.offsetHeight + 24;
    if (rect.top < top || rect.bottom > box.bottom - 24) {
      this.editor.scrollTop += rect.top - (box.top + box.height / 3);
    }
  }

  private clearHighlights(): void {
    if (!hasHighlights) return;
    CSS.highlights.delete('amber-find');
    CSS.highlights.delete('amber-find-current');
  }
}
