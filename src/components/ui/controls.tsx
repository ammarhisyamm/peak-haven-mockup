import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react';
import { ChevronDown, Layers, RotateCcw, Upload, X } from 'lucide-react';
import {
  editableSize,
  fromMm,
  toMm,
  type FaceKey,
  type PackagingPreset,
  type SizeOverride,
  type Unit,
} from '../../constants/presets';
import { Button } from './button';
import { Input } from './input';
import { Label } from './label';
import { Slider } from './slider';
import { Switch } from './switch';
import { ToggleGroup, ToggleGroupItem } from './toggle-group';

/* ------------------------------------------------------------------ */
/* Layout primitives                                                  */
/* ------------------------------------------------------------------ */

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card px-3.5 py-2.5 shadow-xs">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <div className="mt-0.5">{children}</div>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function SectionLabel({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 mt-5 flex items-center justify-between">
      <h3 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</h3>
      {aside}
    </div>
  );
}

/** Which sections the user opened or closed, kept while they move between tabs. */
const sectionState = new Map<string, boolean>();

/** A titled group of controls that folds away; `summary` shows its current setting while folded. */
export function Section({
  title,
  summary,
  defaultOpen = true,
  children,
}: {
  title: string;
  summary?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => sectionState.get(title) ?? defaultOpen);
  const id = useId();
  const toggle = () => {
    sectionState.set(title, !open);
    setOpen(!open);
  };
  return (
    <section className="border-b border-border last:border-b-0">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
          className="flex w-full items-center gap-3 rounded-md py-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="text-lg font-semibold tracking-tight text-foreground">{title}</span>
          <span className="min-w-0 flex-1 truncate text-right text-[13px] font-normal text-muted-foreground">{!open && summary}</span>
          <ChevronDown className={`size-5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </h2>
      {open && (
        <div id={id} className="pb-5">
          {children}
        </div>
      )}
    </section>
  );
}

/**
 * A labelled slider for the sidebar: wide enough to grab anywhere, with the value in a box that can
 * be typed in. A button brings it back to `resetTo` once it has been changed.
 */
export function SliderRow({
  label,
  swatch,
  value,
  min,
  max,
  step = 1,
  unit = '',
  signed = false,
  resetTo,
  onChange,
}: {
  label: string;
  /** Color dot in front of the label. */
  swatch?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  /** Shows a plus in front of positive values. */
  signed?: boolean;
  resetTo?: number;
  onChange: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const before = useRef<number | null>(null);
  const id = useId();
  const apply = () => {
    if (draft === null) return;
    const v = parseFloat(draft.replace(',', '.'));
    if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, Math.round(v / step) * step)));
    setDraft(null);
  };
  const shown = `${signed && value > 0 ? '+' : ''}${value}`;
  return (
    <div>
      <div className="mb-2 flex h-9 items-center gap-2">
        <label htmlFor={id} className="flex min-w-0 flex-1 items-center gap-2.5 text-[15px] text-foreground">
          {swatch && <span className="size-3.5 shrink-0 rounded-full ring-1 ring-border" style={{ background: swatch }} />}
          <span className="truncate">{label}</span>
        </label>
        {resetTo !== undefined && value !== resetTo && (
          <Button variant="ghost" size="icon-xs" className="size-9 text-muted-foreground" onClick={() => onChange(resetTo)} aria-label={`Reset ${label.toLowerCase()}`} title="Reset">
            <RotateCcw />
          </Button>
        )}
        <span className="flex h-9 w-[4.75rem] items-center justify-end rounded-lg border border-border bg-card px-2.5 text-sm tabular-nums focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
          <input
            id={id}
            inputMode="decimal"
            value={draft ?? shown}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={apply}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            className="w-full min-w-0 bg-transparent text-right outline-none"
          />
          {unit && <span className="pl-0.5 text-muted-foreground">{unit}</span>}
        </span>
      </div>
      <div className="h-11 rounded-xl bg-muted p-1 ring-1 ring-inset ring-border">
        <Slider
          min={min}
          max={max}
          step={step}
          value={[value]}
          onValueChange={([v]) => onChange(v)}
          aria-label={label}
          // On a phone a finger that lands here may only want to scroll: put the value back then.
          onPointerDownCapture={() => (before.current = value)}
          onPointerCancel={() => before.current !== null && onChange(before.current)}
          className="slider-block h-full touch-pan-y cursor-pointer"
        />
      </div>
    </div>
  );
}

/** A slider for a 0..1 kind of value, shown as a percentage. */
export function RangeField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <SliderRow label={label} unit="%" value={Math.round(value * 100)} min={Math.round(min * 100)} max={Math.round(max * 100)} step={5} onChange={(v) => onChange(v / 100)} />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      spacing={1}
      className="w-full rounded-xl bg-muted p-1"
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          className="flex-1 text-muted-foreground hover:bg-accent data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <Label className="flex cursor-pointer items-center justify-between min-h-11 gap-3 text-[15px] font-normal text-foreground">
      {label}
      <Switch checked={checked} onCheckedChange={onChange} />
    </Label>
  );
}

/* ------------------------------------------------------------------ */
/* Uploads                                                            */
/* ------------------------------------------------------------------ */

function firstFile(files: FileList | null | undefined): File | null {
  const file = files?.[0];
  return file ?? null;
}

/** Large drop zone, used for the main design upload. */
export function DropZone({
  url,
  title,
  hint,
  onFile,
  onFiles,
  onClear,
}: {
  url: string | null;
  title: string;
  hint: string;
  onFile: (file: File) => void;
  /** Takes several files at once, instead of `onFile`. */
  onFiles?: (files: File[]) => void;
  onClear: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const take = (files: FileList | null) => {
    const file = firstFile(files);
    if (!files || !file) return;
    if (onFiles) onFiles([...files]);
    else onFile(file);
  };
  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    take(e.dataTransfer.files);
  };
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={handleDrop}
      className={`relative flex min-h-[150px] flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border-2 border-dashed p-4 text-center transition ${
        over ? 'border-primary bg-primary/15' : 'border-primary/40 bg-primary/5'
      }`}
    >
      {url ? (
        <>
          <img src={url} alt="" className="max-h-28 max-w-full rounded-lg object-contain shadow-xs" />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => inputRef.current?.click()}>
              Replace
            </Button>
            <Button size="sm" variant="outline" onClick={onClear}>
              Remove
            </Button>
          </div>
        </>
      ) : (
        <>
          <Upload className="h-8 w-8 text-primary" />
          <Button size="lg" className="px-5 font-semibold" onClick={() => inputRef.current?.click()}>
            <Upload data-icon="inline-start" />
            {title}
          </Button>
          <p className="text-[13px] text-muted-foreground">{hint}</p>
        </>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*,application/pdf,.pdf"
        multiple={!!onFiles}
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          take(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}

export function FaceUploadRow({
  face,
  label,
  url,
  inherited,
  onChange,
}: {
  face: FaceKey;
  label: string;
  url: string | null;
  /** True when this face currently shows a slice of the full dieline. */
  inherited?: boolean;
  onChange: (face: FaceKey, file: File | null) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  return (
    <li
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = firstFile(e.dataTransfer.files);
        if (file) onChange(face, file);
      }}
      className={`flex items-center gap-3 rounded-xl border p-2 transition ${
        dragOver ? 'border-primary bg-primary/10' : 'border-border bg-card'
      }`}
    >
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed border-input bg-muted text-muted-foreground hover:border-primary hover:text-primary"
        aria-label={`Upload ${label}`}
      >
        {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : <Layers className="h-4 w-4" />}
      </button>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground">{label}</p>
        <p className="text-[13px] text-muted-foreground">{url ? 'Own artwork' : inherited ? 'From full dieline' : 'Empty'}</p>
      </div>
      <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()}>
        {url ? 'Replace' : 'Upload'}
      </Button>
      {url && (
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={() => onChange(face, null)}
          className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          aria-label={`Remove ${label}`}
        >
          <X />
        </Button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*,application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const file = firstFile(e.target.files);
          if (file) onChange(face, file);
          e.target.value = '';
        }}
      />
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Size editor                                                        */
/* ------------------------------------------------------------------ */

const LIMITS = { min: 5, max: 800 };

/** Edits a preset's dimensions in mm or inches; applies on submit. */
export function SizeEditor({
  preset,
  basePreset,
  unit,
  onUnitChange,
  onApply,
}: {
  /** The preset as currently shown (custom size applied). */
  preset: PackagingPreset;
  /** The library preset, for "Reset". */
  basePreset: PackagingPreset;
  unit: Unit;
  onUnitChange: (u: Unit) => void;
  onApply: (size: SizeOverride | null) => void;
}) {
  const current = editableSize(preset);
  const fields: { key: string; label: string }[] =
    'diameter' in current
      ? [
          { key: 'diameter', label: 'Diameter' },
          { key: 'height', label: 'Height' },
        ]
      : [
          { key: 'width', label: 'Width' },
          { key: 'height', label: 'Height' },
          { key: 'depth', label: preset.category === 'label' ? 'Thickness' : 'Depth' },
        ];

  const toDraft = () =>
    Object.fromEntries(
      fields.map((f) => [f.key, String(+fromMm((current as unknown as Record<string, number>)[f.key], unit).toFixed(unit === 'mm' ? 1 : 3))]),
    );
  const [draft, setDraft] = useState<Record<string, string>>(toDraft);
  const sizeKey = JSON.stringify(current);
  useEffect(() => setDraft(toDraft()), [sizeKey, unit]); // eslint-disable-line react-hooks/exhaustive-deps

  const values = fields.map((f) => toMm(parseFloat(draft[f.key]), unit));
  const minFor = (key: string) => (key === 'depth' && preset.category === 'label' ? 0.1 : LIMITS.min);
  const valid = values.every((v, i) => Number.isFinite(v) && v >= minFor(fields[i].key) && v <= LIMITS.max);

  const apply = () => {
    if (!valid) return;
    const size = Object.fromEntries(fields.map((f, i) => [f.key, Math.round(values[i] * 100) / 100]));
    onApply(size as unknown as SizeOverride);
  };

  return (
    <div className="space-y-3">
      <Segmented
        value={unit}
        options={[
          { value: 'mm', label: 'mm' },
          { value: 'in', label: 'inch' },
        ]}
        onChange={onUnitChange}
      />
      <div className={`grid gap-2 ${fields.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {fields.map((f) => (
          <div key={f.key} className="grid gap-1.5">
            <Label htmlFor={`size-${f.key}`} className="text-[13px] font-normal text-muted-foreground">
              {f.label}
            </Label>
            <Input
              id={`size-${f.key}`}
              type="number"
              inputMode="decimal"
              step={unit === 'mm' ? 1 : 0.01}
              value={draft[f.key] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
              onKeyDown={(e) => e.key === 'Enter' && apply()}
              className="tabular-nums"
            />
          </div>
        ))}
      </div>
      {!valid && (
        <p className="text-[13px] text-destructive">
          Each size must be between {fromMm(LIMITS.min, unit).toFixed(unit === 'mm' ? 0 : 2)} and{' '}
          {fromMm(LIMITS.max, unit).toFixed(unit === 'mm' ? 0 : 1)} {unit}.
        </p>
      )}
      <div className="flex gap-2">
        <Button onClick={apply} disabled={!valid} className="flex-1 font-semibold">
          Apply size
        </Button>
        <Button variant="outline" onClick={() => onApply(null)} title={`Back to ${basePreset.id} size`}>
          Reset
        </Button>
      </div>
    </div>
  );
}

/** Preset colors, and a field for any other one. */
export function ColorRow({ label, value, options, onChange, clear }: { label: string; value: string | null; options: string[]; onChange: (color: string | null) => void; clear?: string }) {
  const custom = value !== null && !options.includes(value);
  const ring = (on: boolean) => (on ? 'ring-2 ring-ring ring-offset-2 ring-offset-background' : 'ring-1 ring-border hover:ring-input');
  return (
    <div>
      <p className="mb-2 text-[15px] text-foreground">{label}</p>
      <div className="flex flex-wrap gap-2.5">
        {clear && (
          <button type="button" onClick={() => onChange(null)} aria-pressed={value === null} className={`h-10 rounded-full bg-card px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring ${ring(value === null)}`}>
            {clear}
          </button>
        )}
        {options.map((color) => (
          <button
            key={color}
            type="button"
            onClick={() => onChange(color)}
            aria-label={`${label} ${color}`}
            aria-pressed={value === color}
            className={`size-10 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring ${ring(value === color)}`}
            style={{ background: color }}
          />
        ))}
        <label title="Any color" className={`relative size-10 cursor-pointer rounded-full focus-within:ring-2 focus-within:ring-ring ${ring(custom)}`} style={{ background: custom ? value : 'conic-gradient(#f66,#fc5,#6d6,#5cf,#76f,#f6c,#f66)' }}>
          <input type="color" value={value ?? '#ffffff'} onChange={(e) => onChange(e.target.value)} aria-label={`${label}, any color`} className="absolute inset-0 size-full cursor-pointer opacity-0" />
        </label>
      </div>
    </div>
  );
}
