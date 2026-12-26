/**
 * Shape data for the generic object models (bottles, cups, apparel, devices, prints...).
 * Pure data so the 3D builders and the SVG library thumbnails draw from the same source.
 */

export type LatheKind =
  | 'water-bottle'
  | 'drink-bottle'
  | 'wine-bottle'
  | 'beer-bottle'
  | 'shampoo-bottle'
  | 'cosmetic-bottle'
  | 'oil-bottle'
  | 'supplement-bottle'
  | 'sauce-bottle'
  | 'spray-bottle'
  | 'amber-dropper'
  | 'pump-bottle'
  | 'glass-bottle'
  | 'plastic-bottle'
  | 'soda-can'
  | 'food-tin'
  | 'honey-jar'
  | 'yogurt-cup'
  | 'mug'
  | 'tumbler'
  | 'paper-cup'
  | 'bowl'
  | 'bucket'
  | 'barrel'
  | 'candle';

export type GarmentKind = 't-shirt' | 'hoodie' | 'polo' | 'tank-top' | 'sweatpants' | 'shorts' | 'apron';

export type CompositeKind =
  | 'gift-box'
  | 'lid-box'
  | 'window-box'
  | 'handle-box'
  | 'hanging-box'
  | 'hex-box'
  | 'clear-box'
  | 'sleeve-box'
  | 'display-box'
  | 'perfume-bottle'
  | 'jerry-can'
  | 'pouch'
  | 'chip-bag'
  | 'paper-bag'
  | 'takeout-box'
  | 'food-container'
  | 'hat'
  | 'tote-bag'
  | 'phone'
  | 'phone-case'
  | 'tablet'
  | 'laptop'
  | 'watch'
  | 'book'
  | 'magazine'
  | 'notebook'
  | 'brochure'
  | 'calendar'
  | 'poster'
  | 'paper'
  | 'card'
  | 'envelope'
  | 'folder'
  | 'lanyard'
  | 'banner'
  | 'flag'
  | 'frame'
  | 'billboard'
  | 'sign'
  | 'insert'
  | 'label-roll'
  | 'peel-sticker';

export type ObjectKind = LatheKind | GarmentKind | CompositeKind;

/** Named materials the builders can use. */
export type MatName =
  | 'body'
  | 'trim'
  | 'art'
  | 'artBack'
  | 'band'
  | 'interior'
  | 'glass'
  | 'glassGreen'
  | 'glassAmber'
  | 'clear'
  | 'liquid'
  | 'cap'
  | 'white'
  | 'metal'
  | 'gold'
  | 'cork'
  | 'wax'
  | 'paper'
  | 'dark'
  | 'screen'
  | 'wood'
  | 'ribbon'
  | 'well'
  | 'shade'
  | 'lens'
  | 'key'
  | 'trackpad';

type V2 = [number, number];

export interface LathePart {
  /** Outline from the axis at the bottom to the axis at the top, as [radius fraction, height fraction]. */
  pts: V2[];
  mat: MatName;
  /** Corner radius as a fraction of the object's radius; each material has its own default. */
  round?: number;
  /** Number of grip ridges around the outer wall, as on screw caps. */
  ribs?: number;
}

export interface LatheSpec {
  parts: LathePart[];
  /** Label band (height fractions y0..y1, radius fractions r0 at y0 and r1 at y1). */
  label?: { y0: number; y1: number; r0: number; r1: number; wrap: 'aspect' | 'full'; always?: boolean };
  extras?: ('mug-handle' | 'trigger' | 'pump-head' | 'straw' | 'bucket-handle' | 'hoops' | 'wick' | 'can-tab' | 'ring-pull')[];
}

const cap = (y0: number, y1: number, r: number, mat: MatName = 'cap', ribs = 0): LathePart => ({
  pts: [
    [0, y0],
    [r, y0],
    [r, y1],
    [0, y1],
  ],
  mat,
  ribs,
});

