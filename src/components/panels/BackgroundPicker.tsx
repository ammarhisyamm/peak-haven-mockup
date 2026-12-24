import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Move, Sparkles } from 'lucide-react';
import { BACKDROPS, generatedId, getBackdrop, renderBackdrop, type Backdrop, type BackdropKind } from '../../lib/backdrops';
import { finishedPreview, requestPreview } from '../../lib/setPreview';
import { SET_THEMES, TONES, type SetTheme } from '../../lib/studioSets';
import { BACKGROUND_SWATCHES, type ViewSettings } from '../../state/settings';
import { Button } from '../ui/button';
import { Segmented } from '../ui/controls';

type Tab = 'plain' | BackdropKind;

const TABS: { value: Tab; label: string }[] = [
  { value: 'plain', label: 'Plain' },
  { value: 'scene', label: 'Scenes' },
  { value: 'gradient', label: 'Gradients' },
  { value: 'pattern', label: 'Patterns' },
];

/** Preview picture: a 3D render for scenes, the backdrop itself for the rest. */
function useThumbnail(backdrop: Backdrop): string | null {
  const flat = useMemo(() => (backdrop.set ? null : renderBackdrop(backdrop, 240, 160).toDataURL('image/png')), [backdrop]);
  const [render, setRender] = useState(() => finishedPreview(backdrop.id));
  useEffect(() => {
    if (!backdrop.set) return;
    const ready = finishedPreview(backdrop.id);
    setRender(ready);
    if (!ready) return requestPreview(backdrop.id, backdrop.set, setRender);
  }, [backdrop]);
  return flat ?? render;
}

