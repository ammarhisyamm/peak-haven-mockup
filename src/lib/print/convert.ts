import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  type PDFContext,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib';
import { join, rewriteContent, type Operand } from './content';
import { dictOf, numbers, readFunction, type Fn } from './functions';
import { InkMixer, PAPERS, type Paper } from './ink';
import { encodeCmykJpeg } from './jpeg';
import { decodeStream, deflate, name, nameText, num, packStream } from './streams';
import { channels, needsInk, readSpace, toRgb, unscale, type Space } from './spaces';

export const MM = 72 / 25.4;

export interface PrintLayout {
  /** Size change, 1 keeps the file's own size. */
  scale: number;
  /** Bleed that is already part of the design, in mm. */
  bleed: number;
  cropMarks: boolean;
}

export interface PrintReport {
  pages: number;
  /** Finished page size in mm, bleed and marks included. */
  size: [number, number];
  colors: number;
  images: number;
  gradients: number;
  /** Blend modes that can look different in ink. */
  blends: string[];
  /** Fonts the file mentions but does not contain. */
  missingFonts: string[];
  spotColors: boolean;
  /** Left-over screen colours; should be 0. */
  rgbLeft: number;
}

/** The file holds something that only the flattened route can handle. */
export class NeedsFlatten extends Error {}

/** `ink` turns colours into CMYK, `mask` turns the inside of soft masks into plain grey. */
type Mode = 'ink' | 'mask';

const fmt = (v: number) => {
  const s = v.toFixed(4).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};
const luminance = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;

/** Blend modes that give the same kind of result whether they mix light or ink. */
const SAFE_BLENDS = new Set(['Normal', 'Compatible', 'Multiply', 'Darken']);

/** Unpacked pictures above this size are stored as high-quality JPEG instead. */
const LOSSLESS_LIMIT = 12e6;

class Converter {
  readonly report = { colors: new Set<string>(), images: 0, gradients: 0, blends: new Set<string>(), spot: false, transparent: false };
  private readonly ctx: PDFContext;
  private readonly mixer: InkMixer;
  private readonly done = new Map<string, PDFRef>();

  constructor(ctx: PDFContext, mixer: InkMixer) {
    this.ctx = ctx;
    this.mixer = mixer;
  }

  /* ---------------- Plumbing ---------------- */

  /** Converts an object once per mode and gives back what to refer to instead. */
  private async once(
    kind: string,
    mode: Mode,
    obj: PDFObject | undefined,
    make: (value: PDFObject) => Promise<PDFObject>,
  ): Promise<PDFObject | undefined> {
    if (!(obj instanceof PDFRef)) return obj === undefined ? undefined : make(obj);
    const key = `${kind} ${mode} ${obj.toString()}`;
    const known = this.done.get(key);
    if (known) return known;
    const value = this.ctx.lookup(obj);
    if (value === undefined) return obj;
    const ref = this.ctx.nextRef();
    this.done.set(key, ref);
    this.ctx.assign(ref, await make(value));
    return ref;
  }

  private async eachIn(dict: PDFDict | undefined, make: (value: PDFObject, key: PDFName) => Promise<PDFObject | undefined>): Promise<PDFDict> {
    const out = this.ctx.obj({}) as PDFDict;
    for (const [key, value] of dict?.entries() ?? []) {
      const next = await make(value, key);
      if (next) out.set(key, next);
    }
    return out;
  }

  private target(mode: Mode): PDFName {
    return name(mode === 'ink' ? 'DeviceCMYK' : 'DeviceGray');
  }

  /** A colour in the target space. */
  private color(space: Space, v: number[], mode: Mode, blackOnly = this.mixer.blackOnly): number[] {
    const [r, g, b] = toRgb(space, v);
    if (mode === 'mask') return [luminance(r, g, b)];
    this.report.colors.add(`${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}`);
    return this.mixer.mix(r, g, b, blackOnly);
  }

  /** Whether a space changes in this mode; masks keep greys as they are. */
  private changes(space: Space, mode: Mode): boolean {
    return needsInk(space) && !(mode === 'mask' && space.kind === 'gray');
  }

  /* ---------------- Resources ---------------- */

  async resources(res: PDFDict | undefined, mode: Mode): Promise<PDFDict> {
    const out = res ? res.clone(this.ctx) : (this.ctx.obj({}) as PDFDict);
    const sub = (key: string) => res?.lookup(name(key)) as PDFDict | undefined;
    if (sub('ColorSpace')) {
      out.set(
        name('ColorSpace'),
        await this.eachIn(sub('ColorSpace'), async (value, key) => {
          if (/^Default(RGB|Gray|CMYK)$/.test(nameText(key))) return undefined;
          return this.spaceObject(value, await this.space(value, res), mode);
        }),
      );
    }
    if (sub('ExtGState')) {
      out.set(name('ExtGState'), await this.eachIn(sub('ExtGState'), (v) => this.once('state', mode, v, (o) => this.graphicsState(o as PDFDict, mode))));
    }
    if (sub('XObject')) {
      out.set(name('XObject'), await this.eachIn(sub('XObject'), (v) => this.xobject(v, mode, res)));
    }
    if (sub('Shading')) {
      out.set(name('Shading'), await this.eachIn(sub('Shading'), (v) => this.once('shading', mode, v, (o) => this.shading(o, mode, res))));
    }
    if (sub('Pattern')) {
      out.set(name('Pattern'), await this.eachIn(sub('Pattern'), (v) => this.once('pattern', mode, v, (o) => this.pattern(o, mode, res))));
    }
    if (sub('Font')) {
      out.set(name('Font'), await this.eachIn(sub('Font'), (v) => this.font(v, mode, res)));
    }
    return out;
  }

  private space(obj: PDFObject | undefined, res: PDFDict | undefined): Promise<Space> {
    const spaces = res?.lookup(name('ColorSpace'));
    return readSpace(this.ctx, obj, (n) => (spaces instanceof PDFDict ? spaces.get(name(n)) : undefined));
  }