export const LATHE_SPECS: Record<LatheKind, LatheSpec> = {
  'water-bottle': {
    parts: [
      { pts: [[0, 0.01], [0.84, 0.01], [0.88, 0.04], [0.88, 0.56], [0.8, 0.6], [0.88, 0.64], [0.86, 0.7], [0.5, 0.82], [0.36, 0.86], [0, 0.86]], mat: 'liquid' },
      { pts: [[0, 0], [0.92, 0], [1, 0.03], [1, 0.56], [0.92, 0.6], [1, 0.64], [1, 0.7], [0.6, 0.84], [0.38, 0.89], [0.38, 0.92], [0, 0.92]], mat: 'clear' },
      { pts: [[0.34, 0.885], [0.46, 0.885], [0.46, 0.905], [0.34, 0.905]], mat: 'white' },
      cap(0.912, 1, 0.42, 'white', 48),
    ],
    label: { y0: 0.3, y1: 0.54, r0: 1, r1: 1, wrap: 'full', always: true },
  },
  'drink-bottle': {
    parts: [
      { pts: [[0, 0], [0.9, 0], [1, 0.04], [1, 0.66], [0.62, 0.82], [0.46, 0.87], [0.46, 0.9], [0, 0.9]], mat: 'body' },
      cap(0.89, 1, 0.5, 'cap', 54),
    ],
    label: { y0: 0.12, y1: 0.6, r0: 1, r1: 1, wrap: 'aspect' },
  },
  'wine-bottle': {
    parts: [
      { pts: [[0, 0], [0.97, 0], [1, 0.02], [1, 0.63], [0.94, 0.7], [0.36, 0.755], [0.33, 0.9], [0, 0.9]], mat: 'glassGreen' },
      { pts: [[0, 0.82], [0.37, 0.82], [0.365, 0.965], [0.4, 0.968], [0.4, 0.99], [0.38, 1], [0, 1]], mat: 'cap', round: 0.03 },
    ],
    label: { y0: 0.14, y1: 0.48, r0: 1, r1: 1, wrap: 'aspect', always: true },
  },
  'beer-bottle': {
    parts: [
      { pts: [[0, 0], [0.96, 0], [1, 0.02], [1, 0.56], [0.94, 0.64], [0.44, 0.76], [0.36, 0.93], [0.43, 0.935], [0.43, 0.955], [0.36, 0.96], [0, 0.96]], mat: 'glassAmber' },
      { pts: [[0, 0.955], [0.47, 0.955], [0.44, 0.985], [0.36, 1], [0, 1]], mat: 'gold', ribs: 21, round: 0.06 },
    ],
    label: { y0: 0.12, y1: 0.44, r0: 1, r1: 1, wrap: 'aspect', always: true },
  },
  'shampoo-bottle': {
    parts: [
      { pts: [[0, 0], [0.92, 0], [1, 0.04], [1, 0.78], [0.82, 0.86], [0.52, 0.88], [0, 0.88]], mat: 'body' },
      { pts: [[0, 0.87], [0.56, 0.87], [0.56, 0.97], [0.46, 1], [0, 1]], mat: 'white' },
    ],
    label: { y0: 0.1, y1: 0.72, r0: 1, r1: 1, wrap: 'aspect' },
  },
  'cosmetic-bottle': {
    parts: [
      { pts: [[0, 0], [0.9, 0], [1, 0.04], [1, 0.72], [0.55, 0.79], [0.4, 0.8], [0, 0.8]], mat: 'body' },
      cap(0.79, 1, 0.62, 'gold'),
    ],
    label: { y0: 0.1, y1: 0.66, r0: 1, r1: 1, wrap: 'aspect' },
  },
  'oil-bottle': {
    parts: [
      { pts: [[0, 0], [0.96, 0], [1, 0.02], [1, 0.7], [0.42, 0.82], [0.3, 0.86], [0.3, 0.92], [0, 0.92]], mat: 'glassGreen' },
      cap(0.88, 1, 0.36, 'metal'),
    ],
    label: { y0: 0.14, y1: 0.58, r0: 1, r1: 1, wrap: 'aspect', always: true },
  },
  'supplement-bottle': {
    parts: [
      { pts: [[0, 0], [0.94, 0], [1, 0.04], [1, 0.74], [0.85, 0.8], [0.78, 0.8], [0, 0.8]], mat: 'body' },
      cap(0.79, 1, 0.86, 'cap', 72),
    ],
    label: { y0: 0.1, y1: 0.7, r0: 1, r1: 1, wrap: 'aspect' },
  },
  'sauce-bottle': {
    parts: [
      { pts: [[0, 0], [0.85, 0], [0.95, 0.05], [1, 0.3], [1, 0.68], [0.8, 0.8], [0.42, 0.86], [0, 0.86]], mat: 'body' },
      { pts: [[0, 0.85], [0.46, 0.85], [0.46, 0.93], [0.16, 0.96], [0.1, 1], [0, 1]], mat: 'white' },
    ],
    label: { y0: 0.18, y1: 0.62, r0: 1, r1: 1, wrap: 'aspect' },
  },
  'spray-bottle': {
    parts: [
      { pts: [[0, 0], [0.92, 0], [1, 0.04], [1, 0.62], [0.55, 0.7], [0.38, 0.72], [0, 0.72]], mat: 'body' },
      { pts: [[0, 0.71], [0.42, 0.71], [0.42, 0.78], [0.3, 0.8], [0.3, 0.84], [0, 0.84]], mat: 'white' },
    ],
    label: { y0: 0.1, y1: 0.56, r0: 1, r1: 1, wrap: 'aspect' },
    extras: ['trigger'],
  },
  'amber-dropper': {
    parts: [
      { pts: [[0, 0], [0.95, 0], [1, 0.03], [1, 0.55], [0.7, 0.62], [0.45, 0.64], [0, 0.64]], mat: 'glassAmber' },
      cap(0.63, 0.72, 0.52, 'gold', 60),
      { pts: [[0, 0.72], [0.38, 0.72], [0.4, 0.8], [0.34, 0.92], [0.22, 0.99], [0, 1]], mat: 'cap' },
    ],
    label: { y0: 0.1, y1: 0.48, r0: 1, r1: 1, wrap: 'aspect', always: true },
  },
  'pump-bottle': {
    parts: [
      { pts: [[0, 0], [0.92, 0], [1, 0.04], [1, 0.66], [0.7, 0.72], [0.35, 0.74], [0, 0.74]], mat: 'body' },
      { pts: [[0, 0.73], [0.44, 0.73], [0.44, 0.8], [0.18, 0.82], [0.18, 0.9], [0, 0.9]], mat: 'white' },
    ],
    label: { y0: 0.1, y1: 0.6, r0: 1, r1: 1, wrap: 'aspect' },
    extras: ['pump-head'],
  },
  'glass-bottle': {
    parts: [
      { pts: [[0, 0.02], [0.9, 0.02], [0.92, 0.5], [0.5, 0.68], [0, 0.68]], mat: 'liquid' },
      { pts: [[0, 0], [0.96, 0], [1, 0.02], [1, 0.6], [0.6, 0.75], [0.36, 0.8], [0.34, 0.92], [0, 0.92]], mat: 'glass' },
      cap(0.9, 1, 0.33, 'cork'),
    ],
    label: { y0: 0.16, y1: 0.5, r0: 1, r1: 1, wrap: 'aspect' },
  },
  'plastic-bottle': {
    parts: [
      { pts: [[0, 0.02], [0.86, 0.02], [0.92, 0.1], [0.92, 0.62], [0.6, 0.76], [0, 0.76]], mat: 'liquid' },
      { pts: [[0, 0], [0.7, 0], [0.86, 0.02], [1, 0.08], [1, 0.62], [0.68, 0.78], [0.38, 0.86], [0.36, 0.9], [0, 0.9]], mat: 'clear' },
      { pts: [[0.34, 0.865], [0.46, 0.865], [0.46, 0.882], [0.34, 0.882]], mat: 'cap' },
      cap(0.888, 0.975, 0.42, 'cap', 48),
    ],
    label: { y0: 0.24, y1: 0.5, r0: 1, r1: 1, wrap: 'full', always: true },
  },
  'soda-can': {
    parts: [
      { pts: [[0, 0.03], [0.62, 0.02], [0.72, 0], [0.78, 0], [1, 0.075], [1, 0.87], [0.8, 0.965], [0.84, 0.985], [0.84, 1], [0.79, 1], [0.76, 0.965], [0, 0.965]], mat: 'metal', round: 0.09 },
    ],
    label: { y0: 0.082, y1: 0.862, r0: 1, r1: 1, wrap: 'full', always: true },
    extras: ['can-tab'],
  },
  'food-tin': {
    parts: [
      { pts: [[0, 0.015], [0.95, 0.015], [0.96, 0], [1.02, 0], [1.02, 0.022], [0.985, 0.032], [0.985, 0.968], [1.02, 0.978], [1.02, 1], [0.95, 1], [0.94, 0.97], [0.8, 0.97], [0.78, 0.963], [0, 0.963]], mat: 'metal', round: 0.025 },
    ],
    label: { y0: 0.045, y1: 0.955, r0: 1, r1: 1, wrap: 'full', always: true },
    extras: ['ring-pull'],
  },
  'honey-jar': {
    parts: [
      { pts: [[0, 0.02], [0.92, 0.02], [0.92, 0.7], [0, 0.7]], mat: 'liquid' },
      { pts: [[0, 0], [0.96, 0], [1, 0.03], [1, 0.74], [0.86, 0.8], [0, 0.8]], mat: 'glass' },
      cap(0.79, 1, 0.92, 'gold'),
    ],
    label: { y0: 0.14, y1: 0.62, r0: 1, r1: 1, wrap: 'aspect', always: true },
  },
  'yogurt-cup': {
    parts: [
      { pts: [[0, 0], [0.74, 0], [0.76, 0.02], [0.97, 0.95], [1.03, 0.955], [1.03, 0.985], [0, 0.985]], mat: 'body', round: 0.03 },
      { pts: [[0, 0.985], [1.02, 0.985], [1.02, 1], [0, 0.995]], mat: 'metal', round: 0.01 },
    ],
    label: { y0: 0.08, y1: 0.9, r0: 0.78, r1: 0.97, wrap: 'full', always: true },
  },
  mug: {
    parts: [
      { pts: [[0, 0], [0.92, 0], [1, 0.03], [1, 1], [0.91, 1], [0.91, 0.06], [0, 0.06]], mat: 'body', round: 0.07 },
    ],
    label: { y0: 0.14, y1: 0.86, r0: 1, r1: 1, wrap: 'aspect' },
    extras: ['mug-handle'],
  },
  tumbler: {
    parts: [
      { pts: [[0, 0], [0.76, 0], [0.8, 0.02], [0.98, 0.82], [0, 0.82]], mat: 'body' },
      { pts: [[0, 0.82], [1.02, 0.82], [1.02, 0.88], [0.92, 0.92], [0, 0.93]], mat: 'white' },
    ],
    label: { y0: 0.14, y1: 0.72, r0: 0.83, r1: 0.96, wrap: 'aspect' },
    extras: ['straw'],
  },
  'paper-cup': {
    parts: [
      { pts: [[0, 0], [0.72, 0], [0.74, 0.01], [0.98, 0.955], [1.03, 0.955], [1.04, 0.978], [1.02, 1], [0.97, 1], [0.95, 0.95], [0.69, 0.04], [0, 0.04]], mat: 'body', round: 0.03 },
    ],
    label: { y0: 0.05, y1: 0.92, r0: 0.75, r1: 0.98, wrap: 'full', always: true },
  },
  bowl: {
    parts: [
      { pts: [[0, 0], [0.6, 0], [0.62, 0.03], [0.85, 0.25], [0.97, 0.6], [1, 1], [0.94, 1], [0.91, 0.6], [0.8, 0.3], [0.58, 0.08], [0, 0.08]], mat: 'body' },
    ],
    label: { y0: 0.34, y1: 0.93, r0: 0.9, r1: 1.0, wrap: 'aspect' },
  },
  bucket: {
    parts: [
      { pts: [[0, 0], [0.8, 0], [0.82, 0.02], [1, 0.96], [1.02, 1], [0.95, 1], [0.94, 0.97], [0.77, 0.05], [0, 0.05]], mat: 'body' },
    ],
    label: { y0: 0.12, y1: 0.86, r0: 0.84, r1: 0.98, wrap: 'aspect' },
    extras: ['bucket-handle'],
  },
  barrel: {
    parts: [
      { pts: [[0, 0], [0.84, 0], [0.88, 0.04], [0.97, 0.3], [1, 0.5], [0.97, 0.7], [0.88, 0.96], [0.84, 1], [0, 1]], mat: 'body' },
    ],
    label: { y0: 0.34, y1: 0.66, r0: 0.995, r1: 0.995, wrap: 'aspect' },
    extras: ['hoops'],
  },
  candle: {
    parts: [
      { pts: [[0, 0.04], [0.945, 0.04], [0.945, 0.82], [0, 0.82]], mat: 'wax' },
      { pts: [[0, 0], [0.95, 0], [1, 0.03], [1, 1], [0.95, 1], [0.95, 0.04], [0, 0.04]], mat: 'glass' },
    ],
    label: { y0: 0.24, y1: 0.7, r0: 1, r1: 1, wrap: 'aspect' },
    extras: ['wick'],
  },
};

