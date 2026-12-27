import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Download, PenLine, Ruler } from 'lucide-react';
import {
  FACE_LABELS,
  FINISHES,
  FINISH_ORDER,
  facesOf,
  rowFaces,
  rowName,
  type ArtworkMap,
  type FaceKey,
  type FinishId,
  type PackagingPreset,
} from '../../constants/presets';
import { Button } from '../ui/button';
import { DropZone, FaceUploadRow, Field, Section, Segmented, SliderRow } from '../ui/controls';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import ColorControls from './ColorControls';
import { isNeutral, type ColorAdjust } from '../../lib/colorAdjust';
import { buildDieline } from '../../lib/dieline';
import { labelFace } from '../../lib/label/model';
import { DEFAULT_PLACEMENT, isDefaultPlacement, isDielineShaped, type Placement } from '../../lib/artPlacement';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const FITS: { value: Placement['fit']; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'whole', label: 'Whole' },
  { value: 'fill', label: 'Fill' },
];

const PLACE_SLIDERS: { key: 'size' | 'x' | 'y'; label: string; min: number; max: number }[] = [
  { key: 'size', label: 'Size', min: 20, max: 250 },
  { key: 'x', label: 'Left / right', min: -50, max: 50 },
  { key: 'y', label: 'Down / up', min: -50, max: 50 },
];

const BOX_USES: { value: 'sides' | 'dieline'; label: string }[] = [
  { value: 'sides', label: 'On every side' },
  { value: 'dieline', label: 'Full dieline' },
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
  onUploadRow,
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
  designed,
  onDesign,
  photo,
}: {
  preset: PackagingPreset;
  artwork: ArtworkMap;
  finish: FinishId;
  baseColor: string;
  onUpload: (face: FaceKey, file: File | null) => void;
  /** Labels for a line of products, one after the other. */
  onUploadRow: (files: File[]) => void;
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
  /** The artwork on show was made in the label editor. */
  designed: boolean;
  onDesign: () => void;
  /** Shown as a studio photo, which has no finishes. */
  photo: boolean;
}) {
  const [facesOpen, setFacesOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const hasArtwork = Object.values(artwork).some(Boolean);
  const multiFace = preset.category === 'box' || preset.category === 'set';
  // Boxes take a full dieline; bottles and stickers take the label artwork directly.
  const mainFace: FaceKey = designed ? labelFace(preset) : multiFace ? 'dieline' : 'front';
  const row = rowFaces(preset);
  // Several labels at once, one for each product; a studio photo gets more bottles for them.
  const many = !multiFace && (row.length > 1 || (preset.category === 'bottle' && !!preset.mix));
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
              : many
                ? 'PDF or images. Pick several, or a PDF with several pages, and each product gets its own label. One label goes on all of them.'
              : preset.category === 'bottle'
                ? 'Label artwork, PDF or image. It wraps around the front of the body.'
                : preset.category === 'object' && preset.kind !== 'label-roll' && preset.kind !== 'peel-sticker'
                  ? 'Front artwork, PDF or image. Add a back design below.'
                  : 'Sticker artwork, PDF or image, printed on the front.'
          }
          onFile={(f) => onUpload(mainFace, f)}
          onFiles={many ? onUploadRow : undefined}
          onClear={() => onUpload(mainFace, null)}
        />
        <Button variant={designed ? 'default' : 'outline'} size="lg" className="mt-3 h-11 w-full rounded-xl" onClick={onDesign}>
          <PenLine data-icon="inline-start" />
          {designed ? 'Edit this design' : 'Design it here'}
        </Button>
        {preset.category === 'object' && preset.kind !== 'label-roll' && preset.kind !== 'peel-sticker' && (
          <ul className="mt-4 space-y-2">
            <FaceUploadRow face="back" label="Back design" url={artwork.back} onChange={onUpload} />
          </ul>
        )}

        {row.length > 1 && (
          <ul className="mt-4 space-y-2">
            {(multiFace ? row : row.slice(1)).map((face, i) => (
              <FaceUploadRow key={face} face={face} label={rowName(preset, multiFace ? i : i + 1)} url={artwork[face]} onChange={onUpload} />
            ))}
          </ul>
        )}

        {multiFace && (
          <>
            <Button
              variant="outline"
              size="lg"
              onClick={() => setFacesOpen((v) => !v)}
              className="mt-4 h-11 w-full justify-between rounded-xl px-3.5"
            >
              Upload per face instead
              {facesOpen ? <ChevronDown /> : <ChevronRight />}
            </Button>
            {facesOpen && (
              <ul className="mt-2 space-y-2">
                {facesOf(preset).filter((face) => !row.some((f) => f === face)).map((face) => (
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
          <p className="text-[13px] text-muted-foreground">Designing it in Illustrator or Figma? Start from the exact template.</p>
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
              <Segmented
                value={asDieline ? 'dieline' : 'sides'}
                options={BOX_USES}
                onChange={(use) => onPlacement({ ...placement, dieline: use === 'dieline' })}
              />
            )}
            <Segmented value={placement.fit} options={FITS} onChange={(fit) => onPlacement({ ...placement, fit })} />
          </div>
          <div className="mt-4 space-y-4">
            {PLACE_SLIDERS.map(({ key, label, min, max }) => (
              <SliderRow
                key={key}
                label={label}
                unit="%"
                signed={key !== 'size'}
                min={min}
                max={max}
                value={Math.round(placement[key] * 100)}
                resetTo={DEFAULT_PLACEMENT[key] * 100}
                onChange={(v) => onPlacement({ ...placement, [key]: v / 100 })}
              />
            ))}
            {(preset.category === 'bottle' || preset.category === 'set') && (
              <SliderRow label="Turn around bottle" unit="°" signed min={-180} max={180} value={Math.round(labelShift)} resetTo={0} onChange={onLabelShift} />
            )}
            <Button
              variant="outline"
              className="w-full"
              disabled={isDefaultPlacement(placement)}
              onClick={() => onPlacement({ ...DEFAULT_PLACEMENT, dieline: placement.dieline })}
            >
              Reset position
            </Button>
            <p className="text-[13px] text-muted-foreground">The design always keeps its own proportions.</p>
          </div>
        </Section>
      )}

      <Section title="Material" summary={photo ? 'Paper' : FINISHES[finish].label}>
        <div className="space-y-2.5">
          {!photo && <Field label="Finish">
            <Select value={finish} onValueChange={(v) => onFinish(v as FinishId)}>
              <SelectTrigger
                aria-label="Finish"
                className="-ml-2.5 h-10! w-[calc(100%+1.25rem)] border-0 bg-transparent! text-base shadow-none"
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
          </Field>}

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
                className="size-11 cursor-pointer rounded-xl border border-input bg-background p-0.5 disabled:cursor-not-allowed"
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
                className="h-11 flex-1 font-mono uppercase"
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