  private spaceObject(original: PDFObject, space: Space, mode: Mode): PDFObject {
    if (space.kind === 'spot') this.report.spot = true;
    if (space.kind === 'pattern') {
      if (!space.base || !this.changes(space.base, mode)) return original;
      return this.ctx.obj([name('Pattern'), this.target(mode)]);
    }
    if (!this.changes(space, mode)) return original;
    if (space.kind !== 'indexed') return this.target(mode);
    const n = channels(space.base);
    const count = Math.min(space.high + 1, Math.floor(space.table.length / n));
    let hex = '';
    for (let i = 0; i < count; i++) {
      const v = Array.from({ length: n }, (_, j) => unscale(space.base, j, space.table[i * n + j] / 255));
      for (const c of this.color(space.base, v, mode, false)) hex += Math.round(c * 255).toString(16).padStart(2, '0');
    }
    return this.ctx.obj([name('Indexed'), this.target(mode), PDFNumber.of(Math.max(0, count - 1)), PDFHexString.of(hex)]);
  }

  private async graphicsState(state: PDFDict, mode: Mode): Promise<PDFObject> {
    const out = state.clone(this.ctx);
    if (num(state, 'ca', 1) < 1 || num(state, 'CA', 1) < 1) this.report.transparent = true;
    const blend = state.lookup(name('BM'));
    const first = blend instanceof PDFArray ? blend.lookup(0) : blend;
    if (first instanceof PDFName) {
      const text = nameText(first);
      if (text !== 'Normal' && text !== 'Compatible') this.report.transparent = true;
      if (!SAFE_BLENDS.has(text) && mode === 'ink') this.report.blends.add(text);
    }
    const mask = state.lookup(name('SMask'));
    if (mask instanceof PDFDict) {
      this.report.transparent = true;
      const next = mask.clone(this.ctx);
      const group = dictOf(mask.lookup(name('G')))?.lookup(name('Group'));
      const cs = group instanceof PDFDict ? group.get(name('CS')) : undefined;
      const backdrop = numbers(this.ctx, mask.get(name('BC')));
      if (backdrop && cs) {
        const space = await readSpace(this.ctx, cs);
        if (this.changes(space, 'mask')) next.set(name('BC'), this.ctx.obj(this.color(space, backdrop, 'mask')));
      }
      const form = await this.xobject(mask.get(name('G')), 'mask', undefined);
      if (form) next.set(name('G'), form);
      out.set(name('SMask'), next);
    }
    return out;
  }

  private async font(ref: PDFObject, mode: Mode, res: PDFDict | undefined): Promise<PDFObject | undefined> {
    const font = this.ctx.lookup(ref);
    if (!(font instanceof PDFDict)) return ref;
    const subtype = font.lookup(name('Subtype'));
    if (!(subtype instanceof PDFName) || nameText(subtype) !== 'Type3') return ref;
    return this.once('font', mode, ref, async (o) => {
      const f = o as PDFDict;
      const out = f.clone(this.ctx);
      const own = (f.lookup(name('Resources')) as PDFDict | undefined) ?? res;
      const next = await this.resources(own, mode);
      const glyphs = f.lookup(name('CharProcs')) as PDFDict | undefined;
      out.set(
        name('CharProcs'),
        await this.eachIn(glyphs, async (value) => {
          const stream = this.ctx.lookup(value);
          if (!(stream instanceof PDFRawStream)) return value;
          const { data } = await decodeStream(this.ctx, stream);
          return this.ctx.register(await packStream(this.ctx, await this.content(data, own, next, mode), stream.dict.clone(this.ctx)));
        }),
      );
      out.set(name('Resources'), next);
      return out;
    });
  }

  private async pattern(obj: PDFObject, mode: Mode, res: PDFDict | undefined): Promise<PDFObject> {
    if (obj instanceof PDFRawStream) return this.drawing(obj, mode, res);
    if (!(obj instanceof PDFDict)) return obj;
    const out = obj.clone(this.ctx);
    const shading = await this.once('shading', mode, obj.get(name('Shading')), (o) => this.shading(o, mode, res));
    if (shading) out.set(name('Shading'), shading);
    const state = await this.once('state', mode, obj.get(name('ExtGState')), (o) => this.graphicsState(o as PDFDict, mode));
    if (state) out.set(name('ExtGState'), state);
    return out;
  }

  private xobject(ref: PDFObject | undefined, mode: Mode, res: PDFDict | undefined): Promise<PDFObject | undefined> {
    return this.once('xobject', mode, ref, async (obj) => {
      if (!(obj instanceof PDFRawStream)) return obj;
      const subtype = obj.dict.lookup(name('Subtype'));
      if (subtype instanceof PDFName && nameText(subtype) === 'Image') return this.image(obj, mode, res);
      return this.drawing(obj, mode, res);
    });
  }

  /** A form or tiling pattern: a drawing with its own resources. */
  private async drawing(obj: PDFRawStream, mode: Mode, parent: PDFDict | undefined): Promise<PDFObject> {
    const own = (obj.dict.lookup(name('Resources')) as PDFDict | undefined) ?? parent;
    const next = await this.resources(own, mode);
    const { data } = await decodeStream(this.ctx, obj);
    const content = await this.content(data, own, next, mode);
    const dict = obj.dict.clone(this.ctx);
    dict.set(name('Resources'), next);
    dict.delete(name('PieceInfo'));
    dict.delete(name('Metadata'));
    this.group(dict, mode);
    return packStream(this.ctx, content, dict);
  }

  group(dict: PDFDict, mode: Mode): void {
    const group = dict.lookup(name('Group'));
    if (!(group instanceof PDFDict)) return;
    const next = group.clone(this.ctx);
    if (group.has(name('CS'))) next.set(name('CS'), this.target(mode));
    dict.set(name('Group'), next);
  }

