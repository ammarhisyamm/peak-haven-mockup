import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Circle,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Lock,
  Plus,
  Printer,
  Square,
  Trash2,
  Type,
  Unlock,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { PackagingPreset } from '../../constants/presets';
import { FONTS, WEIGHT_NAMES, nearestWeight, readFont, weightsOf } from '../../lib/label/fonts';
import { bounds, drawItem } from '../../lib/label/layout';
import {
  BLEEDS,
  PT,
  blankDesign,
  coverLabel,
  designFile,
  duplicateItem,
  labelSize,
  moveLayer,
  newId,
  newShape,
  newText,
  patchItem,
  productName,
  readDesignFile,
  removeItem,
  round,
  safeMargin,
  setPerProduct,
  setText,
  starterDesign,
  textOf,
  type Align,
  type ImageItem,
  type LabelDesign,
  type LabelItem,
  type ShapeItem,
  type TextItem,
} from '../../lib/label/model';
import { drawLabel, readPicture } from '../../lib/label/render';
import { DRAFT_ID, deleteLabel, listLabels, saveLabel, type StoredLabel } from '../../lib/projects';
import { Button } from '../ui/button';
import { Section, Segmented, SliderRow, Toggle } from '../ui/controls';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';

const HEX = /^#[0-9a-f]{6}$/i;
const LOW_DPI = 200;

type Change = (design: LabelDesign, key?: string) => void;

export interface LabelPanelProps {
  preset: PackagingPreset;
  design: LabelDesign | null;
  onChange: Change;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** The text box, so a double-click on the canvas can put the cursor in it. */
  textRef: RefObject<HTMLTextAreaElement>;
  onClose: () => void;
  onPrint: () => void;
  onSave: (blob: Blob, filename: string) => void;
  onMessage: (text: string) => void;
}

export default function LabelPanel(props: LabelPanelProps) {
  const { design, onClose } = props;
  return (
    <div>
      <Button variant="ghost" className="-ml-3 mt-3 text-muted-foreground" onClick={onClose}>
        <ArrowLeft data-icon="inline-start" />
        {design ? 'Done designing' : 'Back'}
      </Button>
      {design ? <Editor {...props} design={design} /> : <Start {...props} />}
    </div>
  );
}

/* ---------------- Choosing a starting point ---------------- */

function useSavedLabels() {
  const [labels, setLabels] = useState<StoredLabel[]>([]);
  const refresh = () =>
    listLabels().then(setLabels, () => {
      // Private windows can refuse storage; the editor works without it.
    });
  useEffect(() => void refresh(), []);
  return { labels, refresh };
}

function Start({ preset, onChange, onMessage }: LabelPanelProps) {
  const { labels, refresh } = useSavedLabels();
  const fileRef = useRef<HTMLInputElement>(null);
  const size = labelSize(preset);
  return (
    <Section title="Design a label">
      <p className="mb-3 text-sm text-muted-foreground">
        It shows on the {preset.name} while you work. This product's label is {size.width} × {size.height} mm; you can change that.
      </p>
      <div className="grid grid-cols-2 gap-2">
        <StartTile label="Product label" onClick={() => onChange(starterDesign(preset))}>
          <span className="flex h-full w-full flex-col justify-center gap-1 rounded-md bg-[#0b1f4b] px-2.5">
            <span className="h-1.5 w-1/2 rounded-full bg-white" />
            <span className="h-2 w-1/4 bg-white" />
            <span className="h-1 w-2/5 rounded-full bg-white/60" />
          </span>
        </StartTile>
        <StartTile label="Blank" onClick={() => onChange(blankDesign(preset))}>
          <Plus className="size-6 text-muted-foreground" />
        </StartTile>
        {labels.map((l) => (
          <div key={l.id} className="relative">
            <StartTile label={l.id === DRAFT_ID ? 'Last design' : l.name} onClick={() => onChange(l.design)}>
              <img src={l.thumbnail} alt="" className="max-h-full max-w-full rounded-sm" />
            </StartTile>
            {l.id !== DRAFT_ID && (
              <Button
                variant="outline"
                size="icon-xs"
                aria-label={`Delete template ${l.name}`}
                className="absolute right-1.5 top-1.5 bg-card"
                onClick={() => {
                  if (window.confirm(`Delete the template "${l.name}"?`)) void deleteLabel(l.id).then(refresh);
                }}
              >
                <X />
              </Button>
            )}
          </div>
        ))}
      </div>
      <Button variant="outline" className="mt-3 w-full" onClick={() => fileRef.current?.click()}>
        Open a template file
      </Button>
      <FileInput
        inputRef={fileRef}
        accept=".json,application/json"
        onFile={(file) => readDesignFile(file).then((d) => onChange(d), (err: Error) => onMessage(err.message))}
      />
    </Section>
  );
}

