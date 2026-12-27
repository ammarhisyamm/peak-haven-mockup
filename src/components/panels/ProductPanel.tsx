import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Ruler, Search, X } from 'lucide-react';
import {
  LIBRARY_GROUPS,
  PRESETS,
  formatDimensions,
  type LibraryGroup,
  type PackagingPreset,
  type SizeOverride,
  type Unit,
} from '../../constants/presets';
import type { PhotoSet } from '../../lib/photo';
import { ModelThumb } from '../ui/Thumbnails';
import { Button } from '../ui/button';
import BottleEditor from './BottleEditor';
import { SizeEditor } from '../ui/controls';
import { Input } from '../ui/input';

/** Three clearly different products to introduce each category; "See all" shows the rest. */
const FEATURED: Record<LibraryGroup, string[]> = {
  'Studio photos': ['PH1', 'PH6', 'PH7', 'PH8', 'PH4', 'PH5'],
  Boxes: ['B034', 'M01', 'GB01'],
  'Bottles & jars': ['D010', 'BS01', 'J050'],
  Vials: ['V10', 'VH7', 'VG5'],
  'Food & drink': ['FS01', 'FP01', 'P01'],
  'Cups & containers': ['CM01', 'CP01', 'CB01'],
  Clothing: ['AT01', 'AH01', 'AC01'],
  Devices: ['DP01', 'DL01', 'DW01'],
  'Print & labels': ['LR01', 'LP01', 'PB01'],
  'Signs & display': ['OB01', 'OF01', 'OR01'],
};

const BY_GROUP = LIBRARY_GROUPS.map((group) => {
  const items = PRESETS.filter((p) => p.group === group);
  return { group, items, featured: FEATURED[group].map((id) => items.find((p) => p.id === id)).filter((p) => p !== undefined) };
});

/** The category that was open, so it is still there after a visit to another tab. */
let lastGroup: LibraryGroup | null = null;

