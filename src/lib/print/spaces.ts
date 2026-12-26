import { PDFArray, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFString, type PDFContext, type PDFObject } from 'pdf-lib';
import { decodeStream, name, nameText, num } from './streams';

/** A colour space, reduced to what the converter needs to know. */
export type Space =
  | { kind: 'gray' }
  | { kind: 'rgb'; toSrgb: ((r: number, g: number, b: number) => [number, number, number]) | null }
  | { kind: 'cmyk' }
  | { kind: 'lab'; white: number[]; range: number[] }
  | { kind: 'indexed'; base: Space; high: number; table: Uint8Array }
  | { kind: 'spot'; count: number }
  | { kind: 'pattern'; base: Space | null };

export const GRAY: Space = { kind: 'gray' };
export const RGB: Space = { kind: 'rgb', toSrgb: null };
export const CMYK: Space = { kind: 'cmyk' };

const SIMPLE: Record<string, Space> = {
  DeviceGray: GRAY,
  G: GRAY,
  CalGray: GRAY,
  DeviceRGB: RGB,
  RGB,
  CalRGB: RGB,
  DeviceCMYK: CMYK,
  CMYK,
  Pattern: { kind: 'pattern', base: null },
};

export const channels = (s: Space): number =>
  s.kind === 'rgb' || s.kind === 'lab' ? 3 : s.kind === 'cmyk' ? 4 : s.kind === 'spot' ? s.count : 1;

/** Whether colours in this space must be turned into ink. */
export const needsInk = (s: Space): boolean =>
  s.kind === 'rgb' || s.kind === 'lab' || s.kind === 'gray' || (s.kind === 'indexed' && needsInk(s.base));

