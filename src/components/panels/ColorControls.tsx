import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { useState } from 'react';
import { NEUTRAL_COLOR, isNeutral, suggestFromImage, type ColorAdjust } from '../../lib/colorAdjust';
import { SliderRow } from '../ui/controls';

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
    <SliderRow key={key} label={label} swatch={swatch} signed min={-100} max={100} value={value[key]} resetTo={0} onChange={(v) => set({ [key]: v } as Partial<ColorAdjust>)} />
  );

  return (
    <div>
      <Button
        variant="outline"
        className="mb-2.5 w-full"
        disabled={!artworkUrl || busy}
        onClick={match}
        title={artworkUrl ? 'Read the uploaded file and set the corrections' : 'Upload artwork first'}
      >
        {busy ? 'Reading file…' : 'Match from file'}
      </Button>
      {notes.length > 0 && (
        <ul className="mb-2.5 space-y-1 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>· {note}</li>
          ))}
        </ul>
      )}
      <h3 className="mt-4 text-sm font-semibold">CMYK ink</h3>
      <p className="mt-0.5 text-[13px] text-muted-foreground">Positive adds ink to that plate, negative removes it.</p>
      <div className="mt-2 space-y-4">{INK.map((i) => row(i.key, i.label, i.swatch))}</div>
      <h3 className="mt-6 text-sm font-semibold">Tone</h3>
      <div className="mt-2 space-y-4">{TONE.map((t) => row(t.key, t.label))}</div>
      <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 shadow-xs">
        <div>
          <Label htmlFor="cmyk-preview" className="text-[15px] font-normal text-foreground">
            CMYK print preview
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Shows the design in coated-paper ink (FOGRA39). Make the CMYK file itself in Print.
          </p>
        </div>
        <Switch id="cmyk-preview" checked={value.cmykPreview} onCheckedChange={(v) => set({ cmykPreview: v })} />
      </div>
      <Button
        variant="outline"
        className="mt-3 w-full"
        disabled={isNeutral(value)}
        onClick={() => onChange(NEUTRAL_COLOR)}
      >
        Reset colors
      </Button>
    </div>
  );
}