  /* ---------------- Drawing instructions ---------------- */

  /** Converts the colours in drawing instructions. `next` is the already converted `res`. */
  async content(data: Uint8Array, res: PDFDict | undefined, next: PDFDict, mode: Mode): Promise<Uint8Array> {
    const gray = await readSpace(this.ctx, name('DeviceGray'));
    let fill: Space = gray;
    let stroke: Space = gray;
    const stack: [Space, Space][] = [];
    const values = (operands: Operand[]) => operands.flatMap((o) => (o.type === 'number' ? [o.value] : []));
    const write = (v: number[], stroking: boolean) => {
      const op = mode === 'ink' ? 'k' : 'g';
      return `${v.map(fmt).join(' ')} ${stroking ? op.toUpperCase() : op}`;
    };
    const known = new Map<string, Space>();

    return rewriteContent(data, async (op, operands, image) => {
      switch (op) {
        case 'q':
          stack.push([fill, stroke]);
          return null;
        case 'Q':
          [fill, stroke] = stack.pop() ?? [fill, stroke];
          return null;
        case 'rg':
        case 'RG':
        case 'g':
        case 'G': {
          const stroking = op === 'RG' || op === 'G';
          const space = await readSpace(this.ctx, name(op.length === 2 ? 'DeviceRGB' : 'DeviceGray'));
          if (stroking) stroke = space;
          else fill = space;
          const v = values(operands);
          if (v.length !== channels(space) || !this.changes(space, mode)) return null;
          return write(this.color(space, v, mode), stroking);
        }
        case 'k':
        case 'K': {
          const space = await readSpace(this.ctx, name('DeviceCMYK'));
          if (op === 'K') stroke = space;
          else fill = space;
          return null;
        }
        case 'cs':
        case 'CS': {
          const last = operands[operands.length - 1];
          if (last?.type !== 'name') return null;
          let space = known.get(last.value);
          if (!space) {
            space = await this.space(name(last.value), res);
            known.set(last.value, space);
          }
          if (op === 'CS') stroke = space;
          else fill = space;
          const device = /^(DeviceRGB|DeviceGray|CalRGB|CalGray|RGB|G)$/.test(last.value);
          return device && this.changes(space, mode) ? `/${nameText(this.target(mode))} ${op}` : null;
        }
        case 'sc':
        case 'scn':
        case 'SC':
        case 'SCN': {
          const space = op[0] === 'S' ? stroke : fill;
          const v = values(operands);
          const last = operands[operands.length - 1];
          if (space.kind === 'pattern') {
            if (!space.base || !v.length || last?.type !== 'name' || !this.changes(space.base, mode)) return null;
            return `${this.color(space.base, v, mode).map(fmt).join(' ')} /${last.value} ${op}`;
          }
          if (space.kind === 'indexed' || !this.changes(space, mode) || v.length !== channels(space)) return null;
          return `${this.color(space, v, mode).map(fmt).join(' ')} ${op}`;
        }
        case 'BI':
          return image && this.inline(image.dict, image.data, res, next, mode);
        default:
          return null;
      }
    });
  }

  /** Moves a picture written inside the drawing into the resources, converted. */
  private async inline(text: string, data: Uint8Array, res: PDFDict | undefined, next: PDFDict, mode: Mode): Promise<string | null> {
    const LONG: Record<string, string> = {
      BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width',
    };
    // A small file around the dictionary lets the PDF reader parse it.
    const holder = await PDFDocument.load(
      new TextEncoder().encode(`%PDF-1.4\n1 0 obj\n<<${text}>>\nendobj\n2 0 obj\n<</Type/Catalog/Pages 3 0 R>>\nendobj\n3 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\ntrailer\n<</Root 2 0 R>>\n`),
      { updateMetadata: false },
    );
    const parsed = holder.context.lookup(PDFRef.of(1)) as PDFDict;
    const dict = this.ctx.obj({}) as PDFDict;
    dict.set(name('Type'), name('XObject'));
    dict.set(name('Subtype'), name('Image'));
    for (const [key, value] of parsed.entries()) dict.set(name(LONG[nameText(key)] ?? nameText(key)), value);
    if (dict.lookup(name('ImageMask')) === PDFBool.True) return null;
    const picture = await this.image(PDFRawStream.of(dict, data), mode, res);
    let list = next.lookup(name('XObject')) as PDFDict | undefined;
    if (!list) {
      list = this.ctx.obj({}) as PDFDict;
      next.set(name('XObject'), list);
    }
    let i = 1;
    while (list.has(name(`Inline${i}`))) i++;
    list.set(name(`Inline${i}`), this.ctx.register(picture));
    return `/Inline${i} Do`;
  }

  /* ---------------- Pictures ---------------- */