/** Garment silhouettes, x centered in -0.5..0.5 of the width, y 0..1 of the height. */
export const GARMENT_SHAPES: Record<GarmentKind, V2[]> = {
  't-shirt': [
    [-0.33, 0], [0.33, 0], [0.33, 0.66], [0.4, 0.6], [0.5, 0.76], [0.36, 0.93], [0.17, 1], [0.09, 0.95], [0, 0.93],
    [-0.09, 0.95], [-0.17, 1], [-0.36, 0.93], [-0.5, 0.76], [-0.4, 0.6], [-0.33, 0.66],
  ],
  polo: [
    [-0.33, 0], [0.33, 0], [0.33, 0.66], [0.4, 0.6], [0.5, 0.76], [0.36, 0.93], [0.15, 1], [0.06, 0.97], [0, 0.95],
    [-0.06, 0.97], [-0.15, 1], [-0.36, 0.93], [-0.5, 0.76], [-0.4, 0.6], [-0.33, 0.66],
  ],
  hoodie: [
    [-0.34, 0], [0.34, 0], [0.34, 0.55], [0.4, 0.12], [0.5, 0.12], [0.48, 0.66], [0.36, 0.84], [0.2, 0.88], [0.18, 0.97],
    [0.08, 1], [-0.08, 1], [-0.18, 0.97], [-0.2, 0.88], [-0.36, 0.84], [-0.48, 0.66], [-0.5, 0.12], [-0.4, 0.12], [-0.34, 0.55],
  ],
  'tank-top': [
    [-0.36, 0], [0.36, 0], [0.38, 0.6], [0.3, 0.8], [0.27, 1], [0.18, 1], [0.12, 0.88], [0, 0.84], [-0.12, 0.88],
    [-0.18, 1], [-0.27, 1], [-0.3, 0.8], [-0.38, 0.6],
  ],
  sweatpants: [
    [-0.36, 0.42], [-0.34, 0], [-0.06, 0], [0, 0.66], [0.06, 0], [0.34, 0], [0.36, 0.42], [0.32, 1], [-0.32, 1],
  ],
  shorts: [[-0.42, 0.08], [-0.05, 0], [0, 0.48], [0.05, 0], [0.42, 0.08], [0.36, 1], [-0.36, 1]],
  apron: [[-0.38, 0], [0.38, 0], [0.4, 0.62], [0.22, 0.78], [0.2, 1], [-0.2, 1], [-0.22, 0.78], [-0.4, 0.62]],
};

