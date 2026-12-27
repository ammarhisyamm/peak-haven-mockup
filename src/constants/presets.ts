/**
 * Packaging preset catalogue. All dimensions are in millimeters.
 */

import { BOTTLES, PHOTO_SETS, bottleSize, type Arrange, type Bottle, type PhotoId } from '../lib/photo';
import { LATHE_SPECS, isOpenable, objectBoundsMm, type ObjectKind } from '../lib/objectSpecs';

export type PackagingCategory = 'box' | 'bottle' | 'set' | 'label' | 'object';

/** Library groups and their sub-types, in the order the model library lists them. */
export const LIBRARY_GROUPS = [
  'Studio photos',
  'Boxes',
  'Bottles & jars',
  'Vials',
  'Food & drink',
  'Cups & containers',
  'Clothing',
  'Devices',
  'Print & labels',
  'Signs & display',
] as const;
export type LibraryGroup = (typeof LIBRARY_GROUPS)[number];

export type ModelKind = 'tuck-end' | 'mailer' | 'dropper' | 'serum' | 'jar' | 'vial' | 'nasal' | 'vial-set' | 'vial-kit' | 'vial-gift' | 'vial-window' | 'label';

export interface BoxDimensions {
  width: number;
  height: number;
  depth: number;
}

export interface CylinderDimensions {
  diameter: number;
  height: number;
}

interface PresetBase {
  id: string;
  name: string;
  description: string;
  group: LibraryGroup;
  /** Sub-type, found by the library search, e.g. "Mailer Box". */
  type: string;
  /** A photo instead of a 3D model (lib/photo.ts). Its size is fixed. */
  photo?: PhotoId;
  /** Base color applied when this model is picked (e.g. a black T-shirt). */
  defaultColor?: string;
}

export interface BoxPreset extends PresetBase {
  category: 'box';
  kind: 'tuck-end' | 'mailer';
  dimensions: BoxDimensions;
}

export interface BottlePreset extends PresetBase {
  category: 'bottle';
  kind: 'dropper' | 'serum' | 'jar' | 'vial' | 'nasal';
  dimensions: CylinderDimensions;
  /** A row of this many products side by side, each with its own label. */
  count?: number;
  /** The row stands close together with the largest in the middle; `sprays` adds a nasal spray at both ends. */
  hero?: { sprays: boolean };
  /** The bottles of a studio photo, which can all be different. */
  mix?: { bottles: Bottle[]; arrange: Arrange };
}

export interface LabelPreset extends PresetBase {
  category: 'label';
  kind: 'label';
  dimensions: BoxDimensions;
}

/**
 * A box with its vials: `vial-set` is a carton standing next to its vial (box on the left),
 * `vial-kit` a flat hinged box with `count` vials lying in foam, `vial-gift` a rigid presentation box with five
 * vials around a larger one, and `vial-window` a carton with two vials behind a window. Except for `vial-set`,
 * the box follows the vials.
 */
export interface SetPreset extends PresetBase {
  category: 'set';
  kind: 'vial-set' | 'vial-kit' | 'vial-gift' | 'vial-window';
  count?: number;
  dimensions: { box: BoxDimensions; vial: CylinderDimensions };
}

/** Any other model, built from shape data in lib/objectSpecs.ts. Dimensions are width × height × depth. */
export interface ObjectPreset extends PresetBase {
  category: 'object';
  kind: ObjectKind;
  dimensions: BoxDimensions;
}

export type PackagingPreset = BoxPreset | BottlePreset | SetPreset | LabelPreset | ObjectPreset;

function tuck(id: string, name: string, type: string, width: number, height: number, depth: number, kind: 'tuck-end' | 'mailer' = 'tuck-end'): BoxPreset {
  return {
    id,
    name,
    description: kind === 'mailer' ? 'Corrugated mailer box' : 'Folded tuck-end carton',
    group: type === 'Food Box' ? 'Food & drink' : 'Boxes',
    type,
    category: 'box',
    kind,
    dimensions: { width, height, depth },
  };
}

/** Where the vials of a kit lie, in mm: rows of five with foam around them. */
export function kitLayout({ diameter, height }: CylinderDimensions, count: number) {
  const columns = Math.min(count, 5);
  const rows = Math.ceil(count / columns);
  const gapX = diameter * 0.28;
  const gapZ = diameter * 0.4;
  const margin = 4 + diameter * 0.32;
  const board = 2;
  const foam = board + 3 + diameter * 0.52;
  return {
    columns,
    rows,
    stepX: diameter + gapX,
    stepZ: height + gapZ,
    /** Top of the foam. */
    foam,
    /** Height of the middle of the vials, a little above the foam so the labels show. */
    axis: foam + diameter * 0.06,
    box: {
      width: columns * diameter + (columns - 1) * gapX + 2 * margin,
      height: Math.ceil(foam + diameter * 0.56 + board + 4),
      depth: rows * height + (rows - 1) * gapZ + 2 * margin,
    },
  };
}

/** The larger vial in the middle of a gift box. */
export const GIFT_CENTRE = 1.28;

/** Where the vials of a gift box lie, in mm: `x` from the middle, and the size of each. */
export function giftLayout({ diameter: d, height }: CylinderDimensions) {
  const board = 2;
  const foam = board + 1 + d * GIFT_CENTRE * 0.64;
  const spots = [-3.55, -1.95, 0, 1.95, 3.55].map((x) => ({ x: x * d, scale: x === 0 ? GIFT_CENTRE : 1 }));
  return {
    foam,
    axis: foam - d * 0.14,
    spots,
    box: {
      width: Math.round(d * 9.8),
      height: Math.ceil(foam + d * (GIFT_CENTRE * 0.5 - 0.14) + board + 1.5),
      depth: Math.round(height * GIFT_CENTRE + d * 1.4),
    },
  };
}