  private async image(obj: PDFRawStream, mode: Mode, res: PDFDict | undefined): Promise<PDFObject> {
    const { dict } = obj;
    if (dict.lookup(name('ImageMask')) === PDFBool.True) return obj;
    if (dict.has(name('SMask'))) this.report.transparent = true;
    const width = num(dict, 'Width', 0);
    const height = num(dict, 'Height', 0);
    const filterCheck = await decodeStream(this.ctx, obj);
    if (filterCheck.codec === 'JPXDecode') throw new NeedsFlatten('This file has JPEG 2000 pictures.');
    const space = await this.space(dict.get(name('ColorSpace')), res);
    if (space.kind === 'spot') this.report.spot = true;
    if (!this.changes(space, mode)) return obj;
    this.report.images++;
    const out = dict.clone(this.ctx);
    out.delete(name('Alternates'));
    out.delete(name('Intent'));
    out.delete(name('Metadata'));

    if (space.kind === 'indexed' && !filterCheck.codec) {
      out.set(name('ColorSpace'), this.spaceObject(dict.get(name('ColorSpace'))!, space, mode));
      return PDFRawStream.of(out, obj.contents);
    }
    if (filterCheck.codec && filterCheck.codec !== 'DCTDecode') return obj;

    const n = channels(space);
    const count = width * height;
    let samples: Uint8Array | Uint8ClampedArray;
    let step = n;
    const photo = filterCheck.codec === 'DCTDecode';
    if (photo) {
      const parts = jpegChannels(filterCheck.data);
      if (parts === 4) return obj;
      if (parts === 1 && mode === 'ink' && this.mixer.blackOnly) return obj;
      samples = await decodePicture(filterCheck.data, width, height);
      step = 4;
    } else samples = unpack(filterCheck.data, width, height, n, num(dict, 'BitsPerComponent', 8));

    const decode = numbers(this.ctx, dict.get(name('Decode')));
    if (decode && space.kind !== 'lab') {
      for (let c = 0; c < n; c++) {
        const [lo, hi] = [decode[c * 2] ?? 0, decode[c * 2 + 1] ?? 1];
        if (lo === 0 && hi === 1) continue;
        for (let i = c; i < samples.length; i += step) samples[i] = Math.min(255, Math.max(0, Math.round((lo + (samples[i] / 255) * (hi - lo)) * 255)));
      }
      if (n === 1 && step === 4) for (let i = 0; i < samples.length; i += 4) samples[i + 1] = samples[i + 2] = samples[i];
    }

    // Pictures can make one exact colour see-through; that has to be read before the colour changes.
    const key = numbers(this.ctx, dict.get(name('Mask')));
    if (key && key.length === n * 2) {
      const top = 2 ** num(dict, 'BitsPerComponent', 8) - 1;
      const alpha = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        let hit = true;
        for (let c = 0; c < n && hit; c++) {
          const v = Math.round((samples[i * step + c] / 255) * top);
          hit = v >= key[c * 2] && v <= key[c * 2 + 1];
        }
        alpha[i] = hit ? 0 : 255;
      }
      out.delete(name('Mask'));
      out.set(name('SMask'), this.ctx.register(await this.picture(alpha, width, height, 1, this.ctx.obj({}) as PDFDict, false)));
    }

    // Pixels that sit against a background colour keep it in the mask's Matte entry.
    const soft = dict.lookup(name('SMask'));
    const matte = soft instanceof PDFRawStream ? numbers(this.ctx, soft.dict.get(name('Matte'))) : null;
    if (soft instanceof PDFRawStream && matte && matte.length === n) {
      const next = soft.dict.clone(this.ctx);
      next.set(name('Matte'), this.ctx.obj(this.color(space, matte, mode, false)));
      out.set(name('SMask'), this.ctx.register(PDFRawStream.of(next, soft.contents)));
    }

    if (space.kind === 'gray' && this.mixer.blackOnly) {
      const grey = new Uint8Array(count);
      const curve = Uint8Array.from({ length: 256 }, (_, i) => 255 - Math.round(this.mixer.mix(i / 255, i / 255, i / 255, true)[3] * 255));
      for (let i = 0; i < count; i++) grey[i] = curve[samples[i * step]];
      return this.picture(grey, width, height, 1, out, photo);
    }

