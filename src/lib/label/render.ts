import { useEffect, useRef, useState } from 'react';
import { canvasBlob, isPdf, openSource } from '../print/client';
import { ensureFonts, useLabelFonts } from './fonts';
import { layout, type Drawn } from './layout';
import { productName, type LabelDesign } from './model';

/** Longest side of a picture kept in a design, sharp enough for 300 dpi on a 30 cm print. */
const PICTURE_EDGE = 3600;
const SHARP_EDGE = 3072;
const DRAFT_EDGE = 1024;
const REST_MS = 260;

const pictures = new Map<string, Promise<HTMLImageElement>>();

function picture(src: string): Promise<HTMLImageElement> {
  let job = pictures.get(src);
  if (!job) {
    const img = new Image();
    img.src = src;
    job = img.decode().then(() => img);
    job.catch(() => pictures.delete(src));
    pictures.set(src, job);
  }
  return job;
}

/** Draws the label without its bleed. */
export async function drawLabel(design: LabelDesign, edge: number, product = design.product): Promise<HTMLCanvasElement> {
  await ensureFonts(design).catch(() => {});
  const scale = edge / Math.max(design.width, design.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(design.width * scale));
  canvas.height = Math.max(1, Math.round(design.height * scale));
  const c = canvas.getContext('2d')!;
  c.imageSmoothingQuality = 'high';
  c.scale(canvas.width / design.width, canvas.height / design.height);
  if (design.background) {
    c.fillStyle = design.background;
    c.fillRect(0, 0, design.width, design.height);
  }
  for (const d of layout(design, product)) {
    const img = d.image ? await picture(d.image).catch(() => null) : null;
    c.save();
    c.globalAlpha = d.opacity;
    c.translate(d.x + d.w / 2, d.y + d.h / 2);
    c.rotate((d.rotation * Math.PI) / 180);
    c.translate(-d.w / 2, -d.h / 2);
    if (img) c.drawImage(img, 0, 0, d.w, d.h);
    for (const mark of d.marks) {
      const path = new Path2D(mark.path);
      if (mark.fill) {
        c.fillStyle = mark.fill;
        c.fill(path);
      }
      if (mark.stroke) {
        c.strokeStyle = mark.stroke;
        c.lineWidth = mark.strokeWidth ?? 0;
        c.stroke(path);
      }
    }
    c.restore();
  }
  return canvas;
}

const NONE: string[] = [];

/**
 * The label as pictures for the mockup, one for each of `products`. They follow every change with a
 * small version, and sharpen when the design rests. Empty until the first ones are ready.
 */
export function useLabelPictures(design: LabelDesign | null, products: number[]): string[] {
  const fonts = useLabelFonts(design);
  const [urls, setUrls] = useState<string[]>(NONE);
  const latest = useRef({ design, products });
  latest.current = { design, products };
  const busy = useRef(false);
  const again = useRef(false);
  const shown = useRef<string[]>(NONE);
  const which = products.join();

  useEffect(() => {
    if (!design) {
      setUrls(NONE);
      return;
    }
    let live = true;
    const show = async (sharp: boolean) => {
      if (busy.current) {
        again.current = true;
        return;
      }
      busy.current = true;
      try {
        do {
          again.current = false;
          const now = latest.current;
          if (!now.design) break;
          // Several small labels in one picture need less detail each.
          const edge = !sharp ? DRAFT_EDGE : now.products.length > 1 ? SHARP_EDGE / 2 : SHARP_EDGE;
          const next: string[] = [];
          for (const product of now.products) next.push(URL.createObjectURL(await canvasBlob(await drawLabel(now.design, edge, product))));
          const old = shown.current;
          shown.current = next;
          setUrls(next);
          // The mockup may still be reading the previous ones.
          setTimeout(() => old.forEach((url) => URL.revokeObjectURL(url)), 4000);
        } while (again.current);
      } catch {
        // Keeps the last good pictures; the next change tries again.
      } finally {
        busy.current = false;
      }
    };
    void show(false);
    const sharpen = () => {
      if (!live) return;
      if (busy.current) timer = window.setTimeout(sharpen, 60);
      else void show(true);
    };
    let timer = window.setTimeout(sharpen, REST_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [design, which, fonts.version]);

  return design ? urls : NONE;
}

/** Reads a picture, or the first page of a PDF, for use inside a design. */
export async function readPicture(file: File): Promise<{ src: string; name: string; pixels: number; aspect: number; opaque: boolean }> {
  if (!isPdf(file) && !file.type.startsWith('image/')) throw new Error(`"${file.name}" is not a picture or PDF.`);
  const source = await openSource(file);
  try {
    const canvas = await source.draw(0, { edge: PICTURE_EDGE }, 'rgba(0,0,0,0)');
    const jpeg = file.type === 'image/jpeg';
    return {
      src: canvas.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.94),
      name: file.name.replace(/\.[^.]+$/, ''),
      pixels: canvas.width,
      aspect: canvas.width / canvas.height,
      opaque: isOpaque(canvas),
    };
  } finally {
    source.close();
  }
}

function isOpaque(picture: HTMLCanvasElement): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 48;
  const c = canvas.getContext('2d')!;
  c.drawImage(picture, 0, 0, 48, 48);
  return c.getImageData(2, 2, 44, 44).data.every((v, i) => i % 4 !== 3 || v > 250);
}

