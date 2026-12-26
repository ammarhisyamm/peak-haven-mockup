import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Ruler } from 'lucide-react';
import {
  FACE_LABELS,
  FINISHES,
  FINISH_ORDER,
  facesForCategory,
  type ArtworkMap,
  type FaceKey,
  type FinishId,
  type PackagingPreset,
} from '../../constants/presets';
import { Button } from '../ui/button';
import { DropZone, FaceUploadRow, Field, Section } from '../ui/controls';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Slider } from '../ui/slider';
import ColorControls from './ColorControls';
import { isNeutral, type ColorAdjust } from '../../lib/colorAdjust';
import { buildDieline } from '../../lib/dieline';
import { DEFAULT_PLACEMENT, isDefaultPlacement, isDielineShaped, type Placement } from '../../lib/artPlacement';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const FITS: { id: Placement['fit']; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'whole', label: 'Whole' },
  { id: 'fill', label: 'Fill' },
];

const PLACE_SLIDERS: { key: 'size' | 'x' | 'y'; label: string; min: number; max: number }[] = [
  { key: 'size', label: 'Size', min: 20, max: 250 },
  { key: 'x', label: 'Left / right', min: -50, max: 50 },
  { key: 'y', label: 'Down / up', min: -50, max: 50 },
];

const BOX_USES = [
  { dieline: false, label: 'On every side' },
  { dieline: true, label: 'Full dieline' },
];

/** Width / height of an uploaded image, or null while it loads. */
function useImageAspect(url: string | null | undefined): number | null {
  const [loaded, setLoaded] = useState<{ url: string; aspect: number } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    const img = new Image();
    img.onload = () => live && setLoaded({ url, aspect: img.naturalWidth / img.naturalHeight });
    img.src = url;
    return () => {
      live = false;
    };
  }, [url]);
  return loaded && loaded.url === url ? loaded.aspect : null;
}

function faceLabel(category: PackagingPreset['category'], face: FaceKey): string {
  if (category === 'set') return face === 'label' ? 'Vial label' : `Box ${FACE_LABELS[face]}`;
  return FACE_LABELS[face];
}