function StartTile({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-xl border border-border bg-card p-2 text-left text-sm font-medium shadow-xs outline-none transition hover:border-input focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="mb-2 flex h-16 items-center justify-center overflow-hidden rounded-md bg-muted">{children}</span>
      <span className="block truncate px-0.5">{label}</span>
    </button>
  );
}

function FileInput({ inputRef, accept, onFile }: { inputRef: RefObject<HTMLInputElement>; accept: string; onFile: (file: File) => void }) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept={accept}
      className="hidden"
      onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) onFile(file);
        e.target.value = '';
      }}
    />
  );
}

/* ---------------- Working on a design ---------------- */

type EditorProps = LabelPanelProps & { design: LabelDesign };

function Editor(props: EditorProps) {
  const { design, onChange, selected, onSelect, onPrint, onMessage } = props;
  const pictureRef = useRef<HTMLInputElement>(null);
  const latest = useRef(design);
  latest.current = design;
  const item = design.items.find((i) => i.id === selected) ?? null;

  const add = (next: LabelItem) => {
    onChange({ ...latest.current, items: [...latest.current.items, next] });
    onSelect(next.id);
  };
  const addPicture = async (file: File) => {
    try {
      const { src, name, pixels, aspect, opaque } = await readPicture(file);
      const d = latest.current;
      const image: ImageItem = { id: newId(), type: 'image', name, src, pixels, x: 0, y: 0, w: aspect, h: 1, rotation: 0, opacity: 1 };
      // A picture shaped like the label is most likely its background.
      const shape = (d.width + 2 * d.bleed) / (d.height + 2 * d.bleed);
      if (opaque && !d.items.some((i) => i.type === 'image') && Math.max(aspect / shape, shape / aspect) < 1.35) {
        const back = { ...image, ...coverLabel(d, image), locked: true };
        onChange({ ...d, items: [back, ...d.items] });
        onSelect(back.id);
        return;
      }
      const scale = Math.min((d.width * 0.4) / aspect, d.height * 0.4);
      const w = round(aspect * scale);
      const h = round(scale);
      add({ ...image, w, h, x: round((d.width - w) / 2), y: round((d.height - h) / 2) });
    } catch (err) {
      onMessage(err instanceof Error ? err.message : 'This picture could not be opened.');
    }
  };

  return (
    <>
      <div className="mt-2 grid grid-cols-4 gap-2">
        <AddButton icon={Type} label="Text" onClick={() => add(newText(design))} />
        <AddButton icon={ImageIcon} label="Image" onClick={() => pictureRef.current?.click()} />
        <AddButton icon={Square} label="Box" onClick={() => add(newShape(design, 'rect'))} />
        <AddButton icon={Circle} label="Circle" onClick={() => add(newShape(design, 'ellipse'))} />
      </div>
      <FileInput inputRef={pictureRef} accept="image/*,application/pdf,.pdf" onFile={(f) => void addPicture(f)} />

      {item && <ItemControls key={item.id} {...props} item={item} />}
      <Products {...props} />
      <Layers {...props} />
      <LabelSetup {...props} />
      <Templates {...props} />
      <Button size="lg" className="mt-5 h-11 w-full rounded-xl font-semibold" onClick={onPrint}>
        <Printer data-icon="inline-start" />
        Make the print file
      </Button>
    </>
  );
}

