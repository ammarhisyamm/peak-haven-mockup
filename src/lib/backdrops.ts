import type { SurfaceId } from './rooms';
import { Random, SET_THEMES, generateSet, makePalette, tableSet, type SetTheme, type StudioSet } from './studioSets';

/**
 * Scene backdrops: gradients and patterns drawn behind the model, and 3D studio sets with a floor,
 * a podium and props. Everything is procedural, so backdrops work offline, export at any resolution
 * and can be generated: a generated backdrop is fully described by its id.
 */

export type BackdropKind = 'gradient' | 'pattern' | 'scene';

export interface Backdrop {
  id: string;
  label: string;
  kind: BackdropKind;
  /** Draws the background (sky) for a canvas of the given size. */
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  /** 3D scenes: the studio set built around the model. */
  set?: StudioSet;
}

/* ------------------------------------------------------------------ */
/* Random numbers                                                     */
/* ------------------------------------------------------------------ */

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* 2D backgrounds                                                     */
/* ------------------------------------------------------------------ */

function linear(stops: string[], angle = 90) {
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const a = (angle * Math.PI) / 180;
    const len = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
    const cx = w / 2;
    const cy = h / 2;
    const g = ctx.createLinearGradient(
      cx - (Math.cos(a) * len) / 2,
      cy - (Math.sin(a) * len) / 2,
      cx + (Math.cos(a) * len) / 2,
      cy + (Math.sin(a) * len) / 2,
    );
    stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  };
}

function radial(inner: string, outer: string, cy = 0.42) {
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const g = ctx.createRadialGradient(w / 2, h * cy, 0, w / 2, h * cy, Math.hypot(w, h) * 0.62);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  };
}

/** Soft light falloff on top of a pattern so the product stays the focus. */
function vignette(ctx: CanvasRenderingContext2D, w: number, h: number, strength = 0.18) {
  const g = ctx.createRadialGradient(w / 2, h * 0.45, Math.min(w, h) * 0.2, w / 2, h * 0.45, Math.hypot(w, h) * 0.65);
  g.addColorStop(0, 'rgba(255,255,255,0.25)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function pattern(bg: string, paint: (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => void) {
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    paint(ctx, w, h, h / 1000);
    ctx.restore();
    vignette(ctx, w, h);
  };
}