/** A window carton: the vials stand on a raised tray, with room for the logo below the window. All in mm. */
export function windowLayout({ diameter: d, height }: CylinderDimensions) {
  const width = d * 3.75;
  const raise = height * 0.8;
  const box = { width: Math.round(width), height: Math.ceil(raise + height + d * 0.24), depth: Math.round(d * 1.45) };
  return {
    raise,
    spots: [-0.78 * d, 0.78 * d],
    box,
    /** The hole in the front: edges measured from the left and the bottom of the box. */
    window: { left: d * 0.42, right: box.width - d * 0.42, bottom: raise - d * 0.12, top: raise + height * 0.8, radius: d * 0.24 },
  };
}

/** The products of a close-packed line-up, left to right, in mm; the middle one is the full size. */
export function heroLayout({ diameter: d, height }: CylinderDimensions, count: number, sprays: boolean) {
  const vials = sprays ? count - 2 : count;
  const middle = (count - 1) / 2;
  const items = Array.from({ length: count }, (_, i) => {
    const away = Math.abs(i - middle);
    const spray = sprays && (i === 0 || i === count - 1);
    const scale = [1, 0.88, 0.79][Math.min(away, 2)];
    return spray
      ? { kind: 'nasal' as const, diameter: d * 0.84, height: d * 3, x: 0, z: -d * 0.1 }
      : { kind: 'vial' as const, diameter: d * scale, height: height * scale, x: 0, z: d * (0.3 - 0.2 * Math.min(away, vials / 2)) };
  });
  for (const side of [-1, 1]) {
    for (let i = middle + side; i >= 0 && i < count; i += side) {
      const [near, item] = [items[i - side], items[i]];
      const gap = ((near.diameter + item.diameter) / 2) * 1.035;
      item.x = near.x + side * Math.sqrt(Math.max(gap ** 2 - (near.z - item.z) ** 2, 0));
    }
  }
  return items;
}

const VIAL_BOXES = {
  'vial-kit': (vial: CylinderDimensions, count: number) => kitLayout(vial, count).box,
  'vial-gift': (vial: CylinderDimensions) => giftLayout(vial).box,
  'vial-window': (vial: CylinderDimensions) => windowLayout(vial).box,
};

/** Boxes made to fit their vials: resizing the vial resizes the box. */
export function isFittedBox(preset: PackagingPreset): preset is SetPreset & { kind: keyof typeof VIAL_BOXES } {
  return preset.kind in VIAL_BOXES;
}

const hero = (id: string, count: number, name: string, vial: CylinderDimensions, sprays = false): BottlePreset => ({
  ...row(id, count, name, vial),
  description: 'Products close together for a banner, each with its own label',
  hero: { sprays },
});

const fitted = (id: string, kind: 'vial-gift' | 'vial-window', count: number, name: string, type: string, description: string, defaultColor: string, vial: CylinderDimensions): SetPreset => ({
  id,
  name,
  description,
  group: 'Vials',
  type,
  category: 'set',
  kind,
  count,
  defaultColor,
  dimensions: { box: VIAL_BOXES[kind](vial), vial },
});

const row = (id: string, count: number, name: string, vial: CylinderDimensions): BottlePreset => ({
  id,
  name,
  description: 'Vials side by side, each with its own label',
  group: 'Vials',
  type: 'Vial Line-up',
  category: 'bottle',
  kind: 'vial',
  dimensions: vial,
  count,
});

const kit = (id: string, count: number, name: string, vial: CylinderDimensions): SetPreset => ({
  id,
  name,
  description: `Hinged kit box with ${count} vials in foam`,
  group: 'Vials',
  type: 'Kit Box',
  category: 'set',
  kind: 'vial-kit',
  count,
  dimensions: { box: kitLayout(vial, count).box, vial },
});

function obj(
  id: string,
  name: string,
  group: LibraryGroup,
  type: string,
  kind: ObjectKind,
  [width, height, depth]: [number, number, number],
  description = type,
  defaultColor?: string,
): ObjectPreset {
  return { id, name, description, group, type, category: 'object', kind, dimensions: { width, height, depth }, defaultColor };
}

/** Lathe objects are round: depth defaults to the width (a different depth makes them oval). */
const round = (d: number, h: number, depth = d): [number, number, number] => [d, h, depth];