function BackdropTile({
  backdrop,
  label,
  active,
  onSelect,
}: {
  backdrop: Backdrop;
  /** Shown under the picture; generated ones only have it for screen readers. */
  label?: string;
  active: boolean;
  onSelect: () => void;
}) {
  const src = useThumbnail(backdrop);
  return (
    <button
      type="button"
      onClick={onSelect}
      className="group rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-pressed={active}
      aria-label={label ?? backdrop.label}
    >
      <div
        className={`relative aspect-3/2 overflow-hidden rounded-lg border transition ${
          active ? 'border-ring ring-2 ring-ring/30' : 'border-border group-hover:border-input'
        }`}
        style={{ background: backdrop.set?.wall }}
      >
        {src && <img src={src} alt="" className="h-full w-full object-cover duration-300 animate-in fade-in" />}
        {active && (
          <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check className="h-3 w-3" />
          </span>
        )}
      </div>
      {label && <p className="mt-1 truncate text-[11px] font-medium text-foreground/80">{label}</p>}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Generator                                                          */
/* ------------------------------------------------------------------ */

const PER_BATCH = 6;
const HISTORY = 20;

interface Maker {
  theme: SetTheme | 'any';
  /** null picks a different color for each result. */
  color: string | null;
  batches: string[][];
  /** Which batch is shown. */
  at: number;
}

/** Kept while the user visits other tabs. */
const makers: Record<BackdropKind, Maker> = {
  scene: { theme: 'any', color: null, batches: [], at: 0 },
  gradient: { theme: 'any', color: null, batches: [], at: 0 },
  pattern: { theme: 'any', color: null, batches: [], at: 0 },
};

function shuffled<T>(items: readonly T[]): T[] {
  return items
    .map((item) => ({ item, key: Math.random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);
}

function newBatch(kind: BackdropKind, { theme, color }: Maker): string[] {
  const themes = shuffled(SET_THEMES);
  const tones = shuffled(TONES);
  return Array.from({ length: PER_BATCH }, (_, i) =>
    generatedId(
      kind,
      theme === 'any' ? themes[i % themes.length].id : theme,
      color ?? tones[i % tones.length].color,
      Math.floor(Math.random() * 1e9),
    ),
  );
}

const NOUN: Record<BackdropKind, string> = { scene: 'scenes', gradient: 'gradients', pattern: 'patterns' };

function Generator({ kind, selected, onSelect }: { kind: BackdropKind; selected: string | null; onSelect: (id: string) => void }) {
  const [maker, setMakerState] = useState(makers[kind]);
  const setMaker = (patch: Partial<Maker>) => setMakerState((makers[kind] = { ...maker, ...patch }));
  const batch = maker.batches[maker.at];

  const generate = () => {
    const next = newBatch(kind, maker);
    const batches = [...maker.batches, next].slice(-HISTORY);
    setMaker({ batches, at: batches.length - 1 });
    onSelect(next[0]);
  };

  const custom = maker.color !== null && !TONES.some((t) => t.color === maker.color);
  const dot = 'size-7 rounded-full border border-black/10 outline-none transition focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';
  const on = 'ring-2 ring-ring ring-offset-2 ring-offset-card';

  return (
    <div className="mt-3 rounded-2xl border border-border bg-card p-3 shadow-xs">
      {kind === 'scene' && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Style">
          {[{ id: 'any' as const, label: 'Any style' }, ...SET_THEMES].map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={maker.theme === t.id}
              onClick={() => setMaker({ theme: t.id })}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-ring ${
                maker.theme === t.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-foreground/75 hover:border-input'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Color">
        <button
          type="button"
          aria-label="Any color"
          title="Any color"
          aria-pressed={maker.color === null}
          onClick={() => setMaker({ color: null })}
          className={`${dot} ${maker.color === null ? on : ''}`}
          style={{ background: `conic-gradient(${[...TONES.slice(0, 8), TONES[0]].map((t) => t.color).join()})` }}
        />
        {TONES.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-label={t.label}
            title={t.label}
            aria-pressed={maker.color === t.color}
            onClick={() => setMaker({ color: t.color })}
            className={`${dot} ${maker.color === t.color ? on : ''}`}
            style={{ background: t.color }}
          />
        ))}
        <input
          type="color"
          aria-label="Your own color"
          title="Your own color"
          value={maker.color ?? '#c9b8f0'}
          onChange={(e) => setMaker({ color: e.target.value })}
          className={`h-7 w-9 cursor-pointer rounded-md border border-border bg-card p-0.5 ${custom ? on : ''}`}
        />
      </div>
      <Button onClick={generate} className="mt-3 h-10 w-full rounded-full font-display font-bold">
        <Sparkles data-icon="inline-start" />
        {batch ? 'Generate again' : `Generate ${NOUN[kind]}`}
      </Button>
      {batch && (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {batch.map((id) => (
              <BackdropTile key={id} backdrop={getBackdrop(id)!} active={selected === id} onSelect={() => onSelect(id)} />
            ))}
          </div>
          {maker.batches.length > 1 && (
            <div className="mt-1.5 flex items-center justify-center gap-1 text-xs tabular-nums text-muted-foreground">
              <Button variant="ghost" size="icon-sm" aria-label="Earlier results" disabled={maker.at === 0} onClick={() => setMaker({ at: maker.at - 1 })}>
                <ChevronLeft />
              </Button>
              {maker.at + 1} / {maker.batches.length}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Later results"
                disabled={maker.at === maker.batches.length - 1}
                onClick={() => setMaker({ at: maker.at + 1 })}
              >
                <ChevronRight />
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function BackgroundPicker({
  settings,
  onChange,
}: {
  settings: ViewSettings;
  onChange: (patch: Partial<ViewSettings>) => void;
}) {
  const plain = settings.backdrop === null;
  const current = getBackdrop(settings.backdrop);
  const [tab, setTab] = useState<Tab>(current?.kind ?? 'plain');
  const select = (backdrop: string) => onChange({ backdrop, transparentBg: false });
  const hasProps = current?.set?.pieces.some((p) => p.shape !== 'curtain');
  const moved = Object.keys(settings.propMoves).length > 0;
  return (
    <div>
      <Segmented value={tab} options={TABS} onChange={setTab} />
      {tab === 'plain' ? (
        <div className="mt-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onChange({ transparentBg: true, backdrop: null })}
              aria-pressed={plain && settings.transparentBg}
              className={`h-9 w-full rounded-lg border px-3 text-xs font-medium transition bg-[linear-gradient(45deg,#e2e8f0_25%,transparent_25%,transparent_75%,#e2e8f0_75%),linear-gradient(45deg,#e2e8f0_25%,transparent_25%,transparent_75%,#e2e8f0_75%)] bg-position-[0_0,5px_5px] bg-size-[10px_10px] ${
                plain && settings.transparentBg
                  ? 'border-emerald-500 text-emerald-700 ring-2 ring-emerald-500/30'
                  : 'border-slate-200 text-slate-600'
              }`}
            >
              Transparent
            </button>
            {BACKGROUND_SWATCHES.map((color) => (
              <button
                key={color}
                type="button"
                onClick={() => onChange({ bgColor: color, transparentBg: false, backdrop: null })}
                aria-label={`Background ${color}`}
                className={`h-8 w-8 rounded-lg border border-slate-300 ${
                  plain && !settings.transparentBg && settings.bgColor === color ? 'ring-2 ring-emerald-500 ring-offset-2' : ''
                }`}
                style={{ background: color }}
              />
            ))}
            <input
              type="color"
              value={settings.bgColor}
              onChange={(e) => onChange({ bgColor: e.target.value, transparentBg: false, backdrop: null })}
              className="h-8 w-10 cursor-pointer rounded-lg border border-slate-300 bg-white p-0.5"
              aria-label="Custom background color"
            />
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Transparent exports as a cut-out PNG that keeps its shadow.</p>
        </div>
      ) : (
        <>
          <Generator key={tab} kind={tab} selected={settings.backdrop} onSelect={select} />
          {tab === 'scene' && hasProps && (
            <div className="mt-2 flex min-h-7 items-center gap-1.5 text-xs text-muted-foreground">
              <Move className="size-3.5 shrink-0" />
              <span className="flex-1">Drag the props in the picture to move them.</span>
              {moved && (
                <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => onChange({ propMoves: {} })}>
                  Reset props
                </Button>
              )}
            </div>
          )}
          <p className="mb-2 mt-4 text-xs font-medium text-muted-foreground">Ready-made</p>
          <div className="grid grid-cols-3 gap-2">
            {BACKDROPS.filter((b) => b.kind === tab).map((b) => (
              <BackdropTile key={b.id} backdrop={b} label={b.label} active={settings.backdrop === b.id} onSelect={() => select(b.id)} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
