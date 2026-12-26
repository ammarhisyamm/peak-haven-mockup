import type { ColorAdjust } from '../colorAdjust';
import { NeedsFlatten, convertPdf, picturesToPdf, type PicturePage, type PrintLayout, type PrintReport } from './convert';
import { InkMixer, loadTables, type Paper } from './ink';

export interface PrintJob {
  /** A PDF to convert as it is, or how many pictures will follow. */
  source: { pdf: Uint8Array } | { pictures: number };
  paper: Paper;
  blackOnly: boolean;
  adjust: ColorAdjust | null;
  layout: PrintLayout;
}

export type ToWorker = { job: PrintJob } | { picture: PicturePage };
export type FromWorker =
  | { progress: number }
  | { need: number }
  | { done: { bytes: Uint8Array; report: PrintReport } }
  | { error: string; flatten: boolean };

const post = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

let deliver: ((page: PicturePage) => void) | null = null;

/** Asks for one picture at a time, so that only one page is in memory. */
async function* pictures(count: number): AsyncGenerator<PicturePage> {
  for (let i = 0; i < count; i++) {
    const next = new Promise<PicturePage>((resolve) => (deliver = resolve));
    post({ need: i });
    yield await next;
  }
}

async function run({ source, paper, blackOnly, adjust, layout }: PrintJob): Promise<void> {
  try {
    const [tables, profile] = await Promise.all([
      loadTables(paper),
      fetch(`/print/${paper}.icc`).then((res) => {
        if (!res.ok) throw new Error('The press profile did not load. Check your connection and try again.');
        return res.arrayBuffer();
      }),
    ]);
    const mixer = new InkMixer(tables, { blackOnly, adjust });
    const icc = new Uint8Array(profile);
    const done =
      'pdf' in source
        ? await convertPdf(source.pdf, mixer, paper, icc, layout, (page, total) => post({ progress: page / total }))
        : await picturesToPdf(pictures(source.pictures), mixer, paper, icc, layout);
    post({ done }, [done.bytes.buffer]);
  } catch (err) {
    post({ error: err instanceof Error ? err.message : 'The file could not be converted.', flatten: err instanceof NeedsFlatten });
  }
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  if ('job' in event.data) void run(event.data.job);
  else deliver?.(event.data.picture);
};
