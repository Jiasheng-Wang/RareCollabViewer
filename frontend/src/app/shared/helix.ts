import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, effect, inject, input,
} from '@angular/core';
import { MotionService } from '../core/motion';
import { ThemeService } from '../core/theme';

/*
 * Animated DNA double helix on a canvas.
 *
 * A read cursor sweeps along the helix and prints the bases it has read. With `story` on, it stops
 * at one base pair (the "candidate variant"), which lights up, and DNA / RNA / Phenotype evidence
 * markers connect to it. Then everything fades and the sweep starts again.
 *
 * Colors come from CSS custom properties (--nt-*, --helix-*, --cat-*), so the helix follows the
 * theme and can be recolored for one container by overriding those properties there.
 * Stops when off screen, in a background tab, or paused with the pause button (MotionService).
 * When the system asks for reduced motion it still runs, but slower, without flashes or parallax.
 */

interface Palette {
  nt: Record<string, string>;
  s1: string; s2: string; glow: string; particle: string; variant: string; chip: string; chipInk: string;
  cat: string[];
}
interface Item { node: boolean; x1: number; y1: number; x2: number; y2: number; z: number; c: string; w: number; a: number; }
interface Particle { x: number; y: number; z: number; vx: number; vy: number; ph: number; }

const COMPLEMENT: Record<string, string> = { A: 'T', T: 'A', C: 'G', G: 'C' };
const TWIST = (2 * Math.PI) / 10.5;   // B-DNA: ~10.5 base pairs per turn
const GROOVE = 2.45;                  // angle between the two backbones (major/minor groove)
const SWEEP = 8200, HOLD = 4200, FADE = 900, CYCLE = SWEEP + HOLD + FADE;   // ms
const CHIPS = ['DNA', 'RNA', 'Phenotype'];
const SANS = '"IBM Plex Sans", system-ui, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, monospace';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Helix radius in CSS px for a canvas `length` long (along the axis) and `depth` across it. */
export function helixRadius(length: number, depth: number, vertical: boolean): number {
  return clamp(Math.min(depth * (vertical ? 0.15 : 0.1), length * 0.09), 26, 72);
}
/** Vertical sway of the helix axis, as a fraction of the radius. */
export const HELIX_SWAY = 0.32;

/** "#rrggbb" + alpha -> "rgba(...)" (canvas gradients need a transparent stop in the same color). */
function withAlpha(color: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);