function AddButton({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) {
  return (
    <Button variant="outline" className="h-16 flex-col gap-1 rounded-xl px-1 text-[13px]" onClick={onClick} aria-label={`Add ${label.toLowerCase()}`}>
      <Icon className="size-5" strokeWidth={1.75} />
      {label}
    </Button>
  );
}

const KIND_NAMES = { text: 'Text', image: 'Image', shape: 'Shape' };

function ItemControls({ design, onChange, onSelect, item, textRef, onMessage }: EditorProps & { item: LabelItem }) {
  const key = `label-${item.id}`;
  const patch = (p: Partial<TextItem> | Partial<ImageItem> | Partial<ShapeItem>) => onChange(patchItem(design, item.id, p), key);

  const line = (side: 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom') => {
    const drawn = drawItem(design, item);
    if (!drawn) return;
    const b = bounds(drawn);
    const safe = safeMargin(design);
    const target = { left: safe, cx: design.width / 2, right: design.width - safe, top: safe, cy: design.height / 2, bottom: design.height - safe }[side];
    const by = target - b[side];
    patch(side === 'left' || side === 'cx' || side === 'right' ? { x: round(item.x + by) } : { y: round(item.y + by) });
  };

  return (
    <Section title={KIND_NAMES[item.type]}>
      <div className="space-y-4">
        {item.type === 'text' && <TextControls {...{ design, onChange, item, patch, textRef, onMessage }} />}
        {item.type === 'image' && <ImageControls {...{ design, item, patch }} />}
        {item.type === 'shape' && <ShapeControls {...{ design, item, patch }} />}

        <div className="grid grid-cols-6 gap-1 rounded-xl bg-muted p-1" role="group" aria-label="Line up on the label">
          {(
            [
              ['left', AlignStartVertical, 'Left'],
              ['cx', AlignCenterVertical, 'Centre'],
              ['right', AlignEndVertical, 'Right'],
              ['top', AlignStartHorizontal, 'Top'],
              ['cy', AlignCenterHorizontal, 'Middle'],
              ['bottom', AlignEndHorizontal, 'Bottom'],
            ] as const
          ).map(([side, Icon, label]) => (
            <Button key={side} variant="ghost" className="px-0" aria-label={`Line up: ${label.toLowerCase()}`} title={label} onClick={() => line(side)}>
              <Icon className="size-[18px]" />
            </Button>
          ))}
        </div>
        <SliderRow label="Turn" unit="°" signed min={-180} max={180} value={item.rotation} resetTo={0} onChange={(rotation) => patch({ rotation })} />
        <SliderRow label="Opacity" unit="%" min={0} max={100} value={Math.round(item.opacity * 100)} resetTo={100} onChange={(v) => patch({ opacity: v / 100 })} />

        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            onClick={() => {
              const copy = duplicateItem(design, item.id);
              if (!copy) return;
              onChange(copy.design);
              onSelect(copy.id);
            }}
          >
            <Copy data-icon="inline-start" />
            Duplicate
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              onChange(removeItem(design, item.id));
              onSelect(null);
            }}
          >
            <Trash2 data-icon="inline-start" />
            Delete
          </Button>
        </div>
      </div>
    </Section>
  );
}

