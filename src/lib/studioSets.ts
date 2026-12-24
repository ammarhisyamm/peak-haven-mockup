import * as THREE from 'three';
import type { FloorId } from './backdrops';

/**
 * Studio sets: the wall, floor, podium and props around a product, described as plain data.
 * `generateSet` composes a new one from a seed, so the same seed always gives the same set.
 *
 * Distances are in units of the product's radius, so a set fits a lip balm as well as a shipping box.
 */

export type GoboId = 'none' | 'window' | 'leaves' | 'blinds';
export type PodiumStyle = 'none' | 'disc' | 'steps' | 'block' | 'column';
export type PieceShape =
  | 'ball'
  | 'cylinder'
  | 'cube'
  | 'cone'
  | 'ring'
  | 'dome'
  | 'stone'
  | 'cairn'
  | 'stairs'
  | 'branch'
  | 'cloud'
  | 'pearls'
  | 'arch'
  | 'doorway'
  | 'disc'
  | 'panel'
  | 'pillar'
  | 'curtain';

export interface Piece {
  shape: PieceShape;
  color: string;
  /** Second color, for pieces with two materials (a vase and its branch). */
  accent?: string;
  /** Half width. */
  size: number;
  height?: number;
  /** Around the podium: 0 is behind it, 90 to the right, 180 in front. */
  angle?: number;
  /** Free space between the podium and the piece. */
  gap?: number;
  /** Backdrop pieces stand at a fixed place behind the podium instead. */
  x?: number;
  z?: number;
  turn?: number;
  seed?: number;
}

export interface StudioSet {
  wall: string;
  floor: string;
  /** Textured floor that fades into the wall. */
  surface?: { id: FloorId; color: string; tile: number };
  gobo: GoboId;
  podium: { style: PodiumStyle; color: string };
  pieces: Piece[];
}

/* ------------------------------------------------------------------ */
/* Color                                                              */
/* ------------------------------------------------------------------ */

/** Lightness 0..1, chroma, hue in degrees. OKLCH keeps shades of one color equally strong to the eye. */
type Lch = [number, number, number];