const OBJECT_PRESETS: ObjectPreset[] = [
  // Boxes
  obj('GB01', 'Gift Box with Lid', 'Boxes', 'Gift Box', 'gift-box', [200, 90, 200], 'Rigid box with telescoping lid', '#7f1d1d'),
  obj('LB01', 'Two-piece Lid Box', 'Boxes', 'Boxes with Lid', 'lid-box', [120, 60, 120], 'Base and lid box', '#f5f5f4'),
  obj('WB01', 'Window Box', 'Boxes', 'Boxes with Window', 'window-box', [80, 160, 50], 'Carton with a clear front window'),
  obj('HB01', 'Handle Box', 'Boxes', 'Boxes with Handle', 'handle-box', [160, 170, 90], 'Carry box with a built-in handle'),
  obj('HG01', 'Hanging Box', 'Boxes', 'Hanging Box', 'hanging-box', [60, 130, 25], 'Retail box with a euro hang tab'),
  obj('PG01', 'Hexagon Box', 'Boxes', 'Polygonal Box', 'hex-box', [100, 120, 100], 'Six-sided box with lid'),
  obj('PL01', 'Clear PET Box', 'Boxes', 'Plastic Box', 'clear-box', [60, 100, 60], 'Clear plastic box'),
  obj('ST01', 'Sleeve & Tray Box', 'Boxes', 'Sleeve & Tray Box', 'sleeve-box', [160, 50, 110], 'Drawer tray with printed sleeve'),
  obj('DB01', 'Counter Display Box', 'Boxes', 'Display Box', 'display-box', [220, 200, 160], 'Countertop display with header'),

  // Bottles
  obj('BW01', 'Water Bottle 500ml', 'Bottles & jars', 'Water Bottle', 'water-bottle', round(65, 210), 'PET water bottle', '#dbeafe'),
  obj('BD01', 'Juice Bottle 350ml', 'Bottles & jars', 'Drink Bottle', 'drink-bottle', round(62, 190), 'Opaque drink bottle', '#fb923c'),
  obj('BN01', 'Wine Bottle 750ml', 'Bottles & jars', 'Wine Bottle', 'wine-bottle', round(76, 300), 'Bordeaux wine bottle', '#f5f5f4'),
  obj('BB01', 'Beer Bottle 330ml', 'Bottles & jars', 'Beer Bottle', 'beer-bottle', round(60, 235), 'Amber beer bottle', '#f5f5f4'),
  obj('BP01', 'Perfume Bottle 50ml', 'Bottles & jars', 'Perfume Bottle', 'perfume-bottle', [60, 100, 36], 'Glass perfume bottle', '#fbcfe8'),
  obj('BS01', 'Shampoo Bottle 250ml', 'Bottles & jars', 'Shampoo Bottle', 'shampoo-bottle', round(70, 200, 46), 'Oval bottle with flip cap', '#a7f3d0'),
  obj('BC01', 'Lotion Bottle 150ml', 'Bottles & jars', 'Cosmetic Bottle', 'cosmetic-bottle', round(50, 150), 'Cosmetic bottle with disc cap', '#fce7f3'),
  obj('BO01', 'Olive Oil Bottle 500ml', 'Bottles & jars', 'Oil Bottle', 'oil-bottle', round(60, 270), 'Tall glass oil bottle', '#f5f5f4'),
  obj('BU01', 'Supplement Bottle', 'Bottles & jars', 'Supplement Bottle', 'supplement-bottle', round(65, 120), 'Wide-mouth capsule bottle', '#ffffff'),
  obj('BK01', 'Sauce Bottle', 'Bottles & jars', 'Sauce Bottle', 'sauce-bottle', round(60, 190), 'Squeeze sauce bottle', '#dc2626'),
  obj('BR01', 'Trigger Spray Bottle', 'Bottles & jars', 'Spray Bottle', 'spray-bottle', round(65, 230), 'Bottle with trigger sprayer', '#e0f2fe'),
  obj('BA01', 'Amber Dropper 30ml', 'Bottles & jars', 'Dropper Bottle', 'amber-dropper', round(36, 110), 'Amber glass dropper bottle', '#f5f5f4'),
  obj('BM01', 'Pump Bottle 200ml', 'Bottles & jars', 'Pump Bottle', 'pump-bottle', round(60, 190), 'Lotion pump bottle', '#f5f5f4'),
  obj('BG01', 'Swing Glass Bottle', 'Bottles & jars', 'Glass Bottle', 'glass-bottle', round(70, 230), 'Clear glass bottle with cork', '#fde68a'),
  obj('BL01', 'PET Bottle 1L', 'Bottles & jars', 'Plastic Bottle', 'plastic-bottle', round(80, 280), 'Clear plastic soda bottle', '#fca5a5'),
  obj('BJ01', 'Jerry Can 5L', 'Bottles & jars', 'Jerry Can', 'jerry-can', [200, 300, 120], 'Plastic jerry can', '#facc15'),

  // Food packaging
  obj('FP01', 'Stand-up Pouch', 'Food & drink', 'Pouch', 'pouch', [140, 210, 50], 'Stand-up pouch with zipper'),
  obj('FC01', 'Chip Bag', 'Food & drink', 'Snack Bag', 'chip-bag', [180, 260, 60], 'Pillow snack bag'),
  obj('FS01', 'Soda Can 330ml', 'Food & drink', 'Can', 'soda-can', round(66, 122), 'Aluminium beverage can', '#e5e7eb'),
  obj('FT01', 'Food Tin', 'Food & drink', 'Can', 'food-tin', round(73, 110), 'Food tin can', '#e5e7eb'),
  obj('FH01', 'Honey Jar', 'Food & drink', 'Jar', 'honey-jar', round(70, 95), 'Glass honey jar', '#f59e0b'),
  obj('FY01', 'Yogurt Cup', 'Food & drink', 'Cup', 'yogurt-cup', round(75, 90), 'Printed yogurt cup'),
  obj('FK01', 'Takeout Box', 'Food & drink', 'Takeout Box', 'takeout-box', [100, 110, 100], 'Noodle takeout box'),
  obj('FB01', 'Paper Bag', 'Food & drink', 'Paper Bag', 'paper-bag', [250, 320, 120], 'Shopping paper bag', '#c49a6c'),

  // Containers, cups & bowls
  obj('CM01', 'Ceramic Mug 11oz', 'Cups & containers', 'Mug', 'mug', round(82, 95), 'Classic ceramic mug', '#ffffff'),
  obj('CT01', 'Tumbler with Straw', 'Cups & containers', 'Tumbler', 'tumbler', round(90, 210), 'Insulated tumbler', '#a5b4fc'),
  obj('CF01', 'Food Container', 'Cups & containers', 'Food Container', 'food-container', [180, 70, 130], 'Clear food container with lid', '#16a34a'),
  obj('CP01', 'Paper Cup 12oz', 'Cups & containers', 'Cup', 'paper-cup', round(90, 110), 'Paper coffee cup', '#ffffff'),
  obj('CB01', 'Bowl', 'Cups & containers', 'Bowl', 'bowl', round(160, 75), 'Ceramic bowl', '#ffffff'),

  // Apparel
  obj('AT01', 'T-shirt', 'Clothing', 'T-shirt', 't-shirt', [600, 720, 290], 'Crew neck T-shirt', '#ffffff'),
  obj('AT02', 'Black T-shirt', 'Clothing', 'Black T-shirt', 't-shirt', [600, 720, 290], 'Crew neck T-shirt', '#18181b'),
  obj('AH01', 'Hoodie', 'Clothing', 'Hoodie', 'hoodie', [620, 795, 325], 'Pullover hoodie', '#9ca3af'),
  obj('AP01', 'Polo Shirt', 'Clothing', 'Polo Shirt', 'polo', [580, 760, 285], 'Polo shirt', '#1e3a8a'),
  obj('AC01', 'Baseball Cap', 'Clothing', 'Hat', 'hat', [180, 157, 281], 'Six-panel baseball cap', '#111827'),
  obj('AS01', 'Sweatpants', 'Clothing', 'Sweatpants', 'sweatpants', [385, 1040, 300], 'Jogger sweatpants', '#4b5563'),
  obj('AS02', 'Shorts', 'Clothing', 'Shorts', 'shorts', [420, 500, 300], 'Sport shorts', '#1f2937'),
  obj('AK01', 'Tank Top', 'Clothing', 'Tank Top', 'tank-top', [450, 722, 346], 'Tank top', '#ffffff'),
  obj('AA01', 'Apron', 'Clothing', 'Apron', 'apron', [600, 860, 148], 'Bib apron', '#78350f'),
  obj('AB01', 'Tote Bag', 'Clothing', 'Accessories', 'tote-bag', [380, 674, 121], 'Canvas tote bag', '#f5f0e6'),

  // Devices
  obj('DP01', 'Smartphone', 'Devices', 'iPhone', 'phone', [71.5, 147, 7.8], 'Smartphone, screen shows your artwork', '#e5e7eb'),
  obj('DL01', 'Laptop 13"', 'Devices', 'Laptop', 'laptop', [304, 205, 215], 'Laptop, screen shows your artwork', '#e5e7eb'),
  obj('DT01', 'Tablet 11"', 'Devices', 'iPad', 'tablet', [178, 247, 6], 'Tablet, screen shows your artwork', '#e5e7eb'),
  obj('DW01', 'Smart Watch', 'Devices', 'Apple Watch', 'watch', [40, 46, 11], 'Smart watch, screen shows your artwork', '#f97316'),
  obj('DC01', 'Phone Case', 'Devices', 'Device Accessories', 'phone-case', [76, 152, 10], 'Printed phone case', '#ffffff'),

  // Prints
  obj('PB01', 'Hardcover Book', 'Print & labels', 'Book', 'book', [150, 230, 28], 'Hardcover book', '#1e293b'),
  obj('PM01', 'Magazine A4', 'Print & labels', 'Magazine', 'magazine', [210, 280, 5], 'Perfect-bound magazine'),
  obj('PR01', 'Tri-fold Brochure', 'Print & labels', 'Brochure', 'brochure', [297, 210, 0.3], 'Tri-fold brochure (A4)'),
  obj('PN01', 'Spiral Notebook A5', 'Print & labels', 'Notebook', 'notebook', [148, 210, 14], 'Spiral notebook'),
  obj('PC01', 'Desk Calendar', 'Print & labels', 'Calendar', 'calendar', [210, 150, 90], 'Tent desk calendar'),
  obj('PP01', 'Poster A2', 'Print & labels', 'Poster', 'poster', [420, 594, 1], 'Hanging poster'),
  obj('PA01', 'A4 Paper', 'Print & labels', 'Paper', 'paper', [210, 297, 0.3], 'Letterhead / flyer sheet, lying flat'),
  obj('PK01', 'Business Card', 'Print & labels', 'Card', 'card', [90, 54, 0.6], 'Business cards, front and back'),
  obj('PE01', 'Envelope DL', 'Print & labels', 'Envelope', 'envelope', [220, 110, 1.5], 'DL envelope, lying flat'),
  obj('LR01', 'Label Roll', 'Print & labels', 'Label Roll', 'label-roll', [74, 31, 90], 'Roll of labels, partly unrolled'),
  obj('LP01', 'Sticker, Peeled Corner', 'Print & labels', 'Sticker', 'peel-sticker', [74, 31, 0.3], 'Sticker lifting off its backing paper'),
  obj('PF01', 'Presentation Folder', 'Print & labels', 'Folder', 'folder', [230, 310, 4], 'Pocket folder', '#0f766e'),

  // Others
  obj('OL01', 'ID Card Lanyard', 'Signs & display', 'Lanyard', 'lanyard', [54, 86, 1], 'ID card with lanyard strap', '#2563eb'),
  obj('OB01', 'Roll-up Banner', 'Signs & display', 'Banner', 'banner', [850, 2000, 300], 'Roll-up banner stand'),
  obj('OF01', 'Flag', 'Signs & display', 'Flag', 'flag', [900, 600, 1], 'Flag on a pole'),
  obj('OR01', 'Picture Frame', 'Signs & display', 'Frame', 'frame', [300, 400, 25], 'Picture frame with mat', '#1f2937'),
  obj('OK01', 'Bucket', 'Cups & containers', 'Barrel & Bucket', 'bucket', round(170, 190), 'Plastic bucket with handle', '#f5f5f4'),
  obj('OK02', 'Barrel', 'Cups & containers', 'Barrel & Bucket', 'barrel', round(400, 600), 'Barrel with metal hoops', '#a16207'),
  obj('OV01', 'Billboard', 'Signs & display', 'Billboard', 'billboard', [4800, 2400, 120], 'Roadside billboard'),
  obj('OS01', 'A-frame Sign', 'Signs & display', 'Sign', 'sign', [600, 900, 450], 'Sidewalk A-frame sign', '#111827'),
  obj('OI01', 'Box Insert', 'Boxes', 'Insert', 'insert', [200, 30, 150], 'Tray insert with cavities'),
  obj('OC01', 'Candle Jar', 'Bottles & jars', 'Candle', 'candle', round(80, 100), 'Candle in a glass jar', '#fef3c7'),
];