@Component({
  selector: 'rcv-helix',
  template: '<canvas></canvas>',
  host: { 'aria-hidden': 'true' },
  styles: `
    :host { display: block; position: relative; overflow: hidden; pointer-events: none; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Helix {
  /** Direction of the helix axis. */
  readonly orientation = input<'horizontal' | 'vertical'>('horizontal');
  /** Where the axis sits across the short side (0 = top/right, 1 = bottom/left). */
  readonly axis = input(0.62);
  /** Variant discovery + evidence markers + printed sequence (horizontal only). */
  readonly story = input(true);
  /** Background particles for a 1440x800 area (scaled with the actual area). */
  readonly particleCount = input(70);
  /** Position of the candidate variant along the helix (0..1). */
  readonly variantAt = input(0.7);

  private host: HTMLElement = inject(ElementRef).nativeElement;
  private theme = inject(ThemeService);
  private motion = inject(MotionService);
  private ctx: CanvasRenderingContext2D | null = null;
  private pal!: Palette;
  private W = 0; private H = 0; private dpr = 1;
  private L = 0; private D = 0; private R = 0; private s = 0; private n = 0; private iv = 0;
  private seq = '';
  private altBase = 'A';
  private pool: Item[] = [];
  private used = 0;
  private parts: Particle[] = [];
  private ax: number[] = []; private ay: number[] = []; private az: number[] = [];
  private bx: number[] = []; private by: number[] = []; private bz: number[] = [];
  private raf = 0;
  private visible = true;
  private clock = 0;                   // animation time in ms; stops while paused
  private last = 0;
  private ptr = { x: 0, y: 0, tx: 0, ty: 0 };

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => this.init(destroyRef));
    effect(() => {
      this.theme.theme();
      if (this.ctx) {
        this.readColors();
        this.kick();
      }
    });
    effect(() => {
      this.motion.paused();
      if (this.ctx) this.kick();
    });
  }

  // ---------------------------------------------------------------- setup

  private init(destroyRef: DestroyRef) {
    const canvas = this.host.querySelector('canvas')!;
    this.ctx = canvas.getContext('2d');
    if (!this.ctx) return;
    this.readColors();

    const ro = new ResizeObserver(() => { this.resize(canvas); this.kick(); });
    ro.observe(this.host);
    const io = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; this.kick(); });
    io.observe(this.host);
    const onVisibility = () => this.kick();
    document.addEventListener('visibilitychange', onVisibility);
    const onPointer = (e: PointerEvent) => {
      this.ptr.tx = (e.clientX / window.innerWidth) * 2 - 1;
      this.ptr.ty = (e.clientY / window.innerHeight) * 2 - 1;
    };
    window.addEventListener('pointermove', onPointer, { passive: true });
    // Canvas text does not always trigger loading a web font: load the two used here explicitly
    document.fonts?.load(`500 12px ${SANS}`).then(() => document.fonts.load(`500 11px ${MONO}`))
      .then(() => this.kick(), () => {});

    this.resize(canvas);
    this.kick();

    destroyRef.onDestroy(() => {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointermove', onPointer);
      this.ctx = null;
    });
  }

  private readColors() {
    const cs = getComputedStyle(this.host);
    const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
    this.pal = {
      nt: { A: v('--nt-a', '#2e9e5b'), C: v('--nt-c', '#2d6fd6'), G: v('--nt-g', '#d9890b'), T: v('--nt-t', '#d2454f') },
      s1: v('--helix-strand-1', '#0b6e79'), s2: v('--helix-strand-2', '#1597a3'),
      glow: v('--helix-glow', '#19a7b3'), particle: v('--helix-particle', '#0b6e79'),
      variant: v('--helix-variant', '#c2369e'), chip: v('--helix-chip', '#fbfcfd'), chipInk: v('--helix-chip-ink', '#0f2430'),
      cat: [v('--cat-dna', '#1f6fb2'), v('--cat-rna', '#7a5ac8'), v('--cat-pheno', '#c26a1b')],
    };
  }

  private resize(canvas: HTMLCanvasElement) {
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.W = r.width;
    this.H = r.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(this.W * this.dpr);
    canvas.height = Math.round(this.H * this.dpr);

    const vertical = this.orientation() === 'vertical';
    this.L = vertical ? this.H : this.W;
    this.D = vertical ? this.W : this.H;
    this.R = helixRadius(this.L, this.D, vertical);
    this.s = (3.4 * this.R) / 10.5;                     // helix pitch = 3.4 x radius, as in B-DNA
    this.n = Math.ceil((this.L + 120) / this.s) + 1;
    this.iv = Math.round(((this.L * this.variantAt()) + 60) / this.s);

    // Fixed pseudo-random sequence: the same picture on every visit
    let x = 20240917;
    const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
    this.seq = Array.from({ length: this.n }, () => 'ACGT'[Math.floor(rnd() * 4)]).join('');
    this.altBase = this.seq[this.iv] === 'G' ? 'A' : this.seq[this.iv] === 'C' ? 'T' : this.seq[this.iv] === 'A' ? 'G' : 'C';

    const want = Math.round(this.particleCount() * clamp((this.W * this.H) / (1440 * 800), 0.3, 1.3));
    while (this.parts.length < want) {
      const z = 0.15 + rnd() * 0.85;
      this.parts.push({ x: rnd() * this.L, y: rnd() * this.D, z, vx: (4 + rnd() * 10) * z,
                        vy: (rnd() - 0.5) * 4, ph: rnd() * Math.PI * 2 });
    }
    this.parts.length = want;
    for (const p of this.parts) { p.x %= this.L; p.y %= this.D; }
  }

  /** Start the animation loop, or draw one frozen frame when it should not run. */
  private kick() {
    if (!this.ctx || !this.W) return;
    const run = this.visible && !document.hidden && !this.motion.paused();
    if (run) {
      if (!this.raf) {
        this.last = performance.now();
        this.raf = requestAnimationFrame(this.frame);
      }
    } else {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      if (this.clock === 0) this.clock = SWEEP + 1600;   // never ran: show the finished story
      this.draw(this.clock);                            // freeze the current frame
    }
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const calm = this.motion.calm();
    const step = Math.min(64, now - this.last) * (calm ? 0.55 : 1);
    const dt = step / 1000;
    this.last = now;
    this.clock += step;
    if (!calm) {
      this.ptr.x += (this.ptr.tx - this.ptr.x) * 0.04;
      this.ptr.y += (this.ptr.ty - this.ptr.y) * 0.04;
    }
    for (const p of this.parts) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.x > this.L + 4) p.x -= this.L + 8;
      if (p.y < -4) p.y += this.D + 8; else if (p.y > this.D + 4) p.y -= this.D + 8;
    }
    this.draw(this.clock);
  };

  // ---------------------------------------------------------------- drawing

  private item(node: boolean, x1: number, y1: number, x2: number, y2: number, z: number, c: string, w: number, a: number) {
    let it = this.pool[this.used];
    if (!it) this.pool.push((it = {} as Item));
    this.used++;
    it.node = node; it.x1 = x1; it.y1 = y1; it.x2 = x2; it.y2 = y2; it.z = z; it.c = c; it.w = w; it.a = a;
  }

  /** `t`: ms since start (continuous motion); its position in the cycle drives the story. */
  private draw(t: number) {
    const ctx = this.ctx!;
    const { L, D, R, s, n, pal } = this;
    const vertical = this.orientation() === 'vertical';
    const story = this.story() && !vertical;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    if (vertical) {
      ctx.translate(this.W, 0);          // logical x runs down the panel, logical y right to left
      ctx.rotate(Math.PI / 2);
    }

    const tc = t % CYCLE;
    const cursor = tc < SWEEP ? -0.06 * L + (tc / SWEEP) * 1.12 * L : null;
    const readX = cursor ?? Infinity;
    const fade = tc < SWEEP + HOLD ? 1 : clamp(1 - (tc - SWEEP - HOLD) / FADE, 0, 1);
    const px = vertical ? this.ptr.y : this.ptr.x;
    const py = vertical ? -this.ptr.x : this.ptr.y;

    // ---- particles (behind) ----
    ctx.fillStyle = pal.particle;
    for (const p of this.parts) {
      const tw = 0.65 + 0.35 * Math.sin(t * 0.0012 + p.ph);
      ctx.globalAlpha = (0.08 + 0.32 * p.z) * tw;
      ctx.beginPath();
      ctx.arc(p.x + px * p.z * 14, p.y + py * p.z * 10, 0.5 + 1.5 * p.z, 0, Math.PI * 2);
      ctx.fill();
    }

    // ---- helix geometry ----
    const phase = t * 0.00042;
    const sway = R * HELIX_SWAY;
    const cy0 = D * this.axis() + py * R * 0.12;
    const cyAt = (x: number) => cy0 + sway * Math.sin((x / L) * Math.PI * 1.6 + t * 0.00021);
    const x0 = -60 + px * 6;
    for (let i = 0; i < n; i++) {
      const x = x0 + i * s;
      const th = i * TWIST + phase;
      const yc = cyAt(x);
      const za = Math.cos(th), zb = Math.cos(th + GROOVE);
      this.ax[i] = x + za * R * 0.08; this.ay[i] = yc + R * Math.sin(th); this.az[i] = za;
      this.bx[i] = x + zb * R * 0.08; this.by[i] = yc + R * Math.sin(th + GROOVE); this.bz[i] = zb;
    }

    // tFound: when the cursor reaches the variant
    const xv = x0 + this.iv * s;
    const tFound = (SWEEP * (xv + 0.06 * L)) / (1.12 * L);
    const age = tc - tFound;
    const found = story && age >= 0 && fade > 0.01;

    // ---- read cursor glow (behind the helix) ----
    if (cursor !== null) {
      ctx.save();
      ctx.translate(cursor, cyAt(cursor));
      ctx.scale(1, (R * 1.9) / 60);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 60);
      g.addColorStop(0, withAlpha(pal.glow, 1));
      g.addColorStop(1, withAlpha(pal.glow, 0));
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = g;
      ctx.fillRect(-60, -60, 120, 120);
      ctx.restore();
    }

    // ---- helix items, depth-sorted ----
    this.used = 0;
    const scale = (z: number) => 0.62 + 0.55 * (z + 1) / 2;
    const alpha = (z: number) => 0.16 + 0.84 * Math.pow((z + 1) / 2, 1.2);
    for (let i = 0; i < n; i++) {
      const x = x0 + i * s;
      const boost = cursor === null ? 0 : Math.max(0, 1 - Math.abs(x - cursor) / (s * 1.8));
      const za = this.az[i], zb = this.bz[i];
      if (i < n - 1) {
        const z1 = (za + this.az[i + 1]) / 2, z2 = (zb + this.bz[i + 1]) / 2;
        this.item(false, this.ax[i], this.ay[i], this.ax[i + 1], this.ay[i + 1], z1, pal.s1, 2.8 * scale(z1), alpha(z1));
        this.item(false, this.bx[i], this.by[i], this.bx[i + 1], this.by[i + 1], z2, pal.s2, 2.8 * scale(z2), alpha(z2));
      }
      const mx = (this.ax[i] + this.bx[i]) / 2, my = (this.ay[i] + this.by[i]) / 2, mz = (za + zb) / 2;
      const isVariant = found && i === this.iv;
      const base = this.seq[i];
      const ca = isVariant ? pal.variant : pal.nt[base];
      const cb = isVariant ? pal.variant : pal.nt[COMPLEMENT[base]];
      const extraW = isVariant ? 1.6 * fade : boost * 1.2;
      const minA = isVariant ? fade : boost * 0.55;
      const z1 = (za + mz) / 2, z2 = (zb + mz) / 2;
      this.item(false, this.ax[i], this.ay[i], mx, my, z1, ca, 2.3 * scale(z1) + extraW, Math.max(alpha(z1) * 0.9, minA));
      this.item(false, mx, my, this.bx[i], this.by[i], z2, cb, 2.3 * scale(z2) + extraW, Math.max(alpha(z2) * 0.9, minA));
      this.item(true, this.ax[i], this.ay[i], 0, 0, za + 0.01, pal.s1, 3 * scale(za) + boost * 1.2, Math.min(1, alpha(za) + boost * 0.4));
      this.item(true, this.bx[i], this.by[i], 0, 0, zb + 0.01, pal.s2, 3 * scale(zb) + boost * 1.2, Math.min(1, alpha(zb) + boost * 0.4));
    }
    const items = this.pool.slice(0, this.used).sort((a, b) => a.z - b.z);
    ctx.lineCap = 'round';
    for (const it of items) {
      ctx.globalAlpha = it.a;
      if (it.node) {
        ctx.fillStyle = it.c;
        ctx.beginPath();
        ctx.arc(it.x1, it.y1, it.w, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = it.c;
        ctx.lineWidth = it.w;
        ctx.beginPath();
        ctx.moveTo(it.x1, it.y1);
        ctx.lineTo(it.x2, it.y2);
        ctx.stroke();
      }
    }

    // ---- scan line (over the helix) ----
    if (cursor !== null) {
      const yc = cyAt(cursor), h = R * 1.75;
      const g = ctx.createLinearGradient(0, yc - h, 0, yc + h);
      g.addColorStop(0, withAlpha(pal.glow, 0));
      g.addColorStop(0.5, withAlpha(pal.glow, 1));
      g.addColorStop(1, withAlpha(pal.glow, 0));
      ctx.globalAlpha = 0.75;
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(cursor, yc - h);
      ctx.lineTo(cursor, yc + h);
      ctx.stroke();
    }

    if (!story) {
      ctx.globalAlpha = 1;
      return;
    }

    // ---- printed sequence: the bases read so far ----
    ctx.font = `500 ${R < 40 ? 10 : 11}px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < n; i++) {
      const x = x0 + i * s;
      if (x > readX || x < -10 || x > L + 10) continue;
      const appear = cursor === null ? 1 : clamp((readX - x) / (s * 2.5), 0, 1);
      const y = cyAt(x) + R + 24;
      if (found && i === this.iv) {
        ctx.globalAlpha = fade;
        ctx.strokeStyle = pal.variant;
        ctx.lineWidth = 1.2;
        this.roundRect(x - 8, y - 9, 16, 18, 4);
        ctx.stroke();
        ctx.fillStyle = pal.variant;
        ctx.fillText(this.altBase, x, y + 0.5);
      } else {
        ctx.globalAlpha = 0.5 * appear * fade;
        ctx.fillStyle = pal.nt[this.seq[i]];
        ctx.fillText(this.seq[i], x, y + 0.5);
      }
    }

    if (!found) {
      ctx.globalAlpha = 1;
      return;
    }

    // ---- the candidate variant: pulse rings ----
    const nx = this.ax[this.iv], ny = this.ay[this.iv];
    const mxv = (nx + this.bx[this.iv]) / 2, myv = (ny + this.by[this.iv]) / 2;
    const calm = this.motion.calm();
    if (age < 600 && !calm) {
      const p = age / 600;
      const g = ctx.createRadialGradient(mxv, myv, 0, mxv, myv, R * 1.4);
      g.addColorStop(0, withAlpha(pal.variant, 1));
      g.addColorStop(1, withAlpha(pal.variant, 0));
      ctx.globalAlpha = 0.35 * (1 - p);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(mxv, myv, R * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = pal.variant;
    ctx.lineWidth = 1.4;
    for (let k = 0; k < 2; k++) {
      const ra = ((age + k * 800) % 1600) / 1600;
      ctx.globalAlpha = (1 - ra) * (calm ? 0.35 : 0.55) * fade;
      ctx.beginPath();
      ctx.arc(mxv, myv, 6 + ra * R * 0.75, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ---- evidence markers ----
    ctx.font = `500 12px ${SANS}`;
    ctx.textAlign = 'left';
    const widths = CHIPS.map((c) => ctx.measureText(c).width + 32);
    const d = Math.min(150, L * 0.2);
    const top = cyAt(xv) - R - 22;
    let xs = [xv - d, xv + d * 0.05, xv + d];
    const ys = [top - 34, top - 82, top - 28];
    const minX = Math.min(...xs.map((x, k) => x - widths[k] / 2));
    const maxX = Math.max(...xs.map((x, k) => x + widths[k] / 2));
    const shift = minX < 12 ? 12 - minX : maxX > L - 12 ? L - 12 - maxX : 0;
    xs = xs.map((x) => x + shift);

    for (let k = 0; k < CHIPS.length; k++) {
      const start = 350 + k * 420;
      const lineP = clamp((age - start + 200) / 450, 0, 1);
      const chipP = easeOut(clamp((age - start) / 450, 0, 1));
      if (lineP <= 0) continue;
      const cx = xs[k], cyc = ys[k] + (1 - chipP) * 8, w = widths[k], h = 26;
      const color = pal.cat[k];

      // connector: quadratic curve from the variant base pair up to the chip
      const ex = cx, ey = cyc + h / 2, qx = mxv, qy = ey;
      const pt = (u: number) => [
        (1 - u) * (1 - u) * mxv + 2 * (1 - u) * u * qx + u * u * ex,
        (1 - u) * (1 - u) * myv + 2 * (1 - u) * u * qy + u * u * ey,
      ];
      ctx.globalAlpha = 0.55 * fade;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let j = 0; j <= 24; j++) {
        const [x, y] = pt((j / 24) * lineP);
        if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // a signal travelling from the evidence to the variant
      if (lineP >= 1) {
        const u = ((age - start) % 1900) / 1900;
        const [x, y] = pt(1 - u);
        ctx.globalAlpha = Math.sin(u * Math.PI) * 0.9 * fade;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }

      if (chipP <= 0) continue;
      ctx.save();
      ctx.globalAlpha = chipP * fade;
      ctx.shadowColor = color;
      ctx.shadowBlur = 16;
      ctx.fillStyle = pal.chip;
      this.roundRect(cx - w / 2, cyc - h / 2, w, h, h / 2);
      ctx.fill();
      ctx.restore();
      ctx.globalAlpha = chipP * fade;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      this.roundRect(cx - w / 2, cyc - h / 2, w, h, h / 2);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx - w / 2 + 13, cyc, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pal.chipInk;
      ctx.textBaseline = 'middle';
      ctx.fillText(CHIPS[k], cx - w / 2 + 22, cyc + 0.5);
    }
    ctx.globalAlpha = 1;
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number) {
    const ctx = this.ctx!;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}
