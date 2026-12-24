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