function toHex([l, c, h]: Lch): string {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(Math.max(v, 0), 1);
  const color = new THREE.Color(
    clamp(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clamp(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clamp(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  );
  return `#${color.getHexString()}`;
}

function toLch(hex: string): Lch {
  const { r, g, b } = new THREE.Color(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, bb), ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360];
}

/** Starting colors offered for a generated background. */
export const TONES: { id: string; label: string; color: string }[] = [
  { id: 'cream', label: 'Cream', color: toHex([0.91, 0.03, 82]) },
  { id: 'peach', label: 'Peach', color: toHex([0.86, 0.075, 52]) },
  { id: 'blush', label: 'Blush', color: toHex([0.85, 0.06, 10]) },
  { id: 'lilac', label: 'Lilac', color: toHex([0.82, 0.065, 300]) },
  { id: 'sky', label: 'Sky', color: toHex([0.85, 0.06, 240]) },
  { id: 'sage', label: 'Sage', color: toHex([0.84, 0.045, 145]) },
  { id: 'sunny', label: 'Sunny', color: toHex([0.89, 0.105, 92]) },
  { id: 'clay', label: 'Clay', color: toHex([0.7, 0.085, 42]) },
  { id: 'ink', label: 'Ink', color: toHex([0.29, 0.05, 285]) },
];

/* ------------------------------------------------------------------ */
/* Generator                                                          */
/* ------------------------------------------------------------------ */

export class Random {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  shuffle<T>(items: readonly T[]): T[] {
    const list = [...items];
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }
}

export interface Palette {
  wall: string;
  floor: string;
  podium: string;
  pale: string;
  /** A stronger shade of the wall. */
  deep: string;
  /** A second color that goes with it. */
  accent: string;
  leaf: string;
  dark: boolean;
}

/** With `neighbours`, the accent stays next to the base on the color wheel, for colors that flow into each other. */
export function makePalette(base: string, r: Random, neighbours = false): Palette {
  const [l0, c0, h] = toLch(base);
  // Pure white or black walls leave no room for light and shade.
  const l = Math.min(Math.max(l0, 0.22), 0.94);
  const c = Math.min(c0, 0.17);
  const dark = l < 0.5;
  const turn = r.pick(neighbours ? [40, -45, 60, -60] : [40, -45, 70, 165, -150]);
  // Opposite colors shout sooner, so they are kept paler than neighbours.
  const calm = Math.abs(turn) > 90 ? 0.065 : 0.09;
  const accentHue = c < 0.02 ? r.pick([45, 150, 250, 20]) : h + turn;
  return {
    wall: toHex([l, c, h]),
    floor: toHex([Math.min(l + 0.015, 0.95), c * 0.92, h]),
    podium: dark ? toHex([l + 0.1, c * 1.1, h]) : toHex([Math.min(l + 0.06, 0.96), c * 0.45, h]),
    pale: dark ? toHex([l + 0.2, c * 1.2, h]) : toHex([0.95, 0.014, h]),
    deep: dark ? toHex([l + 0.24, Math.max(c * 2.6, 0.13), h]) : toHex([l - 0.1, Math.min(c * 1.35 + 0.015, 0.125), h - 4]),
    accent: dark ? toHex([0.7, 0.11, accentHue]) : toHex([Math.min(Math.max(l - 0.03, 0.76), 0.85), Math.min(c + 0.03, calm), accentHue]),
    leaf: toHex([dark ? 0.42 : 0.62, 0.06, 140]),
    dark,
  };
}

export type SetTheme = 'studio' | 'arches' | 'shapes' | 'nature' | 'drapes' | 'clouds';

export const SET_THEMES: { id: SetTheme; label: string }[] = [
  { id: 'studio', label: 'Studio' },
  { id: 'arches', label: 'Arches' },
  { id: 'shapes', label: 'Shapes' },
  { id: 'nature', label: 'Nature' },
  { id: 'drapes', label: 'Drapes' },
  { id: 'clouds', label: 'Clouds' },
];

/** Places around the podium, far enough apart that pieces never touch. */
const BACK_SPOTS = [-60, 44] as const;
const SIDE_SPOTS = [-106, 92] as const;
const FRONT_SPOTS = [-150, 134] as const;

export function generateSet(theme: SetTheme, base: string, seed: number): StudioSet {
  const r = new Random(seed);
  const p = makePalette(base, r);
  const pieces: Piece[] = [];
  const colors = [p.deep, p.accent, p.pale];
  const around = (spot: number, piece: Omit<Piece, 'angle' | 'gap'>) =>
    pieces.push({ ...piece, angle: spot + r.range(-8, 8), gap: r.range(0.1, 0.3), seed: r.next() * 1e6 });
  const [back, otherBack] = r.shuffle(BACK_SPOTS);
  const [side, otherSide] = r.shuffle(SIDE_SPOTS);
  const [front] = r.shuffle(FRONT_SPOTS);

  let gobo: GoboId = 'none';
  let podium: PodiumStyle = 'disc';

  switch (theme) {
    case 'studio': {
      podium = r.pick(['disc', 'block', 'steps', 'disc', 'column']);
      gobo = r.pick(['window', 'window', 'blinds', 'none', 'leaves']);
      const tall = r.pick(['cylinder', 'cube', 'none'] as const);
      if (tall !== 'none') around(back, { shape: tall, color: r.pick([p.podium, p.deep]), size: r.range(0.26, 0.36), height: r.range(0.7, 1.5) });
      if (r.chance(0.6)) around(side, { shape: r.pick(['ball', 'dome']), color: r.pick([p.deep, p.accent]), size: r.range(0.16, 0.26) });
      break;
    }
    case 'arches': {
      podium = r.pick(['disc', 'steps', 'block']);
      gobo = r.pick(['none', 'window', 'leaves', 'none']);
      const x = r.range(-0.35, 0.35);
      if (r.chance(0.5)) {
        pieces.push({ shape: 'doorway', color: p.podium, size: r.range(1.25, 1.5), height: r.range(2.7, 3.1), x, z: -1.9 });
        if (r.chance(0.5)) pieces.push({ shape: 'arch', color: p.deep, size: 0.95, height: 2.3, x, z: -2.5 });
      } else {
        pieces.push({ shape: 'arch', color: p.deep, size: r.range(0.95, 1.2), height: r.range(2.3, 2.7), x: x - 0.45, z: -2.3 });
        pieces.push({ shape: 'arch', color: p.podium, size: r.range(0.7, 0.85), height: r.range(1.5, 1.8), x: x + 0.75, z: -1.75 });
      }
      around(side, { shape: r.pick(['stairs', 'ball', 'cylinder']), color: r.pick([p.podium, p.accent]), size: r.range(0.22, 0.3), height: r.range(0.35, 0.6) });
      if (r.chance(0.5)) around(otherSide, { shape: 'branch', color: p.pale, accent: p.leaf, size: 0.2, height: 1.5 });
      break;
    }
    case 'shapes': {
      podium = r.pick(['disc', 'block', 'steps', 'disc']);
      const spots = r.shuffle([back, otherBack, side, otherSide]);
      const shapes = r.shuffle(['ball', 'cylinder', 'cone', 'ring', 'cube', 'dome', 'stairs'] as const);
      const paint = r.shuffle(colors);
      const n = r.pick([3, 4]);
      for (let i = 0; i < n; i++) {
        const behind = Math.abs(spots[i]) < 80;
        around(spots[i], { shape: shapes[i], color: paint[i % 3], size: behind ? r.range(0.3, 0.42) : r.range(0.18, 0.28), height: behind ? r.range(0.8, 1.4) : r.range(0.3, 0.6) });
      }
      if (r.chance(0.55)) pieces.push({ shape: 'disc', color: p.accent, size: r.range(0.9, 1.2), x: r.range(-0.7, 0.7), z: -2.2, height: 0.95 });
      if (r.chance(0.5)) around(front, { shape: 'pearls', color: p.pale, size: 0.09 });
      break;
    }
    case 'nature': {
      podium = r.pick(['disc', 'block', 'disc', 'steps']);
      gobo = r.pick(['leaves', 'leaves', 'window']);
      around(back, { shape: 'branch', color: r.pick([p.pale, p.deep]), accent: p.leaf, size: r.range(0.2, 0.27), height: r.range(1.7, 2.2) });
      around(side, { shape: r.pick(['stone', 'cairn']), color: r.pick([p.pale, p.deep]), size: r.range(0.24, 0.32) });
      if (r.chance(0.7)) around(front, { shape: 'stone', color: p.deep, size: r.range(0.1, 0.15) });
      if (r.chance(0.4)) pieces.push({ shape: 'disc', color: p.podium, size: r.range(1, 1.25), x: -Math.sign(back) * 0.5, z: -2.2, height: 1.05 });
      break;
    }
    case 'drapes': {
      podium = r.pick(['column', 'disc', 'steps']);
      gobo = r.pick(['none', 'window', 'none']);
      pieces.push({ shape: 'curtain', color: r.chance(0.5) ? p.wall : p.deep, size: 9, height: 9, x: 0, z: -2.5, seed: r.next() * 1e6 });
      if (r.chance(0.6)) around(back, { shape: 'pillar', color: p.pale, size: r.range(0.26, 0.32), height: r.range(0.9, 1.7) });
      around(side, { shape: r.pick(['ball', 'pearls']), color: p.pale, size: r.range(0.12, 0.2) });
      if (r.chance(0.5)) around(front, { shape: 'pearls', color: r.pick([p.pale, p.accent]), size: 0.08 });
      break;
    }
    case 'clouds': {
      podium = r.pick(['disc', 'steps', 'disc']);
      const cloud = p.dark ? p.pale : '#fbfaf8';
      pieces.push({ shape: 'disc', color: r.pick([p.accent, p.pale]), size: r.range(0.8, 1.15), x: r.range(-0.6, 0.6), z: -2.4, height: r.range(1.5, 1.9) });
      around(back, { shape: 'cloud', color: cloud, size: r.range(0.5, 0.62) });
      around(otherSide, { shape: 'cloud', color: cloud, size: r.range(0.34, 0.44) });
      if (r.chance(0.6)) around(otherBack, { shape: 'cloud', color: cloud, size: r.range(0.42, 0.52) });
      break;
    }
  }

  return { wall: p.wall, floor: p.floor, gobo, podium: { style: podium, color: p.podium }, pieces };
}
