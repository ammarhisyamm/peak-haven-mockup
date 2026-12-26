import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ChevronLeft, ChevronRight, CircleCheck, Loader2, Printer, TriangleAlert, Upload } from 'lucide-react';
import { adjustPixels, isNeutral, type ColorAdjust } from '../../lib/colorAdjust';
import { PAPERS, loadTables, proofPixels, type Paper } from '../../lib/print/ink';
import { makePrintFile, openSource, type PrintReport, type PrintSource } from '../../lib/print/client';
import type { PrintSetup } from '../../state/settings';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Section, Segmented, Toggle } from '../ui/controls';

const BLEEDS = [0, 2, 3, 5];
const PREVIEW_EDGE = 1000;
/** Pictures below this many pixels per inch look soft on paper. */
const LOW_DPI = 200;
const mm = (v: number) => String(Math.round(v * 10) / 10);

/** Opens the chosen file and closes it again when another one takes its place. */
function useSource(file: File | null): { source: PrintSource | null; error: string | null } {
  const [state, setState] = useState<{ file: File; source: PrintSource | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!file) return;
    let opened: PrintSource | null = null;
    let live = true;
    openSource(file).then(
      (source) => {
        if (!live) return source.close();
        opened = source;
        setState({ file, source, error: null });
      },
      (err: Error) => live && setState({ file, source: null, error: err.message }),
    );
    return () => {
      live = false;
      opened?.close();
    };
  }, [file]);
  return state && state.file === file ? state : { source: null, error: null };
}

/** One page as it looks on screen, and as it will look on paper. */
function Preview({
  source,
  page,
  proof,
  paper,
  blackOnly,
  adjust,
}: {
  source: PrintSource;
  page: number;
  proof: boolean;
  paper: Paper;
  blackOnly: boolean;
  adjust: ColorAdjust | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState<{ source: PrintSource; page: number; canvas: HTMLCanvasElement } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(false);
    source.draw(page, { edge: PREVIEW_EDGE }).then(
      (canvas) => live && setDrawn({ source, page, canvas }),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [source, page]);

  const adjustKey = JSON.stringify(adjust);
  useEffect(() => {
    if (!drawn) return;
    let live = true;
    const show = async () => {
      const { width, height } = drawn.canvas;
      const pixels = drawn.canvas.getContext('2d')!.getImageData(0, 0, width, height);
      if (proof) {
        const tables = await loadTables(paper);
        if (adjust) adjustPixels(pixels.data, { ...adjust, cmykPreview: false });
        proofPixels(pixels.data, tables, blackOnly);
      }
      const target = ref.current;
      if (!live || !target) return;
      target.width = width;
      target.height = height;
      target.getContext('2d')!.putImageData(pixels, 0, 0);
    };
    show().catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- adjustKey stands in for adjust
  }, [drawn, proof, paper, blackOnly, adjustKey]);

  const { width, height } = source.pages[page];
  if (failed) return <p className="text-[13px] text-destructive">This page could not be drawn.</p>;
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={proof ? 'Page as it will print' : 'Page as it looks on screen'}
      className="mx-auto max-h-64 max-w-full rounded-sm bg-white shadow-sm"
      style={{ aspectRatio: `${width} / ${height}` }}
    />
  );
}

