import { FLAT_KINDS, isLathe } from '../lib/objectSpecs';
import {
  Component,
  Suspense,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ContextType,
  type MutableRefObject,
  type RefObject,
} from 'react';
import { Canvas, useFrame, useThree, type RootState } from '@react-three/fiber';
import { Environment, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import PackagingModel, { getModelLayout, usePrintTextures, useSceneTextures } from './PackagingModel';
import FloorShadow, { type FloorShadowHandle } from './FloorShadow';
import SceneBackdrop from './SceneBackdrop';
import { VialLook } from '../lib/photoMode';
import { KEY_LIGHT } from '../lib/light';
import type { BuiltSet } from '../lib/setBuilder';
import { getBackdrop } from '../lib/backdrops';
import SmoothMotion, { screenRatio } from './SmoothMotion';
import StudioEnvironment from './StudioEnvironment';
import { getLayout, placeInstances, type LayoutId } from '../constants/layouts';
import { canOpen, rowFaces, type ArtworkMap, type FinishId, type PackagingPreset } from '../constants/presets';
import type { ViewSettings } from '../state/settings';
import { type ColorAdjust } from '../lib/colorAdjust';
import type { Placement } from '../lib/artPlacement';
import { useAdjustedTextures } from '../lib/useAdjustedTextures';

export type ViewName = 'front' | 'angle' | 'side' | 'top';
export type VideoMode = 'turntable' | 'open-close';

export interface VideoOptions {
  mode: VideoMode;
  durationMs: number;
  /** Solid background for the video (videos can't be transparent). */
  background: string;
}

export interface SceneViewportHandle {
  /** Renders the current view at high resolution and returns a transparent PNG data URL. */
  capturePNG: (longEdgePx: number) => string | null;
  /** Records a turntable or open/close animation of the canvas. */
  recordVideo: (options: VideoOptions) => Promise<{ blob: Blob; extension: string }>;
  resetView: () => void;
  setView: (view: ViewName) => void;
  /** Multiplies the camera distance (<1 zooms in). */
  zoom: (factor: number) => void;
}

/** The subset of drei's OrbitControls the camera code drives. */
interface OrbitControlsLike {
  target: THREE.Vector3;
  minDistance: number;
  maxDistance: number;
  update: () => void;
}

const FOV = 35;
type Vec3 = [number, number, number];
const VIEW_DIRECTIONS: Record<ViewName, Vec3> = {
  angle: [0.75, 0.5, 1.6],
  front: [0, 0.18, 1],
  side: [1, 0.18, 0.02],
  top: [0.001, 1, 0.02],
};

/** Low, flat objects show their top at 3/4, so they are seen from higher up. */
const FLAT_ANGLE: Vec3 = [0.55, 1.5, 1.5];
const ROUND_ANGLE: Vec3 = [0.35, 0.46, 1.7];
/** Down into an open kit, so every label can be read. */
const KIT_ANGLE: Vec3 = [0.4, 1.15, 1.35];
/** Nearly straight on, so the labels of a line-up all face the viewer. */
const ROW_ANGLE: Vec3 = [0.16, 0.3, 1.7];
/** Straight into a gift box, as if standing in front of it. */
const GIFT_ANGLE: Vec3 = [0, 1.62, 1.12];
const WINDOW_ANGLE: Vec3 = [0.3, 0.36, 1.7];
const HERO_ANGLE: Vec3 = [0, 0.32, 1.7];
const ROLL_ANGLE: Vec3 = [0.8, 0.75, 1.4];

/** Products with a view of their own. */
const KIND_ANGLES: Partial<Record<PackagingPreset['kind'], Vec3>> = {
  'vial-kit': KIT_ANGLE,
  'vial-gift': GIFT_ANGLE,
  'vial-window': WINDOW_ANGLE,
  'label-roll': ROLL_ANGLE,
};

interface Framing {
  target: THREE.Vector3;
  position: THREE.Vector3;
  radius: number;
}

/** Sets are framed wider than a plain background, so the podium and props are in the picture. */
const SET_ROOM = 1.3;
/** A table scene is all about the product; there is nothing beside it to show. */
const TABLE_ROOM = 1.08;

function computeFraming(bounds: THREE.Box3, aspect: number, direction: Vec3, room = 1, close = false): Framing {
  const sphere = bounds.getBoundingSphere(new THREE.Sphere());
  const vFov = THREE.MathUtils.degToRad(FOV);
  // Use the narrower of the vertical/horizontal FOV so the scene fits either way.
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const fov = Math.min(vFov, hFov);
  let distance = (sphere.radius / Math.sin(fov / 2)) * 1.3 * room;
  const dir = new THREE.Vector3(...direction).normalize();
  const size = bounds.getSize(new THREE.Vector3());
  if (close || (size.x > 2 * size.y && size.x > 3 * size.z)) {
    // A row of products is far from round: come as close as its own width and height allow.
    const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    const up = dir.clone().cross(right);
    const half = size.multiplyScalar(0.5);
    const reach = (axis: THREE.Vector3) => Math.abs(axis.x) * half.x + Math.abs(axis.y) * half.y + Math.abs(axis.z) * half.z;
    const fit = Math.max(reach(right) / Math.tan(hFov / 2), reach(up) / Math.tan(vFov / 2)) * 1.25 + reach(dir);
    distance = Math.min(distance, fit * room);
  }
  return {
    target: sphere.center.clone(),
    position: sphere.center.clone().addScaledVector(dir, distance),
    radius: sphere.radius,
  };
}

/**
 * Eases the camera + orbit target to a new framing whenever `framingKey` changes
 * (preset, size or layout switch, a view button, or reset), then hands control back to the user.
 */
function CameraRig({
  bounds,
  direction,
  framingKey,
  room,
  close,
}: {
  bounds: THREE.Box3;
  direction: Vec3;
  framingKey: string;
  /** Extra distance, as a factor. */
  room: number;
  /** Fit the outline instead of the sphere around it. */
  close: boolean;
}) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsLike | null;
  const aspect = useThree((s) => s.size.width / Math.max(s.size.height, 1));
  const goal = useRef<Framing | null>(null);
  const progress = useRef(1);

  useEffect(() => {
    goal.current = computeFraming(bounds, aspect, direction, room, close);
    progress.current = 0;
    if (controls) {
      controls.minDistance = goal.current.radius * 0.6;
      controls.maxDistance = goal.current.radius * 12;
    }
    // Aspect changes alone should not yank the camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [framingKey, controls]);

  // Entering or leaving a set only changes the distance; the angle stays as the user left it.
  const lastRoom = useRef(room);
  useEffect(() => {
    if (!controls || lastRoom.current === room) return;
    const factor = room / lastRoom.current;
    lastRoom.current = room;
    const moving = progress.current < 1 ? goal.current : null;
    const target = (moving?.target ?? controls.target).clone();
    const from = moving?.position ?? camera.position;
    goal.current = {
      target,
      position: from.clone().sub(target).multiplyScalar(factor).add(target),
      radius: goal.current?.radius ?? 1,
    };
    progress.current = 0;
  }, [room, controls, camera]);

  useFrame((_, delta) => {
    if (!goal.current || progress.current >= 1 || !controls) return;
    progress.current = Math.min(progress.current + delta / 0.6, 1);
    const t = 1 - Math.pow(1 - progress.current, 3);
    camera.position.lerp(goal.current.position, t);
    controls.target.lerp(goal.current.target, t);
    controls.update();
  });

  return null;
}

/** Shifts the rendered image right so the model centers in the area not covered by side panels. */
function ViewOffset({ offsetPx }: { offsetPx: number }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  useEffect(() => {
    if (offsetPx) camera.setViewOffset(size.width, size.height, -offsetPx, 0, size.width, size.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height, offsetPx]);
  return null;
}

/** Swallows render errors from optional scene pieces (e.g. a failed HDR download). */
class SilentBoundary extends Component<
  { children: React.ReactNode; fallback?: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn('Environment map unavailable, using the built-in studio.', error);
  }
  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}

interface Animation {
  mode: VideoMode;
  start: number;
  duration: number;
  resolve: () => void;
}

interface SceneContentProps {
  preset: PackagingPreset;
  artwork: ArtworkMap;
  finish: FinishId;
  baseColor: string;
  layoutId: LayoutId;
  openRef: MutableRefObject<number>;
  animationRef: MutableRefObject<Animation | null>;
  labelShift: number;
  color: ColorAdjust;
  placement: Placement;
  settings: ViewSettings;
  /** Space the model takes, including a raised lid. */
  bounds: THREE.Box3;
  /** The 3D scene around the product, if any. */
  built: BuiltSet | null;
  lightTurn: MutableRefObject<number>;
  rootRef: RefObject<THREE.Group>;
  onShadow: (handle: FloorShadowHandle) => () => void;
  vialLook: ContextType<typeof VialLook>;
}

/** Packaging instances for the active layout, plus the turntable / open-close animation driver. */
function SceneContent({
  preset,
  artwork,
  finish,
  baseColor,
  layoutId,
  openRef,
  animationRef,
  labelShift,
  color,
  placement,
  settings,
  bounds,
  built,
  lightTurn,
  rootRef,
  onShadow,
  vialLook,
}: SceneContentProps) {
  // Loaded once and shared by every instance in the layout.
  const loadedTextures = useSceneTextures(artwork, preset, placement.dieline);
  const adjusted = useAdjustedTextures(loadedTextures, color);
  const textures = usePrintTextures(adjusted, preset, placement, baseColor, finish);
  const layout = useMemo(() => getModelLayout(preset), [preset]);
  const placed = useMemo(() => placeInstances(getLayout(layoutId), layout.size), [layoutId, layout.size]);

  useFrame(() => {
    const anim = animationRef.current;
    const root = rootRef.current;
    if (!root) return;
    if (!anim) {
      root.rotation.y = 0;
      return;
    }
    const p = Math.min((performance.now() - anim.start) / anim.duration, 1);
    if (anim.mode === 'turntable') root.rotation.y = p * Math.PI * 2;
    else openRef.current = Math.sin(p * Math.PI);
    if (p >= 1) {
      animationRef.current = null;
      root.rotation.y = 0;
      anim.resolve();
    }
  });

  // Solid parts shade each other; clear and printed-on-clear parts only receive.
  useFrame(() => {
    rootRef.current?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = [mesh.material].flat();
      const solid = materials.every((m) => !m.transparent);
      // A little noise hides the steps between neighbouring tones on large plain surfaces.
      for (const m of materials) {
        if (m.dithering) continue;
        m.dithering = true;
        m.needsUpdate = true;
      }
      mesh.castShadow = solid;
      mesh.receiveShadow = solid;
    });
  });

  return (
    <>
      <group ref={rootRef}>
        {placed.instances.map((inst, i) => (
          <group key={i} position={inst.position} rotation={new THREE.Euler(...inst.rotation, 'YXZ')}>
            <VialLook.Provider value={vialLook}>
              <PackagingModel
                preset={preset}
                textures={textures}
                finish={finish}
                baseColor={baseColor}
                openRef={openRef}
                labelShift={labelShift}
                placement={placement}
              />
            </VialLook.Provider>
          </group>
        ))}
      </group>
      {settings.shadows && (
        <FloorShadow
          target={rootRef}
          bounds={bounds}
          strength={settings.shadowOpacity}
          clipRadius={built?.podium ? built.size.radius : undefined}
          clipSquare={built?.size.square}
          shadesItself
          tint={built ? (built.podium ? built.podiumColor : built.floorColor) : undefined}
          light={built?.light}
          room={built?.roomLight}
          lightTurn={lightTurn}
          onReady={onShadow}
        />
      )}
    </>
  );
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * The lights that shape the product: a key light beside the camera, whose shadow falls the same way as the one on
 * the floor, a soft fill from the front and a rim from behind. In a 3D scene they turn along with the room.
 */
function StudioLights({ bounds, intensity, shadows, lightTurn, floor }: { bounds: THREE.Box3; intensity: number; shadows: boolean; lightTurn: MutableRefObject<number>; floor: THREE.Color | null }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const key = useRef<THREE.DirectionalLight>(null);
  const others = useRef<THREE.Group>(null);
  const placed = useRef(NaN);
  const sphere = useMemo(() => bounds.getBoundingSphere(new THREE.Sphere()), [bounds]);
  useEffect(() => {
    const light = key.current;
    if (!light) return;
    const { center, radius } = sphere;
    light.target.position.copy(center);
    light.target.updateMatrixWorld();
    const cam = light.shadow.camera;
    cam.left = cam.bottom = -radius * 1.1;
    cam.right = cam.top = radius * 1.1;
    cam.near = radius;
    cam.far = radius * 5;
    cam.updateProjectionMatrix();
    light.shadow.normalBias = radius * 0.006;
    placed.current = NaN;
  }, [sphere]);
  useFrame(() => {
    const turn = lightTurn.current;
    if (!key.current || !others.current || placed.current === turn) return;
    placed.current = turn;
    key.current.position.copy(KEY_LIGHT).applyAxisAngle(UP, turn).multiplyScalar(sphere.radius * 3).add(sphere.center);
    others.current.rotation.y = turn;
    scene.environmentRotation.y = turn;
    gl.shadowMap.needsUpdate = true;
  });
  return (
    <>
      {/* The floor gives a little of its color back to the underside of the product. */}
      <hemisphereLight args={['#ffffff', floor ?? '#ffffff', 0.25 * intensity]} />
      <directionalLight
        ref={key}
        intensity={1.45 * intensity}
        color={floor ? '#fff6ea' : '#ffffff'}
        castShadow={shadows}
        shadow-mapSize={[1024, 1024]}
        shadow-radius={7}
        shadow-blurSamples={16}
        shadow-bias={-0.0006}
      />
      <group ref={others}>
        <directionalLight position={[1, 1.5, 6]} intensity={0.44 * intensity} />
        <directionalLight position={[-4, 2.5, -2]} intensity={0.3 * intensity} />
      </group>
    </>
  );
}

/** Exposes renderer, scene and camera to the imperative handle. */
function StateBridge({ stateRef }: { stateRef: MutableRefObject<RootState | null> }) {
  const state = useThree();
  stateRef.current = state;
  return null;
}

function pickVideoMime(): { mime: string; extension: string } {
  const candidates = [
    { mime: 'video/mp4;codecs=avc1', extension: 'mp4' },
    { mime: 'video/webm;codecs=vp9', extension: 'webm' },
    { mime: 'video/webm', extension: 'webm' },
  ];
  return (
    candidates.find((c) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mime)) ?? {
      mime: '',
      extension: 'webm',
    }
  );
}