/** Scene scale: 1 Three.js world unit = 50 mm. */
export const MM_PER_UNIT = 50;

/** A studio photo; its bottles can be changed. */
const photo = (id: string, shot: PhotoId, name: string, description: string): BottlePreset => ({
  id,
  name,
  description,
  group: 'Studio photos',
  type: 'Photo Vial Bottle',
  category: 'bottle',
  kind: 'vial',
  dimensions: { diameter: 24, height: 58 },
  photo: shot,
  defaultColor: '#ffffff',
  ...(PHOTO_SETS[shot].bottles.length > 1 && { count: PHOTO_SETS[shot].bottles.length }),
});

export const PRESETS: PackagingPreset[] = [
  photo('PH1', 'solo', 'One vial', 'Photo of a glass vial on a seamless light background'),
  photo('PH6', 'front', 'Three vials, middle in front', 'Photo of three vials, the middle one closer'),
  photo('PH7', 'five', 'Five vials in a row', 'Photo of five vials on a matte table, each with its own label'),
  photo('PH8', 'mix', 'Mixed bottles', 'Photo of five different bottles: vials, dropper, nasal spray and capsules'),
  photo('PH2', 'ledge', 'Vial on a ledge', 'Photo of a vial with a flip cap at the edge of a table'),
  photo('PH3', 'duo', 'Two vials', 'Photo of two vials on a glossy table, each with its own label'),
  photo('PH4', 'carton', 'Vial and carton', 'Photo of a vial next to its carton'),
  photo('PH5', 'trio', 'Three vials', 'Photo of three vials on a glossy table, each with its own label'),

  // Boxes (folded tuck-end & mailer)
  {
    id: 'B034',
    group: 'Boxes',
    type: 'Tuck End Box',
    name: 'Dropper Box 10ml',
    description: 'Folded tuck-end carton',
    category: 'box',
    kind: 'tuck-end',
    dimensions: { width: 25, height: 50, depth: 25 },
  },
  {
    id: 'B040',
    group: 'Boxes',
    type: 'Product Box',
    name: 'Serum Box 30ml',
    description: 'Folded tuck-end carton',
    category: 'box',
    kind: 'tuck-end',
    dimensions: { width: 35, height: 85, depth: 35 },
  },
  {
    id: 'B060',
    group: 'Boxes',
    type: 'Product Box',
    name: 'Lotion Box 100ml',
    description: 'Folded tuck-end carton',
    category: 'box',
    kind: 'tuck-end',
    dimensions: { width: 45, height: 120, depth: 45 },
  },
  {
    id: 'B080',
    group: 'Boxes',
    type: 'Square Box',
    name: 'Cream Box 50g',
    description: 'Folded tuck-end carton',
    category: 'box',
    kind: 'tuck-end',
    dimensions: { width: 60, height: 60, depth: 60 },
  },
  {
    id: 'M01',
    group: 'Boxes',
    type: 'Mailer Box',
    name: 'Mailer Box',
    description: 'Corrugated mailer box',
    category: 'box',
    kind: 'mailer',
    dimensions: { width: 150, height: 50, depth: 100 },
  },
  {
    id: 'M02',
    group: 'Boxes',
    type: 'Mailer Box',
    name: 'Square Mailer Box',
    description: 'Corrugated mailer box',
    category: 'box',
    kind: 'mailer',
    dimensions: { width: 150, height: 50, depth: 150 },
  },
  {
    id: 'M03',
    group: 'Boxes',
    type: 'Shipping Box',
    name: 'Shipping Mailer Box',
    description: 'Corrugated mailer box',
    category: 'box',
    kind: 'mailer',
    dimensions: { width: 250, height: 100, depth: 180 },
  },
  {
    id: 'P01',
    group: 'Food & drink',
    type: 'Pizza Box',
    name: 'Pizza Box 12 inch',
    description: 'Corrugated pizza box',
    category: 'box',
    kind: 'mailer',
    dimensions: { width: 310, height: 40, depth: 310 },
  },

  // Bottles & jars (cylinder body + cap)
  {
    id: 'D010',
    group: 'Bottles & jars',
    type: 'Dropper Bottle',
    name: 'Dropper Bottle 10ml',
    description: 'Dropper bottle with bulb',
    category: 'bottle',
    kind: 'dropper',
    dimensions: { diameter: 22, height: 48 },
  },
  {
    id: 'D030',
    group: 'Bottles & jars',
    type: 'Cosmetic Bottle',
    name: 'Serum Bottle 30ml',
    description: 'Serum bottle with screw cap',
    category: 'bottle',
    kind: 'serum',
    dimensions: { diameter: 33, height: 80 },
  },
  {
    id: 'J050',
    group: 'Bottles & jars',
    type: 'Jar',
    name: 'Cream Jar 50g',
    description: 'Wide cosmetic jar with lid',
    category: 'bottle',
    kind: 'jar',
    dimensions: { diameter: 55, height: 40 },
  },
  {
    id: 'V03',
    group: 'Vials',
    type: 'Vial',
    name: 'Vial 3ml',
    description: 'Clear glass vial with aluminium crimp cap',
    category: 'bottle',
    kind: 'vial',
    dimensions: { diameter: 17, height: 40 },
  },
  {
    id: 'V05',
    group: 'Vials',
    type: 'Vial',
    name: 'Vial 5ml',
    description: 'Clear glass vial with aluminium crimp cap',
    category: 'bottle',
    kind: 'vial',
    dimensions: { diameter: 22, height: 48 },
  },
  {
    id: 'V10',
    group: 'Vials',
    type: 'Vial',
    name: 'Vial 10ml',
    description: 'Clear glass vial with aluminium crimp cap',
    category: 'bottle',
    kind: 'vial',
    dimensions: { diameter: 24, height: 58 },
  },
  {
    id: 'NS15',
    group: 'Vials',
    type: 'Nasal Spray',
    name: 'Nasal Spray 15ml',
    description: 'White spray bottle with a clear cap',
    category: 'bottle',
    kind: 'nasal',
    dimensions: { diameter: 30, height: 108 },
  },

  // Vial + box sets
  {
    id: 'S03',
    group: 'Vials',
    type: 'Vial Set',
    name: 'Vial 3ml + Box',
    description: 'Tuck-end carton with its glass vial',
    category: 'set',
    kind: 'vial-set',
    dimensions: { box: { width: 22, height: 58, depth: 22 }, vial: { diameter: 17, height: 40 } },
  },
  {
    id: 'S10',
    group: 'Vials',
    type: 'Vial Set',
    name: 'Vial 10ml + Box',
    description: 'Tuck-end carton with its glass vial',
    category: 'set',
    kind: 'vial-set',
    dimensions: { box: { width: 32, height: 80, depth: 32 }, vial: { diameter: 24, height: 58 } },
  },

  // Product lines and kits
  row('VR3', 3, 'Vial Line-up, 3 vials', { diameter: 24, height: 58 }),
  row('VR5', 5, 'Vial Line-up, 5 vials', { diameter: 24, height: 58 }),
  hero('VH5', 5, 'Hero Line-up, 5 vials', { diameter: 24, height: 58 }),
  hero('VH7', 7, 'Hero Line-up, 5 vials + 2 sprays', { diameter: 24, height: 58 }, true),
  fitted('VG5', 'vial-gift', 5, 'Gift Box, 5 vials', 'Gift Box', 'Rigid presentation box with a moulded insert', '#23365c', { diameter: 24, height: 58 }),
  fitted('VW2', 'vial-window', 2, 'Window Box, 2 vials', 'Window Box', 'Carton with a window and a moulded tray', '#23365c', { diameter: 24, height: 58 }),
  kit('K05', 5, 'Kit Box, 5 vials', { diameter: 24, height: 58 }),
  kit('K10', 10, 'Kit Box, 10 vials', { diameter: 24, height: 58 }),

  // Labels / stickers (thin box mesh)
  {
    id: 'L01',
    group: 'Print & labels',
    type: 'Sticker',
    name: 'Rectangle Label',
    description: 'Rectangular sticker',
    category: 'label',
    kind: 'label',
    dimensions: { width: 30, height: 15, depth: 0.5 },
  },
  {
    id: 'L02',
    group: 'Print & labels',
    type: 'Sticker',
    name: 'Large Rectangle Label',
    description: 'Rectangular sticker',
    category: 'label',
    kind: 'label',
    dimensions: { width: 50, height: 25, depth: 0.5 },
  },
  {
    id: 'L03',
    group: 'Print & labels',
    type: 'Full Wrap Label',
    name: 'Full Wrap Label',
    description: 'Full-wrap label',
    category: 'label',
    kind: 'label',
    dimensions: { width: 70, height: 30, depth: 0.5 },
  },

  // More folding cartons
  tuck('SQ01', 'Square Box', 'Square Box', 80, 80, 80),
  tuck('PF02', 'Perfume Box 50ml', 'Perfume Box', 55, 115, 40),
  tuck('PR02', 'Product Box (Cosmetics)', 'Product Box', 90, 150, 50),
  tuck('FD01', 'Burger Box', 'Food Box', 110, 80, 110, 'mailer'),
  tuck('FD02', 'Cereal Box', 'Food Box', 190, 280, 60),
  tuck('FL01', 'Folding Box (Flat)', 'Folding Box', 120, 40, 90),
  tuck('TE01', 'Tall Tuck End Box', 'Tuck End Box', 70, 140, 30),
  tuck('SH01', 'Shipping Box (Large)', 'Shipping Box', 400, 300, 300, 'mailer'),

  ...OBJECT_PRESETS,
];