export default function PrintPanel({
  file,
  onFile,
  setup,
  onSetup,
  color,
  template,
  onShowOnMockup,
  onSave,
}: {
  file: File | null;
  onFile: (file: File) => void;
  setup: PrintSetup;
  onSetup: (patch: Partial<PrintSetup>) => void;
  /** Colour corrections made on the mockup. */
  color: ColorAdjust;
  /** Size of the product's own design template, in mm. */
  template: { width: number; height: number };
  onShowOnMockup?: (file: File) => void;
  onSave: (blob: Blob, filename: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [view, setView] = useState<'screen' | 'print'>('print');
  const [page, setPage] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ report: PrintReport; flattened: boolean; megabytes: number } | null>(null);
  const { source, error: openError } = useSource(file);

  useEffect(() => setPage(0), [file]);
  const setupKey = JSON.stringify([setup, color]);
  useEffect(() => {
    setResult(null);
    setError(null);
  }, [file, setupKey]);

  const own = source?.pages[0] ?? null;
  const [widthDraft, setWidthDraft] = useState<string | null>(null);
  useEffect(() => setWidthDraft(null), [file, setup.width]);
  const width = setup.width ?? own?.width ?? 0;
  const scale = own ? width / own.width : 1;
  const fitsTemplate = useMemo(() => {
    if (!own) return false;
    const ratio = own.width / own.height / (template.width / template.height);
    return Math.max(ratio, 1 / ratio) < 1.02 && Math.abs(width - template.width) > 0.3;
  }, [own, template.width, template.height, width]);

  const corrected = !isNeutral({ ...color, cmykPreview: false });
  const dpi = source?.pixels ? source.pixels / (width / 25.4) : null;
  const adjust = corrected && setup.useCorrections ? color : null;

  const take = (files: FileList | null | undefined) => {
    const next = files?.[0];
    if (next) onFile(next);
  };
  const applyWidth = () => {
    if (widthDraft === null) return;
    const v = parseFloat(widthDraft.replace(',', '.'));
    if (Number.isFinite(v) && v >= 5 && v <= 5000) onSetup({ width: v });
    setWidthDraft(null);
  };

  const make = async () => {
    if (!source) return;
    setProgress(0);
    setError(null);
    setResult(null);
    try {
      const { blob, report, flattened } = await makePrintFile(
        source,
        {
          paper: setup.paper,
          blackOnly: setup.blackOnly,
          flatten: setup.flatten,
          adjust,
          layout: { scale, bleed: setup.bleed, cropMarks: setup.cropMarks },
        },
        setProgress,
      );
      onSave(blob, `${source.file.name.replace(/\.[^.]+$/, '')}-CMYK.pdf`);
      setResult({ report, flattened, megabytes: blob.size / 1e6 });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be converted.');
    } finally {
      setProgress(null);
    }
  };

  return (
    <div>
      <Section title="Print file">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e: DragEvent) => {
            e.preventDefault();
            setOver(false);
            take(e.dataTransfer.files);
          }}
          className={`rounded-2xl border-2 border-dashed p-4 text-center transition ${
            over ? 'border-primary bg-primary/15' : 'border-primary/40 bg-primary/5'
          }`}
        >
          {file ? (
            <>
              {source ? (
                <>
                  <Preview source={source} page={Math.min(page, source.pages.length - 1)} proof={view === 'print'} paper={setup.paper} blackOnly={setup.blackOnly} adjust={adjust} />
                  {source.pages.length > 1 && (
                    <div className="mt-2 flex items-center justify-center gap-2 text-[13px] tabular-nums text-muted-foreground">
                      <Button size="icon-sm" variant="ghost" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}>
                        <ChevronLeft />
                      </Button>
                      Page {page + 1} of {source.pages.length}
                      <Button size="icon-sm" variant="ghost" aria-label="Next page" disabled={page >= source.pages.length - 1} onClick={() => setPage(page + 1)}>
                        <ChevronRight />
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex h-32 items-center justify-center text-[13px]">
                  {openError ? <p className="text-destructive">{openError}</p> : <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Opening file" />}
                </div>
              )}
              <p className="mt-3 truncate text-[13px] font-medium" title={file.name}>
                {file.name}
              </p>
              <div className="mt-2 flex justify-center gap-2">
                <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()}>
                  Replace
                </Button>
                {source && onShowOnMockup && (
                  <Button size="sm" variant="outline" onClick={() => onShowOnMockup(file)}>
                    Show on mockup
                  </Button>
                )}
              </div>
            </>
          ) : (
            <div className="flex min-h-[130px] flex-col items-center justify-center gap-3">
              <Button size="lg" className="px-5 font-semibold" onClick={() => inputRef.current?.click()}>
                <Upload data-icon="inline-start" />
                Choose a PDF
              </Button>
              <p className="text-[13px] text-muted-foreground">
                Export from Figma as PDF and drop it here. You get a CMYK PDF for the printer. PNG, JPG and SVG work too.
              </p>
            </div>
          )}
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf,image/*"
            className="hidden"
            onChange={(e) => {
              take(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {source && (
          <>
            <div className="mt-3">
              <Segmented
                value={view}
                options={[
                  { value: 'screen', label: 'On screen' },
                  { value: 'print', label: 'In print' },
                ]}
                onChange={setView}
              />
            </div>
            <Button size="lg" onClick={make} disabled={progress !== null} className="mt-3 h-11 w-full rounded-xl font-semibold disabled:cursor-wait">
              {progress !== null ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Printer data-icon="inline-start" />}
              {progress === null ? 'Download CMYK PDF' : source.pages.length > 1 ? `Converting ${Math.round(progress * 100)}%` : 'Converting'}
            </Button>
          </>
        )}
        <div aria-live="polite">
          {error && <p className="mt-3 text-[13px] text-destructive">{error}</p>}
          {result && <Result {...result} />}
        </div>
      </Section>

      <Section title="Print setup" summary={`${PAPERS[setup.paper].label}${setup.bleed ? `, ${setup.bleed} mm bleed` : ''}`}>
        <p className="mb-2 text-sm text-foreground/80">Paper</p>
        <Segmented
          value={setup.paper}
          options={(Object.keys(PAPERS) as Paper[]).map((id) => ({ value: id, label: PAPERS[id].label }))}
          onChange={(paper) => onSetup({ paper })}
        />
        <p className="mt-1.5 text-xs text-muted-foreground">
          {setup.paper === 'coated' ? 'Glossy or matte coated stock, FOGRA39 colours.' : 'Kraft, HVS and other uncoated stock, FOGRA47 colours.'}
        </p>

        {own && (
          <>
            <label htmlFor="print-width" className="mb-2 mt-4 block text-sm text-foreground/80">
              Page width in mm, bleed included
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="print-width"
                inputMode="decimal"
                value={widthDraft ?? mm(width)}
                onChange={(e) => setWidthDraft(e.target.value)}
                onBlur={applyWidth}
                onKeyDown={(e) => e.key === 'Enter' && applyWidth()}
                className="w-24 tabular-nums"
              />
              <span className="text-sm tabular-nums text-muted-foreground">× {mm(own.height * scale)} mm</span>
              {setup.width !== null && (
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => onSetup({ width: null })}>
                  Reset
                </Button>
              )}
            </div>
            {fitsTemplate && (
              <Button variant="outline" className="mt-2 h-auto min-h-10 w-full whitespace-normal py-2" onClick={() => onSetup({ width: template.width })}>
                Use the product's template size, {mm(template.width)} × {mm(template.height)} mm
              </Button>
            )}
          </>
        )}

        {dpi !== null && dpi < LOW_DPI && (
          <p className="mt-2 flex gap-2 text-[13px] text-foreground/85">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" />
            Only {Math.round(dpi)} dpi at this size, so it can look soft. Export a PDF, or a larger image.
          </p>
        )}

        <p className="mb-2 mt-4 text-sm text-foreground/80">Bleed already in the design</p>
        <Segmented
          value={String(setup.bleed)}
          options={BLEEDS.map((b) => ({ value: String(b), label: b ? `${b} mm` : 'None' }))}
          onChange={(v) => onSetup({ bleed: Number(v) })}
        />
        <div className="mt-3">
          <Toggle label="Crop marks" checked={setup.cropMarks} onChange={(cropMarks) => onSetup({ cropMarks })} />
          <Toggle label="Black and grey use black ink only" checked={setup.blackOnly} onChange={(blackOnly) => onSetup({ blackOnly })} />
          {corrected && (
            <Toggle label="Use my Print color changes" checked={setup.useCorrections} onChange={(useCorrections) => onSetup({ useCorrections })} />
          )}
          {source?.kind !== 'picture' && (
            <Toggle label="Flatten to one image, 300 dpi" checked={setup.flatten} onChange={(flatten) => onSetup({ flatten })} />
          )}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Your file stays on this computer. For exact colour, ask the printer for a proof.
        </p>
      </Section>
    </div>
  );
}

function Result({ report, flattened, megabytes }: { report: PrintReport; flattened: boolean; megabytes: number }) {
  const facts = [
    `${report.pages} ${report.pages === 1 ? 'page' : 'pages'}, ${mm(report.size[0])} × ${mm(report.size[1])} mm, ${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`,
    flattened ? 'Saved as one image per page' : 'Text and shapes stay sharp',
  ];
  const warnings: string[] = [];
  if (report.rgbLeft > 0) warnings.push('Some RGB colour is left in the file. Turn on Flatten and download again.');
  if (report.blends.length) warnings.push(`${report.blends.join(', ')} blending can look different in ink. Check it, or turn on Flatten.`);
  if (report.missingFonts.length) warnings.push(`${report.missingFonts.join(', ')} is not inside the PDF. Outline the text in Figma, or turn on Flatten.`);
  if (report.spotColors) warnings.push('Spot colours were kept as they are.');
  return (
    <div className="mt-3 rounded-xl border border-border bg-card px-3.5 py-3 text-left shadow-xs">
      <p className="flex items-center gap-2 text-sm font-medium">
        <CircleCheck className="size-4 text-primary" />
        {report.rgbLeft ? 'Downloaded' : 'Downloaded, all colours are CMYK'}
      </p>
      <ul className="mt-1.5 space-y-1 text-[13px] text-muted-foreground">
        {facts.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      {warnings.map((w) => (
        <p key={w} className="mt-2 flex gap-2 text-[13px] text-foreground/85">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" />
          {w}
        </p>
      ))}
    </div>
  );
}