const PATTERNS = {
  dots: (ink: string) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      ctx.fillStyle = ink;
      const step = 46 * u;
      for (let y = 0, row = 0; y < h + step; y += step, row++) {
        for (let x = (row % 2) * (step / 2); x < w + step; x += step) {
          ctx.beginPath();
          ctx.arc(x, y, 6 * u, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    },
  grid: (ink: string) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2 * u;
      const step = 60 * u;
      for (let x = 0; x < w; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
    },
  stripes: (ink: string) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      ctx.fillStyle = ink;
      const step = 70 * u;
      ctx.rotate(-Math.PI / 4);
      for (let x = -h * 2; x < w * 2; x += step) ctx.fillRect(x, -h * 2, step / 2, h * 5);
    },
  checker: (ink: string) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      ctx.fillStyle = ink;
      const step = 90 * u;
      for (let y = 0, r = 0; y < h; y += step, r++) {
        for (let x = (r % 2) * step; x < w; x += step * 2) ctx.fillRect(x, y, step, step);
      }
    },
  waves: (ink: string) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      ctx.strokeStyle = ink;
      ctx.lineWidth = 6 * u;
      ctx.lineCap = 'round';
      const step = 54 * u;
      for (let y = -step; y < h + step; y += step) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 6 * u) {
          const yy = y + Math.sin((x / (120 * u)) * Math.PI * 2) * 14 * u;
          if (x === 0) ctx.moveTo(x, yy);
          else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
    },
  confetti: (inks: string[]) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      const r = rng(5);
      const count = Math.round((w * h) / (5200 * u * u));
      for (let i = 0; i < count; i++) {
        ctx.save();
        ctx.translate(r() * w, r() * h);
        ctx.rotate(r() * Math.PI);
        ctx.fillStyle = inks[i % inks.length];
        const t = r();
        if (t < 0.4) ctx.fillRect(-12 * u, -4 * u, 24 * u, 8 * u);
        else if (t < 0.7) {
          ctx.beginPath();
          ctx.arc(0, 0, 7 * u, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -10 * u);
          ctx.lineTo(9 * u, 7 * u);
          ctx.lineTo(-9 * u, 7 * u);
          ctx.fill();
        }
        ctx.restore();
      }
    },
  terrazzo: (inks: string[]) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      const r = rng(17);
      const count = Math.round((w * h) / (2600 * u * u));
      for (let i = 0; i < count; i++) {
        const x = r() * w;
        const y = r() * h;
        const size = (4 + r() * 16) * u;
        ctx.fillStyle = inks[i % inks.length];
        ctx.beginPath();
        const sides = 4 + Math.floor(r() * 3);
        for (let k = 0; k < sides; k++) {
          const a = (k / sides) * Math.PI * 2 + r();
          const rr = size * (0.6 + r() * 0.5);
          ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
        }
        ctx.fill();
      }
    },
  sunburst: (ink: string) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number) => {
      ctx.fillStyle = ink;
      const cx = w / 2;
      const cy = h * 0.45;
      const rays = 28;
      const R = Math.hypot(w, h);
      for (let i = 0; i < rays; i += 2) {
        const a0 = (i / rays) * Math.PI * 2;
        const a1 = ((i + 1) / rays) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R);
        ctx.lineTo(cx + Math.cos(a1) * R, cy + Math.sin(a1) * R);
        ctx.fill();
      }
    },
  memphis: (inks: string[]) =>
    (ctx: CanvasRenderingContext2D, w: number, h: number, u: number) => {
      const r = rng(41);
      const count = Math.round((w * h) / (14000 * u * u));
      ctx.lineWidth = 5 * u;
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const x = r() * w;
        const y = r() * h;
        const c = inks[i % inks.length];
        const t = r();
        ctx.strokeStyle = c;
        ctx.fillStyle = c;
        if (t < 0.35) {
          ctx.beginPath();
          for (let k = 0; k <= 4; k++) ctx.lineTo(x + k * 10 * u, y + (k % 2 ? -8 : 8) * u);
          ctx.stroke();
        } else if (t < 0.65) {
          ctx.beginPath();
          ctx.arc(x, y, 9 * u, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(r() * Math.PI);
          ctx.fillRect(-3 * u, -14 * u, 6 * u, 28 * u);
          ctx.restore();
        }
      }
    },
};

/* ------------------------------------------------------------------ */
/* Catalogue                                                          */
/* ------------------------------------------------------------------ */

