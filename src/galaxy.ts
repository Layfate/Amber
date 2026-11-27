/* Galaxy — the notepad's map view, in three looks.
 *
 * Constellations (default): notes grouped into named constellations (Pinned, Today,
 * This week, This month, Earlier), laid out in a tidy grid. Inside each group the
 * stars are spread evenly and joined by constellation lines; every star is labelled,
 * and typing searches: matching stars light up and the view glides to them.
 *
 * Orbits (default): the "helical" solar system. A sun drifts slowly forward through
 * space and every note is a planet circling it, so each orbit leaves a glowing spiral
 * trail behind. Inner planets coil tightly, outer ones stretch out. The camera drifts
 * on its own; drag to swing it around (it glides to a stop), scroll to zoom.
 *
 * Galaxy: every note is a star on the arms of a slowly turning spiral galaxy. The galaxy grows
 * (more arms, more dust, a wider disc) as the notepad gets more notes. Pinned notes
 * sit near the bright core, bigger notes shine brighter, and nearby stars are joined
 * into constellations with light pulses running along them.
 *
 * Plain 2D canvas: glows are pre-rendered sprites drawn additively, so even a few
 * thousand dust particles stay cheap. The loop only runs while the view is open.
 */

export interface GalaxyNote {
  name: string;
  /** File size in bytes: bigger notes are bigger, brighter stars. */
  size: number;
  pinned: boolean;
  active: boolean;
  /** One line shown under the name in the hover card. */
  meta: string;
  /** Last edited (ms since epoch): sorts notes into Today / This week / … */
  mtime: number;
}

export interface GalaxyOptions {
  onOpen: (name: string) => void;
  onClose: () => void;
}

type Sprite = HTMLCanvasElement;

interface Dust { r: number; a: number; size: number; sprite: number; alpha: number; wob: number; ph: number }
interface Star { x: number; y: number; z: number; r: number; ph: number; sp: number }
interface Node {
  note: GalaxyNote; r: number; a: number; size: number; hue: number;
  x: number; y: number; hover: number; seen: number;
  // orbit view
  orbR: number; th0: number; om: number; wr: number; trailHue: number; depth: number; rad: number;
  // constellation view: world position, its group, a drift phase, and how lit it is by the search
  wx: number; wy: number; gi: number; ph: number; lit: number;
}
interface Group { label: string; hue: number; idx: number[]; gx: number; gy: number; r: number; edges: [number, number][] }
interface Mote { x: number; y: number; z: number; s: number }
type Mode = 'constellation' | 'orbit' | 'galaxy';

