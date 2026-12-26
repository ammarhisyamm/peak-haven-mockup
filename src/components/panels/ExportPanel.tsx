import { Download, Loader2 } from 'lucide-react';
import type { VideoMode } from '../SceneViewport';
import type { ViewSettings } from '../../state/settings';
import { Button } from '../ui/button';
import { Section, Segmented } from '../ui/controls';
import VideoRecorder, { type VideoResult } from './VideoRecorder';

const SIZES: { value: number; label: string }[] = [
  { value: 1080, label: '1080' },
  { value: 2048, label: '2K' },
  { value: 3840, label: '4K' },
  { value: 6000, label: '6K' },
];

export const exportSizeLabel = (edge: number) => SIZES.find((s) => s.value === edge)?.label ?? `${edge}px`;

export default function ExportPanel({
  settings,
  onChange,
  onExport,
  isExporting,
  canOpen,
  photo,
  videoBackground,
  onRecord,
}: {
  settings: ViewSettings;
  onChange: (patch: Partial<ViewSettings>) => void;
  onExport: () => void;
  isExporting: boolean;
  canOpen: boolean;
  /** A studio photo: always with its background, and no video. */
  photo: boolean;
  videoBackground: string;
  onRecord: (mode: VideoMode, seconds: number) => Promise<VideoResult>;
}) {
  const format = settings.exportFormat.toUpperCase();
  return (
    <div>
      <Section title="Image">
        <p className="mb-2 text-sm text-foreground/80">Format</p>
        <Segmented
          value={settings.exportFormat}
          options={[
            { value: 'png', label: 'PNG' },
            { value: 'jpg', label: 'JPG' },
          ]}
          onChange={(exportFormat) => onChange({ exportFormat })}
        />
        <p className="mb-2 mt-4 text-sm text-foreground/80">Size, longest side</p>
        <Segmented
          value={String(settings.exportEdge)}
          options={SIZES.map((s) => ({ value: String(s.value), label: s.label }))}
          onChange={(v) => onChange({ exportEdge: Number(v) })}
        />
        {settings.transparentBg && !photo && (
          <p className="mt-2 text-xs text-muted-foreground">
            {settings.exportFormat === 'png'
              ? 'The background stays transparent.'
              : 'JPG has no transparency, so the background turns white.'}
          </p>
        )}
        <Button
          size="lg"
          onClick={onExport}
          disabled={isExporting}
          className="mt-4 h-11 w-full rounded-xl font-semibold disabled:cursor-wait"
        >
          {isExporting ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Download data-icon="inline-start" />}
          Download {format}
        </Button>
      </Section>

      {!photo && (
      <Section title="Video">
        <VideoRecorder canOpen={canOpen} background={videoBackground} onRecord={onRecord} />
      </Section>
      )}
    </div>
  );
}