export async function readSpace(ctx: PDFContext, ref: PDFObject | undefined, named?: (n: string) => PDFObject | undefined): Promise<Space> {
  const obj = ctx.lookup(ref);
  if (obj instanceof PDFName) {
    const text = nameText(obj);
    if (SIMPLE[text]) return SIMPLE[text];
    const found = named?.(text);
    if (found) return readSpace(ctx, found);
    throw new Error(`The colour space "${text}" is not defined in this file.`);
  }
  if (!(obj instanceof PDFArray)) return GRAY;
  const kind = nameText(obj.lookup(0) as PDFName);
  if (kind === 'ICCBased') {
    const stream = obj.lookup(1) as PDFRawStream;
    const n = num(stream.dict, 'N', 3);
    if (n === 1) return GRAY;
    if (n === 4) return CMYK;
    return { kind: 'rgb', toSrgb: await profileToSrgb(ctx, stream) };
  }
  if (kind === 'Lab') {
    const dict = obj.lookup(1) as never as { lookup(n: PDFName): PDFObject | undefined };
    const list = (key: string, fallback: number[]) => {
      const a = dict.lookup(name(key));
      return a instanceof PDFArray ? a.asArray().map((v) => (ctx.lookup(v) as PDFNumber).asNumber()) : fallback;
    };
    return { kind: 'lab', white: list('WhitePoint', [0.9642, 1, 0.8249]), range: list('Range', [-100, 100, -100, 100]) };
  }
  if (kind === 'Indexed' || kind === 'I') {
    const base = await readSpace(ctx, obj.get(1), named);
    const high = (obj.lookup(2) as PDFNumber).asNumber();
    const t = obj.lookup(3);
    let table: Uint8Array = new Uint8Array();
    if (t instanceof PDFRawStream) table = (await decodeStream(ctx, t)).data;
    else if (t instanceof PDFString || t instanceof PDFHexString) table = t.asBytes();
    return { kind: 'indexed', base, high, table };
  }
  if (kind === 'Separation') return { kind: 'spot', count: 1 };
  if (kind === 'DeviceN') return { kind: 'spot', count: (obj.lookup(1) as PDFArray).size() };
  if (kind === 'Pattern') return { kind: 'pattern', base: obj.size() > 1 ? await readSpace(ctx, obj.get(1), named) : null };
  return SIMPLE[kind] ?? GRAY;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** D50 XYZ (as stored in profiles) to linear sRGB. */
const TO_SRGB = [3.1338561, -1.6168667, -0.4906146, -0.9787684, 1.9161415, 0.033454, 0.0719453, -0.2289914, 1.4052427];

/** Sees whether an RGB profile (Display P3, Adobe RGB) differs from sRGB, and converts from it if so. */
async function profileToSrgb(ctx: PDFContext, stream: PDFRawStream): Promise<((r: number, g: number, b: number) => [number, number, number]) | null> {
  let data: Uint8Array;
  try {
    data = (await decodeStream(ctx, stream)).data;
  } catch {
    return null;
  }
  if (data.length < 132) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tags = view.getUint32(128);
  const find = (tag: string) => {
    for (let i = 0; i < tags && 144 + i * 12 <= data.length; i++) {
      const o = 132 + i * 12;
      if (String.fromCharCode(...data.subarray(o, o + 4)) === tag) return view.getUint32(o + 4);
    }
    return -1;
  };
  const m = new Array<number>(9);
  for (const [i, tag] of ['rXYZ', 'gXYZ', 'bXYZ'].entries()) {
    const o = find(tag);
    if (o < 0 || o + 20 > data.length) return null;
    for (let j = 0; j < 3; j++) m[j * 3 + i] = view.getInt32(o + 8 + j * 4) / 65536;
  }
  const mul = (row: number, col: number) =>
    TO_SRGB[row * 3] * m[col] + TO_SRGB[row * 3 + 1] * m[3 + col] + TO_SRGB[row * 3 + 2] * m[6 + col];
  const t = Array.from({ length: 9 }, (_, i) => mul(Math.floor(i / 3), i % 3));
  if (t.every((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) < 0.02)) return null;
  return (r, g, b) => {
    const [x, y, z] = [toLinear(clamp01(r)), toLinear(clamp01(g)), toLinear(clamp01(b))];
    const at = (i: number) => clamp01(fromLinear(clamp01(t[i] * x + t[i + 1] * y + t[i + 2] * z)));
    return [at(0), at(3), at(6)];
  };
}

/** Any convertible colour as sRGB, 0..1. */
export function toRgb(space: Space, v: number[]): [number, number, number] {
  if (space.kind === 'gray') return [v[0], v[0], v[0]];
  if (space.kind === 'rgb') return space.toSrgb ? space.toSrgb(v[0], v[1], v[2]) : [clamp01(v[0]), clamp01(v[1]), clamp01(v[2])];
  if (space.kind === 'lab') {
    const fy = (v[0] + 16) / 116;
    const back = (f: number) => (f > 6 / 29 ? f ** 3 : (f - 4 / 29) * (108 / 841));
    const xyz = [back(fy + v[1] / 500) * 0.9642, back(fy), back(fy - v[2] / 200) * 0.8249];
    const at = (i: number) => clamp01(fromLinear(clamp01(TO_SRGB[i] * xyz[0] + TO_SRGB[i + 1] * xyz[1] + TO_SRGB[i + 2] * xyz[2])));
    return [at(0), at(3), at(6)];
  }
  if (space.kind === 'indexed') {
    const n = channels(space.base);
    const i = Math.min(space.high, Math.max(0, Math.round(v[0]))) * n;
    return toRgb(space.base, Array.from({ length: n }, (_, j) => unscale(space.base, j, (space.table[i + j] ?? 0) / 255)));
  }
  throw new Error('This colour space cannot be converted.');
}

/** A 0..1 sample as a value in the space's own range. */
export function unscale(space: Space, channel: number, v: number): number {
  if (space.kind !== 'lab') return v;
  if (channel === 0) return v * 100;
  const lo = space.range[(channel - 1) * 2];
  return lo + v * (space.range[(channel - 1) * 2 + 1] - lo);
}