export const DEFAULT_PRESET_ID = 'B034';

/** Default preset for each category, used when switching category tabs. */
export const CATEGORY_DEFAULTS: Record<PackagingCategory, string> = {
  box: 'B034',
  bottle: 'V10',
  set: 'S10',
  label: 'L01',
  object: 'AT01',
};


export function getPreset(id: string): PackagingPreset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0];
}

/* ------------------------------------------------------------------ */
/* Custom sizes & units                                               */
/* ------------------------------------------------------------------ */

/** A user-entered size that replaces a preset's dimensions (mm). Sets only resize the box, kits only the vials. */
export type SizeOverride = BoxDimensions | CylinderDimensions;

/** The 3D model of a studio photo: its own bottles in a row. */
export function mixPreset(preset: BottlePreset, bottles: Bottle[], arrange: Arrange): BottlePreset {
  const first = BOTTLES[bottles[0].kind].sprite;
  return {
    ...preset,
    photo: undefined,
    kind: first === 'dropper' || first === 'nasal' ? first : first === 'pills' ? 'jar' : 'vial',
    dimensions: bottleSize(bottles[0].kind),
    count: bottles.length > 1 ? bottles.length : undefined,
    mix: { bottles, arrange },
  };
}

/** Where the bottles of a mix stand in 3D, in mm. */
export function mixLayout({ bottles, arrange }: NonNullable<BottlePreset['mix']>): { x: number; z: number; diameter: number; height: number }[] {
  const middle = (bottles.length - 1) / 2;
  let edge = 0;
  const items = bottles.map(({ kind }, i) => {
    const { diameter, height } = bottleSize(kind);
    const x = i ? edge + (arrange === 'group' ? -3 : 9) + diameter / 2 : 0;
    edge = x + diameter / 2;
    const back = arrange === 'group' ? Math.abs(i - (bottles.length === 2 ? 0 : middle)) * -24 : 0;
    return { x, z: back, diameter, height };
  });
  const [left, right] = [items[0].x - items[0].diameter / 2, edge];
  const depth = Math.min(...items.map((p) => p.z)) / 2;
  return items.map((p) => ({ ...p, x: p.x - (left + right) / 2, z: p.z - depth }));
}

