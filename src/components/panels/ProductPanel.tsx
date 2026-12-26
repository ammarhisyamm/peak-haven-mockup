import { useMemo, useState } from 'react';
import { ArrowLeft, Search, X } from 'lucide-react';
import {
  LIBRARY_GROUPS,
  PRESETS,
  formatDimensions,
  type LibraryGroup,
  type PackagingPreset,
  type SizeOverride,
  type Unit,
} from '../../constants/presets';
import { ModelThumb } from '../ui/Thumbnails';
import { Button } from '../ui/button';
import { SizeEditor } from '../ui/controls';
import { Input } from '../ui/input';

/** Three clearly different products to introduce each category; "See all" shows the rest. */
const FEATURED: Record<LibraryGroup, string[]> = {
  Boxes: ['B034', 'M01', 'GB01'],
  'Bottles & jars': ['D010', 'BS01', 'J050'],
  Vials: ['V10', 'VR5', 'K10'],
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
}: {
  preset: PackagingPreset;
  basePreset: PackagingPreset;
  isCustom: boolean;
  unit: Unit;
  onUnitChange: (u: Unit) => void;
  onSelect: (id: string) => void;
  onSize: (s: SizeOverride | null) => void;
}) {
  const [sizeOpen, setSizeOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [group, setGroupState] = useState(lastGroup);
  const setGroup = (next: LibraryGroup | null) => {
    lastGroup = next;
    setGroupState(next);
  };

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
              className={`block aspect-square rounded-lg border bg-card p-2.5 transition ${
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
    <div className="pt-4">
      {/* The product on the stage */}
      <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="size-14 shrink-0 rounded-lg bg-muted p-1.5">
            <ModelThumb preset={basePreset} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{preset.name}</p>
            <p className="text-[13px] tabular-nums text-muted-foreground">
              {formatDimensions(preset, unit)}
              {isCustom && ' · custom'}
            </p>
          </div>
          <Button variant="outline" size="sm" aria-expanded={sizeOpen} onClick={() => setSizeOpen((v) => !v)}>
            {sizeOpen ? 'Close' : 'Edit size'}
          </Button>
        </div>
        {sizeOpen && (
          <div className="mt-3 border-t border-border pt-3">
            <SizeEditor preset={preset} basePreset={basePreset} unit={unit} onUnitChange={onUnitChange} onApply={onSize} />
          </div>
        )}
      </div>

      <div className="sticky top-0 z-10 -mx-5 bg-background px-5 pb-2 pt-3">
        <div className="relative">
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
      </div>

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
          <Button variant="ghost" size="sm" onClick={() => setGroup(null)} className="-ml-2 mb-1 text-muted-foreground">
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
