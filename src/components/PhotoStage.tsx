import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Canvas, useThree, type RootState } from '@react-three/fiber';
import * as THREE from 'three';
import { Loader2 } from 'lucide-react';
import { screenRatio } from './SmoothMotion';
import type { SceneViewportHandle } from './SceneViewport';

export type PhotoStatus = 'loading' | 'ready' | 'failed';

/** The part of the photo on show: its middle, and how much closer than the whole. */
export interface PhotoView {
  x: number;
  y: number;
  zoom: number;
}
const WHOLE: PhotoView = { x: 0.5, y: 0.5, zoom: 1 };

/** Never looks past the edge of the photo. A roomy one goes on beyond its frame, so there it can also move aside. */
function within({ x, y, zoom }: PhotoView, roomy: boolean): PhotoView {
  const z = THREE.MathUtils.clamp(zoom, roomy ? 0.5 : 1, 6);
  if (roomy) return { zoom: z, x: THREE.MathUtils.clamp(x, -0.2, 1.2), y: THREE.MathUtils.clamp(y, -0.2, 1.2) };
  const half = 0.5 / z;
  return { zoom: z, x: THREE.MathUtils.clamp(x, half, 1 - half), y: THREE.MathUtils.clamp(y, half, 1 - half) };
}

/** The grey pictures a photo is made of, once all of them have arrived. */
export function usePictures(urls: string[]): THREE.Texture[] | null | 'failed' {
  const invalidate = useThree((s) => s.invalidate);
  const key = urls.join('|');
  const [state, setState] = useState<{ key: string; maps: THREE.Texture[] | 'failed' } | null>(null);
  useEffect(() => {
    let live = true;
    let maps: THREE.Texture[] = [];
    const loader = new THREE.TextureLoader();
    Promise.all(key.split('|').map((url) => loader.loadAsync(url))).then(
      (loaded) => {
        if (!live) return loaded.forEach((t) => t.dispose());
        maps = loaded;
        for (const map of maps) {
          map.format = THREE.RedFormat;
          map.anisotropy = 4;
        }
        setState({ key, maps });
        invalidate();
      },
      () => live && setState({ key, maps: 'failed' }),
    );
    return () => {
      live = false;
      maps.forEach((t) => t.dispose());
    };
  }, [key, invalidate]);
  return state?.key === key ? state.maps : null;
}

function StateBridge({ stateRef }: { stateRef: MutableRefObject<RootState | null> }) {
  stateRef.current = useThree();
  return null;
}

/** What the picture inside gets to know from its frame. */
interface PhotoFrameProps {
  viewRef: MutableRefObject<PhotoView>;
  onReady: (status: PhotoStatus) => void;
}

interface PhotoStageProps {
  /** Another photo starts from its whole picture again. */
  photoKey: string;
  /** Width / height; null fills the whole stage. */
  aspect: number | null;
  /** A photo that fills the stage is saved at least this wide. */
  wide?: number;
  /** The picture has more room around its frame. */
  roomy?: boolean;
  /** Dragging moves the picture instead of turning the label. */
  panMode: boolean;
  /** The label that dragging turns, in degrees, and how far it goes for the width of the photo. */
  turn?: { value: number; perWidth: number | ((aspect: number) => number); onChange: (degrees: number) => void };
  children: (frame: PhotoFrameProps) => ReactNode;
}