/** The preset with its dimensions replaced by a custom size, when one is set. */
export function resolvePreset(preset: PackagingPreset, size: SizeOverride | null): PackagingPreset {
  if (!size || preset.photo) return preset;
  if (preset.category === 'bottle' && 'diameter' in size) return { ...preset, dimensions: size };
  if (isFittedBox(preset) && 'diameter' in size) return { ...preset, dimensions: { box: VIAL_BOXES[preset.kind](size, preset.count ?? 5), vial: size } };
  if (preset.kind === 'vial-set' && 'width' in size) return { ...preset, dimensions: { ...preset.dimensions, box: size } };
  if ((preset.category === 'box' || preset.category === 'label' || preset.category === 'object') && 'width' in size) {
    return { ...preset, dimensions: size };
  }
  return preset;
}

/** The editable dimensions of a preset (the box of a set, the vials of a kit). */
export function editableSize(preset: PackagingPreset): SizeOverride {
  if (isFittedBox(preset)) return preset.dimensions.vial;
  return preset.category === 'set' ? preset.dimensions.box : preset.dimensions;
}

export type Unit = 'mm' | 'in';
export const MM_PER_INCH = 25.4;

export function fromMm(mm: number, unit: Unit): number {
  return unit === 'mm' ? mm : mm / MM_PER_INCH;
}

