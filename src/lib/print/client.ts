import type { PDFDocumentProxy } from 'pdfjs-dist';
import { isNeutral, type ColorAdjust } from '../colorAdjust';
import type { PicturePage, PrintLayout, PrintReport } from './convert';
import type { Paper } from './ink';
import type { FromWorker, PrintJob, ToWorker } from './worker';

export type { PrintReport } from './convert';

const PT_PER_MM = 72 / 25.4;
/** Pictures carry no size, so they start at normal print sharpness. */
const PICTURE_DPI = 300;
/** Largest page drawn as a picture; bigger ones get a lower sharpness. */
const MAX_PIXELS = 90e6;
const MAX_SIDE = 16000;

export const isPdf = (file: Blob & { name?: string }) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name ?? '');

let library: Promise<typeof import('pdfjs-dist')> | null = null;

function pdfjs() {
  library ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<typeof import('pdfjs-dist')>,
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  library.catch(() => (library = null));
  return library;
}

const REASONS: Record<string, string> = {
  PasswordException: 'This PDF is locked with a password. Export it again without one.',
  InvalidPDFException: 'This PDF could not be read. Try exporting it again.',
};

/** An opened design file: pages that can be drawn and turned into a print file. */
export interface PrintSource {
  file: File;
  kind: 'pdf' | 'picture';
  /** Size of each page in mm. */
  pages: { width: number; height: number }[];
  /** Width in pixels of a picture that has a fixed sharpness. */
  pixels: number | null;
  /** Draws a page on a canvas. Give the longest side in pixels, or a scale for exact sizes. */
  draw: (page: number, size: { edge: number } | { dpi: number }, background?: string) => Promise<HTMLCanvasElement>;
  close: () => void;
}

export async function openSource(file: File): Promise<PrintSource> {
  return isPdf(file) ? openPdfSource(file) : openPictureSource(file);
}

async function openPdfSource(file: File): Promise<PrintSource> {
  const lib = await pdfjs();
  let doc: PDFDocumentProxy;
  try {
    doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), wasmUrl: '/pdf/', isEvalSupported: false } as never).promise;
  } catch (err) {
    throw new Error(REASONS[(err as Error).name] ?? 'This PDF could not be read. Try exporting it again.');
  }
  const pages: PrintSource['pages'] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const { width, height } = (await doc.getPage(i)).getViewport({ scale: 1 });
    pages.push({ width: width / PT_PER_MM, height: height / PT_PER_MM });
  }
  return {
    file,
    kind: 'pdf',
    pixels: null,
    pages,
    close: () => void doc.loadingTask.destroy(),
    draw: async (index, size, background = '#ffffff') => {
      const page = await doc.getPage(index + 1);
      const base = page.getViewport({ scale: 1 });
      let scale = 'dpi' in size ? size.dpi / 72 : size.edge / Math.max(base.width, base.height);
      scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (base.width * base.height)), MAX_SIDE / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      await page.render({ canvas, viewport, background, intent: 'print' }).promise;
      return canvas;
    },
  };
}

async function openPictureSource(file: File): Promise<PrintSource> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(`"${file.name}" could not be opened. Use a PDF, PNG, JPG, WebP or SVG.`);
  }
  // Vector pictures have no pixels of their own, so they are drawn large enough to stay sharp.
  const vector = file.type === 'image/svg+xml';
  const natural = Math.max(img.naturalWidth, img.naturalHeight) || 1;
  const zoom = vector ? 5000 / natural : 1;
  const width = Math.max(1, Math.round(img.naturalWidth * zoom));
  const height = Math.max(1, Math.round(img.naturalHeight * zoom));
  const dpi = vector ? 96 * zoom : PICTURE_DPI;
  return {
    file,
    kind: 'picture',
    pixels: vector ? null : width,
    pages: [{ width: (width / dpi) * 25.4, height: (height / dpi) * 25.4 }],
    close: () => URL.revokeObjectURL(url),
    draw: async (_page, size, background = '#ffffff') => {
      // Adding pixels would not add sharpness.
      const scale = 'dpi' in size ? 1 : Math.min(1, size.edge / Math.max(width, height));
      const fit = Math.min(scale, Math.sqrt(MAX_PIXELS / (width * height)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * fit));
      canvas.height = Math.max(1, Math.round(height * fit));
      const c = canvas.getContext('2d')!;
      c.fillStyle = background;
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas;
    },
  };
}

export const canvasBlob = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('This page is too large to draw.'))), 'image/png'));

export interface PrintOptions {
  paper: Paper;
  blackOnly: boolean;
  /** One picture per page instead of live text and shapes. */
  flatten: boolean;
  adjust: ColorAdjust | null;
  layout: PrintLayout;
}

/** Makes the CMYK PDF. Everything happens on this computer; the design is not uploaded. */
export function makePrintFile(
  source: PrintSource,
  options: PrintOptions,
  onProgress: (share: number) => void,
): Promise<{ blob: Blob; report: PrintReport; flattened: boolean }> {
  const flattened = options.flatten || source.kind === 'picture';
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const send = (message: ToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
    const fail = (err: unknown) => {
      worker.terminate();
      reject(err instanceof Error ? err : new Error('The file could not be converted.'));
    };
    worker.onerror = () => fail(new Error('The converter could not start. Reload the page and try again.'));
    worker.onmessage = async ({ data }: MessageEvent<FromWorker>) => {
      try {
        if ('progress' in data) onProgress(data.progress);
        else if ('need' in data) {
          onProgress(data.need / source.pages.length);
          const picture = await drawPage(source, data.need, options.layout.scale);
          send({ picture }, [picture.rgba.buffer]);
        } else if ('done' in data) {
          worker.terminate();
          resolve({ blob: new Blob([data.done.bytes as BlobPart], { type: 'application/pdf' }), report: data.done.report, flattened });
        } else if (data.flatten && !flattened) {
          // Rare picture formats inside the PDF: draw the pages instead.
          worker.terminate();
          resolve(await makePrintFile(source, { ...options, flatten: true }, onProgress));
        } else fail(new Error(data.error));
      } catch (err) {
        fail(err);
      }
    };
    const job: Omit<PrintJob, 'source'> = {
      paper: options.paper,
      blackOnly: options.blackOnly,
      adjust: options.adjust && !isNeutral({ ...options.adjust, cmykPreview: false }) ? options.adjust : null,
      layout: options.layout,
    };
    if (flattened) send({ job: { ...job, source: { pictures: source.pages.length } } });
    else {
      source.file
        .arrayBuffer()
        .then((data) => {
          const pdf = new Uint8Array(data);
          send({ job: { ...job, source: { pdf } } }, [pdf.buffer]);
        })
        .catch(fail);
    }
  });
}

async function drawPage(source: PrintSource, index: number, scale: number): Promise<PicturePage> {
  const canvas = await source.draw(index, { dpi: PICTURE_DPI * scale });
  const { width, height } = canvas;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) throw new Error('This page is too large to draw.');
  const rgba = c.getImageData(0, 0, width, height).data;
  canvas.width = 0;
  const page = source.pages[index];
  return { rgba, width, height, widthPt: page.width * PT_PER_MM, heightPt: page.height * PT_PER_MM };
}
