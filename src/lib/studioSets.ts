import * as THREE from 'three';
import type { RoomId, SurfaceId } from './rooms';

/**
 * Studio sets: the room, podium and props around a product, described as plain data.
 * `generateSet` composes a new one from a seed, so the same seed always gives the same set.
 *
 * Distances are in units of the product's radius, so a set fits a lip balm as well as a shipping box.
 */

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
  | 'pearls'
  | 'pillar';

/** A material, in its own color or painted. */
export interface Paint {
  surface: SurfaceId;
  color?: string;
  /** 0 shows the surface as it is, 1 only its color. */
  calm?: number;
}

export interface Piece {
  shape: PieceShape;
  paint: Paint;
  /** Leaves of a branch. */
  leaf?: string;
  /** Glazed or polished instead of matte. */
  shiny?: boolean;
  /** Half width. */
  size: number;
  height?: number;
  /** Around the podium: 0 is behind it, 90 to the right, 180 in front. */
  angle: number;
  /** Free space between the podium and the piece. */
  gap: number;
  seed?: number;
}

export interface StudioSet {
  room: RoomId;
  wall: Paint;
  floor: Paint;
  podium: { style: PodiumStyle; paint: Paint };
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

export type SetTheme = RoomId;

export const SET_THEMES: { id: SetTheme; label: string }[] = [
  { id: 'window', label: 'Window' },
  { id: 'leaves', label: 'Garden' },
  { id: 'arches', label: 'Arches' },
  { id: 'curtain', label: 'Drapes' },
  { id: 'steps', label: 'Stairs' },
  { id: 'plinths', label: 'Plinths' },
  { id: 'slats', label: 'Slats' },
  { id: 'studio', label: 'Studio' },
  { id: 'table', label: 'Tabletop' },
];

/** Places around the podium, far enough apart that pieces never touch. */
const BACK_SPOTS = [-60, 46] as const;
const SIDE_SPOTS = [-108, 94] as const;
const FRONT_SPOTS = [-152, 136] as const;

/** Stone and wood that suit a light or a dark color. */
const LIGHT_FLOORS: SurfaceId[] = ['travertine', 'marble', 'wood', 'terrazzo', 'concrete'];
const DARK_FLOORS: SurfaceId[] = ['slate', 'walnut'];
const LIGHT_STONE: SurfaceId[] = ['travertine', 'marble', 'concrete', 'terrazzo'];

/** A colored table against a wall in a light tint of the same color, as in shop photos. */
export function tableSet(base: string, surface: SurfaceId = 'plaster', tint = 0.24): StudioSet {
  const [l, c, h] = toLch(base);
  const dark = l < 0.42;
  return {
    room: 'table',
    wall: { surface: 'plaster', calm: 0.72, color: dark ? toHex([l + 0.12, c * 0.8, h]) : toHex([Math.min(0.9, l + 0.2), c * tint, h]) },
    floor: { surface, color: base, calm: 0.25 },
    podium: { style: 'none', paint: { surface: 'plaster' } },
    pieces: [],
  };
}

export function generateSet(theme: SetTheme, base: string, seed: number): StudioSet {
  const r = new Random(seed);
  if (theme === 'table') {
    // The offered tones are pale; a table needs a fuller one to stand out from its wall.
    const [l, c, h] = toLch(base);
    const full = l < 0.5 ? base : toHex([Math.min(l, 0.8) - r.range(0.02, 0.14), c < 0.02 ? c : Math.min(Math.max(c * 1.8, 0.09), 0.17), h + r.range(-8, 8)]);
    return tableSet(full, r.pick(['plaster', 'concrete', 'plaster']), r.range(0.16, 0.42));
  }
  const p = makePalette(base, r);
  const painted = (color: string, surface: SurfaceId = 'plaster'): Paint => ({ surface, color });
  const natural = (surface: SurfaceId): Paint => ({ surface });

  const wall: Paint =
    theme === 'curtain'
      ? painted(p.wall, 'linen')
      : theme === 'slats'
        ? r.chance(0.6)
          ? natural(p.dark ? 'walnut' : 'wood')
          : painted(p.wall)
        : painted(p.wall, theme !== 'studio' && r.chance(0.25) ? 'concrete' : 'plaster');
  const floor: Paint =
    theme === 'studio'
      ? painted(p.wall)
      : r.chance(0.45)
        ? painted(p.floor, r.pick(['plaster', 'concrete', 'tiles'] as const))
        : natural(r.pick(p.dark ? DARK_FLOORS : LIGHT_FLOORS));

  // The podium is never the same stone as the floor, or it would vanish into it.
  const stone = r.shuffle(p.dark ? (['slate', 'concrete', 'walnut'] as SurfaceId[]) : LIGHT_STONE).find((s) => s !== floor.surface || floor.color)!;
  const style: PodiumStyle = r.pick(['disc', 'block', 'disc', 'steps', 'column']);
  const podium = { style, paint: r.chance(0.65) ? natural(stone) : painted(p.podium) };

  const pieces: Piece[] = [];
  const around = (spot: number, piece: Omit<Piece, 'angle' | 'gap'>) =>
    pieces.push({ ...piece, angle: spot + r.range(-8, 8), gap: r.range(0.12, 0.32), seed: Math.floor(r.next() * 1e6) });
  const [back, otherBack] = r.shuffle(BACK_SPOTS);
  const [side] = r.shuffle(SIDE_SPOTS);
  const [front] = r.shuffle(FRONT_SPOTS);
  const solids = r.shuffle(['ball', 'cylinder', 'cube', 'dome', 'cone', 'ring', 'pillar'] as const);
  const paints = r.shuffle([painted(p.deep), painted(p.accent), natural(stone), painted(p.pale)]);
  const vase: Omit<Piece, 'angle' | 'gap'> = { shape: 'branch', paint: painted(r.pick([p.pale, p.deep])), leaf: p.leaf, shiny: r.chance(0.5), size: r.range(0.2, 0.27), height: r.range(1.6, 2.2) };

  // Calm sets: at most three or four things, of different heights.
  if (r.chance(theme === 'leaves' || theme === 'window' ? 0.65 : 0.45)) around(back, vase);
  else around(back, { shape: r.pick(['cylinder', 'cube', 'pillar']), paint: paints[0], size: r.range(0.26, 0.36), height: r.range(0.7, 1.4) });
  if (r.chance(0.35)) around(otherBack, { shape: solids[0], paint: paints[1], size: r.range(0.22, 0.32), height: r.range(0.5, 1) });
  if (r.chance(0.75)) {
    if (theme === 'leaves' || r.chance(0.3)) around(side, { shape: r.pick(['stone', 'cairn']), paint: natural(p.dark ? 'slate' : r.pick(['travertine', 'concrete'])), size: r.range(0.2, 0.3) });
    else around(side, { shape: solids[1], paint: paints[2], shiny: r.chance(0.4), size: r.range(0.16, 0.26), height: r.range(0.3, 0.6) });
  }
  if (r.chance(0.45)) {
    if (r.chance(0.5)) around(front, { shape: 'pearls', paint: painted(p.pale), shiny: true, size: r.range(0.07, 0.1) });
    else around(front, { shape: 'stone', paint: natural('travertine'), size: r.range(0.1, 0.15) });
  }

  return { room: theme, wall, floor, podium, pieces };
}