export default function DesignPanel({
  preset,
  artwork,
  finish,
  baseColor,
  onUpload,
  onFinish,
  onBaseColor,
  onShowDieline,
  onDownloadDieline,
  labelShift,
  onLabelShift,
  color,
  onColor,
  placement,
  onPlacement,
}: {
  preset: PackagingPreset;
  artwork: ArtworkMap;
  finish: FinishId;
  baseColor: string;
  onUpload: (face: FaceKey, file: File | null) => void;
  onFinish: (f: FinishId) => void;
  onBaseColor: (c: string) => void;
  onShowDieline: () => void;
  onDownloadDieline: () => void;
  labelShift: number;
  onLabelShift: (degrees: number) => void;
  color: ColorAdjust;
  onColor: (next: ColorAdjust) => void;
  placement: Placement;
  onPlacement: (next: Placement) => void;
}) {
  const [facesOpen, setFacesOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const hasArtwork = Object.values(artwork).some(Boolean);
  const multiFace = preset.category === 'box' || preset.category === 'set';
  // Boxes take a full dieline; bottles and stickers take the label artwork directly.
  const mainFace: FaceKey = multiFace ? 'dieline' : 'front';
  const fixedColor = FINISHES[finish].baseColor;
  const dielineAspect = useMemo(() => {
    const { width, height } = buildDieline(preset);
    return width / height;
  }, [preset]);
  const uploadAspect = useImageAspect(multiFace ? artwork.dieline : null);
  const asDieline = placement.dieline ?? (uploadAspect !== null && isDielineShaped(uploadAspect, dielineAspect));

  return (
    <div>
      <Section title="Artwork">
        <DropZone
          url={artwork[mainFace]}
          title="Upload"
          hint={
            multiFace
              ? 'PDF, PNG or JPG. A logo or picture goes on every side. For full control, upload a filled-in dieline.'
              : preset.category === 'bottle'
                ? 'Label artwork, PDF or image. It wraps around the front of the body.'
                : preset.category === 'object'
                  ? 'Front artwork, PDF or image. Add a back design below.'
                  : 'Sticker artwork, PDF or image, printed on the front.'
          }
          onFile={(f) => onUpload(mainFace, f)}
          onClear={() => onUpload(mainFace, null)}
        />
        {preset.category === 'object' && (
          <ul className="mt-4 space-y-2">
            <FaceUploadRow face="back" label="Back design" url={artwork.back} onChange={onUpload} />
          </ul>
        )}

        {multiFace && (
          <>
            <Button
              variant="outline"
              size="lg"
              onClick={() => setFacesOpen((v) => !v)}
              className="mt-4 h-10 w-full justify-between rounded-xl px-3.5"
            >
              Upload per face instead
              {facesOpen ? <ChevronDown /> : <ChevronRight />}
            </Button>
            {facesOpen && (
              <ul className="mt-2 space-y-2">
                {facesForCategory(preset.category).map((face) => (
                  <FaceUploadRow
                    key={face}
                    face={face}
                    label={faceLabel(preset.category, face)}
                    url={artwork[face]}
                    inherited={!!artwork.dieline}
                    onChange={onUpload}
                  />
                ))}
              </ul>
            )}
          </>
        )}
        <div className="mt-3 rounded-xl bg-muted/60 p-3">
          <p className="text-xs text-muted-foreground">Designing it in Illustrator or Figma? Start from the exact template.</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Button variant="outline" size="sm" onClick={onShowDieline}>
              <Ruler data-icon="inline-start" />
              View dieline
            </Button>
            <Button variant="outline" size="sm" onClick={onDownloadDieline}>
              <Download data-icon="inline-start" />
              Download SVG
            </Button>
          </div>
        </div>
      </Section>

      {hasArtwork && (
        <Section title="Position" summary={isDefaultPlacement(placement) && labelShift === 0 ? 'Automatic' : 'Adjusted'}>
          <div className="space-y-2.5">
            {multiFace && artwork.dieline && (
              <div className="grid grid-cols-2 gap-2">
                {BOX_USES.map(({ dieline, label }) => (
                  <Button
                    key={label}
                    size="sm"
                    variant={asDieline === dieline ? 'default' : 'outline'}
                    aria-pressed={asDieline === dieline}
                    onClick={() => onPlacement({ ...placement, dieline })}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-3 gap-2">
              {FITS.map(({ id, label }) => (
                <Button
                  key={id}
                  size="sm"
                  variant={placement.fit === id ? 'default' : 'outline'}
                  aria-pressed={placement.fit === id}
                  onClick={() => onPlacement({ ...placement, fit: id })}
                >
                  {label}
                </Button>
              ))}
            </div>
            {PLACE_SLIDERS.map(({ key, label, min, max }) => (
              <div key={key} className="flex items-center gap-3">
                <span className="w-20 text-xs text-muted-foreground">{label}</span>
                <Slider
                  min={min}
                  max={max}
                  step={1}
                  value={[Math.round(placement[key] * 100)]}
                  onValueChange={([v]) => onPlacement({ ...placement, [key]: v / 100 })}
                  aria-label={`Design ${label.toLowerCase()}`}
                  className="flex-1"
                />
                <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                  {Math.round(placement[key] * 100)}%
                </span>
              </div>
            ))}
            <Button
              size="sm"
              variant="outline"
              disabled={isDefaultPlacement(placement)}
              onClick={() => onPlacement({ ...DEFAULT_PLACEMENT, dieline: placement.dieline })}
            >
              Reset
            </Button>
            <p className="text-[11px] text-muted-foreground">The design always keeps its own proportions.</p>
          </div>
          {(preset.category === 'bottle' || preset.category === 'set') && (
            <div className="mt-3">
              <Field label="Label position" hint="Turn the artwork around the bottle to bring the front design into view.">
                <div className="flex items-center gap-3 pt-1">
                  <Slider
                    min={-180}
                    max={180}
                    step={1}
                    value={[labelShift]}
                    onValueChange={([v]) => onLabelShift(v)}
                    aria-label="Label position"
                    className="flex-1"
                  />
                  <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{Math.round(labelShift)}°</span>
                  <Button size="sm" variant="outline" disabled={labelShift === 0} onClick={() => onLabelShift(0)}>
                    Center
                  </Button>
                </div>
              </Field>
            </div>
          )}
        </Section>
      )}

      <Section title="Material" summary={FINISHES[finish].label}>
        <div className="space-y-2.5">
          <Field label="Finish">
            <Select value={finish} onValueChange={(v) => onFinish(v as FinishId)}>
              <SelectTrigger
                aria-label="Finish"
                className="-ml-2.5 h-8 w-[calc(100%+1.25rem)] border-0 bg-transparent! text-base shadow-none"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {FINISH_ORDER.map((id) => (
                  <SelectItem key={id} value={id}>
                    {FINISHES[id].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field
            label="Base color"
            hint={fixedColor ? `${FINISHES[finish].label} uses its natural tone.` : 'Used where there is no artwork.'}
          >
            <div className={`flex items-center gap-2 ${fixedColor ? 'opacity-50' : ''}`}>
              <input
                type="color"
                value={fixedColor ?? baseColor}
                disabled={!!fixedColor}
                onChange={(e) => onBaseColor(e.target.value)}
                className="h-8 w-10 cursor-pointer rounded-md border border-input bg-background p-0.5 disabled:cursor-not-allowed"
                aria-label="Base color"
              />
              <Input
                type="text"
                value={fixedColor ?? hexDraft ?? baseColor}
                disabled={!!fixedColor}
                maxLength={7}
                spellCheck={false}
                onChange={(e) => {
                  setHexDraft(e.target.value);
                  if (HEX_COLOR.test(e.target.value)) onBaseColor(e.target.value.toLowerCase());
                }}
                onBlur={() => setHexDraft(null)}
                className="w-24 font-mono uppercase"
              />
            </div>
          </Field>
        </div>
      </Section>

      <Section title="Print color" summary={isNeutral(color) ? 'Original' : 'Adjusted'} defaultOpen={false}>
        <ColorControls
          value={color}
          onChange={onColor}
          artworkUrl={artwork[mainFace] ?? artwork.front ?? artwork.label ?? artwork.back ?? null}
        />
      </Section>
    </div>
  );
}
