import { LAYOUTS, getLayout, type LayoutId } from '../../constants/layouts';
import { getBackdrop } from '../../lib/backdrops';
import { ENVIRONMENTS, type ViewSettings } from '../../state/settings';
import { LayoutThumb } from '../ui/Thumbnails';
import { RangeField, Section, SliderRow, Toggle } from '../ui/controls';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import BackgroundPicker from './BackgroundPicker';

/** Everything around the product: its background, how many copies stand there, and the light. */
export default function ScenePanel({
  settings,
  onChange,
  layoutId,
  onLayout,
  lid,
  onLid,
}: {
  settings: ViewSettings;
  onChange: (patch: Partial<ViewSettings>) => void;
  layoutId: LayoutId;
  onLayout: (id: LayoutId) => void;
  /** How far the lid is open, 0 to 1; null for products without one. */
  lid: number | null;
  onLid: (open: number) => void;
}) {
  const background =
    getBackdrop(settings.backdrop)?.label ?? (settings.transparentBg ? 'Transparent' : settings.bgColor.toUpperCase());
  const light = ENVIRONMENTS.find((e) => e.id === settings.environment)?.label;
  return (
    <div>
      <Section title="Background" summary={background}>
        <BackgroundPicker settings={settings} onChange={onChange} />
      </Section>

      <Section title="Arrangement" summary={getLayout(layoutId).name}>
        <div className="grid grid-cols-4 items-start gap-2">
          {LAYOUTS.map((layout) => {
            const active = layout.id === layoutId;
            return (
              <button
                key={layout.id}
                type="button"
                onClick={() => onLayout(layout.id)}
                aria-pressed={active}
                className="group text-center"
              >
                <span
                  className={`block aspect-square rounded-lg border bg-card p-1.5 transition ${
                    active ? 'border-ring ring-2 ring-ring/25' : 'border-border group-hover:border-input'
                  }`}
                >
                  <LayoutThumb layout={layout} />
                </span>
                <span className="mt-1 block text-xs leading-tight text-foreground/80">{layout.name}</span>
              </button>
            );
          })}
        </div>
        {/* Larger screens have this slider under the mockup. */}
        {lid !== null && (
          <div className="mt-5 md:hidden">
            <SliderRow label="Lid open" unit="%" min={0} max={100} value={Math.round(lid * 100)} onChange={(v) => onLid(v / 100)} />
          </div>
        )}
      </Section>

      <Section title="Light & shadow" summary={light}>
        <Select value={settings.environment} onValueChange={(v) => onChange({ environment: v as ViewSettings['environment'] })}>
          <SelectTrigger aria-label="Lighting" className="mb-4 w-full bg-card text-[15px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {ENVIRONMENTS.map((env) => (
              <SelectItem key={env.id} value={env.id}>
                {env.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <RangeField
          label="Brightness"
          value={settings.lightIntensity}
          min={0.3}
          max={2}
          onChange={(lightIntensity) => onChange({ lightIntensity })}
        />
        <div className="my-2">
          <Toggle label="Ground shadow" checked={settings.shadows} onChange={(shadows) => onChange({ shadows })} />
        </div>
        {settings.shadows && (
          <RangeField
            label="Shadow strength"
            value={settings.shadowOpacity}
            min={0.1}
            max={1}
            onChange={(shadowOpacity) => onChange({ shadowOpacity })}
          />
        )}
      </Section>
    </div>
  );
}
