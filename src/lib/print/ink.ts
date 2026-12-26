import { adjustRgb, type ColorAdjust } from '../colorAdjust';

/** The paper the file is printed on; each has its own press profile. */
export type Paper = 'coated' | 'uncoated';

export const PAPERS: Record<Paper, { label: string; condition: string; info: string }> = {
  coated: { label: 'Coated', condition: 'FOGRA39', info: 'Coated FOGRA39 (ISO 12647-2:2004)' },
  uncoated: { label: 'Uncoated', condition: 'FOGRA47', info: 'Uncoated FOGRA47 (ISO 12647-2:2004)' },
};

/** Cyan, magenta, yellow and black, 0..1. */
export type Ink = [number, number, number, number];

const N = 33;
const CUBE = N * N * N;

/** Press colour tables made by tools/print/make_luts.py. */
export interface InkTables {
  ink: Uint8Array;
  paper: Uint8Array;
  grey: Uint8Array;
  greyPaper: Uint8Array;
}

const loading = new Map<Paper, Promise<InkTables>>();

export function parseTables(data: ArrayBuffer): InkTables {
  const at = [0, CUBE * 4, CUBE * 7, CUBE * 7 + 256, CUBE * 7 + 1024];
  if (data.byteLength !== at[4]) throw new Error('The press colour tables did not load.');
  const part = (i: number) => new Uint8Array(data, at[i], at[i + 1] - at[i]);
  return { ink: part(0), paper: part(1), grey: part(2), greyPaper: part(3) };
}

export function loadTables(paper: Paper, base = '/print/'): Promise<InkTables> {
  let job = loading.get(paper);
  if (!job) {
    job = fetch(`${base}${paper}.bin`)
      .then((res) => {
        if (!res.ok) throw new Error('The press colour tables did not load.');
        return res.arrayBuffer();
      })
      .then(parseTables);
    job.catch(() => loading.delete(paper));
    loading.set(paper, job);
  }
  return job;
}

/**
 * Reads a colour table between its grid points (tetrahedral interpolation, as colour engines do).
 * `r`, `g`, `b` are 0..255 and may be fractions; results are 0..255.
 */
