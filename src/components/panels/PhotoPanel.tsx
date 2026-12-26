import { CAP_COLORS, LIQUID_COLORS, PHOTO_LOOKS, type PhotoColors } from '../../lib/photo';
import type { ViewSettings } from '../../state/settings';
import { RangeField, Section } from '../ui/controls';

/** Preset colors, and a field for any other one. */
function ColorRow({ label, value, options, onChange, clear }: { label: string; value: string | null; options: string[]; onChange: (color: string | null) => void; clear?: string }) {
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

/** The set of a studio photo: colors of the wall, the table, the cap and the liquid, and the light. */
export default function PhotoPanel({ scene, colors, onColors, settings, onChange }: { scene: 'vials' | 'stand' | 'top' | 'hang'; colors: PhotoColors; onColors: (patch: Partial<PhotoColors>) => void; settings: ViewSettings; onChange: (patch: Partial<ViewSettings>) => void }) {
  // Seen from above there is only the table, and on the wall only the wall.
  const parts = (['wall', 'table'] as const).filter((part) => (part === 'wall' ? scene !== 'top' : scene !== 'hang'));
  const look = PHOTO_LOOKS.find((l) => parts.every((part) => l[part] === colors[part]));
  return (
    <div>
      <Section title="Background" summary={look?.name ?? 'Custom'}>
        <div className="grid grid-cols-4 gap-2">
          {PHOTO_LOOKS.map((l) => (
            <button key={l.name} type="button" onClick={() => onColors({ wall: l.wall, table: l.table })} aria-pressed={l === look} className="group rounded-lg text-center outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span
                className={`block aspect-square rounded-lg border ${l === look ? 'border-ring ring-2 ring-ring/30' : 'border-border group-hover:border-input'}`}
                style={{ background: parts.length === 1 ? l[parts[0]] : `linear-gradient(${l.wall} 68%, ${l.table} 68%)` }}
              />
              <span className="mt-1 block text-xs leading-tight text-foreground/80">{l.name}</span>
            </button>
          ))}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          {parts.map((part) => (
            <label key={part} className="flex h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-input bg-card px-2.5 text-[15px] focus-within:ring-2 focus-within:ring-ring">
              <span className="relative size-7 rounded-lg ring-1 ring-border" style={{ background: colors[part] }}>
                <input type="color" value={colors[part]} onChange={(e) => onColors({ [part]: e.target.value })} className="absolute inset-0 size-full cursor-pointer opacity-0" />
              </span>
              {part === 'wall' ? 'Wall' : 'Table'}
            </label>
          ))}
        </div>
      </Section>

      {scene === 'vials' && <Section title="Vial">
        <div className="space-y-5">
          <ColorRow label="Cap" value={colors.cap} options={CAP_COLORS} onChange={(cap) => cap && onColors({ cap })} />
          <ColorRow label="Liquid" clear="Clear" value={colors.liquid} options={LIQUID_COLORS} onChange={(liquid) => onColors({ liquid })} />
        </div>
      </Section>}

      <Section title="Light" summary={`${Math.round(settings.lightIntensity * 100)}%`}>
        <RangeField label="Brightness" value={settings.lightIntensity} min={0.3} max={2} onChange={(lightIntensity) => onChange({ lightIntensity })} />
      </Section>
    </div>
  );
}
