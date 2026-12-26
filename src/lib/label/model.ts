import { frontPrintSize } from '../../components/ObjectModels';
import { getModelLayout } from '../../components/PackagingModel';
import { buildDieline } from '../dieline';
import { LATHE_SPECS } from '../objectSpecs';
import { facesForCategory, type FaceKey, type PackagingPreset } from '../../constants/presets';

/** A label designed inside the app. All sizes are in mm, text sizes in points, y points down. */

interface ItemBase {
  id: string;
  /**
   * The top edge, and the edge the item is lined up on: left, or for text whichever side `align`
   * names. Text keeps its place this way when it gets longer or shorter.
   */
  x: number;
  y: number;
  /** Degrees, clockwise. */
  rotation: number;
  opacity: number;
  /** Can't be picked up on the canvas, only from the layer list. */
  locked?: boolean;
  hidden?: boolean;
}

export type Align = 'left' | 'center' | 'right';

export interface TextItem extends ItemBase {
  type: 'text';
  text: string;
  font: string;
  weight: number;
  size: number;
  color: string;
  align: Align;
  /** Extra space between letters, in em. */
  spacing: number;
  /** A box around the text that grows with it. */
  fill: string | null;
  stroke: string | null;
  padding: number;
  radius: number;
  /** Every product has its own wording here. */
  perProduct: boolean;
  /** Gets smaller instead of running off the label. */
  shrink: boolean;
}

export interface ImageItem extends ItemBase {
  type: 'image';
  name: string;
  /** PNG or JPEG data URL. */
  src: string;
  w: number;
  h: number;
  /** Width of the picture in pixels, to tell how sharp it prints. */
  pixels: number;
}

export interface ShapeItem extends ItemBase {
  type: 'shape';
  shape: 'rect' | 'ellipse';
  w: number;
  h: number;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  radius: number;
}

export type LabelItem = TextItem | ImageItem | ShapeItem;

export interface OwnFont {
  id: string;
  name: string;
  /** The font file as a data URL. */
  data: string;
}

export interface LabelDesign {
  /** Finished size, without bleed. */
  width: number;
  height: number;
  bleed: number;
  /** null leaves the product showing through. */
  background: string | null;
  /** Bottom to top. */
  items: LabelItem[];
  /** One entry per product: the wording of each `perProduct` text, by item id. Never empty. */
  products: Record<string, string>[];
  /** The product shown on the mockup. */
  product: number;
  fonts: OwnFont[];
}

export const PT = 25.4 / 72;
export const BLEEDS = [0, 2, 3];
export const newId = () => Math.random().toString(36).slice(2, 10);
export const round = (v: number, step = 0.01) => Number((Math.round(v / step) * step).toFixed(4));

/** Distance to keep text away from the cut. */
export const safeMargin = (d: Pick<LabelDesign, 'width' | 'height'>) => Math.min(2, Math.min(d.width, d.height) * 0.07);

export function textOf(design: LabelDesign, item: TextItem, product = design.product): string {
  return item.perProduct ? (design.products[product]?.[item.id] ?? item.text) : item.text;
}