export function toMm(value: number, unit: Unit): number {
  return unit === 'mm' ? value : value * MM_PER_INCH;
}

function fmt(mm: number, unit: Unit): string {
  const v = fromMm(mm, unit);
  return unit === 'mm' ? `${Math.round(v * 10) / 10}` : `${Math.round(v * 100) / 100}`;
}

/** Human-readable dimension string, e.g. "25 × 50 × 25 mm" or "Ø22 × 48 mm". */
export function formatDimensions(preset: PackagingPreset, unit: Unit = 'mm'): string {
  if (preset.category === 'bottle') {
    if (preset.mix && preset.count) return `${preset.count} bottles`;
    const { diameter, height } = preset.dimensions;
    return `${preset.count ? `${preset.count} × ` : ''}Ø${fmt(diameter, unit)} × ${fmt(height, unit)} ${unit}`;
  }
  if (preset.category === 'set') {
    const { box, vial } = preset.dimensions;
    return `Box ${fmt(box.width, unit)} × ${fmt(box.height, unit)} × ${fmt(box.depth, unit)} · Vial Ø${fmt(vial.diameter, unit)} × ${fmt(vial.height, unit)} ${unit}`;
  }
  const { width, height, depth } = preset.dimensions;
  if (preset.category === 'object' && preset.kind in LATHE_SPECS && width === depth) {
    return `Ø${fmt(width, unit)} × ${fmt(height, unit)} ${unit}`;
  }
  return `${fmt(width, unit)} × ${fmt(height, unit)} × ${fmt(depth, unit)} ${unit}`;
}

/** Whether the model has a lid that can be opened (boxes and the box of a set). */
export function canOpen(preset: PackagingPreset): boolean {
  if (preset.photo) return false;
  return preset.category === 'box' || preset.category === 'set' || (preset.category === 'object' && isOpenable(preset.kind));
}

/** Board thickness in mm, used for the opening box panels. */
export function boardThickness(preset: PackagingPreset): number {
  return preset.kind === 'mailer' ? 3 : preset.kind === 'vial-kit' || preset.kind === 'vial-gift' ? 2 : 0.6;
}

/* ------------------------------------------------------------------ */
/* Artwork faces                                                      */
/* ------------------------------------------------------------------ */

export type BoxFace = 'right' | 'left' | 'top' | 'bottom' | 'front' | 'back';

/** The labels of the second and later products in a line-up or box. The first one is `front`, or `label` in a box. */
export type RowFace = 'front2' | 'front3' | 'front4' | 'front5' | 'front6' | 'front7';

/**
 * Box faces, `inside` for the underside of a gift box lid, `label` for the vial in a vial + box set, the labels of a line-up, and `dieline`: one
 * full-net artwork that is split across every face (see lib/dieline.ts). A per-face upload overrides the dieline.
 */
export type FaceKey = BoxFace | RowFace | 'label' | 'inside' | 'dieline';

const ROW_FACES: RowFace[] = ['front2', 'front3', 'front4', 'front5', 'front6', 'front7'];

/** The label face of each product that has its own, left to right; empty when there is only one label. */
export function rowFaces(preset: PackagingPreset): (RowFace | 'front' | 'label')[] {
  const count = preset.category === 'bottle' ? preset.count : preset.kind === 'vial-gift' || preset.kind === 'vial-window' ? preset.count : 0;
  return count ? [preset.category === 'set' ? 'label' : 'front', ...ROW_FACES.slice(0, count - 1)] : [];
}

/** What a design upload for one product of a line is called. */
export function rowName(preset: PackagingPreset, index: number): string {
  const kind = preset.category === 'bottle' && preset.mix?.bottles[index]?.kind;
  return kind ? `${index + 1}. ${BOTTLES[kind].name}` : `Vial ${index + 1} label`;
}