// Orbit view: the sun travels along +x; orbits lie in a plane at 60° to that path.
const ORBIT_U = [0, 0, 1] as const;
const ORBIT_W = [0.5, Math.sqrt(3) / 2, 0] as const;
const TRAVEL = 0.075;        // world units per second
const TRAIL_SECONDS = 38;    // how much of the past each trail shows
const CAM_DIST = 4;
const easeInOut = (x: number) => { x = Math.min(1, Math.max(0, x)); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
interface Pulse { a: number; b: number; t: number; speed: number }
interface Meteor { x: number; y: number; vx: number; vy: number; life: number; max: number }

const TAU = Math.PI * 2;
const PALETTE = [38, 18, 330, 275, 195, 165, 48];   // amber, coral, rose, violet, cyan, teal, gold
const DUST_COLORS: [number, number, number][] = [
  [255, 236, 200], // core white-gold
  [255, 178, 72],  // amber
  [255, 120, 150], // rose
  [168, 130, 255], // violet
  [110, 200, 255], // cyan
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (rand: () => number) => (rand() + rand() + rand() - 1.5) / 1.5;
const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

function glowSprite(rgb: [number, number, number], size = 64, hard = 0.15): Sprite {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const [r, gg, b] = rgb;
  grd.addColorStop(0, `rgba(255,255,255,1)`);
  grd.addColorStop(hard, `rgba(${r},${gg},${b},0.85)`);
  grd.addColorStop(0.45, `rgba(${r},${gg},${b},0.22)`);
  grd.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

export class Galaxy {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private card: HTMLElement;
  private countEl: HTMLElement;
  private opts: GalaxyOptions;

  private w = 0; private h = 0; private dpr = 1;
  private open_ = false;
  private raf = 0;
  private last = 0;
  private t = 0;           // seconds of animation
  private rot = 0;         // disc rotation (radians)
  private simT = 0;        // orbit clock; slows to a stop while a planet is hovered
  private camT = 0;        // camera drift clock
  private mode: Mode = 'constellation';
  private groups: Group[] = [];
  private cLinks: [number, number][] = [];
  private bounds = { x0: -1, y0: -1, x1: 1, y1: 1 };
  private query = '';
  private focusPending = false;
  // orbit camera (radians); dragging sets the velocities, which then glide to rest
  private yaw = -2.25; private pitch = 0.36; private yawVel = 0; private pitchVel = 0;
  private cyw = 1; private syw = 0; private cpt = 1; private spt = 0; private F = 1; private ocx = 0; private ocy = 0;
  private px = 0; private py = 0; private pf = 0; private pd = 0;   // last projection
  private motes: Mote[] = [];
  private spin = 1;        // 1 = turning, eases to 0 while a star is hovered so it stays clickable
  private openedAt = 0;
  private reduced = matchMedia('(prefers-reduced-motion: reduce)');

  private notes: GalaxyNote[] = [];
  private nodes: Node[] = [];
  private links: [number, number][] = [];
  private dust: Dust[] = [];
  private stars: Star[] = [];
  private pulses: Pulse[] = [];
  private meteors: Meteor[] = [];
  private nextMeteor = 3;
  private arms = 2;
  private spread = 0.6;

  private dustSprites: Sprite[];
  private nodeSprites = new Map<number, Sprite>();
  private whiteSprite: Sprite;
  private coreSprite: Sprite;
  private nebula: Sprite | null = null;

  // camera
  private zoom = 1; private zoomTo = 1;
  private panX = 0; private panY = 0; private panXTo = 0; private panYTo = 0;
  private mx = 0; private my = 0;    // pointer, -1..1 (parallax)
  private pmx = 0; private pmy = 0;  // smoothed
  private hover: Node | null = null;
  private drag: { x: number; y: number; px: number; py: number; moved: boolean; id: number; lx: number; ly: number; lt: number } | null = null;
  private warping = false;

  constructor(root: HTMLElement, opts: GalaxyOptions) {
    this.root = root;
    this.opts = opts;
    root.innerHTML = `
      <canvas class="galaxy-canvas"></canvas>
      <div class="galaxy-hud">
        <div class="galaxy-title"></div>
        <div class="galaxy-count"></div>
        <div class="galaxy-modes" role="radiogroup" aria-label="Look">
          <button type="button" data-mode="constellation">Constellations</button>
          <button type="button" data-mode="orbit">Orbits</button>
          <button type="button" data-mode="galaxy">Galaxy</button>
        </div>
      </div>
      <button class="galaxy-close" title="Back to the note (Esc)" aria-label="Close galaxy view">
        <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
      <div class="galaxy-hint"></div>
      <div class="galaxy-card" hidden><div class="gc-name"></div><div class="gc-meta"></div></div>`;
    this.canvas = root.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.card = root.querySelector('.galaxy-card')!;
    this.countEl = root.querySelector('.galaxy-count')!;
    this.dustSprites = DUST_COLORS.map((c) => glowSprite(c, 16, 0.25));
    this.whiteSprite = glowSprite([255, 244, 225], 64, 0.12);
    this.coreSprite = glowSprite([255, 190, 110], 256, 0.06);

    root.querySelector('.galaxy-close')!.addEventListener('click', () => this.opts.onClose());
    try {
      const saved = localStorage.getItem('amber.galaxyMode');
      if (saved === 'galaxy' || saved === 'orbit' || saved === 'constellation') this.mode = saved;
    } catch { /* storage off */ }
    for (const b of root.querySelectorAll<HTMLElement>('[data-mode]')) {
      b.addEventListener('click', () => this.setMode(b.dataset.mode as Mode));
    }
    this.syncModeUi();
    new ResizeObserver(() => { if (this.open_) this.resize(); }).observe(root);
    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    this.canvas.addEventListener('pointerup', (e) => this.onUp(e));
    this.canvas.addEventListener('pointercancel', () => { this.drag = null; });
    this.canvas.addEventListener('pointerleave', () => { if (!this.drag) this.setHover(null); });
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomTo = Math.min(3.2, Math.max(0.55, this.zoomTo * Math.exp(-e.deltaY * 0.0012)));
    }, { passive: false });
    this.canvas.addEventListener('dblclick', () => {
      this.zoomTo = 1; this.panXTo = 0; this.panYTo = 0;
      this.yawVel = this.pitchVel = 0;
      this.yaw = -2.25; this.pitch = 0.36;
    });
  }

  get isOpen(): boolean { return this.open_; }

  /** Notes in list order (pinned first). Stars keep their place when the list changes. */
  setNotes(notes: GalaxyNote[]): void {
    const prev = new Map(this.nodes.map((n) => [n.note.name, n]));
    this.notes = notes;
    const n = notes.length;
    this.arms = n < 4 ? 2 : n < 12 ? 3 : n < 30 ? 4 : 5;
    this.spread = 0.5 + 0.5 * Math.min(1, n / 24);
    const wind = 1.15;
    this.nodes = notes.map((note, i) => {
      const h = hash(note.name);
      const rand = rng(h);
      const rank = n <= 1 ? 0.35 : (i + 0.5) / n;
      const r = (0.24 + 0.72 * Math.pow(rank, 0.85)) * this.spread;
      const arm = h % this.arms;
      const a = (arm / this.arms) * TAU + (r / this.spread) * wind * TAU + gauss(rand) * 0.28;
      const old = prev.get(note.name);
      return {
        note, r, a,
        size: Math.min(11, 3.2 + Math.log2(1 + note.size / 180) * 1.25) + (note.pinned ? 1.5 : 0),
        hue: note.pinned ? 42 : PALETTE[(h >>> 8) % PALETTE.length],
        x: old?.x ?? 0, y: old?.y ?? 0, hover: old?.hover ?? 0, seen: old ? old.seen : this.t,
        // Orbits: pinned notes circle closest to the sun; bigger notes are bigger planets.
        orbR: 0.26 + 0.9 * (n <= 1 ? 0.35 : i / (n - 1)),
        th0: rand() * TAU,
        om: 0,
        wr: 0.03 + Math.min(0.045, Math.log2(1 + note.size / 300) * 0.008) + (note.pinned ? 0.012 : 0),
        trailHue: note.pinned ? 42 : 192 + (h % 34),
        depth: old?.depth ?? 0, rad: old?.rad ?? 0,
        wx: 0, wy: 0, gi: 0, ph: (h % 1000) / 1000 * TAU, lit: old?.lit ?? 1,
      };
    });
    // Slow, smooth orbits: inner planets lap in ~15 s, the outermost in about a minute.
    for (const node of this.nodes) {
      node.om = 0.1 * Math.pow(node.orbR, -0.85);
      const old = prev.get(node.note.name);
      if (old) node.th0 = old.th0 + (old.om - node.om) * this.simT;   // keep its place if its orbit changed
    }
    if (this.hover) this.hover = this.nodes.find((x) => x.note.name === this.hover!.note.name) ?? null;
    this.buildLinks();
    this.buildDust();
    this.layoutConstellations();
    this.updateCount();
  }

  /** Search text from the note list: matching stars light up and the view glides to them. */
  setQuery(q: string): void {
    q = q.trim().toLowerCase();
    if (q === this.query) return;
    this.query = q;
    this.focusPending = true;
    this.updateCount();
  }

  private matches(n: Node): boolean {
    return !this.query || n.note.name.toLowerCase().includes(this.query) || n.note.meta.toLowerCase().includes(this.query);
  }

  private updateCount(): void {
    const n = this.notes.length;
    const pinned = this.notes.filter((x) => x.pinned).length;
    const hits = this.query ? this.nodes.filter((x) => this.matches(x)).length : -1;
    this.countEl.textContent = hits >= 0
      ? `${hits} of ${n} match “${this.query}”`
      : `${n} note${n === 1 ? '' : 's'}${pinned ? ` · ${pinned} pinned` : ''}`;
  }

  open(): void {
    if (this.open_) return;
    this.open_ = true;
    this.warping = false;
    this.canvas.style.transform = '';
    this.root.hidden = false;
    this.root.classList.remove('leaving');
    this.resize();
    this.openedAt = this.t;
    this.zoom = 0.6; this.zoomTo = 1;
    this.panX = this.panY = this.panXTo = this.panYTo = 0;
    this.yawVel = this.pitchVel = 0;
    this.focusPending = !!this.query;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
    this.root.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.open_) return;
    this.open_ = false;
    cancelAnimationFrame(this.raf);
    this.root.hidden = true;
    this.setHover(null);
    this.drag = null;
  }

  /* ----------------------------------------------------------- generation */
  private buildLinks(): void {
    // Join each star to its two nearest neighbours (in the galaxy's plane).
    const pts = this.nodes.map((n) => [Math.cos(n.a) * n.r, Math.sin(n.a) * n.r]);
    const seen = new Set<string>();
    this.links = [];
    for (let i = 0; i < pts.length; i++) {
      const near = pts
        .map((p, j) => ({ j, d: (p[0] - pts[i][0]) ** 2 + (p[1] - pts[i][1]) ** 2 }))
        .filter((x) => x.j !== i)
        .sort((p, q) => p.d - q.d)
        .slice(0, 2);
      for (const { j } of near) {
        const k = i < j ? `${i}:${j}` : `${j}:${i}`;
        if (!seen.has(k)) { seen.add(k); this.links.push([i, j]); }
      }
    }
    this.pulses = this.pulses.filter((p) => p.a < this.nodes.length && p.b < this.nodes.length);
  }

  private buildDust(): void {
    const n = this.notes.length;
    const count = Math.min(2600, 900 + n * 70);
    const rand = rng(0x9e3779b9 ^ (this.arms * 7919));
    const wind = 1.15;
    this.dust = [];
    for (let i = 0; i < count; i++) {
      const halo = rand() < 0.18;
      let r: number, a: number;
      if (halo) {
        r = Math.pow(rand(), 0.6) * 1.05;
        a = rand() * TAU;
      } else {
        r = 0.04 + 0.96 * Math.pow(rand(), 1.15);
        const arm = Math.floor(rand() * this.arms);
        a = (arm / this.arms) * TAU + r * wind * TAU + gauss(rand) * (0.42 - r * 0.18);
        r += gauss(rand) * 0.035;
      }
      r = Math.max(0.01, r) * this.spread;
      const rr = r / this.spread;
      const pick = rand();
      const sprite = rr < 0.18 ? (pick < 0.7 ? 0 : 1)
        : rr < 0.5 ? (pick < 0.55 ? 1 : pick < 0.8 ? 2 : 0)
          : (pick < 0.45 ? 3 : pick < 0.8 ? 4 : 2);
      this.dust.push({
        r, a, sprite,
        size: (halo ? 0.7 : 0.9) + rand() * (rr < 0.2 ? 2.6 : 1.8),
        alpha: (halo ? 0.25 : 0.45) + rand() * 0.45,
        wob: rand() * 0.012, ph: rand() * TAU,
      });
    }
  }

  private buildStars(): void {
    const rand = rng(1337);
    const count = Math.min(520, Math.round((this.w * this.h) / 2600));
    this.stars = Array.from({ length: count }, () => ({
      x: rand(), y: rand(), z: 0.2 + rand() * 0.8,
      r: rand() < 0.08 ? 1.2 + rand() * 1.2 : 0.4 + rand() * 0.7,
      ph: rand() * TAU, sp: 0.25 + rand() * 1.1,
    }));
  }

  private buildNebula(): void {
    const S = 640;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d')!;
    const rand = rng(4242);
    g.globalCompositeOperation = 'lighter';
    const clouds: [number, number, number, number][] = [
      [255, 150, 60, 0.20], [200, 90, 255, 0.16], [80, 170, 255, 0.13], [255, 90, 140, 0.12],
    ];
    for (let i = 0; i < 26; i++) {
      const [r, gg, b, al] = clouds[i % clouds.length];
      const ang = rand() * TAU;
      // Each cloud fades out inside the texture, so the rotated square never shows an edge.
      const rad = (0.08 + rand() * 0.16) * S;
      const dist = rand() * (0.48 * S - rad);
      const x = S / 2 + Math.cos(ang) * dist, y = S / 2 + Math.sin(ang) * dist;
      const grd = g.createRadialGradient(x, y, 0, x, y, rad);
      grd.addColorStop(0, `rgba(${r},${gg},${b},${al})`);
      grd.addColorStop(1, `rgba(${r},${gg},${b},0)`);
      g.fillStyle = grd;
      g.fillRect(0, 0, S, S);
    }
    this.nebula = c;
  }

  private nodeSprite(hue: number): Sprite {
    let s = this.nodeSprites.get(hue);
    if (!s) { s = glowSprite(hsl(hue, 95, 64), 64, 0.1); this.nodeSprites.set(hue, s); }
    return s;
  }

  private resize(): void {
    const r = this.root.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.buildStars();
    this.layoutConstellations();
    if (!this.nebula) this.buildNebula();
    if (!this.motes.length) {
      const rand = rng(777);
      this.motes = Array.from({ length: 240 }, () => ({ x: -6 + rand() * 9, y: (rand() - 0.5) * 5, z: (rand() - 0.5) * 6, s: 0.4 + rand() * 1.1 }));
    }
  }

  /* --------------------------------------------------------------- input */
  private pick(x: number, y: number): Node | null {
    let best: Node | null = null, bd = Infinity;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - x, n.y - y);
      const reach = this.mode === 'galaxy' ? Math.max(12, n.size * 2.2) : Math.max(12, n.rad * 1.6);
      if (d < reach && d < bd) { bd = d; best = n; }
    }
    return best;
  }

  private local(e: PointerEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private onMove(e: PointerEvent): void {
    const [x, y] = this.local(e);
    this.mx = (x / this.w) * 2 - 1;
    this.my = (y / this.h) * 2 - 1;
    if (this.drag && this.drag.id === e.pointerId) {
      const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
      if (!this.drag.moved && Math.hypot(dx, dy) > 4) {
        this.drag.moved = true;
        this.canvas.classList.add('panning');
        this.setHover(null);
      }
      if (this.drag.moved) {
        if (this.mode === 'orbit') {
          const now = performance.now();
          const mdx = e.clientX - this.drag.lx, mdy = e.clientY - this.drag.ly;
          const step = Math.max(8, now - this.drag.lt) / 1000;
          this.yaw += mdx * 0.0045;
          this.pitch = Math.min(1.35, Math.max(-0.25, this.pitch + mdy * 0.0035));
          // remember the swing so it glides on after release
          this.yawVel = this.yawVel * 0.5 + (mdx * 0.0045 / step) * 0.5;
          this.pitchVel = this.pitchVel * 0.5 + (mdy * 0.0035 / step) * 0.5;
          this.drag.lx = e.clientX; this.drag.ly = e.clientY; this.drag.lt = now;
        } else {
          this.panXTo = this.panX = this.drag.px + dx;
          this.panYTo = this.panY = this.drag.py + dy;
        }
      }
      return;
    }
    this.setHover(this.pick(x, y));
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0 || this.warping) return;
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY, moved: false, id: e.pointerId, lx: e.clientX, ly: e.clientY, lt: performance.now() };
    this.yawVel = this.pitchVel = 0;
  }

  private onUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    this.canvas.classList.remove('panning');
    // A drag that ended with the pointer standing still shouldn't fling the camera.
    if (d && performance.now() - d.lt > 80) this.yawVel = this.pitchVel = 0;
    if (!d || d.moved || this.warping) return;
    const [x, y] = this.local(e);
    const hit = this.pick(x, y);
    if (hit) this.warpTo(hit);
  }

  private setHover(n: Node | null): void {
    if (this.hover === n) { if (n) this.placeCard(n); return; }
    this.hover = n;
    this.canvas.classList.toggle('on-star', !!n);
    if (!n) { this.card.hidden = true; return; }
    (this.card.querySelector('.gc-name') as HTMLElement).textContent = (n.note.pinned ? '📌 ' : '') + n.note.name;
    (this.card.querySelector('.gc-meta') as HTMLElement).textContent = n.note.meta;
    this.card.hidden = false;
    this.placeCard(n);
  }

  private placeCard(n: Node): void {
    const cw = this.card.offsetWidth, ch = this.card.offsetHeight;
    let x = n.x + 16, y = n.y - ch - 10;
    if (x + cw > this.w - 8) x = n.x - cw - 16;
    if (y < 8) y = n.y + 16;
    this.card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // Dive into the star, then open its note.
  private warpTo(n: Node): void {
    this.warping = true;
    this.setHover(null);
    this.canvas.style.transformOrigin = `${n.x}px ${n.y}px`;
    this.canvas.style.transform = 'scale(2.6)';
    this.root.classList.add('leaving');
    setTimeout(() => {
      this.opts.onOpen(n.note.name);
      this.close();
      this.root.classList.remove('leaving');
      this.canvas.style.transform = '';
      this.warping = false;
    }, this.reduced.matches ? 0 : 380);
  }

  /* -------------------------------------------------------------- render */
  private frame = (now: number): void => {
    if (!this.open_) return;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.t += dt;
    this.step(dt);
    this.draw();
    this.raf = requestAnimationFrame(this.frame);
  };

  private step(dt: number): void {
    const k = 1 - Math.pow(0.0015, dt);   // smoothing
    this.zoom += (this.zoomTo - this.zoom) * k;
    this.panX += (this.panXTo - this.panX) * k;
    this.panY += (this.panYTo - this.panY) * k;
    this.pmx += (this.mx - this.pmx) * k * 0.5;
    this.pmy += (this.my - this.pmy) * k * 0.5;
    for (const n of this.nodes) n.hover += ((n === this.hover ? 1 : 0) - n.hover) * Math.min(1, dt * 10);
    this.spin += ((this.hover || this.drag ? 0 : 1) - this.spin) * Math.min(1, dt * 3);
    const calm = this.reduced.matches ? 0.15 : 1;
    this.rot += dt * this.spin * 0.014 * calm;
    this.simT += dt * (this.hover ? this.spin : 1) * calm;   // planets ease to a stop under the cursor
    this.camT += dt * this.spin * calm;
    if (!this.drag) {
      const glide = Math.exp(-dt * 2.2);
      this.yaw += this.yawVel * dt;
      this.pitch = Math.min(1.35, Math.max(-0.25, this.pitch + this.pitchVel * dt));
      this.yawVel *= glide; this.pitchVel *= glide;
    }
    for (const m of this.motes) {   // space dust streaming past as the sun travels
      m.x -= TRAVEL * dt * calm;
      if (m.x < -6) m.x += 9;
    }
    if (this.reduced.matches) return;

    // light pulses running along the constellation lines
    const links = this.mode === 'constellation' ? this.cLinks : this.mode === 'galaxy' ? this.links : [];
    if (links.length && this.pulses.length < Math.min(18, links.length) && Math.random() < dt * (0.4 + links.length * 0.06)) {
      const [a, b] = links[Math.floor(Math.random() * links.length)];
      const flip = Math.random() < 0.5;
      this.pulses.push({ a: flip ? b : a, b: flip ? a : b, t: 0, speed: 0.18 + Math.random() * 0.26 });
    }
    for (const p of this.pulses) p.t += dt * p.speed;
    this.pulses = this.pulses.filter((p) => p.t < 1);

    // the occasional shooting star
    this.nextMeteor -= dt;
    if (this.nextMeteor <= 0) {
      this.nextMeteor = 6 + Math.random() * 9;
      const fromLeft = Math.random() < 0.5;
      const speed = 260 + Math.random() * 180;
      const ang = (fromLeft ? 0.35 : Math.PI - 0.35) + (Math.random() - 0.5) * 0.3;
      this.meteors.push({
        x: fromLeft ? -40 : this.w + 40, y: Math.random() * this.h * 0.6,
        vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, life: 0, max: 1.6 + Math.random() * 1.0,
      });
    }
    for (const m of this.meteors) { m.life += dt; m.x += m.vx * dt; m.y += m.vy * dt; }
    this.meteors = this.meteors.filter((m) => m.life < m.max);
  }

  private draw(): void {
    if (this.mode === 'constellation') this.drawConstellations();
    else if (this.mode === 'orbit') this.drawOrbits();
    else this.drawGalaxy();
  }

  private drawGalaxy(): void {
    const { ctx, w, h, dpr } = this;
    const slow = this.reduced.matches;
    const intro = slow ? 1 : easeOut((this.t - this.openedAt) / 2.2);
    const rot = this.rot;
    // Tall, narrow panes see the disc more face-on so it still fills the space.
    const tilt = Math.min(0.86, Math.max(0.5, (h / w) * 0.42)) + this.pmy * 0.04;
    // A small notepad is a smaller galaxy, but it's still drawn to fill the view.
    const R = Math.min(w * 0.47, (h * 0.47) / tilt) * this.zoom * (0.8 + 0.2 * this.spread) / this.spread;
    const cx = w / 2 + this.panX - this.pmx * 14;
    const cy = h / 2 + this.panY - this.pmy * 10;
    const proj = (r: number, a: number): [number, number] => [cx + Math.cos(a + rot) * r * R, cy + Math.sin(a + rot) * r * R * tilt];

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.8);
    bg.addColorStop(0, '#15101f');
    bg.addColorStop(0.5, '#0a0912');
    bg.addColorStop(1, '#040408');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.globalCompositeOperation = 'lighter';

    // background stars with a little parallax
    for (const s of this.stars) {
      const tw = slow ? 0.8 : 0.45 + 0.55 * Math.abs(Math.sin(this.t * s.sp + s.ph));
      const x = ((s.x * w - this.pmx * 18 * s.z + this.panX * 0.08 * s.z) % w + w) % w;
      const y = ((s.y * h - this.pmy * 12 * s.z + this.panY * 0.08 * s.z) % h + h) % h;
      ctx.globalAlpha = tw * (0.35 + s.z * 0.55);
      if (s.r > 1.1) ctx.drawImage(this.whiteSprite, x - s.r * 3, y - s.r * 3, s.r * 6, s.r * 6);
      else { ctx.fillStyle = '#fff'; ctx.fillRect(x, y, s.r, s.r); }
    }

    // nebula clouds, turning with the disc
    if (this.nebula) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, tilt);
      ctx.rotate(rot * 0.85);
      ctx.globalAlpha = 0.85 * intro;
      const S = R * 2.5;
      ctx.drawImage(this.nebula, -S / 2, -S / 2, S, S);
      ctx.restore();
    }

    // galactic core
    const pulse = slow ? 1 : 1 + Math.sin(this.t * 1.3) * 0.04;
    const coreR = R * 0.42 * pulse * (0.6 + 0.4 * intro);
    ctx.globalAlpha = 0.55;
    ctx.drawImage(this.coreSprite, cx - coreR, cy - coreR * tilt * 1.2, coreR * 2, coreR * 2 * tilt * 1.2);
    ctx.globalAlpha = 0.9;
    const c2 = R * 0.09 * pulse;
    ctx.drawImage(this.whiteSprite, cx - c2, cy - c2, c2 * 2, c2 * 2);

    // dust along the spiral arms
    for (const d of this.dust) {
      const r = d.r * (0.35 + 0.65 * intro) + (slow ? 0 : Math.sin(this.t * 0.7 + d.ph) * d.wob);
      const [x, y] = proj(r, d.a + (1 - intro) * 1.2);
      const s = d.size * (0.75 + this.zoom * 0.35);
      ctx.globalAlpha = d.alpha * intro;
      ctx.drawImage(this.dustSprites[d.sprite], x - s * 2, y - s * 2, s * 4, s * 4);
    }

    // note stars: place them first, since lines and labels need their positions
    const n = this.nodes.length;
    for (let i = 0; i < n; i++) {
      const node = this.nodes[i];
      const born = slow ? 1 : easeOut((this.t - Math.max(this.openedAt, node.seen) - i * 0.03) / 1.2);
      const [x, y] = proj(node.r * (0.2 + 0.8 * born), node.a + (1 - born) * 1.6);
      node.x = x; node.y = y;
    }

    // constellation lines
    ctx.lineWidth = 1;
    for (const [a, b] of this.links) {
      const A = this.nodes[a], B = this.nodes[b];
      const hot = Math.max(A.hover, B.hover, A.note.active ? 0.6 : 0, B.note.active ? 0.6 : 0);
      const grd = ctx.createLinearGradient(A.x, A.y, B.x, B.y);
      const ca = hsl(A.hue, 90, 70), cb = hsl(B.hue, 90, 70);
      grd.addColorStop(0, `rgb(${ca[0]},${ca[1]},${ca[2]})`);
      grd.addColorStop(1, `rgb(${cb[0]},${cb[1]},${cb[2]})`);
      ctx.strokeStyle = grd;
      ctx.globalAlpha = (0.16 + hot * 0.5) * intro;
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
    }
    // pinned stars are tethered to the core
    ctx.setLineDash([2, 5]);
    for (const node of this.nodes) {
      if (!node.note.pinned) continue;
      ctx.strokeStyle = 'rgb(255,200,110)';
      ctx.globalAlpha = (0.14 + node.hover * 0.4) * intro;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(node.x, node.y); ctx.stroke();
    }
    ctx.setLineDash([]);

    for (const p of this.pulses) {
      const A = this.nodes[p.a], B = this.nodes[p.b];
      if (!A || !B) continue;
      const x = A.x + (B.x - A.x) * p.t, y = A.y + (B.y - A.y) * p.t;
      ctx.globalAlpha = Math.sin(p.t * Math.PI) * 0.9 * intro;
      ctx.drawImage(this.nodeSprite(A.hue), x - 7, y - 7, 14, 14);
    }

    // the stars themselves
    for (const node of this.nodes) {
      const tw = slow ? 1 : 0.88 + 0.12 * Math.sin(this.t * 2.1 + (hash(node.note.name) % 100));
      const s = node.size * (1 + node.hover * 0.55) * tw * (0.7 + this.zoom * 0.3);
      ctx.globalAlpha = 0.95 * intro;
      ctx.drawImage(this.nodeSprite(node.hue), node.x - s * 4, node.y - s * 4, s * 8, s * 8);
      ctx.globalAlpha = intro;
      ctx.drawImage(this.whiteSprite, node.x - s * 0.9, node.y - s * 0.9, s * 1.8, s * 1.8);

      if (node.note.pinned) {   // four-point sparkle
        const len = s * (2.6 + Math.sin(this.t * 1.7) * 0.4);
        ctx.save();
        ctx.translate(node.x, node.y);
        ctx.rotate(slow ? 0 : this.t * 0.4);
        ctx.strokeStyle = 'rgb(255,226,170)';
        ctx.globalAlpha = 0.75 * intro;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-len, 0); ctx.lineTo(len, 0); ctx.moveTo(0, -len); ctx.lineTo(0, len);
        ctx.stroke();
        ctx.restore();
      }
      if (node.note.active) {   // the open note sends out rings
        const ph = slow ? 0.5 : (this.t * 0.6) % 1;
        ctx.strokeStyle = 'rgb(255,190,90)';
        ctx.lineWidth = 1.2;
        ctx.globalAlpha = (1 - ph) * 0.8 * intro;
        ctx.beginPath(); ctx.ellipse(node.x, node.y, s * (1.6 + ph * 3), s * (1.6 + ph * 3) * 0.8, 0, 0, TAU); ctx.stroke();
      }
      if (node.hover > 0.02) {
        ctx.strokeStyle = 'rgb(255,255,255)';
        ctx.lineWidth = 1;
        ctx.globalAlpha = node.hover * 0.6;
        ctx.beginPath(); ctx.arc(node.x, node.y, s * 2.1, 0, TAU); ctx.stroke();
      }
    }

    // shooting stars
    ctx.lineCap = 'round';
    for (const m of this.meteors) {
      const fade = Math.sin((m.life / m.max) * Math.PI);
      const tx = m.x - m.vx * 0.22, ty = m.y - m.vy * 0.22;
      const grd = ctx.createLinearGradient(m.x, m.y, tx, ty);
      grd.addColorStop(0, 'rgba(255,240,220,1)');
      grd.addColorStop(1, 'rgba(255,180,90,0)');
      ctx.strokeStyle = grd;
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = fade;
      ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(tx, ty); ctx.stroke();
    }
    ctx.lineCap = 'butt';

    // labels
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = '500 12px "Geist Variable", "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // Labels: the open note and pinned ones first, then bigger stars; skip any that would overlap.
    const taken: [number, number, number, number][] = [];
    const ranked = [...this.nodes].sort((a, b) =>
      (Number(b.note.active) * 4 + Number(b.note.pinned) * 2 + b.size / 11) - (Number(a.note.active) * 4 + Number(a.note.pinned) * 2 + a.size / 11));
    for (const node of ranked) {
      if (node === this.hover) continue;   // the hover card names the hovered star
      const label = node.note.name.length > 28 ? node.note.name.slice(0, 27) + '…' : node.note.name;
      const x = node.x + node.size * 1.6 + 6, y = node.y;
      const box: [number, number, number, number] = [x - 2, y - 8, x + ctx.measureText(label).width + 2, y + 8];
      if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      ctx.globalAlpha = (node.note.active || node.note.pinned ? 0.92 : 0.6) * intro;
      ctx.strokeStyle = 'rgba(5,4,10,0.85)';
      ctx.lineWidth = 3;
      ctx.strokeText(label, x, y);
      ctx.fillStyle = node.note.pinned ? '#ffd796' : '#ece9f5';
      ctx.fillText(label, x, y);
    }
    ctx.globalAlpha = 1;
    if (this.hover) this.placeCard(this.hover);
  }

  /* ---------------------------------------------------------------- modes */
  private setMode(mode: Mode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    try { localStorage.setItem('amber.galaxyMode', mode); } catch { /* storage off */ }
    this.syncModeUi();
    this.setHover(null);
    this.pulses = [];
    this.focusPending = !!this.query;
    this.openedAt = this.t;   // replay the intro for the new look
    this.zoom = 0.7; this.zoomTo = 1;
    this.panX = this.panY = this.panXTo = this.panYTo = 0;
  }

  private syncModeUi(): void {
    const titles: Record<Mode, string> = { constellation: 'Constellations', orbit: 'Orbits', galaxy: 'Galaxy' };
    const hints: Record<Mode, string> = {
      constellation: 'Type to find a note · click a star to open it · scroll to zoom · drag to pan · double-click to recenter',
      orbit: 'Click a planet to open its note · drag to swing the camera · scroll to zoom · double-click to reset',
      galaxy: 'Click a star to open its note · scroll to zoom · drag to pan · double-click to recenter',
    };
    (this.root.querySelector('.galaxy-title') as HTMLElement).textContent = titles[this.mode];
    (this.root.querySelector('.galaxy-hint') as HTMLElement).textContent = hints[this.mode];
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-mode]')) {
      const on = b.dataset.mode === this.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
  }

  /* ------------------------------------------------------- orbits: drawing */
  // World → screen with the current camera. Returns false behind the camera.
  private project(x: number, y: number, z: number): boolean {
    x += 0.45;   // frame the view a little behind the sun, where the trails are
    const x1 = x * this.cyw - z * this.syw;
    const z1 = x * this.syw + z * this.cyw;
    const y2 = y * this.cpt - z1 * this.spt;
    const z2 = y * this.spt + z1 * this.cpt;
    const d = z2 + CAM_DIST;
    if (d < 0.2) return false;
    const f = this.F / d;
    this.px = this.ocx + x1 * f;
    this.py = this.ocy - y2 * f;
    this.pf = f;
    this.pd = d;
    return true;
  }

  // A planet's position in its orbit at angle th, shifted back along the path by `back`.
  private orbitPoint(r: number, th: number, back: number): boolean {
    const c = Math.cos(th) * r, s = Math.sin(th) * r;
    return this.project(c * ORBIT_U[0] + s * ORBIT_W[0] - back, c * ORBIT_U[1] + s * ORBIT_W[1], c * ORBIT_U[2] + s * ORBIT_W[2]);
  }

  private drawOrbits(): void {
    const { ctx, w, h, dpr } = this;
    const slow = this.reduced.matches;
    const since = this.t - this.openedAt;
    const intro = slow ? 1 : easeInOut(since / 3.2);
    const grow = slow ? 1 : easeOut(since / 4.5);
    const drift = slow ? 0 : 1;

    // Camera: user angle + a slow cinematic drift; the intro swings in from above.
    const yaw = this.yaw + Math.sin(this.camT * 0.045) * 0.16 * drift + (1 - intro) * 0.9;
    const pitch = this.pitch + Math.sin(this.camT * 0.031 + 1.3) * 0.06 * drift + (1 - intro) * 0.55;
    this.cyw = Math.cos(yaw); this.syw = Math.sin(yaw);
    this.cpt = Math.cos(pitch); this.spt = Math.sin(pitch);
    const m = Math.min(w, h * 1.15);
    const breathe = 1 + Math.sin(this.camT * 0.06) * 0.025 * drift;
    this.F = m * 1.55 * this.zoom * breathe * (0.62 + 0.38 * intro);
    this.ocx = w / 2 + this.panX;
    this.ocy = h / 2 + this.panY;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const bg = ctx.createLinearGradient(0, 0, w * 0.4, h);
    bg.addColorStop(0, '#070b1c');
    bg.addColorStop(0.55, '#04060f');
    bg.addColorStop(1, '#020309');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    ctx.globalCompositeOperation = 'lighter';

    // distant stars: only the camera angle moves them
    for (const s of this.stars) {
      const tw = slow ? 0.8 : 0.5 + 0.5 * Math.abs(Math.sin(this.t * s.sp + s.ph));
      const x = ((s.x * w - yaw * w * 0.22 * s.z) % w + w) % w;
      const y = ((s.y * h + pitch * h * 0.3 * s.z) % h + h) % h;
      ctx.globalAlpha = tw * (0.3 + s.z * 0.5);
      if (s.r > 1.1) ctx.drawImage(this.whiteSprite, x - s.r * 3, y - s.r * 3, s.r * 6, s.r * 6);
      else { ctx.fillStyle = '#dfe8ff'; ctx.fillRect(x, y, s.r, s.r); }
    }

    // nearby dust drifting past, which is what makes the system feel like it's travelling
    ctx.fillStyle = '#9fc4ff';
    for (const mo of this.motes) {
      if (!this.project(mo.x, mo.y, mo.z)) continue;
      const a = Math.min(1, (this.pf / this.F) * 3.2) * 0.5 * intro;
      const s = mo.s * Math.min(2.2, this.pf / (this.F / CAM_DIST));
      ctx.globalAlpha = a;
      ctx.fillRect(this.px, this.py, s, s);
    }

    // the sun's own streak, trailing back along its path
    const sunBack = TRAVEL * TRAIL_SECONDS * 1.15 * grow;
    this.project(0, 0, 0);
    const sx = this.px, sy = this.py, sf = this.pf, sd = this.pd;
    if (this.project(-sunBack, 0, 0)) {
      const ex = this.px, ey = this.py;
      for (const [width, alpha] of [[0.16, 0.10], [0.07, 0.22], [0.022, 0.75]] as const) {
        const grd = ctx.createLinearGradient(sx, sy, ex, ey);
        grd.addColorStop(0, `rgba(255,214,120,${alpha})`);
        grd.addColorStop(0.35, `rgba(255,170,70,${alpha * 0.55})`);
        grd.addColorStop(1, 'rgba(255,140,40,0)');
        ctx.strokeStyle = grd;
        ctx.lineWidth = Math.max(1, width * sf);
        ctx.lineCap = 'round';
        ctx.globalAlpha = intro;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke();
      }
    }

    // spiral trails: each planet's path through space over the last TRAIL_SECONDS
    const span = TRAIL_SECONDS * grow;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const node of this.nodes) {
      const steps = Math.min(320, Math.max(48, Math.ceil((span * node.om) / 0.05)));
      const xs = new Float32Array(steps + 1), ys = new Float32Array(steps + 1), fs = new Float32Array(steps + 1);
      const ok = new Uint8Array(steps + 1);
      const th = node.th0 + node.om * this.simT;
      for (let i = 0; i <= steps; i++) {
        const tau = (span * i) / steps;
        ok[i] = this.orbitPoint(node.orbR, th - node.om * tau, TRAVEL * tau) ? 1 : 0;
        xs[i] = this.px; ys[i] = this.py; fs[i] = this.pf;
      }
      node.x = xs[0]; node.y = ys[0]; node.depth = this.depthOf(node, th);
      const hot = Math.max(node.hover, node.note.active ? 0.55 : 0);
      const [r, g, b] = hsl(node.trailHue, 92, node.note.pinned ? 62 : 64);
      const CH = 6;   // fade in chunks: one stroke per chunk keeps this cheap
      for (const [wWorld, aMul] of [[0.03, 0.09], [0.012, 0.26], [0.0045, 0.9]] as const) {
        for (let i0 = 0; i0 < steps; i0 += CH) {
          const i1 = Math.min(steps, i0 + CH);
          const fade = Math.pow(1 - i0 / steps, 1.7);
          if (fade < 0.01) break;
          ctx.globalAlpha = fade * aMul * (0.75 + hot * 0.6) * intro;
          ctx.strokeStyle = `rgb(${r},${g},${b})`;
          ctx.lineWidth = Math.max(0.6, wWorld * fs[i0] * (1 + hot * 0.5));
          ctx.beginPath();
          let started = false;
          for (let i = i0; i <= i1; i++) {
            if (!ok[i]) { started = false; continue; }
            if (!started) { ctx.moveTo(xs[i], ys[i]); started = true; } else ctx.lineTo(xs[i], ys[i]);
          }
          ctx.stroke();
        }
      }
    }

    // bodies, far to near, so nearer planets cover farther ones and the sun
    type Body = { depth: number; draw: () => void };
    const bodies: Body[] = [{ depth: sd, draw: () => this.drawSun(sx, sy, sf, intro) }];
    for (const node of this.nodes) {
      const th = node.th0 + node.om * this.simT;
      if (!this.orbitPoint(node.orbR, th, 0)) continue;
      const x = this.px, y = this.py, f = this.pf;
      node.x = x; node.y = y;
      node.rad = Math.max(2.5, node.wr * f * (1 + node.hover * 0.35)) * (0.4 + 0.6 * grow);
      bodies.push({ depth: this.pd, draw: () => this.drawPlanet(node, sx, sy, intro) });
    }
    bodies.sort((a, b) => b.depth - a.depth);
    for (const b of bodies) b.draw();

    // labels
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = '500 12px "Geist Variable", "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const taken: [number, number, number, number][] = [];
    const ranked = [...this.nodes].sort((a, b) =>
      (Number(b.note.active) * 4 + Number(b.note.pinned) * 2 + b.rad / 20) - (Number(a.note.active) * 4 + Number(a.note.pinned) * 2 + a.rad / 20));
    for (const node of ranked) {
      if (node === this.hover) continue;
      const label = node.note.name.length > 28 ? node.note.name.slice(0, 27) + '…' : node.note.name;
      const x = node.x + node.rad + 7, y = node.y;
      const box: [number, number, number, number] = [x - 2, y - 8, x + ctx.measureText(label).width + 2, y + 8];
      if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      ctx.globalAlpha = (node.note.active || node.note.pinned ? 0.92 : 0.62) * intro;
      ctx.strokeStyle = 'rgba(2,4,12,0.85)';
      ctx.lineWidth = 3;
      ctx.strokeText(label, x, y);
      ctx.fillStyle = node.note.pinned ? '#ffd796' : '#e6eeff';
      ctx.fillText(label, x, y);
    }

    // soft vignette
    const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);
    if (this.hover) this.placeCard(this.hover);
  }

  private depthOf(node: Node, th: number): number {
    this.orbitPoint(node.orbR, th, 0);
    return this.pd;
  }

  private drawSun(x: number, y: number, f: number, intro: number): void {
    const { ctx } = this;
    const slow = this.reduced.matches;
    const flick = slow ? 1 : 1 + Math.sin(this.t * 1.1) * 0.03 + Math.sin(this.t * 2.7) * 0.015;
    const R = 0.12 * f * flick;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.55 * intro;
    ctx.drawImage(this.coreSprite, x - R * 7, y - R * 7, R * 14, R * 14);
    ctx.globalAlpha = 0.8 * intro;
    ctx.drawImage(this.coreSprite, x - R * 3, y - R * 3, R * 6, R * 6);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = intro;
    const g = ctx.createRadialGradient(x - R * 0.25, y - R * 0.25, R * 0.1, x, y, R);
    g.addColorStop(0, '#fffbe8');
    g.addColorStop(0.45, '#ffd25a');
    g.addColorStop(1, '#ff9a1f');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, R, 0, TAU); ctx.fill();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.9 * intro;
    ctx.drawImage(this.whiteSprite, x - R * 1.6, y - R * 1.6, R * 3.2, R * 3.2);
  }

  private drawPlanet(node: Node, sunX: number, sunY: number, intro: number): void {
    const { ctx } = this;
    const { x, y, rad } = node;
    const hue = node.note.pinned ? 40 : node.hue;
    // a faint coloured glow around it
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = (0.35 + node.hover * 0.4) * intro;
    ctx.drawImage(this.nodeSprite(hue), x - rad * 3.2, y - rad * 3.2, rad * 6.4, rad * 6.4);

    // lit from the sun's side
    let lx = sunX - x, ly = sunY - y;
    const len = Math.hypot(lx, ly) || 1;
    lx /= len; ly /= len;
    const ring = node.note.pinned;
    const tiltR = -0.38;
    if (ring) this.drawRing(x, y, rad, tiltR, Math.PI, TAU, intro);   // back half of the ring
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = intro;
    const [r1, g1, b1] = hsl(hue, 70, 78), [r2, g2, b2] = hsl(hue, 62, 48), [r3, g3, b3] = hsl(hue, 55, 10);
    const grd = ctx.createRadialGradient(x + lx * rad * 0.45, y + ly * rad * 0.45, rad * 0.08, x, y, rad * 1.05);
    grd.addColorStop(0, `rgb(${r1},${g1},${b1})`);
    grd.addColorStop(0.5, `rgb(${r2},${g2},${b2})`);
    grd.addColorStop(1, `rgb(${r3},${g3},${b3})`);
    ctx.fillStyle = grd;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
    // thin atmosphere rim
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `rgb(${r1},${g1},${b1})`;
    ctx.lineWidth = Math.max(0.6, rad * 0.08);
    ctx.globalAlpha = 0.35 * intro;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.stroke();
    if (ring) this.drawRing(x, y, rad, tiltR, 0, Math.PI, intro);       // front half

    if (node.note.active) {
      const ph = this.reduced.matches ? 0.5 : (this.t * 0.45) % 1;
      ctx.strokeStyle = 'rgb(255,200,110)';
      ctx.lineWidth = 1.2;
      ctx.globalAlpha = (1 - ph) * 0.7 * intro;
      ctx.beginPath(); ctx.arc(x, y, rad * (1.5 + ph * 2.2), 0, TAU); ctx.stroke();
    }
    if (node.hover > 0.02) {
      ctx.strokeStyle = 'rgb(255,255,255)';
      ctx.lineWidth = 1;
      ctx.globalAlpha = node.hover * 0.55;
      ctx.beginPath(); ctx.arc(x, y, rad * 1.9, 0, TAU); ctx.stroke();
    }
  }

  private drawRing(x: number, y: number, rad: number, tilt: number, a0: number, a1: number, intro: number): void {
    const { ctx } = this;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.85 * intro;
    ctx.strokeStyle = 'rgba(255,214,150,0.75)';
    ctx.lineWidth = Math.max(1, rad * 0.28);
    ctx.beginPath(); ctx.ellipse(x, y, rad * 2.05, rad * 0.55, tilt, a0, a1); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,240,210,0.6)';
    ctx.lineWidth = Math.max(0.6, rad * 0.08);
    ctx.beginPath(); ctx.ellipse(x, y, rad * 1.6, rad * 0.43, tilt, a0, a1); ctx.stroke();
  }

  /* ------------------------------------------------ constellations: layout */
  private layoutConstellations(): void {
    const startToday = new Date();
    startToday.setHours(0, 0, 0, 0);
    const now = Date.now(), day = 86400000;
    const defs: [string, number][] = [['Pinned', 42], ['Today', 195], ['This week', 160], ['This month', 268], ['Earlier', 330]];
    const groups: Group[] = defs.map(([label, hue]) => ({ label, hue, idx: [], gx: 0, gy: 0, r: 0, edges: [] }));
    this.nodes.forEach((n, i) => {
      const m = n.note.mtime || 0;
      const g = n.note.pinned ? 0 : m >= startToday.getTime() ? 1 : now - m < 7 * day ? 2 : now - m < 31 * day ? 3 : 4;
      groups[g].idx.push(i);
    });
    this.groups = groups.filter((g) => g.idx.length);
    const G = this.groups.length;
    if (!G) { this.cLinks = []; return; }

    // Grid of constellations, with as many columns as suits the pane's shape.
    for (const g of this.groups) g.r = 0.2 + 0.075 * Math.sqrt(g.idx.length);
    const cell = 2 * Math.max(...this.groups.map((g) => g.r)) + 0.42;
    const aspect = (this.w || 800) / (this.h || 600);
    let cols = 1, best = Infinity;
    for (let c = 1; c <= G; c++) {
      const rows = Math.ceil(G / c);
      const score = Math.abs(Math.log((c / rows) / aspect));
      if (score < best - 1e-9) { best = score; cols = c; }
    }
    const rows = Math.ceil(G / cols);
    this.bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    this.cLinks = [];
    this.groups.forEach((g, k) => {
      const row = Math.floor(k / cols), col = k % cols;
      const inRow = row === rows - 1 ? G - row * cols : cols;
      g.gx = (col - (inRow - 1) / 2) * cell;
      g.gy = (row - (rows - 1) / 2) * cell;
      // Stars on a sunflower pattern: evenly spread, with a little hand-drawn wobble.
      const n = g.idx.length;
      const turn = (hash(g.label) % 628) / 100;
      g.idx.forEach((ni, j) => {
        const node = this.nodes[ni];
        const rand = rng(hash(node.note.name) ^ 0x51ed27);
        const rr = n === 1 ? 0 : g.r * 0.86 * Math.sqrt((j + 0.6) / n);
        const a = j * 2.39996 + turn + (rand() - 0.5) * 0.45;
        node.wx = g.gx + Math.cos(a) * rr + (rand() - 0.5) * 0.03;
        node.wy = g.gy + Math.sin(a) * rr * 0.9 + (rand() - 0.5) * 0.03;
        node.gi = k;
      });
      // Constellation lines: the shortest set of lines joining every star (a spanning tree).
      g.edges = [];
      const inTree = new Set([g.idx[0]]);
      while (inTree.size < n) {
        let bd = Infinity, pair: [number, number] | null = null;
        for (const a of inTree) for (const b of g.idx) {
          if (inTree.has(b)) continue;
          const d = (this.nodes[a].wx - this.nodes[b].wx) ** 2 + (this.nodes[a].wy - this.nodes[b].wy) ** 2;
          if (d < bd) { bd = d; pair = [a, b]; }
        }
        if (!pair) break;
        inTree.add(pair[1]);
        g.edges.push(pair);
        this.cLinks.push(pair);
      }
      this.bounds.x0 = Math.min(this.bounds.x0, g.gx - g.r - 0.05);
      this.bounds.x1 = Math.max(this.bounds.x1, g.gx + g.r + 0.32);   // room for labels on the right
      this.bounds.y0 = Math.min(this.bounds.y0, g.gy - g.r - 0.16);   // room for the group title
      this.bounds.y1 = Math.max(this.bounds.y1, g.gy + g.r + 0.05);
    });
  }

  /* ----------------------------------------------- constellations: drawing */
  private drawConstellations(): void {
    const { ctx, w, h, dpr } = this;
    const slow = this.reduced.matches;
    const since = slow ? 99 : this.t - this.openedAt;
    const b = this.bounds;
    const bw = Math.max(0.5, b.x1 - b.x0), bh = Math.max(0.5, b.y1 - b.y0);
    // Fit the whole sky in the pane (leaving room for the header), then apply zoom.
    const top = 150, bottom = 44;
    const S = Math.min((w * 0.9) / bw, (h - top - bottom) / bh, Math.min(w, h) * 0.9) * this.zoom;
    const ox = w / 2 - ((b.x0 + b.x1) / 2) * S + this.panX;
    const oy = top + (h - top - bottom) / 2 - ((b.y0 + b.y1) / 2) * S + this.panY;
    const drift = slow ? 0 : 1;
    const q = !!this.query;
    const hoverGroup = this.hover ? this.hover.gi : -1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const bg = ctx.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, Math.max(w, h) * 0.85);
    bg.addColorStop(0, '#0c1226');
    bg.addColorStop(0.6, '#070a18');
    bg.addColorStop(1, '#03040b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';

    // background sky, drifting very slowly
    for (const s of this.stars) {
      const tw = slow ? 0.8 : 0.5 + 0.5 * Math.abs(Math.sin(this.t * s.sp * 0.6 + s.ph));
      const x = ((s.x * w + this.panX * 0.15 * s.z + this.camT * 2.2 * s.z) % w + w) % w;
      const y = ((s.y * h + this.panY * 0.15 * s.z) % h + h) % h;
      ctx.globalAlpha = tw * (0.25 + s.z * 0.45);
      if (s.r > 1.1) ctx.drawImage(this.whiteSprite, x - s.r * 3, y - s.r * 3, s.r * 6, s.r * 6);
      else { ctx.fillStyle = '#dfe6ff'; ctx.fillRect(x, y, s.r, s.r); }
    }

    // place stars (with a gentle float) and ease each one's search highlight
    for (const n of this.nodes) {
      const fx = Math.sin(this.camT * 0.32 + n.ph) * 2.2 * drift;
      const fy = Math.cos(this.camT * 0.27 + n.ph * 1.3) * 2.2 * drift;
      n.x = ox + n.wx * S + fx;
      n.y = oy + n.wy * S + fy;
      n.rad = Math.min(10, 3 + Math.log2(1 + n.note.size / 220) * 1.1 + (n.note.pinned ? 1.2 : 0)) * Math.sqrt(this.zoom);
      n.lit += ((q && !this.matches(n) ? 0.18 : 1) - n.lit) * 0.12;
    }

    // glide toward the search matches
    if (this.focusPending) {
      this.focusPending = false;
      const hits = this.nodes.filter((n) => this.matches(n));
      if (q && hits.length && hits.length < this.nodes.length) {
        const mx = hits.reduce((a, n) => a + n.x, 0) / hits.length - this.panX;
        const my = hits.reduce((a, n) => a + n.y, 0) / hits.length - this.panY;
        this.panXTo = w / 2 - mx;
        this.panYTo = top + (h - top - bottom) / 2 - my;
      } else if (!q) { this.panXTo = 0; this.panYTo = 0; }
    }

    // each constellation: a soft nebula, a faint boundary and its name
    ctx.font = '600 11px "Geist Variable", "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    this.groups.forEach((g, k) => {
      const appear = easeOut((since - k * 0.22) / 0.9);
      if (appear <= 0) return;
      const gx = ox + g.gx * S, gy = oy + g.gy * S, gr = g.r * S;
      const groupLit = q ? Math.max(...g.idx.map((i) => this.nodes[i].lit)) : 1;
      const focus = hoverGroup === k ? 1 : 0;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = (0.16 + focus * 0.08) * appear * groupLit;
      ctx.drawImage(this.nodeSprite(g.hue), gx - gr * 1.35, gy - gr * 1.35, gr * 2.7, gr * 2.7);
      const [r, gg, bb] = hsl(g.hue, 80, 72);
      ctx.strokeStyle = `rgb(${r},${gg},${bb})`;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 6]);
      ctx.globalAlpha = (0.12 + focus * 0.12) * appear * groupLit;
      ctx.beginPath(); ctx.arc(gx, gy, gr * 1.08, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalCompositeOperation = 'source-over';
      const title = `${g.label.toUpperCase()}  ·  ${g.idx.length}`;
      ctx.globalAlpha = (0.7 + focus * 0.3) * appear * Math.max(0.35, groupLit);
      ctx.fillStyle = `rgb(${r},${gg},${bb})`;
      ctx.textAlign = 'center';
      ctx.letterSpacing = '2px';
      ctx.fillText(title, gx, gy - gr * 1.08 - 12);
      ctx.letterSpacing = '0px';
      ctx.textAlign = 'left';
    });

    // constellation lines, drawn in one stroke at a time as the view opens
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    this.groups.forEach((g, k) => {
      const [r, gg, bb] = hsl(g.hue, 85, 74);
      g.edges.forEach(([a, c], e) => {
        const A = this.nodes[a], B = this.nodes[c];
        const prog = easeOut((since - 0.45 - k * 0.22 - e * 0.09) / 0.7);
        if (prog <= 0) return;
        const hot = Math.max(A.hover, B.hover, hoverGroup === k ? 0.45 : 0);
        ctx.strokeStyle = `rgb(${r},${gg},${bb})`;
        ctx.lineWidth = 1 + hot * 0.6;
        ctx.globalAlpha = (0.32 + hot * 0.4) * Math.min(A.lit, B.lit);
        ctx.beginPath();
        ctx.moveTo(A.x, A.y);
        ctx.lineTo(A.x + (B.x - A.x) * prog, A.y + (B.y - A.y) * prog);
        ctx.stroke();
      });
    });
    for (const p of this.pulses) {
      const A = this.nodes[p.a], B = this.nodes[p.b];
      if (!A || !B) continue;
      const x = A.x + (B.x - A.x) * p.t, y = A.y + (B.y - A.y) * p.t;
      ctx.globalAlpha = Math.sin(p.t * Math.PI) * 0.8 * Math.min(A.lit, B.lit);
      const g = this.groups[A.gi];
      ctx.drawImage(this.nodeSprite(g ? g.hue : 42), x - 6, y - 6, 12, 12);
    }

    // stars
    for (const n of this.nodes) {
      const g = this.groups[n.gi];
      const k = n.gi;
      const j = g ? g.idx.indexOf(this.nodes.indexOf(n)) : 0;
      const appear = easeOut((since - k * 0.22 - j * 0.05) / 0.8);
      if (appear <= 0) continue;
      const tw = slow ? 1 : 0.9 + 0.1 * Math.sin(this.t * 1.3 + n.ph);
      const s = n.rad * (1 + n.hover * 0.5) * tw * (0.5 + 0.5 * appear);
      const hue = n.note.pinned ? 42 : g ? g.hue : n.hue;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.9 * appear * n.lit;
      ctx.drawImage(this.nodeSprite(hue), n.x - s * 3.6, n.y - s * 3.6, s * 7.2, s * 7.2);
      ctx.globalAlpha = appear * Math.max(0.35, n.lit);
      ctx.drawImage(this.whiteSprite, n.x - s, n.y - s, s * 2, s * 2);
      if (n.note.pinned) {
        const len = s * 2.4;
        ctx.save();
        ctx.translate(n.x, n.y);
        ctx.rotate(slow ? 0 : this.camT * 0.25);
        ctx.strokeStyle = 'rgb(255,226,170)';
        ctx.globalAlpha = 0.65 * appear * n.lit;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(-len, 0); ctx.lineTo(len, 0); ctx.moveTo(0, -len); ctx.lineTo(0, len); ctx.stroke();
        ctx.restore();
      }
      if (n.note.active) {
        const ph = slow ? 0.5 : (this.t * 0.45) % 1;
        ctx.strokeStyle = 'rgb(255,200,110)';
        ctx.lineWidth = 1.2;
        ctx.globalAlpha = (1 - ph) * 0.75 * appear;
        ctx.beginPath(); ctx.arc(n.x, n.y, s * (1.6 + ph * 2.4), 0, TAU); ctx.stroke();
      }
      if (q && this.matches(n)) {   // search hit: a steady ring that breathes
        ctx.strokeStyle = 'rgb(255,214,140)';
        ctx.lineWidth = 1.4;
        ctx.globalAlpha = 0.6 + Math.sin(this.t * 2.2) * 0.2;
        ctx.beginPath(); ctx.arc(n.x, n.y, s * 2.3 + 3, 0, TAU); ctx.stroke();
      }
      if (n.hover > 0.02) {
        ctx.strokeStyle = 'rgb(255,255,255)';
        ctx.lineWidth = 1;
        ctx.globalAlpha = n.hover * 0.6;
        ctx.beginPath(); ctx.arc(n.x, n.y, s * 2, 0, TAU); ctx.stroke();
      }
    }

    // every star gets its name (right side, or left if that's crowded)
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = '500 12px "Geist Variable", "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const taken: [number, number, number, number][] = [];
    const score = (n: Node) => (q && this.matches(n) ? 8 : 0) + Number(n.note.active) * 4 + Number(n.note.pinned) * 2 + n.rad / 20;
    const ranked = [...this.nodes].sort((a, c) => score(c) - score(a));
    for (const n of ranked) {
      if (n === this.hover) continue;
      const g = this.groups[n.gi];
      const j = g ? g.idx.indexOf(this.nodes.indexOf(n)) : 0;
      const appear = easeOut((since - 0.3 - n.gi * 0.22 - j * 0.05) / 0.8);
      if (appear <= 0) continue;
      const label = n.note.name.length > 26 ? n.note.name.slice(0, 25) + '…' : n.note.name;
      const tw = ctx.measureText(label).width;
      const gap = n.rad * 1.4 + 6;
      let placed: [number, number] | null = null;
      for (const [x, y] of [[n.x + gap, n.y], [n.x - gap - tw, n.y], [n.x - tw / 2, n.y + gap + 6]] as [number, number][]) {
        const box: [number, number, number, number] = [x - 2, y - 8, x + tw + 2, y + 8];
        if (!taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) { taken.push(box); placed = [x, y]; break; }
      }
      if (!placed) continue;
      const hit = q && this.matches(n);
      ctx.globalAlpha = appear * (hit ? 1 : (n.note.active || n.note.pinned ? 0.92 : 0.72) * Math.max(0.3, n.lit));
      ctx.strokeStyle = 'rgba(3,5,14,0.9)';
      ctx.lineWidth = 3;
      ctx.strokeText(label, placed[0], placed[1]);
      ctx.fillStyle = hit ? '#ffe2a8' : n.note.pinned ? '#ffd796' : '#e8eeff';
      ctx.fillText(label, placed[0], placed[1]);
    }
    // fade the sky under the header so stars panned up there don't fight the title
    const fade = ctx.createLinearGradient(0, 0, 0, top);
    fade.addColorStop(0, 'rgba(6,9,20,0.92)');
    fade.addColorStop(0.7, 'rgba(6,9,20,0.6)');
    fade.addColorStop(1, 'rgba(6,9,20,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, w, top);
    if (this.hover) this.placeCard(this.hover);
  }
}