/** The product's first own wording, used to name it. */
export function productName(design: LabelDesign, product: number): string {
  const own = design.items.filter((i): i is TextItem => i.type === 'text' && i.perProduct);
  return own.map((i) => textOf(design, i, product).replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ') || `Product ${product + 1}`;
}

export function patchItem(design: LabelDesign, id: string, patch: Partial<TextItem> | Partial<ImageItem> | Partial<ShapeItem>): LabelDesign {
  return { ...design, items: design.items.map((i) => (i.id === id ? ({ ...i, ...patch } as LabelItem) : i)) };
}

/** Changes the wording, for the product on show only when the text differs per product. */
export function setText(design: LabelDesign, item: TextItem, text: string, product = design.product): LabelDesign {
  if (!item.perProduct) return patchItem(design, item.id, { text });
  return { ...design, products: design.products.map((p, i) => (i === product ? { ...p, [item.id]: text } : p)) };
}

export function setPerProduct(design: LabelDesign, item: TextItem, on: boolean): LabelDesign {
  if (on) {
    return {
      ...patchItem(design, item.id, { perProduct: true, shrink: true }),
      products: design.products.map((p) => ({ ...p, [item.id]: p[item.id] ?? item.text })),
    };
  }
  return patchItem(design, item.id, { perProduct: false, text: textOf(design, item) });
}

export function removeItem(design: LabelDesign, id: string): LabelDesign {
  return {
    ...design,
    items: design.items.filter((i) => i.id !== id),
    products: design.products.map(({ [id]: _gone, ...rest }) => rest),
  };
}

export function duplicateItem(design: LabelDesign, id: string): { design: LabelDesign; id: string } | null {
  const at = design.items.findIndex((i) => i.id === id);
  if (at < 0) return null;
  const item = design.items[at];
  const shift = Math.min(design.width, design.height) * 0.06;
  const copy = { ...item, id: newId(), x: round(item.x + shift), y: round(item.y + shift), locked: false };
  const items = [...design.items];
  items.splice(at + 1, 0, copy);
  const products = design.products.map((p) => (id in p ? { ...p, [copy.id]: p[id] } : p));
  return { design: { ...design, items, products }, id: copy.id };
}

export function moveLayer(design: LabelDesign, id: string, by: 1 | -1): LabelDesign {
  const at = design.items.findIndex((i) => i.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= design.items.length) return design;
  const items = [...design.items];
  [items[at], items[to]] = [items[to], items[at]];
  return { ...design, items };
}

export const newText = (design: LabelDesign, patch: Partial<TextItem> = {}): TextItem => ({
  id: newId(),
  type: 'text',
  text: 'Your text',
  x: round(design.width / 2),
  y: round(design.height * 0.4),
  rotation: 0,
  opacity: 1,
  font: 'inter',
  weight: 500,
  size: round((design.height * 0.12) / PT, 0.5),
  color: '#111111',
  align: 'center',
  spacing: 0,
  fill: null,
  stroke: null,
  padding: round(design.height * 0.03, 0.1),
  radius: 0,
  perProduct: false,
  shrink: false,
  ...patch,
});

export const newShape = (design: LabelDesign, shape: ShapeItem['shape'], patch: Partial<ShapeItem> = {}): ShapeItem => {
  const side = Math.min(design.width, design.height) * 0.35;
  return {
    id: newId(),
    type: 'shape',
    shape,
    w: round(side),
    h: round(side),
    x: round((design.width - side) / 2),
    y: round((design.height - side) / 2),
    rotation: 0,
    opacity: 1,
    fill: '#7657ff',
    stroke: null,
    strokeWidth: round(design.height * 0.01, 0.05),
    radius: 0,
    ...patch,
  };
};

/** Makes a picture cover the whole label, bleed included. */
export function coverLabel(design: LabelDesign, item: Pick<ImageItem, 'w' | 'h'>): Pick<ImageItem, 'x' | 'y' | 'w' | 'h' | 'rotation'> {
  const scale = Math.max((design.width + 2 * design.bleed) / item.w, (design.height + 2 * design.bleed) / item.h);
  const w = round(item.w * scale, 0.001);
  const h = round(item.h * scale, 0.001);
  return { w, h, x: round((design.width - w) / 2, 0.001), y: round((design.height - h) / 2, 0.001), rotation: 0 };
}

/* ---------------- Starting points ---------------- */

/** The side of the product a label made here is printed on. */
export function labelFace(preset: PackagingPreset): FaceKey {
  return preset.category === 'set' ? 'label' : facesForCategory(preset.category)[0];
}

/** Degrees to turn a wrapped label so that its unlocked text and logos face the front. */
export function frontTurn(design: LabelDesign): number {
  const near = design.items.filter((i) => !i.locked && !i.hidden && i.type !== 'shape');
  if (!near.length) return 0;
  // Where a text ends is only known once its font has loaded; half an em per letter is close enough.
  const spans = near.map((i) => {
    const w = i.type === 'text' ? Math.max(...textOf(design, i).split('\n').map((l) => l.length)) * i.size * PT * 0.55 : i.w;
    const left = i.x - (i.type !== 'text' || i.align === 'left' ? 0 : i.align === 'right' ? w : w / 2);
    return [left, left + w];
  });
  const middle = (Math.min(...spans.map((s) => s[0])) + Math.max(...spans.map((s) => s[1]))) / 2;
  const arc = (design.width / design.height < 1.6 ? 110 : 355) * (0.5 - middle / design.width);
  return Math.round(Math.max(-180, Math.min(180, arc)));
}

const sizes = new WeakMap<PackagingPreset, { width: number; height: number }>();

/** Size of the area a label made here is printed on, in mm. */
export function labelSize(preset: PackagingPreset): { width: number; height: number } {
  const size = sizes.get(preset) ?? printArea(preset);
  sizes.set(preset, size);
  return size;
}

function printArea(preset: PackagingPreset): { width: number; height: number } {
  if (preset.category === 'object') {
    const { width, height, depth } = preset.dimensions;
    const k = getModelLayout(preset).unitsPerMm;
    const print = frontPrintSize(preset.kind, [width * k, height * k, depth * k]);
    // Clothes: a print over the chest.
    return print ? { width: round(print.width / k, 0.1), height: round(print.height / k, 0.1) } : { width: round(width * 0.5, 1), height: round(width * 0.6, 1) };
  }
  const panel = buildDieline(preset).panels.find((p) => p.face === labelFace(preset))!;
  return { width: round(panel.w, 0.1), height: round(panel.h, 0.1) };
}

export function blankDesign(preset: PackagingPreset): LabelDesign {
  const wearable = preset.group === 'Clothing';
  return {
    ...labelSize(preset),
    bleed: preset.category === 'object' ? 0 : 2,
    background: wearable ? null : '#ffffff',
    items: [],
    products: [{}],
    product: 0,
    fonts: [],
  };
}

/** Product name, dose, purity and small print, set out on the front of the label. */
export function starterDesign(preset: PackagingPreset): LabelDesign {
  const blank = blankDesign(preset);
  // Straight on the fabric there is no background to put white text on.
  const bare = blank.background === null;
  const design = bare ? blank : { ...blank, background: '#0b1f4b' };
  const ink = bare ? '#111111' : '#ffffff';
  const { width: W, height: H } = design;
  // Tall products get the same block across their width instead of their height.
  const u = Math.min(H, W * 0.6);
  // Cans and cups can't be turned like the bottles, so the text goes in the middle of the wrap, at the front.
  const wrapped = preset.category === 'object' && preset.kind in LATHE_SPECS && W / H > 1.8;
  const x = round(Math.max(safeMargin(design), W * (wrapped ? 0.38 : 0.06)));
  const top = (H - u) / 2;
  const pt = (share: number) => round((u * share) / PT, 0.5);
  const text = (y: number, patch: Partial<TextItem>) =>
    newText(design, { align: 'left', color: ink, x, y: round(top + u * y), ...patch });
  const name = text(0.28, { text: 'Product name', weight: 700, size: pt(0.13), perProduct: true, shrink: true });
  const dose = text(0.46, {
    text: '10 mg',
    weight: 700,
    size: pt(0.11),
    color: bare ? '#ffffff' : '#0b1f4b',
    fill: ink,
    padding: round(u * 0.025, 0.1),
    perProduct: true,
    shrink: true,
  });
  design.items = [
    ...(bare ? [] : [newShape(design, 'rect', { x: round(W * (wrapped ? 0.75 : 0.62)), y: round(-H * 0.6), w: round(W * 0.14), h: round(H * 2.2), rotation: 28, fill: '#2f6bff', opacity: 0.45, locked: true })]),
    text(0.1, { text: 'YOUR BRAND', weight: 700, size: pt(0.07), spacing: 0.08 }),
    name,
    dose,
    text(0.69, { text: '99% purity', size: pt(0.055), stroke: ink, padding: round(u * 0.025, 0.1) }),
    text(0.83, { text: 'For research use only', size: pt(0.05), weight: 400 }),
  ];
  design.products = [
    { [name.id]: 'Product name', [dose.id]: '10 mg' },
    { [name.id]: 'Second product', [dose.id]: '20 mg' },
  ];
  return design;
}

/* ---------------- Template files ---------------- */

const FILE_KIND = 'moqzuno-label';

export function designFile(design: LabelDesign): Blob {
  return new Blob([JSON.stringify({ kind: FILE_KIND, version: 1, design })], { type: 'application/json' });
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Reads a template file, and refuses anything that isn't one. */
export async function readDesignFile(file: File): Promise<LabelDesign> {
  const wrong = new Error(`"${file.name}" is not a label template.`);
  let data: { kind?: string; design?: LabelDesign };
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw wrong;
  }
  const d = data?.design;
  if (data?.kind !== FILE_KIND || !d || !isNumber(d.width) || !isNumber(d.height) || !(d.width > 0) || !(d.height > 0)) throw wrong;
  if (!Array.isArray(d.items) || !Array.isArray(d.products) || !d.products.length || !Array.isArray(d.fonts)) throw wrong;
  const fine = d.items.every(
    (i) =>
      isNumber(i.x) &&
      isNumber(i.y) &&
      (i.type === 'text'
        ? typeof i.text === 'string' && isNumber(i.size)
        : isNumber(i.w) && isNumber(i.h) && (i.type === 'shape' || (i.type === 'image' && /^data:image\/(png|jpeg);/.test(i.src)))),
  );
  if (!fine || !d.fonts.every((f) => typeof f.data === 'string' && f.data.startsWith('data:'))) throw wrong;
  return { ...d, bleed: isNumber(d.bleed) ? d.bleed : 0, product: 0 };
}