function sample(table: Uint8Array, channels: number, r: number, g: number, b: number, out: Float64Array): void {
  let ri = r >> 3;
  let gi = g >> 3;
  let bi = b >> 3;
  if (ri > 31) ri = 31;
  if (gi > 31) gi = 31;
  if (bi > 31) bi = 31;
  // The last grid step is 7 wide (248 to 255), the others 8.
  const fr = (r - ri * 8) / (ri === 31 ? 7 : 8);
  const fg = (g - gi * 8) / (gi === 31 ? 7 : 8);
  const fb = (b - bi * 8) / (bi === 31 ? 7 : 8);
  const R = N * N * channels;
  const G = N * channels;
  const B = channels;
  const p0 = ri * R + gi * G + bi * B;
  const p3 = p0 + R + G + B;
  // Walk from the cell's dark corner to its light one, along the largest fraction first.
  let p1 = p0;
  let p2 = p3;
  let w1 = fr;
  let w2 = fg;
  let w3 = fb;
  if (fr >= fg) {
    if (fg >= fb) {
      p1 += R;
      p2 -= B;
    } else if (fr >= fb) {
      p1 += R;
      p2 -= G;
      w2 = fb;
      w3 = fg;
    } else {
      p1 += B;
      p2 -= G;
      w1 = fb;
      w2 = fr;
      w3 = fg;
    }
  } else if (fr >= fb) {
    p1 += G;
    p2 -= B;
    w1 = fg;
    w2 = fr;
  } else if (fg >= fb) {
    p1 += G;
    p2 -= R;
    w1 = fg;
    w2 = fb;
    w3 = fr;
  } else {
    p1 += B;
    p2 -= R;
    w1 = fb;
    w3 = fr;
  }
  const a = 1 - w1;
  const b1 = w1 - w2;
  const c = w2 - w3;
  for (let i = 0; i < channels; i++) {
    out[i] = a * table[p0 + i] + b1 * table[p1 + i] + c * table[p2 + i] + w3 * table[p3 + i];
  }
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export interface InkOptions {
  /** Print neutral greys and black with the black plate alone, so small text stays sharp. */
  blackOnly: boolean;
  /** The colour corrections made on the mockup, when they should be printed too. */
  adjust?: ColorAdjust | null;
}

/** Turns screen colours into ink for one paper. */
export class InkMixer {
  readonly blackOnly: boolean;
  private readonly tables: InkTables;
  private readonly adjust: ColorAdjust | null;
  private readonly tmp = new Float64Array(4);

  constructor(tables: InkTables, options: InkOptions) {
    this.tables = tables;
    this.blackOnly = options.blackOnly;
    this.adjust = options.adjust ? { ...options.adjust, cmykPreview: false } : null;
  }

  /** The colour after the user's own corrections, 0..1. */
  corrected(r: number, g: number, b: number): [number, number, number] {
    if (!this.adjust) return [clamp01(r), clamp01(g), clamp01(b)];
    return adjustRgb(clamp01(r), clamp01(g), clamp01(b), this.adjust);
  }

  isNeutral(r: number, g: number, b: number): boolean {
    const [x, y, z] = this.corrected(r, g, b);
    return Math.max(x, y, z) - Math.min(x, y, z) < 0.003;
  }

  /** Black ink for a neutral grey, 0..1. */
  black(grey: number): number {
    const v = clamp01(grey) * 255;
    const i = Math.min(254, Math.floor(v));
    const { grey: table } = this.tables;
    return (table[i] + (table[i + 1] - table[i]) * (v - i)) / 255;
  }

  /** Ink for a colour given as 0..1. `blackOnly` overrides the general setting. */
  mix(r: number, g: number, b: number, blackOnly = this.blackOnly): Ink {
    const [x, y, z] = this.corrected(r, g, b);
    if (blackOnly && Math.max(x, y, z) - Math.min(x, y, z) < 0.003) return [0, 0, 0, this.black(y)];
    const t = this.tmp;
    sample(this.tables.ink, 4, x * 255, y * 255, z * 255, t);
    return [t[0] / 255, t[1] / 255, t[2] / 255, t[3] / 255];
  }

  /**
   * Converts pixels to CMYK bytes. `step` is 3 for RGB or 4 for RGBA (alpha is skipped).
   * `neutralBlack` prints exactly neutral pixels with black ink alone.
   */
  pixels(src: Uint8Array | Uint8ClampedArray, step: 3 | 4, neutralBlack = false): Uint8Array {
    const count = Math.floor(src.length / step);
    const out = new Uint8Array(count * 4);
    const t = this.tmp;
    const { ink, grey } = this.tables;
    let last = -1;
    for (let i = 0, s = 0, d = 0; i < count; i++, s += step, d += 4) {
      let r = src[s];
      let g = src[s + 1];
      let b = src[s + 2];
      const key = (r << 16) | (g << 8) | b;
      if (key === last) {
        out[d] = out[d - 4];
        out[d + 1] = out[d - 3];
        out[d + 2] = out[d - 2];
        out[d + 3] = out[d - 1];
        continue;
      }
      last = key;
      if (this.adjust) {
        const c = adjustRgb(r / 255, g / 255, b / 255, this.adjust);
        r = c[0] * 255;
        g = c[1] * 255;
        b = c[2] * 255;
      }
      if (neutralBlack && Math.abs(r - g) < 0.6 && Math.abs(g - b) < 0.6) {
        out[d + 3] = grey[Math.round(g)];
        continue;
      }
      sample(ink, 4, r, g, b, t);
      out[d] = t[0] + 0.5;
      out[d + 1] = t[1] + 0.5;
      out[d + 2] = t[2] + 0.5;
      out[d + 3] = t[3] + 0.5;
    }
    return out;
  }
}

/**
 * Folds colour corrections, and the print preview when `tables` is given, into one RGB table, so
 * that a large texture needs a single look-up per pixel.
 */
export function colorCube(adjust: ColorAdjust, tables: InkTables | null): Uint8Array {
  const cube = new Uint8Array(CUBE * 3);
  const t = new Float64Array(3);
  const at = (i: number) => Math.min(i * 8, 255) / 255;
  for (let r = 0, o = 0; r < N; r++) {
    for (let g = 0; g < N; g++) {
      for (let b = 0; b < N; b++, o += 3) {
        const c = adjustRgb(at(r), at(g), at(b), adjust);
        for (let i = 0; i < 3; i++) t[i] = c[i] * 255;
        if (tables) sample(tables.paper, 3, t[0], t[1], t[2], t);
        for (let i = 0; i < 3; i++) cube[o + i] = Math.round(t[i]);
      }
    }
  }
  return cube;
}

/** Runs RGBA pixels from `from` up to `to` (byte offsets) through a table made by `colorCube`. */
export function applyCube(src: Uint8ClampedArray, out: Uint8ClampedArray, cube: Uint8Array, from: number, to: number): void {
  const t = new Float64Array(3);
  let last = -1;
  for (let i = from; i < to; i += 4) {
    const key = (src[i] << 16) | (src[i + 1] << 8) | src[i + 2];
    if (key !== last) {
      sample(cube, 3, src[i], src[i + 1], src[i + 2], t);
      last = key;
    }
    out[i] = t[0];
    out[i + 1] = t[1];
    out[i + 2] = t[2];
    out[i + 3] = src[i + 3];
  }
}

/**
 * Changes RGBA pixels in place to how they look once printed. With `blackOnly`, neutral pixels show
 * black ink alone, which is a little lighter than black made of four inks.
 */
export function proofPixels(data: Uint8ClampedArray, tables: InkTables, blackOnly = false): void {
  const t = new Float64Array(4);
  let last = -1;
  for (let i = 0; i < data.length; i += 4) {
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    if (key === last) {
      data[i] = data[i - 4];
      data[i + 1] = data[i - 3];
      data[i + 2] = data[i - 2];
      continue;
    }
    last = key;
    if (blackOnly && data[i] === data[i + 1] && data[i + 1] === data[i + 2]) {
      const grey = data[i] * 3;
      data[i] = tables.greyPaper[grey];
      data[i + 1] = tables.greyPaper[grey + 1];
      data[i + 2] = tables.greyPaper[grey + 2];
      continue;
    }
    sample(tables.paper, 3, data[i], data[i + 1], data[i + 2], t);
    data[i] = t[0];
    data[i + 1] = t[1];
    data[i + 2] = t[2];
  }
}