/** Print area of a garment (center and size as fractions of the garment). */
export const GARMENT_PRINT: Record<GarmentKind, { x: number; y: number; w: number; h: number }> = {
  't-shirt': { x: 0, y: 0.62, w: 0.4, h: 0.36 },
  polo: { x: 0.16, y: 0.74, w: 0.14, h: 0.12 },
  hoodie: { x: 0, y: 0.64, w: 0.36, h: 0.22 },
  'tank-top': { x: 0, y: 0.56, w: 0.4, h: 0.34 },
  sweatpants: { x: -0.18, y: 0.8, w: 0.14, h: 0.12 },
  shorts: { x: -0.2, y: 0.62, w: 0.18, h: 0.16 },
  apron: { x: 0, y: 0.52, w: 0.42, h: 0.3 },
};

export function isLathe(kind: ObjectKind): kind is LatheKind {
  return kind in LATHE_SPECS;
}

export function isGarment(kind: ObjectKind): kind is GarmentKind {
  return kind in GARMENT_SHAPES;
}

/** Lying flat on the floor: the preset's height runs along the floor (−Z). */
export const FLAT_KINDS: ObjectKind[] = ['paper', 'card', 'envelope'];

/**
 * World bounding size [x, y, z] (mm) an object occupies, from its preset dimensions.
 * Most objects simply fill width × height × depth; a few add stands, straps or poles.
 */
