/**
 * Color corrections for uploaded artwork. Values are applied to the artwork pixels before they are
 * mapped onto the model, so every view, export and video shows the same result.
 *
 * The CMYK controls work on ink amounts: they convert each pixel to cyan/magenta/yellow/black,
 * shift the ink, and convert back. "CMYK preview" adds a simple print model (dot gain, and a total
 * ink limit) to show how the design will look on press. This is an approximation, not an ICC
 * profile, so use a proof from your printer for final colour.
 */
export interface ColorAdjust {
  /** Ink amount shifts, -100..100 (percent of the ink range). */
  cyan: number;
  magenta: number;
  yellow: number;
  black: number;
  /** -100..100. */
  brightness: number;
  /** -100..100. */
  contrast: number;
  /** -100..100. -100 is greyscale. */
  saturation: number;
  cmykPreview: boolean;
}

export const NEUTRAL_COLOR: ColorAdjust = {
  cyan: 0,
  magenta: 0,
  yellow: 0,
  black: 0,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  cmykPreview: false,
};

export function isNeutral(a: ColorAdjust): boolean {
  return (
    a.cyan === 0 &&
    a.magenta === 0 &&
    a.yellow === 0 &&
    a.black === 0 &&
    a.brightness === 0 &&
    a.contrast === 0 &&
    a.saturation === 0 &&
    !a.cmykPreview
  );
}

/** Ink above this total (out of 4 channels) is pulled back, like a press ink limit. */
const INK_LIMIT = 3.0;
/** Dot gain: midtone dots print a little darker than they are specified. */
const DOT_GAIN = 0.12;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Changes RGB (0..1) in place by the adjustment. Returns the new [r, g, b]. */
export function adjustRgb(r: number, g: number, b: number, a: ColorAdjust): [number, number, number] {
  if (a.saturation !== 0) {
    const grey = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const s = 1 + a.saturation / 100;
    r = grey + (r - grey) * s;
    g = grey + (g - grey) * s;
    b = grey + (b - grey) * s;
  }
  if (a.contrast !== 0 || a.brightness !== 0) {
    const c = 1 + a.contrast / 100;
    const offset = a.brightness / 100;
    r = (r - 0.5) * c + 0.5 + offset;
    g = (g - 0.5) * c + 0.5 + offset;
    b = (b - 0.5) * c + 0.5 + offset;
  }
  r = clamp01(r);
  g = clamp01(g);
  b = clamp01(b);

  const inkChanged = a.cyan !== 0 || a.magenta !== 0 || a.yellow !== 0 || a.black !== 0;
  if (!inkChanged && !a.cmykPreview) return [r, g, b];

  // RGB -> CMYK (black generation: K is the darkest channel).
  const k0 = 1 - Math.max(r, g, b);
  const denom = 1 - k0;
  let c = denom > 1e-6 ? (1 - r - k0) / denom : 0;
  let m = denom > 1e-6 ? (1 - g - k0) / denom : 0;
  let y = denom > 1e-6 ? (1 - b - k0) / denom : 0;
  let k = k0;

  c = clamp01(c + a.cyan / 100);
  m = clamp01(m + a.magenta / 100);
  y = clamp01(y + a.yellow / 100);
  k = clamp01(k + a.black / 100);

  if (a.cmykPreview) {
    const gain = (x: number) => clamp01(x + DOT_GAIN * x * (1 - x) * 2);
    c = gain(c);
    m = gain(m);
    y = gain(y);
    k = gain(k);
    const total = c + m + y + k;
    if (total > INK_LIMIT) {
      const scale = INK_LIMIT / total;
      c *= scale;
      m *= scale;
      y *= scale;
      k *= scale;
    }
  }

  // CMYK -> RGB.
  return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
}

/** Adjusts an RGBA byte buffer (from getImageData) in place. Alpha is left alone. */
export function adjustPixels(data: Uint8ClampedArray, a: ColorAdjust): void {
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = adjustRgb(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, a);
    data[i] = Math.round(r * 255);
    data[i + 1] = Math.round(g * 255);
    data[i + 2] = Math.round(b * 255);
  }
}

/**
 * Reads an artwork image and suggests corrections: fixes a dark or washed-out file, tones down
 * over-saturated colour, and turns on the print preview when much of the art would exceed the ink limit.
 */
export async function suggestFromImage(url: string): Promise<{ adjust: ColorAdjust; notes: string[] }> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const scale = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { adjust: NEUTRAL_COLOR, notes: [] };
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);

  let sumL = 0;
  let sumL2 = 0;
  let sumS = 0;
  let n = 0;
  let overInk = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const s = max === 0 ? 0 : (max - min) / max;
    sumL += l;
    sumL2 += l * l;
    sumS += s;
    // Naive ink total from RGB -> CMYK: C+M+Y+K, out of 4.
    const k = 1 - max;
    const d = 1 - k;
    const ink = d > 1e-6 ? (1 - r - k) / d + (1 - g - k) / d + (1 - b - k) / d + k : k;
    if (ink > 2.8) overInk++;
    n++;
  }
  if (n === 0) return { adjust: NEUTRAL_COLOR, notes: ['The image has no visible pixels.'] };

  const mean = sumL / n;
  const std = Math.sqrt(Math.max(0, sumL2 / n - mean * mean));
  const meanSat = sumS / n;
  const adjust: ColorAdjust = { ...NEUTRAL_COLOR };
  const notes: string[] = [];

  if (mean < 0.35) {
    adjust.brightness = 15;
    notes.push('Lifted brightness: the file is dark.');
  } else if (mean > 0.75) {
    adjust.brightness = -10;
    notes.push('Lowered brightness: the file is very light.');
  }
  if (std < 0.15) {
    adjust.contrast = 20;
    notes.push('Added contrast: the file looks flat.');
  } else if (std > 0.32) {
    adjust.contrast = -8;
    notes.push('Softened contrast: the file is very harsh.');
  }
  if (meanSat > 0.6) {
    adjust.saturation = -12;
    notes.push('Toned down saturation: colours are very vivid for print.');
  }
  if (overInk / n > 0.05) {
    adjust.cmykPreview = true;
    adjust.black = -5;
    notes.push('Turned on the CMYK preview: a large share of the art is over the ink limit.');
  }
  if (notes.length === 0) notes.push('This file already looks balanced. No changes needed.');
  return { adjust, notes };
}
