import { mainFont, runsOf } from './fonts';
import { PT, safeMargin, textOf, type LabelDesign, type LabelItem, type TextItem } from './model';

/**
 * Turns a design into plain outlines and pictures. The canvas, the mockup and the print file all
 * draw this same result, so they cannot differ.
 */

export interface Mark {
  /** SVG path in mm, from the item's top left corner. */
  path: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

export interface Drawn {
  id: string;
  item: LabelItem;
  /** Top left corner and size before turning; items turn around their middle. */
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  opacity: number;
  marks: Mark[];
  image?: string;
  /** Size of the text as drawn, in points. */
  size?: number;
}

const LINE_HEIGHT = 1.2;
const LETTERS = { kerning: true };
const n = (v: number) => Number(v.toFixed(4));

function rectPath(x: number, y: number, w: number, h: number, radius: number): string {
  const r = Math.min(Math.max(0, radius), w / 2, h / 2);
  if (!r) return `M${n(x)} ${n(y)}H${n(x + w)}V${n(y + h)}H${n(x)}Z`;
  return cornered(x, y, w, h, r, r);
}

/** A rectangle with elliptical corners; with corners of half its size it is an ellipse. */
function cornered(x: number, y: number, w: number, h: number, rx: number, ry: number): string {
  const kx = rx * 0.44772;
  const ky = ry * 0.44772;
  const [r, b] = [x + w, y + h];
  const c = (...v: number[]) => `C${v.map(n).join(' ')}`;
  return (
    `M${n(x + rx)} ${n(y)}L${n(r - rx)} ${n(y)}${c(r - kx, y, r, y + ky, r, y + ry)}` +
    `L${n(r)} ${n(b - ry)}${c(r, b - ky, r - kx, b, r - rx, b)}` +
    `L${n(x + rx)} ${n(b)}${c(x + kx, b, x, b - ky, x, b - ry)}` +
    `L${n(x)} ${n(y + ry)}${c(x, y + ky, x + kx, y, x + rx, y)}Z`
  );
}

function measure(design: LabelDesign, item: TextItem, text: string, size: number) {
  const options = { ...LETTERS, letterSpacing: item.spacing };
  const em = size * PT;
  const lines = text.split('\n').map((line) => {
    const runs = runsOf(line, item, design.fonts) ?? [];
    let width = 0;
    const placed = runs.map((run) => {
      const at = width;
      width += run.font.getAdvanceWidth(run.text, em, options);
      return { ...run, at };
    });
    // The space after the last letter would push the line off its middle.
    if (runs.length) width -= item.spacing * em;
    return { runs: placed, width };
  });
  const boxed = item.fill || item.stroke;
  // A little more room at the sides than above looks even around letters.
  const padX = boxed ? item.padding * 1.4 : 0;
  const padY = boxed ? item.padding * 0.6 : 0;
  const inner = Math.max(em * 0.2, ...lines.map((l) => l.width));
  return { lines, em, options, padX, padY, inner, w: inner + 2 * padX, h: lines.length * em * LINE_HEIGHT + 2 * padY };
}

function drawText(design: LabelDesign, item: TextItem, product: number): Omit<Drawn, 'id' | 'item' | 'rotation' | 'opacity'> | null {
  const font = mainFont(item, design.fonts);
  if (!font) return null;
  const text = textOf(design, item, product);
  let size = item.size;
  let m = measure(design, item, text, size);
  if (item.shrink && !item.rotation) {
    const safe = safeMargin(design);
    const toLeft = item.x - safe;
    const toRight = design.width - safe - item.x;
    const room = item.align === 'left' ? toRight : item.align === 'right' ? toLeft : 2 * Math.min(toLeft, toRight);
    if (room > 0 && m.w > room) {
      size *= Math.max(0.25, (room - 2 * m.padX) / Math.max(0.01, m.inner));
      m = measure(design, item, text, size);
    }
  }
  const { ascender, descender, unitsPerEm } = font;
  const baseline = (LINE_HEIGHT - (ascender - descender) / unitsPerEm) / 2 + ascender / unitsPerEm;
  const marks: Mark[] = [];
  if (item.fill || item.stroke) {
    const line = item.stroke ? Math.max(0.1, m.em * 0.06) : 0;
    marks.push({
      path: rectPath(line / 2, line / 2, m.w - line, m.h - line, item.radius),
      ...(item.fill ? { fill: item.fill } : {}),
      ...(item.stroke ? { stroke: item.stroke, strokeWidth: line } : {}),
    });
  }
  let path = '';
  m.lines.forEach((line, i) => {
    const spare = m.inner - line.width;
    const x = m.padX + (item.align === 'left' ? 0 : item.align === 'right' ? spare : spare / 2);
    const y = m.padY + (i * LINE_HEIGHT + baseline) * m.em;
    for (const run of line.runs) path += run.font.getPath(run.text, x + run.at, y, m.em, m.options).toPathData(4);
  });
  if (path) marks.push({ path, fill: item.color });
  const x = item.x - (item.align === 'left' ? 0 : item.align === 'right' ? m.w : m.w / 2);
  return { x, y: item.y, w: m.w, h: m.h, marks, size };
}

export function drawItem(design: LabelDesign, item: LabelItem, product = design.product): Drawn | null {
  const base = { id: item.id, item, rotation: item.rotation, opacity: item.opacity };
  if (item.type === 'text') {
    const text = drawText(design, item, product);
    return text && { ...base, ...text };
  }
  const { x, y, w, h } = item;
  if (item.type === 'image') return { ...base, x, y, w, h, marks: [], image: item.src };
  const inset = item.stroke ? item.strokeWidth / 2 : 0;
  const [iw, ih] = [Math.max(0.01, w - 2 * inset), Math.max(0.01, h - 2 * inset)];
  const path = item.shape === 'ellipse' ? cornered(inset, inset, iw, ih, iw / 2, ih / 2) : rectPath(inset, inset, iw, ih, item.radius);
  const mark: Mark = { path };
  if (item.fill) mark.fill = item.fill;
  if (item.stroke) Object.assign(mark, { stroke: item.stroke, strokeWidth: item.strokeWidth });
  return { ...base, x, y, w, h, marks: item.fill || item.stroke ? [mark] : [] };
}

/** Everything that shows, bottom to top. */
export function layout(design: LabelDesign, product = design.product): Drawn[] {
  return design.items.filter((i) => !i.hidden).map((i) => drawItem(design, i, product)).filter((d): d is Drawn => d !== null);
}

/** Box around an item after turning. */
export function bounds(d: Pick<Drawn, 'x' | 'y' | 'w' | 'h' | 'rotation'>) {
  const a = (d.rotation * Math.PI) / 180;
  const w = Math.abs(d.w * Math.cos(a)) + Math.abs(d.h * Math.sin(a));
  const h = Math.abs(d.w * Math.sin(a)) + Math.abs(d.h * Math.cos(a));
  const cx = d.x + d.w / 2;
  const cy = d.y + d.h / 2;
  return { left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2, cx, cy };
}

/** Text or logos that come too close to the cut line. */
export function outsideSafe(design: LabelDesign, d: Drawn): boolean {
  if (d.item.locked || d.item.type !== 'text') return false;
  const safe = safeMargin(design) - 0.05;
  const b = bounds(d);
  return b.left < safe || b.top < safe || b.right > design.width - safe || b.bottom > design.height - safe;
}