/** Pick a product, by category or by search, and set its size. */
export default function ProductPanel({
  preset,
  basePreset,
  isCustom,
  unit,
  onUnitChange,
  onSelect,
  onSize,
  photo,
  photoSet,
  liquid,
  onPhotoSet,
}: {
  preset: PackagingPreset;
  basePreset: PackagingPreset;
  isCustom: boolean;
  unit: Unit;
  onUnitChange: (u: Unit) => void;
  onSelect: (id: string) => void;
  onSize: (s: SizeOverride | null) => void;
  /** Shown as a studio photo, which has one size. */
  photo: boolean;
  /** A studio photo whose bottles can be changed. */
  photoSet: PhotoSet | null;
  liquid: string | null;
  onPhotoSet: (patch: Partial<PhotoSet>, order?: number[]) => void;
}) {
  const [sizeOpen, setSizeOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [group, setGroupState] = useState(lastGroup);
  const setGroup = (next: LibraryGroup | null) => {
    lastGroup = next;
    setGroupState(next);
  };

  const listTop = useRef<HTMLDivElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  // On phones another category starts at its first product, with its own button in view.
  useEffect(() => {
    const row = chips.current;
    const panel = row?.closest<HTMLElement>('[data-panel]');
    if (!row?.offsetParent || !panel || !listTop.current) return;
    const top = listTop.current.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    if (top < 0) panel.scrollTop += top;
    const chip = row.querySelector<HTMLElement>('[aria-pressed=true]');
    if (chip) row.scrollTo({ left: chip.offsetLeft - (row.clientWidth - chip.clientWidth) / 2, behavior: 'smooth' });
  }, [group]);

  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    return PRESETS.filter((p) => {
      const haystack = `${p.id} ${p.name} ${p.description} ${p.kind} ${p.group} ${p.type}`.toLowerCase();
      return words.every((w) => haystack.includes(w));
    });
  }, [query]);

  const grid = (items: PackagingPreset[]) => (
    <div className="grid grid-cols-3 gap-2">
      {items.map((p) => {
        const active = p.id === preset.id;
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => onSelect(p.id)}
            aria-pressed={active}
            title={`${p.name}, ${formatDimensions(p, unit)}`}
            className="group rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              className={`block aspect-square rounded-lg border bg-card transition ${p.photo ? 'overflow-hidden' : 'p-2.5'} ${
                active ? 'border-ring ring-2 ring-ring/25' : 'border-border group-hover:border-input group-hover:shadow-sm'
              }`}
            >
              <ModelThumb preset={p} />
            </span>
            <span className="mt-1 line-clamp-2 min-h-[2lh] text-xs leading-tight text-foreground/85">{p.name}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="pt-1 md:pt-4">
      {/* The product on the stage */}
      <div className={`rounded-xl border border-border bg-card p-3 shadow-xs md:block ${sizeOpen ? 'mb-1' : 'hidden'}`}>
        <div className="flex items-center gap-3">
          <div className={`size-14 shrink-0 overflow-hidden rounded-lg bg-muted ${basePreset.photo ? '' : 'p-1.5'}`}>
            <ModelThumb preset={basePreset} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{preset.name}</p>
            <p className="text-[13px] tabular-nums text-muted-foreground">
              {formatDimensions(preset, unit)}
              {isCustom && ' · custom'}
            </p>
          </div>
          {!photo && !photoSet && <Button variant="outline" size="sm" aria-expanded={sizeOpen} onClick={() => setSizeOpen((v) => !v)}>
            {sizeOpen ? 'Close' : 'Edit size'}
          </Button>}
        </div>
        {sizeOpen && !photo && !photoSet && (
          <div className="mt-3 border-t border-border pt-3">
            <SizeEditor preset={preset} basePreset={basePreset} unit={unit} onUnitChange={onUnitChange} onApply={onSize} />
          </div>
        )}
      </div>

      {photoSet && (
        <div className="pt-1 md:pt-4">
          <BottleEditor key={basePreset.id} set={photoSet} liquid={liquid} onChange={onPhotoSet} />
        </div>
      )}

      <div className="flex gap-2 pb-2 pt-1 md:sticky md:block md:pt-3 md:top-0 md:z-10 md:-mx-5 md:bg-background md:px-5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${PRESETS.length} products`}
            aria-label="Search models"
            className="h-11 bg-card px-10"
          />
          {query && (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2"
            >
              <X />
            </Button>
          )}
        </div>
        {/* The product's own card, with this button, only fits on larger screens. */}
        {!sizeOpen && !photo && !photoSet && (
          <Button variant="outline" onClick={() => setSizeOpen(true)} aria-label="Edit size" className="h-11 rounded-xl bg-card md:hidden">
            <Ruler data-icon="inline-start" />
            Size
          </Button>
        )}
      </div>

      {/* Phones jump between categories here, instead of scrolling past all of them. */}
      <div ref={listTop} />
      {!results && (
        <div
          ref={chips}
          role="group"
          aria-label="Categories"
          className="sticky top-0 z-10 -mx-4 mb-2 flex gap-2 overflow-x-auto border-b border-border bg-background px-4 py-2 [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden"
        >
          {[null, ...LIBRARY_GROUPS].map((g) => (
            <button
              key={g ?? 'all'}
              type="button"
              aria-pressed={group === g}
              onClick={() => setGroup(g)}
              className={`h-10 shrink-0 rounded-full border px-4 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                group === g ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground/80'
              }`}
            >
              {g ?? 'All'}
            </button>
          ))}
        </div>
      )}

      {results ? (
        results.length ? (
          <>
            <p className="mb-2 text-[13px] text-muted-foreground">
              {results.length} {results.length === 1 ? 'product' : 'products'} found
            </p>
            {grid(results)}
          </>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">
            Nothing matches “{query}”. Try a simpler word, like box or bottle.
          </p>
        )
      ) : group ? (
        <>
          <Button variant="ghost" size="sm" onClick={() => setGroup(null)} className="-ml-2 mb-1 hidden text-muted-foreground md:inline-flex">
            <ArrowLeft data-icon="inline-start" />
            All categories
          </Button>
          <h2 className="mb-2 text-base font-semibold tracking-tight">{group}</h2>
          {grid(BY_GROUP.find((g) => g.group === group)?.items ?? [])}
        </>
      ) : (
        <div className="space-y-5 pt-1">
          {BY_GROUP.map(({ group: g, items, featured }) => (
            <section key={g}>
              <div className="mb-1.5 flex items-center justify-between">
                <h2 className="text-base font-semibold tracking-tight">{g}</h2>
                {items.length > featured.length && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setGroup(g)}
                    aria-label={`See all ${items.length} in ${g}`}
                    className="-mr-2 text-muted-foreground"
                  >
                    See all {items.length}
                  </Button>
                )}
              </div>
              {grid(featured)}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
