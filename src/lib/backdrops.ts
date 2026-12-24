import { Random, SET_THEMES, generateSet, makePalette, type SetTheme, type StudioSet } from './studioSets';

/**
 * Scene backdrops: gradients and patterns drawn behind the model, and 3D studio sets with a floor,
 * a podium and props. Everything is procedural, so backdrops work offline, export at any resolution
 * and can be generated: a generated backdrop is fully described by its id.
 */

export type BackdropKind = 'gradient' | 'pattern' | 'scene';
export type FloorId = 'wood' | 'marble' | 'concrete' | 'linen' | 'sand' | 'terrazzo' | 'plain';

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
/* Noise                                                              */
/* ------------------------------------------------------------------ */

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Tileable value noise on a `cells` grid. */
function makeNoise(cells: number, seed: number) {
  const r = rng(seed);
  const grid = Array.from({ length: cells * cells }, () => r());
  const at = (x: number, y: number) => grid[((y % cells) + cells) % cells * cells + (((x % cells) + cells) % cells)];
  return (u: number, v: number) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return a + (b - a) * sy;
  };
}

function fbm(noises: ((u: number, v: number) => number)[], u: number, v: number) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (const n of noises) {
    sum += n(u, v) * amp;
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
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

/** A 3D scene. Its flat background only shows past the edges of the set. */
function scene(id: string, label: string, set: StudioSet): Backdrop {
  return { id, label, kind: 'scene', draw: linear([set.wall, set.wall]), set };
}

export const BACKDROPS: Backdrop[] = [
  // MOQZUNO signature
  { id: 'g-moqzuno', label: 'Moqzuno glow', kind: 'gradient', draw: brandGlow },
  { id: 'p-moqzuno-lime', label: 'Lime squiggle', kind: 'pattern', draw: brandSquiggle('#151529', '#caff5c', 34) },
  { id: 'p-moqzuno-violet', label: 'Violet flow', kind: 'pattern', draw: brandSquiggle('#0d0d1d', '#7657ff', 52) },
  { id: 'p-moqzuno-spark', label: 'Sparkle grid', kind: 'pattern', draw: sparkles },
  scene('s-moqzuno', 'Moqzuno stage', {
    wall: '#1f1f42',
    floor: '#23234a',
    gobo: 'none',
    podium: { style: 'steps', color: '#3a3a72' },
    pieces: [
      { shape: 'disc', color: '#7657ff', size: 1.15, x: -0.35, z: -2.1, height: 1 },
      { shape: 'cylinder', color: '#5b43c9', size: 0.3, height: 1.1, angle: -64, gap: 0.2 },
      { shape: 'ball', color: '#caff5c', size: 0.2, angle: 98, gap: 0.18 },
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
  scene('s-wood', 'Wooden table', {
    wall: '#eadccb',
    floor: '#e2cfb8',
    surface: { id: 'wood', color: '#c89a6c', tile: 3.2 },
    gobo: 'window',
    podium: { style: 'none', color: '#ffffff' },
    pieces: [
      { shape: 'branch', color: '#f3ece2', accent: '#7f8f6b', size: 0.24, height: 2, angle: -62, gap: 0.35, seed: 5 },
    ],
  }),
  scene('s-marble', 'Marble', {
    wall: '#e9e7e4',
    floor: '#efeeec',
    surface: { id: 'marble', color: '#ffffff', tile: 4 },
    gobo: 'window',
    podium: { style: 'none', color: '#ffffff' },
    pieces: [
      { shape: 'arch', color: '#dcd7d0', size: 1.1, height: 2.6, x: -0.5, z: -2.2 },
      { shape: 'ball', color: '#d9cdbf', size: 0.2, angle: 96, gap: 0.3 },
    ],
  }),
  scene('s-concrete', 'Concrete', {
    wall: '#d3cfca',
    floor: '#d0ccc7',
    surface: { id: 'concrete', color: '#cbc7c1', tile: 4 },
    gobo: 'blinds',
    podium: { style: 'block', color: '#dedad5' },
    pieces: [
      { shape: 'cube', color: '#c5c0ba', size: 0.32, height: 1.2, angle: -62, gap: 0.2 },
    ],
  }),
  scene('s-linen', 'Linen', {
    wall: '#efe7da',
    floor: '#efe7da',
    surface: { id: 'linen', color: '#efe6d8', tile: 0.9 },
    gobo: 'leaves',
    podium: { style: 'none', color: '#ffffff' },
    pieces: [
      { shape: 'curtain', color: '#f0e8dc', size: 9, height: 9, x: 0, z: -2.5, seed: 3 },
    ],
  }),
  scene('s-sand', 'Beach', {
    wall: '#cfe3ee',
    floor: '#ecdcbf',
    surface: { id: 'sand', color: '#ecd9b4', tile: 3 },
    gobo: 'leaves',
    podium: { style: 'none', color: '#ffffff' },
    pieces: [
      { shape: 'stone', color: '#d8c7ab', size: 0.32, angle: -68, gap: 0.35, seed: 3 },
      { shape: 'stone', color: '#c9b79b', size: 0.15, angle: 104, gap: 0.3, seed: 8 },
    ],
  }),
  scene('s-terrazzo', 'Terrazzo floor', {
    wall: '#f1e6da',
    floor: '#f1eae1',
    surface: { id: 'terrazzo', color: '#f3ede5', tile: 2.2 },
    gobo: 'none',
    podium: { style: 'block', color: '#f8f3ec' },
    pieces: [
      { shape: 'arch', color: '#e3a58f', size: 1, height: 2.4, x: -0.4, z: -2.2 },
      { shape: 'dome', color: '#9dbcaa', size: 0.26, angle: 98, gap: 0.2 },
    ],
  }),
  scene('s-podium-pink', 'Pink podium', {
    wall: '#f6cbd5',
    floor: '#f8d3dc',
    gobo: 'none',
    podium: { style: 'disc', color: '#fcecf0' },
    pieces: [
      { shape: 'doorway', color: '#fae0e7', size: 1.35, height: 2.8, x: 0.1, z: -1.9 },
      { shape: 'ball', color: '#ef9fb4', size: 0.24, angle: 98, gap: 0.15 },
      { shape: 'cylinder', color: '#f3b3c3', size: 0.24, height: 0.7, angle: -96, gap: 0.2 },
    ],
  }),
  scene('s-podium-sage', 'Sage podium', {
    wall: '#c9d8c5',
    floor: '#d0ddcc',
    gobo: 'leaves',
    podium: { style: 'disc', color: '#eaf1e8' },
    pieces: [
      { shape: 'branch', color: '#f0f3ec', accent: '#7d9a78', size: 0.24, height: 2, angle: -62, gap: 0.25, seed: 12 },
      { shape: 'cairn', color: '#b3c6ae', size: 0.26, angle: 98, gap: 0.2, seed: 4 },
    ],
  }),
  scene('s-sweep', 'Studio sweep', {
    wall: '#e4e8ee',
    floor: '#e9ecf1',
    gobo: 'none',
    podium: { style: 'none', color: '#ffffff' },
    pieces: [],
  }),
  scene('s-dark', 'Dark studio', {
    wall: '#2c323d',
    floor: '#323945',
    gobo: 'window',
    podium: { style: 'none', color: '#ffffff' },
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

/* ------------------------------------------------------------------ */
/* Floor textures                                                     */
/* ------------------------------------------------------------------ */

const floorCache = new Map<string, HTMLCanvasElement>();

/** Tileable floor texture (sRGB color), cached for the app's lifetime. */
export function floorCanvas(id: FloorId, base: string): HTMLCanvasElement {
  const key = `${id}:${base}`;
  const hit = floorCache.get(key);
  if (hit) return hit;
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const [br, bg, bb] = hexToRgb(base);
  const n1 = makeNoise(4, 1);
  const n2 = makeNoise(8, 2);
  const n3 = makeNoise(16, 3);
  const n4 = makeNoise(64, 4);
  const fine = makeNoise(256, 5);
  const r = rng(9);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      let k = 1;
      let tint: [number, number, number] | null = null;
      switch (id) {
        case 'wood': {
          // Planks along u; each has its own shade and long, faint grain.
          const planks = 4;
          const pv = v * planks;
          const plank = Math.floor(pv);
          const edge = Math.min(pv - plank, 1 - (pv - plank));
          const pu = (u + plank * 0.37) % 1;
          const rings = 0.5 + 0.5 * Math.sin((pv * 5 + fbm([n1, n2], pu, v) * 5 + plank) * Math.PI * 2);
          const fibre = fine(pu * 0.25, v) * 0.6 + n4(pu * 0.5, v * 2) * 0.4;
          k = (0.9 + rings * 0.05 + (fibre - 0.5) * 0.12) * (0.96 + ((plank * 0.37) % 0.09)) * (0.72 + 0.28 * Math.min(edge / 0.018, 1));
          break;
        }
        case 'marble': {
          // Veins fade in and out and sit in soft grey clouds.
          const t = fbm([n1, n1, n2, n3], u, v);
          const line = Math.abs(Math.sin((u + v * 2 + t * 1.5) * Math.PI * 2));
          const strength = Math.min(Math.max((n1(v, u) - 0.35) * 2.2, 0), 1);
          const vein = (Math.pow(1 - line, 9) * 0.17 + Math.pow(1 - line, 2) * 0.05) * strength;
          k = 0.965 - vein - Math.max(fbm([n1, n2], v, u) - 0.5, 0) * 0.1;
          tint = [k * 250, k * 249, k * 248];
          break;
        }
        case 'concrete': {
          k = 0.97 + (fbm([n2, n3, n4], u, v) - 0.5) * 0.12 + (fine(u, v) - 0.5) * 0.035;
          break;
        }
        case 'linen': {
          const weave = Math.sin(u * Math.PI * 2 * 96) * Math.sin(v * Math.PI * 2 * 96);
          k = 0.97 + weave * 0.03 + (fine(u, v * 0.25) - 0.5) * 0.04 + (fine(u * 0.25, v) - 0.5) * 0.04;
          break;
        }
        case 'sand': {
          const ripple = Math.sin((v * 9 + fbm([n1, n2], u, v) * 2.6) * Math.PI * 2) * 0.022;
          k = 0.97 + ripple + (r() - 0.5) * 0.07 + (n3(u, v) - 0.5) * 0.04;
          break;
        }
        case 'terrazzo': {
          k = 0.97 + (n4(u, v) - 0.5) * 0.04;
          break;
        }
        case 'plain':
          k = 0.97 + (n3(u, v) - 0.5) * 0.04;
          break;
      }
      const i = (y * size + x) * 4;
      const c = tint ?? [br * k, bg * k, bb * k];
      img.data[i] = Math.min(255, c[0]);
      img.data[i + 1] = Math.min(255, c[1]);
      img.data[i + 2] = Math.min(255, c[2]);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  if (id === 'terrazzo') {
    const chips = ['#dba596', '#a9c0b0', '#8d8f9f', '#e6cfa4', '#ffffff'];
    for (let i = 0; i < 900; i++) {
      const x = r() * size;
      const y = r() * size;
      const s = 2 + r() * 7;
      ctx.fillStyle = chips[i % chips.length];
      ctx.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + r();
        ctx.lineTo(x + Math.cos(a) * s, y + Math.sin(a) * s * (0.6 + r() * 0.6));
      }
      ctx.fill();
    }
  }
  floorCache.set(key, canvas);
  return canvas;
}