    let rgb: Uint8Array | Uint8ClampedArray = samples;
    let rgbStep: 3 | 4 = step === 4 ? 4 : 3;
    if (space.kind !== 'rgb' || space.toSrgb) {
      // Greys, Lab and other RGB spaces go through sRGB first.
      rgb = new Uint8Array(count * 3);
      rgbStep = 3;
      const v = new Array<number>(n);
      let last = -1;
      for (let i = 0; i < count; i++) {
        let id = 0;
        for (let c = 0; c < n; c++) id = id * 256 + samples[i * step + c];
        if (id === last) {
          rgb.copyWithin(i * 3, i * 3 - 3, i * 3);
          continue;
        }
        last = id;
        for (let c = 0; c < n; c++) v[c] = unscale(space, c, samples[i * step + c] / 255);
        const x = toRgb(space, v);
        rgb[i * 3] = Math.round(x[0] * 255);
        rgb[i * 3 + 1] = Math.round(x[1] * 255);
        rgb[i * 3 + 2] = Math.round(x[2] * 255);
      }
    }
    if (mode === 'mask') {
      const grey = new Uint8Array(count);
      for (let i = 0; i < count; i++) grey[i] = Math.round(luminance(rgb[i * rgbStep], rgb[i * rgbStep + 1], rgb[i * rgbStep + 2]));
      return this.picture(grey, width, height, 1, out, photo);
    }
    return this.picture(this.mixer.pixels(rgb, rgbStep), width, height, 4, out, photo);
  }

  /** Writes pixels as a picture object: photos as JPEG, everything else without loss. */
  async picture(data: Uint8Array, width: number, height: number, n: 1 | 4, dict: PDFDict, photo: boolean): Promise<PDFRawStream> {
    dict.set(name('Type'), name('XObject'));
    dict.set(name('Subtype'), name('Image'));
    dict.set(name('Width'), PDFNumber.of(width));
    dict.set(name('Height'), PDFNumber.of(height));
    dict.set(name('BitsPerComponent'), PDFNumber.of(8));
    dict.set(name('ColorSpace'), name(n === 4 ? 'DeviceCMYK' : 'DeviceGray'));
    for (const key of ['Decode', 'DecodeParms', 'F', 'DP']) dict.delete(name(key));
    const store = (bytes: Uint8Array, filter: string) => {
      dict.set(name('Filter'), name(filter));
      dict.set(name('Length'), PDFNumber.of(bytes.length));
      return PDFRawStream.of(dict, bytes);
    };
    if (photo && n === 4) return store(encodeCmykJpeg(data, width, height), 'DCTDecode');
    // Each row is stored as its difference from the one above, which packs much smaller.
    const row = width * n;
    const lines = new Uint8Array((row + 1) * height);
    for (let y = 0; y < height; y++) {
      const o = y * (row + 1);
      lines[o] = 2;
      for (let x = 0; x < row; x++) lines[o + 1 + x] = data[y * row + x] - (y ? data[(y - 1) * row + x] : 0);
    }
    const packed = await deflate(lines);
    if (n === 4 && packed.length > LOSSLESS_LIMIT) return store(encodeCmykJpeg(data, width, height, 96), 'DCTDecode');
    dict.set(name('DecodeParms'), this.ctx.obj({ Predictor: 15, Colors: n, BitsPerComponent: 8, Columns: width }));
    return store(packed, 'FlateDecode');
  }

  /* ---------------- Gradients ---------------- */

  private async shading(obj: PDFObject, mode: Mode, res: PDFDict | undefined): Promise<PDFObject> {
    const dict = dictOf(obj);
    if (!dict) return obj;
    const space = await this.space(dict.get(name('ColorSpace')), res);
    if (space.kind === 'spot') this.report.spot = true;
    if (!this.changes(space, mode) || space.kind === 'indexed') return obj;
    this.report.gradients++;
    const type = num(dict, 'ShadingType', 2);
    const out = dict.clone(this.ctx);
    out.set(name('ColorSpace'), this.target(mode));
    const background = numbers(this.ctx, dict.get(name('Background')));
    if (background) out.set(name('Background'), this.ctx.obj(this.color(space, background, mode)));

    const fnRef = dict.get(name('Function'));
    if (fnRef) {
      const fn = await readFunction(this.ctx, fnRef);
      const domain = numbers(this.ctx, dict.get(name('Domain'))) ?? (type === 1 ? [0, 1, 0, 1] : [0, 1]);
      if (type === 1) out.set(name('Function'), await this.sampled(fn, domain, 256, space, mode, false));
      else {
        const meshDomain = type > 3 ? (numbers(this.ctx, dict.get(name('Decode'))) ?? []).slice(4, 6) : domain;
        out.set(name('Function'), await this.ramp(fnRef, fn, meshDomain, space, mode));
      }
      return obj instanceof PDFRawStream ? PDFRawStream.of(out, obj.contents) : out;
    }
    if (obj instanceof PDFRawStream && type >= 4) return this.mesh(obj, out, type, space, mode);
    return obj;
  }

  /** A one-way gradient: keeps every hard stop where it is and converts the blends between them. */
  private async ramp(ref: PDFObject, fn: Fn, domain: number[], space: Space, mode: Mode): Promise<PDFObject> {
    const stops = await this.stops(ref, domain);
    // Black-only ink next to four-ink black would show as a step, so it is all or nothing.
    let neutral = this.mixer.blackOnly;
    for (let i = 0; i <= 64 && neutral; i++) {
      const [r, g, b] = toRgb(space, fn([domain[0] + ((domain[1] - domain[0]) * i) / 64]));
      neutral = this.mixer.isNeutral(r, g, b);
    }
    const parts: PDFObject[] = [];
    for (let i = 0; i + 1 < stops.length; i++) {
      parts.push(await this.sampled(fn, [stops[i], stops[i + 1]], 128, space, mode, neutral));
    }
    if (parts.length === 1) return parts[0];
    return this.ctx.register(
      this.ctx.obj({
        FunctionType: 3,
        Domain: domain,
        Functions: parts,
        Bounds: stops.slice(1, -1),
        Encode: stops.slice(0, -1).flatMap((s, i) => [s, stops[i + 1]]),
      }),
    );
  }

  /** Where the pieces of a gradient meet, start and end included. */
  private async stops(ref: PDFObject, domain: number[]): Promise<number[]> {
    const found = new Set<number>([domain[0], domain[1]]);
    const visit = (obj: PDFObject | undefined, map: (v: number) => number) => {
      const value = this.ctx.lookup(obj);
      if (value instanceof PDFArray) {
        value.asArray().forEach((v) => visit(v, map));
        return;
      }
      if (!(value instanceof PDFDict) || num(value, 'FunctionType', 0) !== 3) return;
      const own = numbers(this.ctx, value.get(name('Domain'))) ?? [0, 1];
      const bounds = numbers(this.ctx, value.get(name('Bounds'))) ?? [];
      const encode = numbers(this.ctx, value.get(name('Encode'))) ?? [];
      bounds.forEach((b) => found.add(map(b)));
      const edges = [own[0], ...bounds, own[1]];
      (value.lookup(name('Functions')) as PDFArray).asArray().forEach((part, i) => {
        const [lo, hi] = [edges[i], edges[i + 1]];
        const [e0, e1] = [encode[i * 2] ?? 0, encode[i * 2 + 1] ?? 1];
        if (hi > lo && e1 !== e0) visit(part, (v) => map(lo + ((v - e0) * (hi - lo)) / (e1 - e0)));
      });
    };
    visit(ref, (v) => v);
    return [...found].filter((v) => v >= domain[0] && v <= domain[1]).sort((a, b) => a - b);
  }

  /** Stores a function's converted colours as a table. */
  private async sampled(fn: Fn, domain: number[], size: number, space: Space, mode: Mode, blackOnly: boolean): Promise<PDFRef> {
    const n = mode === 'ink' ? 4 : 1;
    const axes = domain.length / 2;
    const total = size ** axes;
    const data = new Uint8Array(total * n);
    for (let i = 0; i < total; i++) {
      const x: number[] = [];
      let rest = i;
      for (let a = 0; a < axes; a++) {
        let t = (rest % size) / (size - 1);
        rest = Math.floor(rest / size);
        // At a hard stop the end value belongs to the next piece, so stay just inside this one.
        if (axes === 1) t = Math.min(t, 1 - 1e-6);
        x.push(domain[a * 2] + t * (domain[a * 2 + 1] - domain[a * 2]));
      }
      const [r, g, b] = toRgb(space, fn(x));
      const v = mode === 'ink' ? this.mixer.mix(r, g, b, blackOnly) : [luminance(r, g, b)];
      for (let c = 0; c < n; c++) data[i * n + c] = Math.round(v[c] * 255);
    }
    const dict = this.ctx.obj({
      FunctionType: 0,
      Domain: domain,
      Range: Array.from({ length: n * 2 }, (_, i) => i % 2),
      Size: new Array<number>(axes).fill(size),
      BitsPerSample: 8,
    }) as PDFDict;
    return this.ctx.register(await packStream(this.ctx, data, dict));
  }

  /** Free-form gradients carry a colour at every point; those are rewritten one by one. */
  private async mesh(obj: PDFRawStream, out: PDFDict, type: number, space: Space, mode: Mode): Promise<PDFObject> {
    const { data } = await decodeStream(this.ctx, obj);
    const posBits = num(obj.dict, 'BitsPerCoordinate', 16);
    const colorBits = num(obj.dict, 'BitsPerComponent', 8);
    const flagBits = type === 5 ? 0 : num(obj.dict, 'BitsPerFlag', 8);
    const decode = numbers(this.ctx, obj.dict.get(name('Decode'))) ?? [];
    const n = channels(space);
    const m = mode === 'ink' ? 4 : 1;
    const target = new BitWriter();
    const source = new BitReader(data);
    const color = () => {
      const v = Array.from({ length: n }, (_, c) => {
        const t = source.read(colorBits) / (2 ** colorBits - 1);
        return decode[4 + c * 2] + t * (decode[5 + c * 2] - decode[4 + c * 2]);
      });
      for (const c of this.color(space, v, mode, false)) target.write(Math.round(c * 255), 8);
    };
    const point = () => {
      target.write(source.read(posBits), posBits);
      target.write(source.read(posBits), posBits);
    };
    const each = type < 6 ? flagBits + 2 * posBits + n * colorBits : flagBits + 1;
    while (source.left >= each) {
      let points = 1;
      let colors = 1;
      if (flagBits) {
        const flag = source.read(flagBits);
        target.write(flag, flagBits);
        if (type >= 6) {
          points = (type === 6 ? 12 : 16) - ((flag & 3) === 0 ? 0 : 4);
          colors = (flag & 3) === 0 ? 4 : 2;
          if (source.left < points * 2 * posBits + colors * n * colorBits) break;
        }
      }
      for (let i = 0; i < points; i++) point();
      for (let i = 0; i < colors; i++) color();
      // Every point (or patch) starts on a whole byte.
      source.align();
      target.align();
    }
    out.set(name('BitsPerComponent'), PDFNumber.of(8));
    out.set(name('Decode'), this.ctx.obj([...decode.slice(0, 4), ...Array.from({ length: m * 2 }, (_, i) => i % 2)]));
    return packStream(this.ctx, target.bytes(), out);
  }
}

