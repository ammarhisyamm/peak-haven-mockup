import { useState } from 'react';
import { ArrowLeft, ArrowRight, Plus, Trash2 } from 'lucide-react';
import { BOTTLES, BOTTLE_IDS, LIQUID_COLORS, MAX_BOTTLES, bottleThumbUrl, type Arrange, type Bottle, type BottleId, type PhotoSet } from '../../lib/photo';
import { Button } from '../ui/button';
import { ColorRow, Segmented } from '../ui/controls';

/** Smaller and larger vials share a picture, so their size shows how they differ. */
function BottleThumb({ kind }: { kind: BottleId }) {
  const scale = { small: 0.62, medium: 0.78, large: 1.12 }[kind as string] ?? 1;
  return <img src={bottleThumbUrl(kind)} alt="" className="h-full w-full origin-bottom object-contain" style={{ transform: `scale(${scale * 0.88})` }} />;
}

/**
 * The bottles of a studio photo: how many, which, in what order, and what is in them.
 * `order` tells which of the old bottles each new one was, so the labels can move along.
 */
export default function BottleEditor({ set, liquid, onChange }: { set: PhotoSet; liquid: string | null; onChange: (patch: Partial<PhotoSet>, order?: number[]) => void }) {
  const { bottles, arrange } = set;
  const [picked, setPicked] = useState(0);
  const index = Math.min(picked, bottles.length - 1);
  const bottle = bottles[index];
  const spec = BOTTLES[bottle.kind];
  const patch = (next: Partial<Bottle>) => onChange({ bottles: bottles.map((b, i) => (i === index ? { ...b, ...next } : b)) });
  const reorder = (order: number[], pick: number) => {
    onChange({ bottles: order.map((i) => bottles[i]) }, order);
    setPicked(pick);
  };
  const move = (step: number) => {
    const order = bottles.map((_, i) => i);
    [order[index], order[index + step]] = [order[index + step], order[index]];
    reorder(order, index + step);
  };
  const tile = 'rounded-lg border bg-card outline-none transition focus-visible:ring-2 focus-visible:ring-ring';
  const on = 'border-ring ring-2 ring-ring/25';

  return (
    <section className="mb-4 rounded-xl border border-border bg-card p-3 shadow-xs" aria-label="Bottles in the photo">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-base font-semibold tracking-tight">Bottles in the photo</h2>
        <span className="text-[13px] tabular-nums text-muted-foreground">
          {bottles.length} of {MAX_BOTTLES}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {bottles.map((b, i) => (
          <button key={i} type="button" aria-pressed={i === index} aria-label={`Bottle ${i + 1}, ${BOTTLES[b.kind].name}`} onClick={() => setPicked(i)} className={`${tile} relative h-20 overflow-hidden p-1 ${i === index ? on : 'border-border hover:border-input'}`}>
            <span className="absolute left-1.5 top-1 z-10 text-xs tabular-nums text-muted-foreground">{i + 1}</span>
            <BottleThumb kind={b.kind} />
          </button>
        ))}
        {bottles.length < MAX_BOTTLES && (
          <button
            type="button"
            onClick={() => {
              onChange({ bottles: [...bottles, { ...bottles[bottles.length - 1] }] });
              setPicked(bottles.length);
            }}
            className={`${tile} flex h-20 flex-col items-center justify-center gap-1 border-dashed border-input text-[13px] text-foreground/80 hover:bg-muted`}
          >
            <Plus className="size-5" />
            Add
          </button>
        )}
      </div>

      <div className="mt-3 border-t border-border pt-3">
        <div className="mb-2 flex items-center gap-1">
          <p className="min-w-0 flex-1 truncate text-sm font-medium">
            Bottle {index + 1}: {spec.name}
          </p>
          <Button variant="ghost" size="icon-sm" aria-label="Move left" disabled={index === 0} onClick={() => move(-1)}>
            <ArrowLeft />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Move right" disabled={index === bottles.length - 1} onClick={() => move(1)}>
            <ArrowRight />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Remove this bottle" disabled={bottles.length === 1} onClick={() => reorder(bottles.map((_, i) => i).filter((i) => i !== index), Math.max(0, index - 1))}>
            <Trash2 />
          </Button>
        </div>
        <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="Kind of bottle">
          {BOTTLE_IDS.map((kind) => (
            <button key={kind} type="button" title={BOTTLES[kind].name} aria-label={BOTTLES[kind].name} aria-pressed={kind === bottle.kind} onClick={() => patch({ kind })} className={`${tile} h-16 overflow-hidden p-1 ${kind === bottle.kind ? on : 'border-border hover:border-input'}`}>
              <BottleThumb kind={kind} />
            </button>
          ))}
        </div>
        {spec.clear && (
          <div className="mt-4">
            <ColorRow label="Liquid in this bottle" clear="Clear" value={bottle.liquid === undefined ? liquid : bottle.liquid} options={LIQUID_COLORS} onChange={(next) => patch({ liquid: next })} />
          </div>
        )}
      </div>

      {bottles.length > 1 && (
        <div className="mt-4 border-t border-border pt-3">
          <p className="mb-2 text-sm font-medium">Arrangement</p>
          <Segmented<Arrange>
            value={arrange}
            options={[
              { value: 'row', label: 'Side by side' },
              { value: 'group', label: bottles.length > 2 ? 'Middle in front' : 'One in front' },
            ]}
            onChange={(next) => onChange({ arrange: next })}
          />
        </div>
      )}
    </section>
  );
}