/** Three.js BoxGeometry material order: [+X, -X, +Y, -Y, +Z, -Z]. */
export const BOX_FACE_ORDER: BoxFace[] = ['right', 'left', 'top', 'bottom', 'front', 'back'];

/** Order the faces are listed in the inspector UI. */
export const FACE_UI_ORDER: BoxFace[] = ['front', 'back', 'left', 'right', 'top', 'bottom'];

export const FACE_LABELS: Record<FaceKey, string> = {
  right: 'Right (+X)',
  left: 'Left (−X)',
  top: 'Top (+Y)',
  bottom: 'Bottom (−Y)',
  front: 'Front (+Z)',
  back: 'Back (−Z)',
  front2: 'Vial 2',
  front3: 'Vial 3',
  front4: 'Vial 4',
  front5: 'Vial 5',
  front6: 'Vial 6',
  front7: 'Vial 7',
  label: 'Vial label',
  inside: 'Inside of the lid',
  dieline: 'Full dieline',
};

/** Faces that accept a separate per-face upload (the dieline is handled separately). */
export function facesOf(preset: PackagingPreset): FaceKey[] {
  const { category } = preset;
  if (category === 'bottle' && preset.count) return rowFaces(preset);
  if (category === 'box') return FACE_UI_ORDER;
  if (category === 'set') return ['label', ...rowFaces(preset).slice(1), ...FACE_UI_ORDER, ...(preset.kind === 'vial-gift' ? (['inside'] as const) : [])];
  if (category === 'object') return ['front', 'back'];
  return ['front'];
}

/** Map of face → object URL of the uploaded image (null when empty). */
export type ArtworkMap = Record<FaceKey, string | null>;

export const EMPTY_ARTWORK: ArtworkMap = {
  right: null,
  left: null,
  top: null,
  bottom: null,
  front: null,
  back: null,
  front2: null,
  front3: null,
  front4: null,
  front5: null,
  front6: null,
  front7: null,
  label: null,
  inside: null,
  dieline: null,
};

/* ------------------------------------------------------------------ */
/* Material finishes                                                  */
/* ------------------------------------------------------------------ */

export type FinishId = 'matte' | 'glossy' | 'kraft' | 'corrugated' | 'metallic';

export interface FinishPreset {
  id: FinishId;
  label: string;
  roughness: number;
  metalness: number;
  /** When set, overrides the user-picked base color. */
  baseColor?: string;
  /** Procedural paper grain applied as a bump map (and as color when there's no artwork). */
  grain?: 'kraft' | 'corrugated';
  /** Color of the inside of an opened box. */
  interiorColor: string;
}

export const FINISHES: Record<FinishId, FinishPreset> = {
  matte: { id: 'matte', label: 'Matte', roughness: 0.75, metalness: 0.05, interiorColor: '#ece9e2' },
  glossy: { id: 'glossy', label: 'Glossy', roughness: 0.15, metalness: 0.15, interiorColor: '#ece9e2' },
  kraft: {
    id: 'kraft',
    label: 'Kraft Paper',
    roughness: 0.9,
    metalness: 0,
    baseColor: '#c49a6c',
    grain: 'kraft',
    interiorColor: '#b98d5f',
  },
  corrugated: {
    id: 'corrugated',
    label: 'Corrugated Board',
    roughness: 0.95,
    metalness: 0,
    baseColor: '#b8905f',
    grain: 'corrugated',
    interiorColor: '#a8814f',
  },
  metallic: { id: 'metallic', label: 'Metallic Foil', roughness: 0.28, metalness: 0.85, interiorColor: '#d9d9d9' },
};

export const FINISH_ORDER: FinishId[] = ['matte', 'glossy', 'kraft', 'corrugated', 'metallic'];

export const DEFAULT_BASE_COLOR = '#f5f5f4';

/** Distance between the products of a line-up, and how far the outer ones stand back, in diameters. */
export const ROW_STEP = 1.32;
export const ROW_BEND = 0.4;

/** World bounding size of a preset in mm (x, y, z), including stands, straps, handles and so on. */
export function presetBoundsMm(preset: PackagingPreset): [number, number, number] {
  if (preset.category === 'object') {
    const { width, height, depth } = preset.dimensions;
    return objectBoundsMm(preset.kind, width, height, depth);
  }
  if (preset.category === 'bottle') {
    if (preset.mix) {
      const items = mixLayout(preset.mix);
      const reach = (of: (p: (typeof items)[number]) => number) => Math.max(...items.map(of));
      return [reach((p) => Math.abs(p.x) + p.diameter / 2) * 2, reach((p) => p.height), reach((p) => Math.abs(p.z) + p.diameter / 2) * 2];
    }
    const { diameter, height } = preset.dimensions;
    const n = preset.count ?? 1;
    if (preset.hero) {
      const items = heroLayout(preset.dimensions, n, preset.hero.sprays);
      const reach = Math.max(...items.map((p) => Math.abs(p.x) + p.diameter / 2));
      return [reach * 2, Math.max(...items.map((p) => p.height)), Math.max(...items.map((p) => Math.abs(p.z) + p.diameter / 2)) * 2];
    }
    return [diameter + (n - 1) * diameter * ROW_STEP, height, diameter * (n > 1 ? 1 + ROW_BEND : 1)];
  }
  if (isFittedBox(preset)) {
    const { width, height, depth } = preset.dimensions.box;
    return [width, height, depth];
  }
  if (preset.category === 'set') {
    const { box, vial } = preset.dimensions;
    return [box.width + vial.diameter * 0.35 + vial.diameter, Math.max(box.height, vial.height), Math.max(box.depth, vial.diameter)];
  }
  const { width, height, depth } = preset.dimensions;
  return [width, height, depth];
}