class BitReader {
  private bit = 0;
  private readonly data: Uint8Array;
  constructor(data: Uint8Array) {
    this.data = data;
  }
  get left() {
    return this.data.length * 8 - this.bit;
  }
  read(count: number): number {
    let v = 0;
    while (count > 0) {
      const have = 8 - (this.bit & 7);
      const take = Math.min(have, count);
      v = v * 2 ** take + ((this.data[this.bit >> 3] >> (have - take)) & (2 ** take - 1));
      this.bit += take;
      count -= take;
    }
    return v;
  }
  align() {
    this.bit = (this.bit + 7) & ~7;
  }
}

class BitWriter {
  private readonly out: number[] = [];
  private used = 0;
  write(value: number, count: number) {
    while (count > 0) {
      if (this.used === 0) this.out.push(0);
      const take = Math.min(8 - this.used, count);
      const part = Math.floor(value / 2 ** (count - take)) % 2 ** take;
      this.out[this.out.length - 1] |= part << (8 - this.used - take);
      this.used = (this.used + take) & 7;
      count -= take;
    }
  }
  align() {
    this.used = 0;
  }
  bytes() {
    return Uint8Array.from(this.out);
  }
}

function jpegChannels(data: Uint8Array): number {
  for (let i = 2; i + 9 < data.length; ) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = data[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return data[i + 9];
    if (marker === 0xff || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) i += marker === 0xff ? 1 : 2;
    else i += 2 + ((data[i + 2] << 8) | data[i + 3]);
  }
  return 3;
}

/** Reads a JPEG's own pixel values, ignoring any profile inside it (the PDF says what they mean). */
async function decodePicture(data: Uint8Array, width: number, height: number): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(new Blob([data as BlobPart], { type: 'image/jpeg' }), { colorSpaceConversion: 'none', imageOrientation: 'none' as ImageOrientation });
  const canvas = new OffscreenCanvas(width, height);
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) throw new Error('A picture in this file is too large to convert.');
  c.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return c.getImageData(0, 0, width, height).data;
}

/** Any bit depth to one byte per channel. */
function unpack(data: Uint8Array, width: number, height: number, n: number, bits: number): Uint8Array {
  const count = width * height * n;
  if (bits === 8) return data.length === count ? data : resize(data, count);
  const out = new Uint8Array(count);
  if (bits === 16) {
    for (let i = 0; i < count; i++) out[i] = data[i * 2] ?? 0;
    return out;
  }
  const reader = new BitReader(resize(data, Math.ceil((width * n * bits) / 8) * height));
  const top = 2 ** bits - 1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width * n; x++) out[i++] = Math.round((reader.read(bits) / top) * 255);
    reader.align();
  }
  return out;
}

function resize(data: Uint8Array, length: number): Uint8Array {
  if (data.length >= length) return data.subarray(0, length);
  const out = new Uint8Array(length);
  out.set(data);
  return out;
}

/* ------------------------------------------------------------------ */
/* Whole documents                                                    */
/* ------------------------------------------------------------------ */