/** The frame of a studio photo: dragging, zooming, and saving it at any size. */
const PhotoStage = forwardRef<SceneViewportHandle, PhotoStageProps>(function PhotoStage({ photoKey, aspect, wide = 0, roomy = false, panMode, turn, children }, ref) {
  const stateRef = useRef<RootState | null>(null);
  const viewRef = useRef<PhotoView>(WHOLE);
  const frame = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<PhotoStatus>('loading');
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const shift = useRef(0);
  shift.current = turn?.value ?? 0;

  const show = (next: PhotoView) => {
    viewRef.current = within(next, roomy);
    stateRef.current?.invalidate();
  };
  useEffect(() => show(WHOLE), [photoKey]);

  /** Zooms so that the point under the pointer stays where it is. */
  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const rect = frame.current?.getBoundingClientRect();
    const { x, y, zoom } = viewRef.current;
    const next = THREE.MathUtils.clamp(zoom * factor, roomy ? 0.5 : 1, 6);
    const fx = rect && clientX !== undefined ? (clientX - rect.left) / rect.width - 0.5 : 0;
    const fy = rect && clientY !== undefined ? 0.5 - (clientY - rect.top) / rect.height : 0;
    const k = 1 / zoom - 1 / next;
    show({ zoom: next, x: x + fx * k, y: y + fy * k });
  };
  const zoomRef = useRef(zoomAt);
  zoomRef.current = zoomAt;
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomRef.current(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const move = (e: ReactPointerEvent) => {
    const from = pointers.current.get(e.pointerId);
    const rect = frame.current?.getBoundingClientRect();
    if (!from || !rect) return;
    const to = { x: e.clientX, y: e.clientY };
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, to);
    const { x, y, zoom } = viewRef.current;
    const [dx, dy] = [(to.x - from.x) / rect.width / zoom, (to.y - from.y) / rect.height / zoom];
    if (other) {
      const before = Math.hypot(from.x - other.x, from.y - other.y);
      const after = Math.hypot(to.x - other.x, to.y - other.y);
      if (before > 0) zoomAt(after / before, (to.x + other.x) / 2, (to.y + other.y) / 2);
      show({ ...viewRef.current, x: viewRef.current.x - dx / 2, y: viewRef.current.y + dy / 2 });
    } else if (!turn || panMode || e.buttons === 2) show({ zoom, x: x - dx, y: y + dy });
    else {
      // The label follows the pointer: this far across the picture is this far round the vial.
      const perWidth = typeof turn.perWidth === 'number' ? turn.perWidth : turn.perWidth(rect.width / rect.height);
      const next = shift.current + dx * perWidth;
      shift.current = next - 360 * Math.round(next / 360);
      turn.onChange(Math.round(shift.current * 10) / 10);
    }
  };
  const release = (e: ReactPointerEvent) => void pointers.current.delete(e.pointerId);

  useImperativeHandle(ref, () => ({
    capturePNG: (longEdgePx) => {
      const state = stateRef.current;
      if (!state || status !== 'ready') return null;
      const { gl, scene, camera, size } = state;
      const ratio = gl.getPixelRatio();
      const edge = Math.min(longEdgePx, gl.capabilities.maxTextureSize, 8192);
      try {
        gl.setPixelRatio(1);
        const shape = aspect ?? Math.max(wide, size.width / size.height);
        gl.setSize(Math.round(shape >= 1 ? edge : edge * shape), Math.round(shape >= 1 ? edge / shape : edge), false);
        gl.render(scene, camera);
        return gl.domElement.toDataURL('image/png');
      } finally {
        gl.setPixelRatio(ratio);
        gl.setSize(size.width, size.height, false);
        gl.render(scene, camera);
      }
    },
    recordVideo: () => Promise.reject(new Error('Studio photos are still pictures.')),
    resetView: () => show(WHOLE),
    setView: () => show(WHOLE),
    zoom: (factor) => zoomAt(1 / factor),
  }));

  return (
    <div className="flex h-full w-full items-center justify-center [container-type:size]">
      <div
        ref={frame}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onContextMenu={(e) => e.preventDefault()}
        className="relative cursor-grab touch-none overflow-hidden bg-muted active:cursor-grabbing"
        style={aspect ? { aspectRatio: aspect, width: `min(100cqw, ${100 * aspect}cqh)` } : { width: '100%', height: '100%' }}
      >
        <Canvas dpr={screenRatio()} frameloop="demand" flat gl={{ preserveDrawingBuffer: true, antialias: false, alpha: false }} className="h-full w-full">
          <StateBridge stateRef={stateRef} />
          {children({ viewRef, onReady: setStatus })}
        </Canvas>
        {status !== 'ready' && (
          <div role="status" className="absolute inset-0 grid place-items-center bg-muted text-sm text-muted-foreground">
            {status === 'loading' ? <Loader2 className="size-6 animate-spin" aria-label="Loading the photo" /> : 'The photo could not be loaded. Check your connection and pick it again.'}
          </div>
        )}
      </div>
    </div>
  );
});

export default PhotoStage;