function TextControls({
  design,
  onChange,
  item,
  patch,
  textRef,
  onMessage,
}: Pick<EditorProps, 'design' | 'onChange' | 'textRef' | 'onMessage'> & { item: TextItem; patch: (p: Partial<TextItem>) => void }) {
  const fontRef = useRef<HTMLInputElement>(null);
  const box = item.fill ? 'fill' : item.stroke ? 'line' : 'none';
  const weights = weightsOf(item.font);
  const max = Math.max(12, Math.round((Math.min(design.height, design.width) * 0.8) / PT));
  const latest = useRef(design);
  latest.current = design;

  return (
    <>
      <textarea
        ref={textRef}
        aria-label="Text"
        rows={Math.min(4, textOf(design, item).split('\n').length + 1)}
        value={textOf(design, item)}
        onChange={(e) => onChange(setText(design, item, e.target.value), `label-text-${item.id}`)}
        className="block w-full resize-none rounded-xl border border-border bg-card px-3.5 py-2.5 text-[15px] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
      />
      <Toggle label="Different on every product" checked={item.perProduct} onChange={(on) => onChange(setPerProduct(design, item, on))} />

      <Select
        value={item.font}
        onValueChange={(font) => patch({ font, weight: nearestWeight(font, item.weight) })}
      >
        <SelectTrigger aria-label="Font" className="w-full bg-card text-[15px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {[...design.fonts, ...FONTS].map((f) => (
            <SelectItem key={f.id} value={f.id}>
              {f.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FileInput
        inputRef={fontRef}
        accept=".ttf,.otf,.woff"
        onFile={(file) =>
          readFont(file).then(
            (font) => {
              const d = latest.current;
              onChange(patchItem({ ...d, fonts: [...d.fonts.filter((f) => f.id !== font.id), font] }, item.id, { font: font.id, weight: 400 }));
            },
            (err: Error) => onMessage(err.message),
          )
        }
      />
      <Button variant="outline" className="w-full" onClick={() => fontRef.current?.click()}>
        Use my own font
      </Button>
      {weights.length > 1 && (
        <Select value={String(nearestWeight(item.font, item.weight))} onValueChange={(w) => patch({ weight: Number(w) })}>
          <SelectTrigger aria-label="Weight" className="w-full bg-card text-[15px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {weights.map((w) => (
              <SelectItem key={w} value={String(w)}>
                {WEIGHT_NAMES[w]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <SliderRow label="Size" unit="pt" min={3} max={max} step={0.5} value={item.size} onChange={(size) => patch({ size })} />
      <ColorRow label="Color" value={item.color} onChange={(color) => color && patch({ color })} />
      <Segmented<Align>
        value={item.align}
        options={[
          { value: 'left', label: 'Left' },
          { value: 'center', label: 'Centre' },
          { value: 'right', label: 'Right' },
        ]}
        onChange={(align) => {
          // The text stays where it is; only the side it grows from changes.
          const d = drawItem(design, item);
          const x = d ? d.x + (align === 'left' ? 0 : align === 'right' ? d.w : d.w / 2) : item.x;
          patch({ align, x: round(x) });
        }}
      />
      <SliderRow label="Letter spacing" unit="%" signed min={-10} max={50} value={Math.round(item.spacing * 100)} resetTo={0} onChange={(v) => patch({ spacing: v / 100 })} />

      <div>
        <p className="mb-2 text-[15px]">Box around it</p>
        <Segmented
          value={box}
          options={[
            { value: 'none', label: 'None' },
            { value: 'fill', label: 'Filled' },
            { value: 'line', label: 'Outline' },
          ]}
          onChange={(next) => {
            const color = item.fill ?? item.stroke ?? (next === 'line' ? item.color : item.color === '#ffffff' ? '#111111' : '#ffffff');
            patch({ fill: next === 'fill' ? color : null, stroke: next === 'line' ? color : null });
          }}
        />
      </div>
      {box !== 'none' && (
        <>
          <ColorRow label="Box color" value={item.fill ?? item.stroke} onChange={(c) => c && patch(box === 'fill' ? { fill: c } : { stroke: c })} />
          <SliderRow label="Box space" unit="mm" min={0} max={round(Math.max(3, design.height * 0.15), 0.5)} step={0.1} value={item.padding} onChange={(padding) => patch({ padding })} />
          <SliderRow label="Round corners" unit="mm" min={0} max={round(Math.max(3, design.height * 0.15), 0.5)} step={0.1} value={item.radius} resetTo={0} onChange={(radius) => patch({ radius })} />
        </>
      )}
      <Toggle label="Shrink long text to fit" checked={item.shrink} onChange={(shrink) => patch({ shrink })} />
    </>
  );
}

function ImageControls({ design, item, patch }: { design: LabelDesign; item: ImageItem; patch: (p: Partial<ImageItem>) => void }) {
  const dpi = Math.round(item.pixels / (item.w / 25.4));
  return (
    <>
      <SliderRow
        label="Width"
        unit="mm"
        min={1}
        max={Math.max(round(design.width * 2, 1), Math.ceil(item.w))}
        step={0.5}
        value={round(item.w, 0.1)}
        onChange={(w) => {
          const h = (item.h * w) / item.w;
          patch({ w, h: round(h, 0.001), x: round(item.x + (item.w - w) / 2), y: round(item.y + (item.h - h) / 2) });
        }}
      />
      <Button variant="outline" className="w-full" onClick={() => patch(coverLabel(design, item))}>
        Fill the whole label
      </Button>
      {dpi < LOW_DPI && <p className="text-[13px] text-muted-foreground">Only {dpi} dpi at this size, so it can look soft in print. Use a larger picture.</p>}
    </>
  );
}

function ShapeControls({ design, item, patch }: { design: LabelDesign; item: ShapeItem; patch: (p: Partial<ShapeItem>) => void }) {
  const thick = round(Math.max(2, Math.min(design.height, design.width) * 0.1), 0.5);
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <NumberBox label="Width" unit="mm" value={item.w} min={0.1} max={5000} onChange={(w) => patch({ w })} />
        <NumberBox label="Height" unit="mm" value={item.h} min={0.1} max={5000} onChange={(h) => patch({ h })} />
      </div>
      <ColorRow label="Fill" value={item.fill} optional fallback="#7657ff" onChange={(fill) => patch({ fill })} />
      <ColorRow label="Outline" value={item.stroke} optional fallback="#111111" onChange={(stroke) => patch({ stroke })} />
      {item.stroke && <SliderRow label="Outline width" unit="mm" min={0.1} max={thick} step={0.05} value={round(item.strokeWidth, 0.05)} onChange={(strokeWidth) => patch({ strokeWidth })} />}
      {item.shape === 'rect' && (
        <SliderRow label="Round corners" unit="mm" min={0} max={round(Math.max(1, Math.min(item.w, item.h) / 2), 0.1)} step={0.1} value={round(Math.min(item.radius, Math.min(item.w, item.h) / 2), 0.1)} resetTo={0} onChange={(radius) => patch({ radius })} />
      )}
    </>
  );
}

/* ---------------- Products ---------------- */

function Products({ design, onChange }: EditorProps) {
  const own = design.items.filter((i): i is TextItem => i.type === 'text' && i.perProduct);
  const latest = useRef(design);
  latest.current = design;
  const show = (product: number) => product !== latest.current.product && onChange({ ...latest.current, product }, 'label-product');
  return (
    <Section title="Products" summary={String(design.products.length)}>
      {!own.length ? (
        <p className="text-sm text-muted-foreground">
          One design, many products. Select a text such as the name or dose, and turn on “Different on every product”.
        </p>
      ) : (
        <>
          <ul className="space-y-2">
            {design.products.map((_, p) => {
              const active = p === design.product;
              return (
                <li
                  key={p}
                  onClick={() => show(p)}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-xl border bg-card p-1.5 shadow-xs ${active ? 'border-ring ring-1 ring-ring' : 'border-border'}`}
                >
                  <button type="button" aria-pressed={active} aria-label={`Show ${productName(design, p)}`} className="h-10 w-7 shrink-0 text-center text-[13px] tabular-nums text-muted-foreground">
                    {p + 1}
                  </button>
                  <div className="grid min-w-0 flex-1 gap-1.5" style={{ gridTemplateColumns: own.length > 1 ? '1.5fr 1fr' : '1fr' }}>
                    {own.map((item) => (
                      <Input
                        key={item.id}
                        aria-label={`Product ${p + 1}, ${item.text}`}
                        value={textOf(design, item, p)}
                        onFocus={() => show(p)}
                        onChange={(e) => onChange({ ...setText(design, item, e.target.value, p), product: p }, `label-text-${item.id}`)}
                        className="min-w-0"
                      />
                    ))}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${productName(design, p)}`}
                    disabled={design.products.length === 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      const products = design.products.filter((_x, i) => i !== p);
                      onChange({ ...design, products, product: Math.min(design.product > p ? design.product - 1 : design.product, products.length - 1) });
                    }}
                  >
                    <X />
                  </Button>
                </li>
              );
            })}
          </ul>
          <Button
            variant="outline"
            className="mt-2 w-full"
            onClick={() => onChange({ ...design, products: [...design.products, { ...design.products[design.product] }], product: design.products.length })}
          >
            <Plus data-icon="inline-start" />
            Add a product
          </Button>
          <p className="mt-2 text-[13px] text-muted-foreground">Tap one to see it on the mockup. The print file gets a page for each.</p>
        </>
      )}
    </Section>
  );
}

/* ---------------- Layers ---------------- */

const itemName = (design: LabelDesign, item: LabelItem) =>
  item.type === 'text' ? textOf(design, item).replace(/\s+/g, ' ') || 'Empty text' : item.type === 'image' ? item.name : item.shape === 'rect' ? 'Box' : 'Circle';

function Layers({ design, onChange, selected, onSelect }: EditorProps) {
  if (!design.items.length) return null;
  return (
    <Section title="Layers" summary={String(design.items.length)}>
      <ul className="space-y-1">
        {[...design.items].reverse().map((item) => {
          const name = itemName(design, item);
          const Icon = item.type === 'text' ? Type : item.type === 'image' ? ImageIcon : item.shape === 'rect' ? Square : Circle;
          const active = item.id === selected;
          return (
            <li key={item.id} className={`flex items-center rounded-lg ${active ? 'bg-primary/10' : 'hover:bg-muted'}`}>
              <button
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(active ? null : item.id)}
                className={`flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring ${item.hidden ? 'opacity-50' : ''}`}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{name}</span>
              </button>
              {active && (
                <>
                  <LayerButton icon={ArrowUp} label={`Move ${name} up`} onClick={() => onChange(moveLayer(design, item.id, 1))} />
                  <LayerButton icon={ArrowDown} label={`Move ${name} down`} onClick={() => onChange(moveLayer(design, item.id, -1))} />
                </>
              )}
              <LayerButton
                icon={item.locked ? Lock : Unlock}
                label={item.locked ? `Unlock ${name}` : `Lock ${name}`}
                faint={!item.locked}
                onClick={() => onChange(patchItem(design, item.id, { locked: !item.locked }))}
              />
              <LayerButton
                icon={item.hidden ? EyeOff : Eye}
                label={item.hidden ? `Show ${name}` : `Hide ${name}`}
                faint={!item.hidden}
                onClick={() => onChange(patchItem(design, item.id, { hidden: !item.hidden }))}
              />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function LayerButton({ icon: Icon, label, faint, onClick }: { icon: LucideIcon; label: string; faint?: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-xs" className={`h-10 ${faint ? 'text-muted-foreground/60' : ''}`} aria-label={label} title={label} onClick={onClick}>
      <Icon />
    </Button>
  );
}

/* ---------------- The label itself ---------------- */

function LabelSetup({ preset, design, onChange }: EditorProps) {
  const own = labelSize(preset);
  const fits = design.width === own.width && design.height === own.height;
  return (
    <Section title="Label" summary={`${design.width} × ${design.height} mm`}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <NumberBox label="Width" unit="mm" value={design.width} min={5} max={5000} onChange={(width) => onChange({ ...design, width })} />
          <NumberBox label="Height" unit="mm" value={design.height} min={5} max={5000} onChange={(height) => onChange({ ...design, height })} />
        </div>
        {!fits && (
          <Button variant="outline" className="h-auto min-h-10 w-full whitespace-normal py-2" onClick={() => onChange({ ...design, ...own })}>
            Use the size for {preset.name}, {own.width} × {own.height} mm
          </Button>
        )}
        <ColorRow label="Background" value={design.background} optional fallback="#ffffff" onChange={(background) => onChange({ ...design, background }, 'label-background')} />
        <div>
          <p className="mb-2 text-[15px]">Bleed around it</p>
          <Segmented value={String(design.bleed)} options={BLEEDS.map((b) => ({ value: String(b), label: b ? `${b} mm` : 'None' }))} onChange={(b) => onChange({ ...design, bleed: Number(b) })} />
          <p className="mt-2 text-[13px] text-muted-foreground">Extra colour that is cut off, so no white edge shows. Let backgrounds run into it.</p>
        </div>
      </div>
    </Section>
  );
}

function Templates({ design, onSave, onMessage }: EditorProps) {
  const [name, setName] = useState('');
  const title = name.trim() || productName(design, 0);
  return (
    <Section title="Template" defaultOpen={false}>
      <div className="flex gap-2">
        <Input aria-label="Template name" placeholder={productName(design, 0)} value={name} onChange={(e) => setName(e.target.value)} className="h-11 min-w-0 flex-1 bg-card" />
        <Button
          size="lg"
          onClick={() =>
            void labelThumbnail(design)
              .then((thumbnail) => saveLabel({ id: newId(), name: title, updatedAt: Date.now(), thumbnail, design }))
              .then(
                () => onMessage(`Saved the template "${title}".`),
                () => onMessage('This browser would not save the template. Download it instead.'),
              )
          }
        >
          Save
        </Button>
      </div>
      <Button variant="outline" className="mt-2 w-full" onClick={() => onSave(designFile(design), `${title}-template.json`)}>
        Download as a file
      </Button>
      <p className="mt-2 text-[13px] text-muted-foreground">Saved templates stay in this browser. The file works on any computer.</p>
    </Section>
  );
}

export async function labelThumbnail(design: LabelDesign): Promise<string> {
  return (await drawLabel(design, 320)).toDataURL('image/png');
}

/* ---------------- Fields ---------------- */

function ColorRow({
  label,
  value,
  optional,
  fallback = '#111111',
  onChange,
}: {
  label: string;
  value: string | null;
  /** Can be switched off. */
  optional?: boolean;
  fallback?: string;
  onChange: (color: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="flex min-h-11 items-center gap-2">
      <span className="min-w-0 flex-1 text-[15px]">{label}</span>
      {value === null ? (
        <Button variant="outline" onClick={() => onChange(fallback)}>
          <Plus data-icon="inline-start" />
          Add
        </Button>
      ) : (
        <>
          {optional && (
            <Button variant="ghost" size="icon-xs" className="size-9 text-muted-foreground" aria-label={`No ${label.toLowerCase()}`} title="None" onClick={() => onChange(null)}>
              <X />
            </Button>
          )}
          <input
            type="color"
            aria-label={label}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="size-10 shrink-0 cursor-pointer rounded-lg border border-input bg-card p-0.5"
          />
          <Input
            aria-label={`${label} code`}
            maxLength={7}
            spellCheck={false}
            value={draft ?? value}
            onChange={(e) => {
              setDraft(e.target.value);
              const hex = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
              if (HEX.test(hex)) onChange(hex.toLowerCase());
            }}
            onBlur={() => setDraft(null)}
            className="w-24 shrink-0 bg-card font-mono uppercase"
          />
        </>
      )}
    </div>
  );
}

function NumberBox({ label, unit, value, min, max, onChange }: { label: string; unit: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const apply = () => {
    if (draft === null) return;
    const v = parseFloat(draft.replace(',', '.'));
    if (Number.isFinite(v)) onChange(round(Math.min(max, Math.max(min, v)), 0.1));
    setDraft(null);
  };
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm text-foreground/80">{label}</span>
      <span className="flex h-11 items-center rounded-xl border border-border bg-card px-3 text-[15px] tabular-nums focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
        <input
          inputMode="decimal"
          value={draft ?? String(round(value, 0.1))}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={apply}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          className="w-full min-w-0 bg-transparent outline-none"
        />
        <span className="pl-1 text-muted-foreground">{unit}</span>
      </span>
    </label>
  );
}