export interface PageBox {
  /** Left, bottom, right, top, in points. */
  box: [number, number, number, number];
  unit: number;
  rotate: number;
}

const box = (ctx: PDFContext, v: PDFObject | undefined): PageBox['box'] | null => {
  const n = numbers(ctx, v);
  if (!n || n.length < 4) return null;
  return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
};

const inherited = (page: PDFPage, key: string) => page.node.getInheritableAttribute(name(key));

/** The part of the page that people see. */
export function pageBox(page: PDFPage): PageBox {
  const ctx = page.doc.context;
  const media = box(ctx, inherited(page, 'MediaBox')) ?? [0, 0, 612, 792];
  const crop = box(ctx, inherited(page, 'CropBox'));
  const seen: PageBox['box'] = crop
    ? [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])]
    : media;
  const unit = page.node.lookup(name('UserUnit'));
  return { box: seen, unit: unit instanceof PDFNumber ? unit.asNumber() : 1, rotate: ((page.getRotation().angle % 360) + 360) % 360 };
}

export async function openPdf(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (err instanceof Error && /encrypted/i.test(err.message)) throw new Error('This PDF is locked with a password. Export it again without one.');
    throw new Error('This PDF could not be read. Try exporting it again.');
  }
}

export async function convertPdf(
  bytes: Uint8Array,
  mixer: InkMixer,
  paper: Paper,
  profile: Uint8Array,
  layout: PrintLayout,
  onPage?: (done: number, total: number) => void,
): Promise<{ bytes: Uint8Array; report: PrintReport }> {
  const doc = await openPdf(bytes);
  const ctx = doc.context;
  const converter = new Converter(ctx, mixer);
  const pages = doc.getPages();
  let size: [number, number] = [0, 0];

  for (const [i, page] of pages.entries()) {
    onPage?.(i, pages.length);
    const node = page.node;
    const res = inherited(page, 'Resources');
    const own = res ? (ctx.lookup(res) as PDFDict) : undefined;
    const next = await converter.resources(own, 'ink');
    const parts: Uint8Array[] = [];
    const contents = node.lookup(name('Contents'));
    for (const part of contents instanceof PDFArray ? contents.asArray().map((r) => ctx.lookup(r)) : [contents]) {
      if (part instanceof PDFRawStream) parts.push((await decodeStream(ctx, part)).data, new Uint8Array([10]));
    }
    const content = await converter.content(join(parts), own, next, 'ink');
    size = await setPage(ctx, page, content, next, layout);

    converter.group(node, 'ink');
    if (converter.report.transparent) node.set(name('Group'), ctx.obj({ Type: 'Group', S: 'Transparency', CS: 'DeviceCMYK' }));
    for (const key of ['Annots', 'AA', 'Thumb', 'PieceInfo', 'Metadata', 'UserUnit', 'StructParents']) node.delete(name(key));
  }

  finish(doc, paper, profile);
  const fonts = missingFonts(ctx);
  const rgbLeft = countRgb(ctx);
  const { report } = converter;
  return {
    bytes: await doc.save({ useObjectStreams: false }),
    report: {
      pages: pages.length,
      size,
      colors: report.colors.size,
      images: report.images,
      gradients: report.gradients,
      blends: [...report.blends],
      missingFonts: fonts,
      spotColors: report.spot,
      rgbLeft,
    },
  };
}

/** Room for the crop marks around the design, and the marks themselves, in points. */
const MARK_ROOM = 9 * MM;
const MARK_LENGTH = 5 * MM;
const MARK_GAP = 3 * MM;

/** Puts the drawing on the page at its final size and sets the trim and bleed boxes. */
async function setPage(ctx: PDFContext, page: PDFPage, content: Uint8Array, res: PDFDict, layout: PrintLayout): Promise<[number, number]> {
  const { box: seen, unit, rotate } = pageBox(page);
  const s = layout.scale * unit;
  const room = layout.cropMarks ? MARK_ROOM : 0;
  const w = (seen[2] - seen[0]) * s;
  const h = (seen[3] - seen[1]) * s;
  const bleed = Math.min(layout.bleed * MM, w / 3, h / 3);
  const node = page.node;
  const encode = (text: string) => new TextEncoder().encode(text);
  let whole: PageBox['box'] = seen;
  let art: PageBox['box'] = seen;

  if (Math.abs(s - 1) > 1e-6 || room > 0) {
    whole = [0, 0, w + room * 2, h + room * 2];
    art = [room, room, room + w, room + h];
    // As a form, patterns and masks inside the drawing scale along with it.
    const form = ctx.obj({ Type: 'XObject', Subtype: 'Form', BBox: seen }) as PDFDict;
    form.set(name('Resources'), res);
    const ref = ctx.register(await packStream(ctx, content, form));
    let text = `q ${[s, 0, 0, s, room - seen[0] * s, room - seen[1] * s].map(fmt).join(' ')} cm /Design Do Q\n`;
    if (room > 0) text += cropMarks(art, bleed);
    node.set(name('Resources'), ctx.obj({ XObject: { Design: ref } }));
    node.set(name('Contents'), ctx.register(await packStream(ctx, encode(text), ctx.obj({}) as PDFDict)));
  } else {
    node.set(name('Resources'), res);
    node.set(name('Contents'), ctx.register(await packStream(ctx, content, ctx.obj({}) as PDFDict)));
  }
  const trim = [art[0] + bleed, art[1] + bleed, art[2] - bleed, art[3] - bleed];
  node.set(name('MediaBox'), ctx.obj(whole));
  node.set(name('CropBox'), ctx.obj(whole));
  node.set(name('BleedBox'), ctx.obj(art));
  node.set(name('TrimBox'), ctx.obj(trim));
  node.delete(name('ArtBox'));
  const out: [number, number] = [(whole[2] - whole[0]) / MM, (whole[3] - whole[1]) / MM];
  return rotate % 180 === 90 ? [out[1], out[0]] : out;
}