export function objectBoundsMm(kind: ObjectKind, w: number, h: number, d: number): [number, number, number] {
  if (FLAT_KINDS.includes(kind)) return kind === 'card' ? [w * 1.3, d * 2, h * 1.35] : [w, d, h];
  switch (kind) {
    case 'sleeve-box':
      return [w * 1.35, h, d];
    case 'watch':
      return [w * 1.08, h * 1.72, h * 1.5];
    case 'laptop':
      return [w, h * Math.cos(0.26) + d * 0.04, d + h * Math.sin(0.26)];
    case 'lanyard':
      return [w * 1.1, h * 2.9, w * 0.5];
    case 'flag':
      return [w * 1.08, h * 2.6, w * 0.14];
    case 'billboard':
      return [w * 1.04, h * 1.9, Math.max(d, w * 0.06)];
    case 'banner':
      return [w * 1.04, h * 1.02, Math.max(d, w * 0.35)];
    case 'hat':
      return [w, h, d];
    case 'brochure':
      return [w * Math.cos(0.42), h, w / 3 * Math.sin(0.42) + d];
    case 'calendar':
    case 'sign':
      return [w, h, d];
    case 'frame':
    case 'poster':
      return [w, h * (kind === 'poster' ? 1.12 : 1), Math.max(d, h * 0.2)];
    case 'paper-bag':
      return [w, h * 1.12, d];
    case 'takeout-box':
      return [w, h * 1.1, d];
    case 'mug':
      return [w * 1.45, h, d];
    case 'label-roll':
      return [w * 1.1, d, rollShape(h, d).depth];
    case 'peel-sticker':
      return [w * 1.22, Math.min(w, h) * 0.3, h * 1.22];
    default:
      return [w, h, d];
  }
}

/**
 * Side view of a label roll: how far the strip goes around the roll before it bends down to the floor
 * (radians from the top), the radius of that bend, and the straight end on the floor.
 */
export function rollShape(labelHeight: number, diameter: number) {
  const r = diameter / 2;
  const leave = 1.4;
  const bend = (r * (1 + Math.cos(leave))) / (1 - Math.cos(leave));
  const flat = labelHeight * 1.25;
  return { r, leave, bend, flat, depth: r + r * Math.sin(leave) + bend * Math.sin(leave) + flat };
}

/** Box-like objects whose lid or drawer can be opened. */
const OPENABLE: ReadonlySet<ObjectKind> = new Set<ObjectKind>(['gift-box', 'lid-box', 'hex-box', 'sleeve-box']);

export function isOpenable(kind: ObjectKind): boolean {
  return OPENABLE.has(kind);
}
