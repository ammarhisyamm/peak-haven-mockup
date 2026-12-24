import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Slider } from '../ui/slider';
import { Switch } from '../ui/switch';
import { useState } from 'react';
import { NEUTRAL_COLOR, isNeutral, suggestFromImage, type ColorAdjust } from '../../lib/colorAdjust';
import { Field, SectionLabel } from '../ui/controls';

type NumericKey = Exclude<keyof ColorAdjust, 'cmykPreview'>;

const INK: { key: NumericKey; label: string; swatch: string }[] = [
  { key: 'cyan', label: 'Cyan', swatch: '#00aeef' },
  { key: 'magenta', label: 'Magenta', swatch: '#ec008c' },
  { key: 'yellow', label: 'Yellow', swatch: '#fff200' },
  { key: 'black', label: 'Black', swatch: '#231f20' },
];

const TONE: { key: NumericKey; label: string }[] = [
  { key: 'brightness', label: 'Brightness' },
  { key: 'contrast', label: 'Contrast' },
  { key: 'saturation', label: 'Saturation' },
];

/** Color corrections for the uploaded artwork: CMYK ink shifts, tone, and a print preview. */
export default function ColorControls({
  value,
  onChange,
  artworkUrl,
}: {
  value: ColorAdjust;
  onChange: (next: ColorAdjust) => void;
  /** The uploaded artwork to analyse, if any. */
  artworkUrl: string | null;
}) {
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<ColorAdjust>) => onChange({ ...value, ...patch });
  const match = async () => {
    if (!artworkUrl) return;
    setBusy(true);
    try {
      const { adjust, notes: found } = await suggestFromImage(artworkUrl);
      onChange(adjust);
      setNotes(found);
    } catch {
      setNotes(['Could not read this file. Try a PNG or JPG.']);
    } finally {
      setBusy(false);
    }
  };
  const row = (key: NumericKey, label: string, swatch?: string) => (
    <div key={key} className="grid grid-cols-[5.5rem_1fr_3rem] items-center gap-3">
      <Label className="flex items-center gap-2 text-xs font-normal text-foreground/85">
        {swatch && <span className="size-2.5 rounded-full ring-1 ring-border" style={{ background: swatch }} />}
        {label}
      </Label>
      <Slider
        min={-100}
        max={100}
        step={1}
        value={[value[key]]}
        onValueChange={([v]) => set({ [key]: v } as Partial<ColorAdjust>)}
        aria-label={label}
      />
      <span className="text-right text-xs tabular-nums text-muted-foreground">
        {value[key] > 0 ? `+${value[key]}` : value[key]}
      </span>
    </div>
  );

  return (
    <div>
      <SectionLabel
        aside={
          <Button variant="ghost" size="xs" disabled={isNeutral(value)} onClick={() => onChange(NEUTRAL_COLOR)}>
            Reset
          </Button>
        }
      >
        Color
      </SectionLabel>
      <Button
        variant="outline"
        size="sm"
        className="mb-2.5 w-full"
        disabled={!artworkUrl || busy}
        onClick={match}
        title={artworkUrl ? 'Read the uploaded file and set the corrections' : 'Upload artwork first'}
      >
        {busy ? 'Reading file…' : 'Match from file'}
      </Button>
      {notes.length > 0 && (
        <ul className="mb-2.5 space-y-1 text-[11px] text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>· {note}</li>
          ))}
        </ul>
      )}
      <Field label="CMYK ink" hint="Shifts the ink of each plate. Positive adds ink, negative removes it.">
        <div className="space-y-2.5 pt-1.5">{INK.map((i) => row(i.key, i.label, i.swatch))}</div>
      </Field>
      <div className="mt-2.5">
        <Field label="Tone">
          <div className="space-y-2.5 pt-1.5">{TONE.map((t) => row(t.key, t.label))}</div>
        </Field>
      </div>
      <div className="mt-2.5 flex items-start justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 shadow-xs">
        <div>
          <Label htmlFor="cmyk-preview" className="text-sm font-normal text-foreground/85">
            CMYK print preview
          </Label>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Approximates press ink: dot gain and an ink limit. Confirm final colour with a printer proof.
          </p>
        </div>
        <Switch id="cmyk-preview" checked={value.cmykPreview} onCheckedChange={(v) => set({ cmykPreview: v })} />
      </div>
    </div>
  );
}
