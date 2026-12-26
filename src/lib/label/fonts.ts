import { useEffect, useState } from 'react';
import type { Font } from 'opentype.js';
import { textOf, type LabelDesign, type OwnFont, type TextItem } from './model';

/** Font files are in public/fonts, made by tools/fonts/make_fonts.py. */
export const FONTS: { id: string; name: string; weights: number[] }[] = [
  { id: 'inter', name: 'Inter', weights: [400, 500, 600, 700, 900] },
  { id: 'dm-sans', name: 'DM Sans', weights: [400, 500, 600, 700, 900] },
  { id: 'space-grotesk', name: 'Space Grotesk', weights: [400, 500, 600, 700] },
  { id: 'montserrat', name: 'Montserrat', weights: [400, 500, 600, 700, 900] },
  { id: 'poppins', name: 'Poppins', weights: [400, 500, 600, 700, 900] },
  { id: 'archivo', name: 'Archivo', weights: [400, 500, 600, 700, 900] },
  { id: 'roboto-condensed', name: 'Roboto Condensed', weights: [400, 500, 600, 700, 900] },
  { id: 'oswald', name: 'Oswald', weights: [400, 500, 600, 700] },
  { id: 'bebas-neue', name: 'Bebas Neue', weights: [400] },
  { id: 'playfair-display', name: 'Playfair Display', weights: [400, 500, 600, 700, 900] },
  { id: 'lora', name: 'Lora', weights: [400, 500, 600, 700] },
  { id: 'jetbrains-mono', name: 'JetBrains Mono', weights: [400, 500, 600, 700] },
];

export const WEIGHT_NAMES: Record<number, string> = { 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 900: 'Black' };

export const weightsOf = (font: string) => FONTS.find((f) => f.id === font)?.weights ?? [400];
export const nearestWeight = (font: string, weight: number) =>
  weightsOf(font).reduce((best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best));

const loaded = new Map<string, Font>();
const loading = new Map<string, Promise<Font | null>>();

function load(url: string): Promise<Font | null> {
  let job = loading.get(url);
  if (!job) {
    job = Promise.all([import('opentype.js'), fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))]).then(
      ([{ parse }, data]) => {
        const font = parse(data);
        loaded.set(url, font);
        return font;
      },
    );
    job.catch(() => loading.delete(url));
    loading.set(url, job);
  }
  return job;
}

/** Files to look a letter up in: the chosen font first, then Inter for letters it doesn't have. */
function chain(item: Pick<TextItem, 'font' | 'weight'>, own: OwnFont[]): string[] {
  const file = (font: string, set: string) => `/fonts/${font}-${set}-${nearestWeight(font, item.weight)}.woff`;
  const mine = own.find((f) => f.id === item.font);
  const first = mine ? [mine.data] : FONTS.some((f) => f.id === item.font) ? ['latin', 'latin-ext'].map((s) => file(item.font, s)) : [];
  return [...new Set([...first, ...['latin', 'latin-ext', 'greek'].map((s) => file('inter', s))])];
}

export interface Run {
  font: Font;
  text: string;
}

/** Cuts a line into pieces that each fit one font file. Null while the font is still loading. */
export function runsOf(line: string, item: Pick<TextItem, 'font' | 'weight'>, own: OwnFont[]): Run[] | null {
  const files = chain(item, own);
  const main = loaded.get(files[0]);
  if (!main) return null;
  const runs: Run[] = [];
  for (const char of line) {
    const hit = files.find((f) => loaded.get(f)?.charToGlyphIndex(char));
    const font = (hit && loaded.get(hit)) || main;
    const last = runs[runs.length - 1];
    if (last?.font === font) last.text += char;
    else runs.push({ font, text: char });
  }
  return runs;
}

/** The font that sets the line height. */
export const mainFont = (item: Pick<TextItem, 'font' | 'weight'>, own: OwnFont[]) => loaded.get(chain(item, own)[0]) ?? null;

async function ensureText(text: string, item: TextItem, own: OwnFont[]) {
  const files = chain(item, own);
  let missing = [...new Set(text.replace(/\s/g, ''))];
  for (const [i, file] of files.entries()) {
    if (i && !missing.length) return;
    const font = await load(file);
    missing = missing.filter((c) => !font?.charToGlyphIndex(c));
  }
}

/** Loads every font file the design needs, for all products. */
export async function ensureFonts(design: LabelDesign): Promise<void> {
  const texts = design.items.filter((i): i is TextItem => i.type === 'text');
  await Promise.all(texts.map((item) => ensureText(design.products.map((_, p) => textOf(design, item, p)).join(''), item, design.fonts)));
}

/** Counts up whenever more fonts are ready, so drawings that depend on them are made again. */
export function useLabelFonts(design: LabelDesign | null): { version: number; failed: boolean } {
  const [state, setState] = useState({ version: 0, failed: false });
  useEffect(() => {
    if (!design) return;
    let live = true;
    const before = loaded.size;
    ensureFonts(design).then(
      () => live && setState((s) => (loaded.size !== before || s.failed || !s.version ? { version: s.version + 1, failed: false } : s)),
      () => live && setState((s) => ({ version: s.version + 1, failed: true })),
    );
    return () => {
      live = false;
    };
  }, [design]);
  return state;
}

/** Checks an uploaded font and prepares it for the design. */
export async function readFont(file: File): Promise<OwnFont> {
  const { parse } = await import('opentype.js');
  try {
    if (!parse(await file.arrayBuffer()).charToGlyphIndex('A')) throw new Error();
  } catch {
    throw new Error(`"${file.name}" could not be used. Choose a TTF, OTF or WOFF font.`);
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`"${file.name}" could not be read.`));
    reader.readAsDataURL(file);
  });
  const name = file.name.replace(/\.[^.]+$/, '');
  return { id: `own:${name}`, name, data };
}