/** MOQZUNO signature backgrounds: ink with violet and lime glows, and the brand's graphic patterns. */
function brandGlow(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#0d0d1d';
  ctx.fillRect(0, 0, w, h);
  const glow = (x: number, y: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(13,13,29,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  };
  glow(w * 0.22, h * 0.25, h * 0.75, 'rgba(118,87,255,0.55)');
  glow(w * 0.82, h * 0.78, h * 0.6, 'rgba(202,255,92,0.28)');
  glow(w * 0.5, h * 0.45, h * 0.5, 'rgba(37,37,72,0.6)');
}

function brandSquiggle(bg: string, ink: string, width: number) {
  return pattern(bg, (ctx, w, h, u) => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = width * u;
    ctx.lineCap = 'round';
    const step = 120 * u;
    for (let y = -step; y < h + step; y += step) {
      ctx.beginPath();
      for (let x = -20 * u; x <= w + 20 * u; x += 6 * u) {
        const yy = y + Math.sin((x / (180 * u)) * Math.PI * 2) * 34 * u + Math.sin(x / (61 * u)) * 8 * u;
        if (x <= -20 * u) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
  });
}

function sparkles(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#0d0d1d';
  ctx.fillRect(0, 0, w, h);
  const u = h / 1000;
  const step = 110 * u;
  ctx.strokeStyle = 'rgba(202,255,92,0.08)';
  ctx.lineWidth = 1.5 * u;
  for (let x = 0; x < w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.fillStyle = '#caff5c';
  for (let y = step; y < h; y += step * 2) {
    for (let x = step; x < w; x += step * 2) {
      const s = 12 * u;
      ctx.beginPath();
      ctx.moveTo(x, y - s);
      ctx.quadraticCurveTo(x, y, x + s, y);
      ctx.quadraticCurveTo(x, y, x, y + s);
      ctx.quadraticCurveTo(x, y, x - s, y);
      ctx.quadraticCurveTo(x, y, x, y - s);
      ctx.fill();
    }
  }
  vignette(ctx, w, h, 0.35);
}

/** A lit wall behind the product: brightest right behind it, with a second color in one corner. */
function glow(base: string, edge: string, light: string, corner: string) {
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    linear([edge, base, edge], 78)(ctx, w, h);
    const pool = (x: number, y: number, r: number, color: string, strength: number) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      // Smooth falloff; a plain two-stop pool shows a bright core.
      for (let i = 0; i <= 10; i++) {
        const a = Math.round(strength * Math.pow(1 - (i / 10) ** 2, 2) * 255);
        g.addColorStop(i / 10, `${color}${a.toString(16).padStart(2, '0')}`);
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    };
    pool(w * 0.98, h, Math.max(w, h) * 0.6, corner, 0.8);
    pool(w / 2, h * 0.6, Math.max(w * 0.42, h * 0.62), light, 0.9);
  };
}

/** Shade of the wall, for the moment before the room has loaded. */
function backgroundOf(set: StudioSet): string[] {
  const color = set.wall.color ?? NATURAL[set.wall.surface] ?? '#d8d4cd';
  return [color, color];
}

const NATURAL: Partial<Record<SurfaceId, string>> = { wood: '#c39a6b', walnut: '#4d3626', tiles: '#dedbd6' };

/** A 3D scene. Its flat background only shows past the edges of the set. */
function scene(id: string, label: string, set: StudioSet): Backdrop {
  return { id, label, kind: 'scene', draw: linear(backgroundOf(set)), set };
}

export const BACKDROPS: Backdrop[] = [
  // MOQZUNO signature
  { id: 'g-moqzuno', label: 'Moqzuno glow', kind: 'gradient', draw: brandGlow },
  { id: 'p-moqzuno-lime', label: 'Lime squiggle', kind: 'pattern', draw: brandSquiggle('#151529', '#caff5c', 34) },
  { id: 'p-moqzuno-violet', label: 'Violet flow', kind: 'pattern', draw: brandSquiggle('#0d0d1d', '#7657ff', 52) },
  { id: 'p-moqzuno-spark', label: 'Sparkle grid', kind: 'pattern', draw: sparkles },
  scene('s-moqzuno', 'Moqzuno stage', {
    room: 'plinths',
    wall: { surface: 'plaster', color: '#5a3fd6' },
    floor: { surface: 'slate' },
    podium: { style: 'steps', paint: { surface: 'concrete', color: '#3b3478' } },
    pieces: [
      { shape: 'cylinder', paint: { surface: 'plaster', color: '#7657ff' }, size: 0.3, height: 1.1, angle: -62, gap: 0.2 },
      { shape: 'ball', paint: { surface: 'plaster', color: '#caff5c' }, size: 0.2, angle: 98, gap: 0.2, shiny: true },
    ],
  }),

  // Gradients
  { id: 'g-studio', label: 'Soft studio', kind: 'gradient', draw: radial('#ffffff', '#cfd6df') },
  { id: 'g-peach', label: 'Peach', kind: 'gradient', draw: linear(['#ffe8d6', '#ffb4a2'], 70) },
  { id: 'g-mint', label: 'Mint', kind: 'gradient', draw: linear(['#e6fff4', '#9ee6c4'], 70) },
  { id: 'g-sky', label: 'Sky', kind: 'gradient', draw: linear(['#eef6ff', '#9cc6fb'], 90) },
  { id: 'g-lavender', label: 'Lavender', kind: 'gradient', draw: linear(['#f5f0ff', '#c7b6fb'], 60) },
  { id: 'g-sunset', label: 'Sunset', kind: 'gradient', draw: linear(['#fde68a', '#fb923c', '#ec4899'], 75) },
  { id: 'g-aurora', label: 'Aurora', kind: 'gradient', draw: linear(['#0f172a', '#134e4a', '#22d3ee'], 120) },
  { id: 'g-midnight', label: 'Midnight', kind: 'gradient', draw: radial('#334155', '#020617') },

  { id: 'g-navy-glow', label: 'Navy glow', kind: 'gradient', draw: glow('#16244f', '#0f1a3c', '#5a6db0', '#352c78') },
  { id: 'g-plum-glow', label: 'Plum glow', kind: 'gradient', draw: glow('#3a1d4d', '#25122f', '#a067b5', '#7a2f5c') },
  { id: 'g-forest-glow', label: 'Forest glow', kind: 'gradient', draw: glow('#123a33', '#0b2622', '#4f9a84', '#1f5b63') },
  { id: 'g-ice', label: 'Ice', kind: 'gradient', draw: glow('#e6edfb', '#dbe6fa', '#ffffff', '#e4defa') },

  // Patterns
  { id: 'p-dots', label: 'Polka dots', kind: 'pattern', draw: pattern('#fef3c7', PATTERNS.dots('#fcd34d')) },
  { id: 'p-grid', label: 'Blueprint', kind: 'pattern', draw: pattern('#1e3a8a', PATTERNS.grid('rgba(255,255,255,0.18)')) },
  { id: 'p-stripes', label: 'Candy stripes', kind: 'pattern', draw: pattern('#fce7f3', PATTERNS.stripes('#fbcfe8')) },
  { id: 'p-checker', label: 'Checker', kind: 'pattern', draw: pattern('#ecfccb', PATTERNS.checker('#d9f99d')) },
  { id: 'p-waves', label: 'Waves', kind: 'pattern', draw: pattern('#e0f2fe', PATTERNS.waves('#bae6fd')) },
  { id: 'p-confetti', label: 'Confetti', kind: 'pattern', draw: pattern('#fff7ed', PATTERNS.confetti(['#f472b6', '#38bdf8', '#facc15', '#34d399'])) },
  { id: 'p-terrazzo', label: 'Terrazzo', kind: 'pattern', draw: pattern('#f5f0e8', PATTERNS.terrazzo(['#e07a5f', '#81b29a', '#3d405b', '#f2cc8f'])) },
  { id: 'p-sunburst', label: 'Sunburst', kind: 'pattern', draw: pattern('#fdba74', PATTERNS.sunburst('#fed7aa')) },
  { id: 'p-memphis', label: 'Memphis', kind: 'pattern', draw: pattern('#f8fafc', PATTERNS.memphis(['#0ea5e9', '#f43f5e', '#facc15', '#111827'])) },

  // 3D scenes
  scene('s-table-orange', 'Orange table', tableSet('#e2622f')),
  scene('s-table-blue', 'Blue table', tableSet('#6ea3e6')),
  scene('s-table-lilac', 'Lilac table', tableSet('#a99bd6')),
  scene('s-table-lime', 'Lime table', tableSet('#c3c948', 'plaster', 0.5)),
  scene('s-table-navy', 'Navy table', tableSet('#22356b')),
  scene('s-wood', 'Wooden table', {
    room: 'window',
    wall: { surface: 'plaster', color: '#eadfce' },
    floor: { surface: 'wood' },
    podium: { style: 'none', paint: { surface: 'wood' } },
    pieces: [
      { shape: 'branch', paint: { surface: 'plaster', color: '#f3ece2' }, size: 0.25, height: 2.1, angle: -62, gap: 0.4, leaf: '#77875f', shiny: true, seed: 5 },
      { shape: 'stone', paint: { surface: 'travertine' }, size: 0.13, angle: 110, gap: 0.5, seed: 3 },
    ],
  }),
  scene('s-marble', 'Marble', {
    room: 'window',
    wall: { surface: 'plaster', color: '#e6e1da' },
    floor: { surface: 'marble' },
    podium: { style: 'none', paint: { surface: 'marble' } },
    pieces: [
      { shape: 'branch', paint: { surface: 'plaster', color: '#e9e4dc' }, size: 0.22, height: 1.9, angle: 48, gap: 0.4, leaf: '#8a9678', seed: 9 },
      { shape: 'ball', paint: { surface: 'travertine' }, size: 0.19, angle: -104, gap: 0.4 },
    ],
  }),
  scene('s-concrete', 'Concrete', {
    room: 'steps',
    wall: { surface: 'concrete', color: '#c9c6c1' },
    floor: { surface: 'concrete' },
    podium: { style: 'block', paint: { surface: 'concrete', color: '#dcd9d4' } },
    pieces: [
      { shape: 'cairn', paint: { surface: 'slate' }, size: 0.2, angle: 98, gap: 0.3, seed: 7 },
    ],
  }),
  scene('s-linen', 'Linen', {
    room: 'curtain',
    wall: { surface: 'linen', color: '#ece3d4' },
    floor: { surface: 'linen', color: '#efe7da' },
    podium: { style: 'disc', paint: { surface: 'travertine' } },
    pieces: [
      { shape: 'pearls', paint: { surface: 'plaster', color: '#f6f1e8' }, size: 0.09, angle: 138, gap: 0.25, shiny: true },
    ],
  }),
  scene('s-sand', 'Beach', {
    room: 'leaves',
    wall: { surface: 'plaster', color: '#f0e2cb' },
    floor: { surface: 'sand' },
    podium: { style: 'none', paint: { surface: 'sand' } },
    pieces: [
      { shape: 'stone', paint: { surface: 'travertine' }, size: 0.3, angle: -64, gap: 0.4, seed: 3 },
      { shape: 'stone', paint: { surface: 'concrete' }, size: 0.14, angle: 108, gap: 0.35, seed: 8 },
    ],
  }),
  scene('s-terrazzo', 'Terrazzo floor', {
    room: 'arches',
    wall: { surface: 'plaster', color: '#e8b8a2' },
    floor: { surface: 'terrazzo' },
    podium: { style: 'block', paint: { surface: 'plaster', color: '#f5efe6' } },
    pieces: [
      { shape: 'dome', paint: { surface: 'plaster', color: '#9dbcaa' }, size: 0.24, angle: 98, gap: 0.25 },
    ],
  }),
  scene('s-podium-pink', 'Pink podium', {
    room: 'arches',
    wall: { surface: 'plaster', color: '#f3bfca' },
    floor: { surface: 'plaster', color: '#f6cbd4' },
    podium: { style: 'disc', paint: { surface: 'marble' } },
    pieces: [
      { shape: 'ball', paint: { surface: 'plaster', color: '#ef9fb4' }, size: 0.23, angle: 98, gap: 0.2, shiny: true },
      { shape: 'cylinder', paint: { surface: 'plaster', color: '#fae0e7' }, size: 0.24, height: 0.7, angle: -106, gap: 0.2 },
    ],
  }),
  scene('s-podium-sage', 'Sage podium', {
    room: 'leaves',
    wall: { surface: 'plaster', color: '#bccdb6' },
    floor: { surface: 'plaster', color: '#c6d5c0' },
    podium: { style: 'disc', paint: { surface: 'travertine' } },
    pieces: [
      { shape: 'branch', paint: { surface: 'plaster', color: '#f0f3ec' }, size: 0.24, height: 2, angle: -60, gap: 0.25, leaf: '#6f8d69', seed: 12 },
      { shape: 'cairn', paint: { surface: 'travertine' }, size: 0.24, angle: 98, gap: 0.25, seed: 4 },
    ],
  }),
  scene('s-tiles', 'Bathroom', {
    room: 'window',
    wall: { surface: 'tiles' },
    floor: { surface: 'tiles' },
    podium: { style: 'disc', paint: { surface: 'marble' } },
    pieces: [
      { shape: 'branch', paint: { surface: 'plaster', color: '#e6e2dc' }, size: 0.22, height: 1.8, angle: -62, gap: 0.3, leaf: '#7e9271', shiny: true, seed: 2 },
    ],
  }),
  scene('s-slats', 'Wood slats', {
    room: 'slats',
    wall: { surface: 'wood' },
    floor: { surface: 'travertine' },
    podium: { style: 'disc', paint: { surface: 'walnut' } },
    pieces: [
      { shape: 'cairn', paint: { surface: 'travertine' }, size: 0.22, angle: 96, gap: 0.3, seed: 6 },
    ],
  }),
  scene('s-sweep', 'Studio sweep', {
    room: 'studio',
    wall: { surface: 'plaster', color: '#e6e8ec' },
    floor: { surface: 'plaster', color: '#e6e8ec' },
    podium: { style: 'none', paint: { surface: 'plaster' } },
    pieces: [],
  }),
  scene('s-dark', 'Dark studio', {
    room: 'slats',
    wall: { surface: 'walnut' },
    floor: { surface: 'slate' },
    podium: { style: 'block', paint: { surface: 'slate' } },
    pieces: [],
  }),
];

/* ------------------------------------------------------------------ */
/* Generated backdrops                                                */
/* ------------------------------------------------------------------ */

/** Large soft pools of color that run into each other. */
function meshGradient(color: string, seed: number) {
  const r = new Random(seed);
  const p = makePalette(color, r, true);
  const blobs = [p.pale, p.accent, p.deep, p.podium, p.accent].map((ink, i) => ({
    ink,
    x: r.range(-0.05, 1.05),
    y: r.range(-0.05, 1.05),
    size: r.range(0.45, 0.8),
    alpha: i === 2 ? 0.55 : 0.75,
  }));
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    ctx.fillStyle = p.wall;
    ctx.fillRect(0, 0, w, h);
    for (const { ink, x, y, size, alpha } of blobs) {
      const g = ctx.createRadialGradient(x * w, y * h, 0, x * w, y * h, size * Math.max(w, h));
      // Several stops along a smooth curve; a plain two-stop blob shows a bright core.
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const a = Math.round(alpha * Math.pow(1 - t * t, 2) * 255);
        g.addColorStop(t, `${ink}${a.toString(16).padStart(2, '0')}`);
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
  };
}

function generatedPattern(color: string, seed: number) {
  const r = new Random(seed);
  const p = makePalette(color, r);
  const ink = r.pick([p.podium, p.deep, p.pale]);
  const inks = [p.deep, p.accent, p.pale, p.podium];
  return pattern(
    p.wall,
    r.pick([
      () => PATTERNS.dots(ink),
      () => PATTERNS.grid(ink),
      () => PATTERNS.stripes(p.podium),
      () => PATTERNS.checker(p.podium),
      () => PATTERNS.waves(ink),
      () => PATTERNS.confetti(inks),
      () => PATTERNS.terrazzo(inks),
      () => PATTERNS.sunburst(p.podium),
      () => PATTERNS.memphis(inks),
    ])(),
  );
}

/** Wall and table of a studio photo, as a 3D scene. */
export const photoSceneId = (wall: string, table: string) => `photo:${wall.slice(1)}:${table.slice(1)}`.toLowerCase();
const PHOTO_SCENE = /^photo:([0-9a-f]{6}):([0-9a-f]{6})$/;

const GENERATED = /^new-(scene|gradient|pattern):(\w+):([0-9a-f]{6}):(\d+)$/;
const generated = new Map<string, Backdrop>();

/** The id of a generated backdrop. The same id gives the same picture every time. */
export function generatedId(kind: BackdropKind, theme: SetTheme, color: string, seed: number): string {
  return `new-${kind}:${theme}:${color.replace('#', '').toLowerCase()}:${seed}`;
}

export function getBackdrop(id: string | null): Backdrop | null {
  if (!id) return null;
  const known = BACKDROPS.find((b) => b.id === id) ?? generated.get(id);
  if (known) return known;
  const photo = PHOTO_SCENE.exec(id);
  if (photo) {
    const set = tableSet(`#${photo[2]}`);
    const backdrop = scene(id, 'Studio photo', { ...set, wall: { ...set.wall, color: `#${photo[1]}` } });
    generated.set(id, backdrop);
    return backdrop;
  }
  const match = GENERATED.exec(id);
  if (!match) return null;
  const [, kind, theme, hex, seed] = match;
  const color = `#${hex}`;
  const themeInfo = SET_THEMES.find((t) => t.id === theme) ?? SET_THEMES[0];
  const backdrop: Backdrop =
    kind === 'scene'
      ? scene(id, themeInfo.label, generateSet(themeInfo.id, color, Number(seed)))
      : kind === 'gradient'
        ? { id, label: 'New gradient', kind: 'gradient', draw: meshGradient(color, Number(seed)) }
        : { id, label: 'New pattern', kind: 'pattern', draw: generatedPattern(color, Number(seed)) };
  generated.set(id, backdrop);
  return backdrop;
}

/** Renders a backdrop to a canvas of the given pixel size. */
export function renderBackdrop(backdrop: Backdrop, w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  backdrop.draw(canvas.getContext('2d')!, canvas.width, canvas.height);
  return canvas;
}
