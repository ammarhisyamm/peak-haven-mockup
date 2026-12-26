import type { BottlePreset } from '../constants/presets';

/**
 * Bottle/vial proportions shared by the 3D model and the dieline, so a label designed on the
 * dieline lands exactly on the label band. Works in any length unit (mm or world units).
 */
export interface BottleParts {
  bodyHeight: number;
  neckRadius: number;
  shoulder: number;
}

export function bottleParts(kind: BottlePreset['kind'], r: number, H: number): BottleParts {
  switch (kind) {
    case 'dropper':
      return { bodyHeight: H * 0.62, neckRadius: r * 0.55, shoulder: Math.min(r * 0.45, H * 0.12) };
    case 'serum':
      return { bodyHeight: H * 0.76, neckRadius: r * 0.45, shoulder: Math.min(r * 0.4, H * 0.1) };
    case 'jar':
      return { bodyHeight: H * 0.68, neckRadius: r * 0.94, shoulder: Math.min(r * 0.06, H * 0.05) };
    case 'vial':
      // Closures come in standard sizes that follow the diameter, not the height of the vial.
      return { bodyHeight: H - Math.min(H * 0.3, r * 1.36), neckRadius: r * 0.63, shoulder: Math.min(r * 0.46, H * 0.12) };
    case 'nasal':
      return { bodyHeight: H * 0.5, neckRadius: r * 0.66, shoulder: Math.min(r * 0.5, H * 0.09) };
  }
}

/** Fraction of the circumference a full-wrap label covers (leaves a small seam gap). */
export const FULL_WRAP = 0.985;

/** The straight part of the body the label sits on: its height and center height. */
export function labelBand(kind: BottlePreset['kind'], r: number, H: number) {
  const { bodyHeight, shoulder } = bottleParts(kind, r, H);
  const straightBottom = Math.min(r * 0.12, bodyHeight * 0.1);
  const straightTop = bodyHeight - shoulder;
  return {
    height: (straightTop - straightBottom) * (kind === 'vial' ? 0.88 : kind === 'nasal' ? 0.92 : 0.82),
    centerY: (straightTop + straightBottom) / 2,
    straightBottom,
  };
}

/** Widest arc a squarish label takes, so all of it can be seen from the front. */
const FRONT_ARC = 1.9;

/** Arc (radians) and height of a label that keeps the artwork's proportions on a body of radius `r`. */
export function labelFit(aspect: number, r: number, bandHeight: number, fullArc: number): { arc: number; height: number } {
  const limit = aspect < 1.6 ? FRONT_ARC : fullArc;
  const arc = Math.min((bandHeight * aspect) / r, limit);
  return { arc, height: Math.min((arc * r) / aspect, bandHeight) };
}
