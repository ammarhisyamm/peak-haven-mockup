import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
  type PDFContext,
  type PDFObject,
} from 'pdf-lib';

/** Picture formats that are not unpacked by `decodeStream`. */
export type Codec = 'DCTDecode' | 'JPXDecode' | 'CCITTFaxDecode' | 'JBIG2Decode';

const SHORT: Record<string, string> = {
  A85: 'ASCII85Decode',
  AHx: 'ASCIIHexDecode',
  CCF: 'CCITTFaxDecode',
  DCT: 'DCTDecode',
  Fl: 'FlateDecode',
  LZW: 'LZWDecode',
  RL: 'RunLengthDecode',
};
const CODECS = new Set(['DCTDecode', 'JPXDecode', 'CCITTFaxDecode', 'JBIG2Decode']);

export const name = (n: string) => PDFName.of(n);
export const nameText = (n: PDFName) => n.decodeText();

export function num(dict: PDFDict, key: string, fallback: number): number {
  const v = dict.lookup(name(key));
  return v instanceof PDFNumber ? v.asNumber() : fallback;
}

async function pipe(data: Uint8Array, through: GenericTransformStream): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(through as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const deflate = (data: Uint8Array) => pipe(data, new CompressionStream('deflate'));

function single(ctx: PDFContext, filter: string, data: Uint8Array, params: PDFDict | null): Uint8Array {
  const dict = ctx.obj({}) as PDFDict;
  dict.set(name('Filter'), name(filter));
  if (params) dict.set(name('DecodeParms'), params);
  return decodePDFRawStream(PDFRawStream.of(dict, data)).decode();
}

/** Undoes the PNG and TIFF row filters that Flate and LZW data may carry. */
function unpredict(data: Uint8Array, params: PDFDict): Uint8Array {
  const predictor = num(params, 'Predictor', 1);
  if (predictor < 2) return data;
  const colors = num(params, 'Colors', 1);
  const bits = num(params, 'BitsPerComponent', 8);
  const columns = num(params, 'Columns', 1);
  const bpp = Math.max(1, (colors * bits) >> 3);
  const row = (columns * colors * bits + 7) >> 3;
  if (predictor === 2) {
    if (bits !== 8) return data;
    const out = data.slice();
    for (let y = 0; y + row <= out.length; y += row) for (let x = bpp; x < row; x++) out[y + x] += out[y + x - bpp];
    return out;
  }
  const rows = Math.ceil(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  for (let y = 0; y < rows; y++) {
    const s = y * (row + 1) + 1;
    const d = y * row;
    const type = data[s - 1];
    for (let x = 0; x < row; x++) {
      const v = data[s + x] ?? 0;
      const a = x >= bpp ? out[d + x - bpp] : 0;
      const b = y > 0 ? out[d + x - row] : 0;
      let add = 0;
      if (type === 1) add = a;
      else if (type === 2) add = b;
      else if (type === 3) add = (a + b) >> 1;
      else if (type === 4) {
        const c = x >= bpp && y > 0 ? out[d + x - row - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[d + x] = v + add;
    }
  }
  return out;
}

function list(ctx: PDFContext, obj: PDFObject | undefined): (PDFObject | undefined)[] {
  const v = ctx.lookup(obj);
  if (v === undefined) return [];
  if (v instanceof PDFArray) return v.asArray().map((o) => ctx.lookup(o));
  return [v];
}

/** Unpacks a stream. Stops at a picture format and says which one it is. */
export async function decodeStream(
  ctx: PDFContext,
  stream: PDFRawStream,
): Promise<{ data: Uint8Array; codec: Codec | null }> {
  const filters = list(ctx, stream.dict.get(name('Filter')) ?? stream.dict.get(name('F')));
  const params = list(ctx, stream.dict.get(name('DecodeParms')) ?? stream.dict.get(name('DP')));
  let data = stream.contents;
  for (let i = 0; i < filters.length; i++) {
    const short = nameText(filters[i] as PDFName);
    const filter = SHORT[short] ?? short;
    if (CODECS.has(filter)) return { data, codec: filter as Codec };
    if (filter === 'Crypt') continue;
    const p = params[i] instanceof PDFDict ? (params[i] as PDFDict) : null;
    if (filter === 'FlateDecode') {
      try {
        data = await pipe(data, new DecompressionStream('deflate'));
      } catch {
        // Cut-off or slightly damaged data: the slower reader keeps what it can.
        data = single(ctx, filter, data, null);
      }
    } else data = single(ctx, filter, data, filter === 'LZWDecode' ? p : null);
    if (p && (filter === 'FlateDecode' || filter === 'LZWDecode')) data = unpredict(data, p);
  }
  return { data, codec: null };
}

/** Packs bytes into a new stream object with the given entries. */
export async function packStream(ctx: PDFContext, data: Uint8Array, dict: PDFDict): Promise<PDFRawStream> {
  const packed = await deflate(data);
  dict.delete(name('DecodeParms'));
  dict.delete(name('F'));
  dict.delete(name('DP'));
  dict.set(name('Filter'), name('FlateDecode'));
  dict.set(name('Length'), ctx.obj(packed.length));
  return PDFRawStream.of(dict, packed);
}
