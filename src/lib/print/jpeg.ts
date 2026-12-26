/**
 * Baseline JPEG for four-ink pictures. Browsers only write RGB JPEGs, and an unpacked CMYK photo
 * makes a print file far too big to send. Full colour resolution, high quality.
 */

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35,
  42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

/** Quantisation at quality 50 for luminance (JPEG Annex K), in natural order. */
const LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80,
  62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98,
  112, 100, 103, 99,
];

const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81,
  0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18,
  0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75,
  0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99,
  0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5,
  0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

function codes(bits: number[], values: number[]): { code: Uint16Array; size: Uint8Array } {
  const code = new Uint16Array(256);
  const size = new Uint8Array(256);
  let next = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) {
      code[values[k]] = next++;
      size[values[k++]] = len;
    }
    next <<= 1;
  }
  return { code, size };
}

/** Cosine table for the 8-point transform, scaled so that no extra factors are needed. */
const COS = new Float32Array(64);
for (let u = 0; u < 8; u++)
  for (let x = 0; x < 8; x++) COS[u * 8 + x] = Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u === 0 ? Math.SQRT1_2 : 1) * 0.5;

/** One-dimensional transform along rows (`step` 1) or columns (`step` 8), using the even/odd split. */
function transform(b: Float32Array, step: number, jump: number): void {
  for (let i = 0, o = 0; i < 8; i++, o += jump) {
    const x0 = b[o], x1 = b[o + step], x2 = b[o + 2 * step], x3 = b[o + 3 * step];
    const x4 = b[o + 4 * step], x5 = b[o + 5 * step], x6 = b[o + 6 * step], x7 = b[o + 7 * step];
    const s0 = x0 + x7, s1 = x1 + x6, s2 = x2 + x5, s3 = x3 + x4;
    const d0 = x0 - x7, d1 = x1 - x6, d2 = x2 - x5, d3 = x3 - x4;
    for (let u = 0; u < 8; u++) {
      const c = u * 8;
      b[o + u * step] =
        u & 1
          ? d0 * COS[c] + d1 * COS[c + 1] + d2 * COS[c + 2] + d3 * COS[c + 3]
          : s0 * COS[c] + s1 * COS[c + 1] + s2 * COS[c + 2] + s3 * COS[c + 3];
    }
  }
}

export function encodeCmykJpeg(cmyk: Uint8Array, width: number, height: number, quality = 94): Uint8Array {
  const scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
  const quant = LUMA.map((q) => Math.min(255, Math.max(1, Math.floor((q * scale + 50) / 100))));
  const dc = codes(DC_BITS, DC_VALUES);
  const ac = codes(AC_BITS, AC_VALUES);

  let out = new Uint8Array(Math.max(4096, (width * height * 4) >> 2));
  let at = 0;
  const room = (n: number) => {
    if (at + n <= out.length) return;
    const bigger = new Uint8Array(out.length * 2 + n);
    bigger.set(out);
    out = bigger;
  };
  const bytes = (...v: number[]) => {
    room(v.length);
    for (const b of v) out[at++] = b;
  };
  const word = (v: number) => bytes(v >> 8, v & 255);

  word(0xffd8);
  word(0xffdb);
  word(67);
  bytes(0, ...ZIGZAG.map((z) => quant[z]));
  word(0xffc0);
  word(8 + 3 * 4);
  bytes(8);
  word(height);
  word(width);
  bytes(4);
  for (let c = 1; c <= 4; c++) bytes(c, 0x11, 0);
  word(0xffc4);
  word(3 + 16 + DC_VALUES.length);
  bytes(0x00, ...DC_BITS, ...DC_VALUES);
  word(0xffc4);
  word(3 + 16 + AC_VALUES.length);
  bytes(0x10, ...AC_BITS, ...AC_VALUES);
  word(0xffda);
  word(6 + 2 * 4);
  bytes(4);
  for (let c = 1; c <= 4; c++) bytes(c, 0);
  bytes(0, 63, 0);

  let hold = 0;
  let held = 0;
  const put = (value: number, size: number) => {
    hold = (hold << size) | (value & ((1 << size) - 1));
    held += size;
    while (held >= 8) {
      const b = (hold >> (held - 8)) & 255;
      out[at++] = b;
      if (b === 255) out[at++] = 0;
      held -= 8;
    }
    hold &= (1 << held) - 1;
  };
  const amount = (v: number, prefix: number, table: { code: Uint16Array; size: Uint8Array }) => {
    const size = v === 0 ? 0 : 32 - Math.clz32(Math.abs(v));
    const symbol = prefix | size;
    put(table.code[symbol], table.size[symbol]);
    if (size) put(v < 0 ? v - 1 : v, size);
  };

  const block = new Float32Array(64);
  const levels = new Int32Array(64);
  const inverse = Float32Array.from(quant, (q) => 1 / q);
  const last = [0, 0, 0, 0];
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      room(2048);
      for (let c = 0; c < 4; c++) {
        for (let y = 0; y < 8; y++) {
          const row = Math.min(by + y, height - 1) * width;
          for (let x = 0; x < 8; x++) block[y * 8 + x] = cmyk[(row + Math.min(bx + x, width - 1)) * 4 + c] - 128;
        }
        transform(block, 1, 8);
        transform(block, 8, 1);
        for (let i = 0; i < 64; i++) levels[i] = Math.round(block[i] * inverse[i]);
        amount(levels[0] - last[c], 0, dc);
        last[c] = levels[0];
        let zeros = 0;
        for (let i = 1; i < 64; i++) {
          const v = levels[ZIGZAG[i]];
          if (v === 0) {
            zeros++;
            continue;
          }
          while (zeros > 15) {
            put(ac.code[0xf0], ac.size[0xf0]);
            zeros -= 16;
          }
          amount(v, zeros << 4, ac);
          zeros = 0;
        }
        if (zeros) put(ac.code[0], ac.size[0]);
      }
    }
  }
  if (held) put((1 << (8 - held)) - 1, 8 - held);
  room(2);
  word(0xffd9);
  return out.slice(0, at);
}