function cropMarks(art: PageBox['box'], bleed: number): string {
  const [x0, y0, x1, y1] = [art[0] + bleed, art[1] + bleed, art[2] - bleed, art[3] - bleed];
  const from = bleed + MARK_GAP;
  const to = from + MARK_LENGTH;
  const lines: number[][] = [];
  for (const [x, dx] of [[x0, -1], [x1, 1]]) {
    for (const [y, dy] of [[y0, -1], [y1, 1]]) {
      lines.push([x + dx * from, y, x + dx * to, y], [x, y + dy * from, x, y + dy * to]);
    }
  }
  return `q 1 1 1 1 K 0.25 w ${lines.map((l) => `${fmt(l[0])} ${fmt(l[1])} m ${fmt(l[2])} ${fmt(l[3])} l S`).join(' ')} Q\n`;
}

/** Records which press condition the colours are made for, and drops everything no longer used. */
function finish(doc: PDFDocument, paper: Paper, profile: Uint8Array): void {
  const ctx = doc.context;
  const icc = ctx.register(ctx.flateStream(profile, { N: 4 }));
  const { condition, info } = PAPERS[paper];
  const intent = ctx.obj({ Type: 'OutputIntent', S: 'GTS_PDFX' }) as PDFDict;
  intent.set(name('OutputConditionIdentifier'), PDFString.of(condition));
  intent.set(name('OutputCondition'), PDFString.of(info));
  intent.set(name('Info'), PDFString.of(info));
  intent.set(name('RegistryName'), PDFString.of('http://www.color.org'));
  intent.set(name('DestOutputProfile'), icc);
  doc.catalog.set(name('OutputIntents'), ctx.obj([intent]));
  for (const key of ['Metadata', 'StructTreeRoot', 'MarkInfo', 'OpenAction', 'AA', 'AcroForm', 'Outlines', 'PieceInfo', 'Names', 'Dests']) {
    doc.catalog.delete(name(key));
  }
  doc.setProducer('MOQZUNO');
  doc.setModificationDate(new Date());

  const seen = new Set<string>();
  const queue: PDFObject[] = [ctx.trailerInfo.Root!, ctx.trailerInfo.Info!].filter(Boolean);
  while (queue.length) {
    const obj = queue.pop()!;
    if (obj instanceof PDFRef) {
      if (seen.has(obj.toString())) continue;
      seen.add(obj.toString());
      const value = ctx.lookup(obj);
      if (value) queue.push(value);
    } else if (obj instanceof PDFArray) queue.push(...obj.asArray());
    else queue.push(...(dictOf(obj)?.values() ?? []));
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) ctx.delete(ref);
}

/** Looks through the finished file for anything still in screen colours. */
function countRgb(ctx: PDFContext): number {
  let count = 0;
  const visit = (obj: PDFObject | undefined) => {
    if (obj instanceof PDFName) {
      if (/^(DeviceRGB|CalRGB)$/.test(nameText(obj))) count++;
    } else if (obj instanceof PDFArray) {
      const first = obj.size() ? obj.get(0) : undefined;
      if (first instanceof PDFName && nameText(first) === 'ICCBased') {
        const icc = obj.lookup(1);
        if (icc instanceof PDFRawStream && num(icc.dict, 'N', 0) === 3) count++;
      }
      obj.asArray().forEach(visit);
    } else dictOf(obj)?.values().forEach(visit);
  };
  for (const [, obj] of ctx.enumerateIndirectObjects()) visit(obj);
  return count;
}

function missingFonts(ctx: PDFContext): string[] {
  const out = new Set<string>();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const type = obj.lookup(name('Type'));
    const subtype = obj.lookup(name('Subtype'));
    if (!(type instanceof PDFName) || nameText(type) !== 'Font' || !(subtype instanceof PDFName)) continue;
    if (/^(Type0|Type3)$/.test(nameText(subtype))) continue;
    const about = obj.lookup(name('FontDescriptor'));
    if (about instanceof PDFDict && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => about.has(name(k)))) continue;
    const base = obj.lookup(name('BaseFont'));
    out.add(base instanceof PDFName ? nameText(base).replace(/^[A-Z]{6}\+/, '') : 'Unknown');
  }
  return [...out];
}

export interface PicturePage {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** Size on paper before `layout.scale`, in points. */
  widthPt: number;
  heightPt: number;
}

/** Makes a CMYK PDF with one picture per page, on white paper. */
export async function picturesToPdf(
  pages: AsyncIterable<PicturePage> | Iterable<PicturePage>,
  mixer: InkMixer,
  paper: Paper,
  profile: Uint8Array,
  layout: PrintLayout,
): Promise<{ bytes: Uint8Array; report: PrintReport }> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const converter = new Converter(ctx, mixer);
  let size: [number, number] = [0, 0];
  let count = 0;
  for await (const picture of pages) {
    const { rgba, width, height } = picture;
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3];
      if (a === 255) continue;
      for (let c = 0; c < 3; c++) rgba[i + c] = 255 + ((rgba[i + c] - 255) * a) / 255;
    }
    const image = await converter.picture(mixer.pixels(rgba, 4, mixer.blackOnly), width, height, 4, ctx.obj({}) as PDFDict, false);
    const page = doc.addPage([picture.widthPt, picture.heightPt]);
    const content = new TextEncoder().encode(`q ${fmt(picture.widthPt)} 0 0 ${fmt(picture.heightPt)} 0 0 cm /Picture Do Q`);
    size = await setPage(ctx, page, content, ctx.obj({ XObject: { Picture: ctx.register(image) } }) as PDFDict, layout);
    count++;
  }
  finish(doc, paper, profile);
  return {
    bytes: await doc.save({ useObjectStreams: false }),
    report: { pages: count, size, colors: 0, images: count, gradients: 0, blends: [], missingFonts: [], spotColors: false, rgbLeft: countRgb(ctx) },
  };
}