const MM = 72 / 25.4;

/** The print design as a PDF with live shapes, bleed included: one page per product. */
export async function labelPdf(design: LabelDesign): Promise<File> {
  const lib = await import('pdf-lib');
  await ensureFonts(design);
  const { PDFDocument, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix } = lib;
  const color = (hex: string) => {
    const v = parseInt(hex.slice(1), 16);
    return rgb(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255);
  };
  const doc = await PDFDocument.create();
  const embedded = new Map<string, Awaited<ReturnType<typeof doc.embedPng>>>();
  const { bleed } = design;
  const W = design.width + 2 * bleed;
  const H = design.height + 2 * bleed;
  for (let product = 0; product < design.products.length; product++) {
    const page = doc.addPage([W * MM, H * MM]);
    // From here on in mm, from the top left corner of the finished label.
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(MM, 0, 0, MM, bleed * MM, (H - bleed) * MM));
    if (design.background) {
      page.drawRectangle({ x: -bleed, y: -design.height - bleed, width: W, height: H, color: color(design.background) });
    }
    for (const d of layout(design, product)) {
      const a = (-d.rotation * Math.PI) / 180;
      const [cos, sin] = [Math.cos(a), Math.sin(a)];
      page.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(cos, sin, -sin, cos, d.x + d.w / 2, -(d.y + d.h / 2)),
        concatTransformationMatrix(1, 0, 0, 1, -d.w / 2, d.h / 2),
      );
      if (d.image) {
        let image = embedded.get(d.image);
        if (!image) {
          image = d.image.startsWith('data:image/jpeg') ? await doc.embedJpg(d.image) : await doc.embedPng(d.image);
          embedded.set(d.image, image);
        }
        page.drawImage(image, { x: 0, y: -d.h, width: d.w, height: d.h, opacity: d.opacity });
      }
      drawMarks(page, d, color);
      page.pushOperators(popGraphicsState());
    }
    page.pushOperators(popGraphicsState());
  }
  const name = design.products.length > 1 ? `Labels-${design.products.length}-products` : productName(design, 0).replace(/[^\p{L}\p{N}]+/gu, '-');
  return new File([(await doc.save()) as BlobPart], `${name}.pdf`, { type: 'application/pdf' });
}

function drawMarks(page: import('pdf-lib').PDFPage, d: Drawn, color: (hex: string) => import('pdf-lib').RGB) {
  for (const mark of d.marks) {
    page.drawSvgPath(mark.path, {
      x: 0,
      y: 0,
      ...(mark.fill ? { color: color(mark.fill), opacity: d.opacity } : {}),
      ...(mark.stroke ? { borderColor: color(mark.stroke), borderWidth: mark.strokeWidth, borderOpacity: d.opacity } : {}),
    });
  }
}