export interface SceneViewportProps {
  preset: PackagingPreset;
  artwork: ArtworkMap;
  finish: FinishId;
  baseColor: string;
  layoutId: LayoutId;
  open: number;
  /** Bottle label rotation around the body, in degrees. */
  labelShift: number;
  color: ColorAdjust;
  placement: Placement;
  settings: ViewSettings;
  /** A prop of the 3D scene was dragged to a new place. */
  onPropMove: (index: number, shift: [number, number]) => void;
  panMode: boolean;
  /** Horizontal shift (px) of the image so the model centers beside floating panels. */
  viewOffsetPx: number;
  /** Cap and liquid of a studio photo that is shown in 3D. */
  vialLook?: ContextType<typeof VialLook>;
}

const SceneViewport = forwardRef<SceneViewportHandle, SceneViewportProps>(function SceneViewport(
  { preset, artwork, finish, baseColor, layoutId, open, labelShift, color, placement, settings, onPropMove, panMode, viewOffsetPx, vialLook = null },
  ref,
) {
  const stateRef = useRef<RootState | null>(null);
  const rootRef = useRef<THREE.Group>(null);
  const lightTurn = useRef(0);
  const [built, setBuilt] = useState<BuiltSet | null>(null);
  const openRef = useRef(open);
  const animationRef = useRef<Animation | null>(null);
  const ratioRef = useRef(screenRatio());
  const floorShadows = useRef(new Set<FloorShadowHandle>());
  const onShadow = useCallback((handle: FloorShadowHandle) => {
    floorShadows.current.add(handle);
    return () => void floorShadows.current.delete(handle);
  }, []);
  const [view, setViewState] = useState<{ dir: Vec3 | null; nonce: number }>({ dir: null, nonce: 0 });

  // The lid follows the editor value unless an open/close video is playing.
  useEffect(() => {
    if (!animationRef.current) openRef.current = open;
  }, [open]);

  const layout = useMemo(() => getModelLayout(preset), [preset]);
  const layoutDef = getLayout(layoutId);
  // With the lid up, frame the raised lid too (it stands about one depth above the top).
  const lidUp = canOpen(preset) && open > 0.3;
  const restBounds = useMemo(() => placeInstances(layoutDef, layout.size).bounds, [layoutDef, layout.size]);
  const bounds = useMemo(() => {
    const b = restBounds.clone();
    // Lift-off lids rise by about their own box; hinged lids by one depth; drawers slide sideways.
    if (lidUp && preset.category === 'object') {
      if (preset.kind === 'sleeve-box') b.max.x += layout.size[0] * 0.5;
      else b.max.y += layout.size[1] * 0.8;
    } else if (lidUp) b.max.y += layout.size[2] * 0.9;
    return b;
  }, [restBounds, layout.size, lidUp, preset]);
  const sizeKey = layout.size.map((n) => n.toFixed(3)).join('x');

  // A preset, size or layout change returns to the layout's default view.
  useEffect(() => {
    setViewState((v) => ({ dir: null, nonce: v.nonce }));
  }, [preset.id, layoutId, sizeKey]);

  // Labels curve away on round products, so 3/4 turns them less.
  const round = preset.category === 'bottle' || (preset.category === 'object' && isLathe(preset.kind));
  const requested = view.dir ?? layoutDef.view ?? VIEW_DIRECTIONS.angle;
  const flat = preset.category === 'object' && (FLAT_KINDS.includes(preset.kind) || ['insert', 'sleeve-box', 'peel-sticker'].includes(preset.kind));
  const angle =
    KIND_ANGLES[preset.kind] ??
    (preset.category === 'bottle' && preset.hero ? HERO_ANGLE : rowFaces(preset).length ? ROW_ANGLE : flat ? FLAT_ANGLE : round ? ROUND_ANGLE : VIEW_DIRECTIONS.angle);
  const direction = requested === VIEW_DIRECTIONS.angle ? angle : requested;
  const framingKey = `${preset.id}:${layoutId}:${sizeKey}:${view.nonce}:${lidUp}`;
  const initial = useMemo(() => computeFraming(bounds, 16 / 10, direction), []); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(
    ref,
    () => {
      /** Removes the panel offset for a capture so the image is centered; returns a restore function. */
      const suspendOffset = (camera: THREE.PerspectiveCamera) => {
        const saved = camera.view ? { ...camera.view } : null;
        camera.clearViewOffset();
        camera.updateProjectionMatrix();
        return () => {
          if (saved?.enabled) {
            camera.setViewOffset(saved.fullWidth, saved.fullHeight, saved.offsetX, saved.offsetY, saved.width, saved.height);
            camera.updateProjectionMatrix();
          }
        };
      };

      return {
        capturePNG: (longEdgePx) => {
          const state = stateRef.current;
          if (!state) return null;
          const { gl, scene } = state;
          const camera = state.camera as THREE.PerspectiveCamera;
          const size = gl.getSize(new THREE.Vector2());
          const previousRatio = gl.getPixelRatio();
          const maxEdge = Math.min(gl.capabilities.maxTextureSize, 8192);
          const ratio = Math.min(longEdgePx, maxEdge) / Math.max(size.x, size.y, 1);
          const restore = suspendOffset(camera);
          floorShadows.current.forEach((shadow) => shadow.finish());
          try {
            gl.setPixelRatio(ratio);
            gl.render(scene, camera);
            return gl.domElement.toDataURL('image/png');
          } finally {
            gl.setPixelRatio(previousRatio);
            restore();
            gl.render(scene, camera);
          }
        },

        recordVideo: async ({ mode, durationMs, background }) => {
          const state = stateRef.current;
          if (!state) throw new Error('The 3D viewport is not ready yet.');
          if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record video.');
          const { gl, scene } = state;
          const camera = state.camera as THREE.PerspectiveCamera;
          const { mime, extension } = pickVideoMime();
          const stream = gl.domElement.captureStream(30);
          const recorder = new MediaRecorder(stream, {
            ...(mime ? { mimeType: mime } : {}),
            videoBitsPerSecond: 12_000_000,
          });
          const chunks: Blob[] = [];
          recorder.ondataavailable = (e) => {
            if (e.data.size) chunks.push(e.data);
          };
          const stopped = new Promise<void>((resolve) => {
            recorder.onstop = () => resolve();
          });

          const previousBackground = scene.background;
          // A backdrop texture already paints the frame; otherwise fill with the chosen color.
          if (!previousBackground) scene.background = new THREE.Color(background);
          const restore = suspendOffset(camera);
          recorder.start();
          try {
            await new Promise<void>((resolve) => {
              animationRef.current = { mode, start: performance.now(), duration: durationMs, resolve };
            });
            // Let the last frame reach the stream.
            await new Promise((r) => setTimeout(r, 150));
          } finally {
            recorder.stop();
            stream.getTracks().forEach((t) => t.stop());
            scene.background = previousBackground;
            openRef.current = open;
            restore();
          }
          await stopped;
          return { blob: new Blob(chunks, { type: mime.split(';')[0] || 'video/webm' }), extension };
        },

        resetView: () => setViewState((v) => ({ dir: null, nonce: v.nonce + 1 })),
        setView: (name) => setViewState((v) => ({ dir: VIEW_DIRECTIONS[name], nonce: v.nonce + 1 })),
        zoom: (factor) => {
          const state = stateRef.current;
          const controls = state?.controls as unknown as OrbitControlsLike | null;
          if (!state || !controls) return;
          const offset = state.camera.position.clone().sub(controls.target);
          const distance = THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance);
          state.camera.position.copy(controls.target).addScaledVector(offset.normalize(), distance);
          controls.update();
        },
      };
    },
    [open],
  );

  const intensity = settings.lightIntensity;
  const set = getBackdrop(settings.backdrop)?.set;

  return (
    <Canvas
      dpr={ratioRef.current}
      shadows="variance"
      camera={{ fov: FOV, near: 0.01, far: 300, position: initial.position.toArray() }}
      // Neutral tone mapping keeps artwork colors true; the default filmic curve shifts and washes them out.
      gl={{ preserveDrawingBuffer: true, alpha: true, antialias: true, toneMapping: THREE.NeutralToneMapping }}
      onCreated={({ gl }) => {
        gl.setClearColor(0x000000, 0);
      }}
      className="h-full w-full touch-none"
    >
      <StateBridge stateRef={stateRef} />
      <SmoothMotion openRef={openRef} ratioRef={ratioRef} recording={() => animationRef.current !== null} />
      <ViewOffset offsetPx={viewOffsetPx} />

      <StudioLights bounds={bounds} intensity={intensity} shadows={settings.shadows} lightTurn={lightTurn} floor={built?.floorColor ?? null} />

      {settings.environment === 'softbox' ? (
        <StudioEnvironment intensity={intensity} />
      ) : (
        // These HDRs come from a CDN; if that fails the built-in studio takes over.
        <SilentBoundary key={settings.environment} fallback={<StudioEnvironment intensity={intensity} />}>
          <Suspense fallback={null}>
            <Environment preset={settings.environment} environmentIntensity={intensity} />
          </Suspense>
        </SilentBoundary>
      )}

      <SceneBackdrop
        backdropId={settings.backdrop}
        bounds={restBounds}
        productRef={rootRef}
        brightness={intensity}
        panMode={panMode}
        moves={settings.propMoves}
        onMove={onPropMove}
        shadowStrength={settings.shadows ? settings.shadowOpacity : 0}
        onShadow={onShadow}
        onSet={setBuilt}
        lightTurn={lightTurn}
      />

      <SceneContent
        preset={preset}
        artwork={artwork}
        finish={finish}
        baseColor={baseColor}
        layoutId={layoutId}
        openRef={openRef}
        animationRef={animationRef}
        labelShift={labelShift}
        color={color}
        placement={placement}
        settings={settings}
        bounds={bounds}
        built={built}
        lightTurn={lightTurn}
        rootRef={rootRef}
        onShadow={onShadow}
        vialLook={vialLook}
      />

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minPolarAngle={0.02}
        maxPolarAngle={Math.PI / 2 - 0.04}
        autoRotate={settings.autoRotate}
        autoRotateSpeed={1.2}
        mouseButtons={{
          LEFT: panMode ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: THREE.MOUSE.PAN,
        }}
        touches={{ ONE: panMode ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }}
        target={initial.target.toArray()}
      />
      <CameraRig bounds={bounds} direction={direction} framingKey={framingKey} room={set ? (set.room === 'table' ? TABLE_ROOM : SET_ROOM) : 1} close={preset.kind === 'vial-gift' || (preset.category === 'bottle' && !!preset.hero)} />
    </Canvas>
  );
});

export default SceneViewport;
