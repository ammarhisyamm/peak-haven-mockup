import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import { Canvas, useFrame, useThree, type RootState } from '@react-three/fiber';
import * as THREE from 'three';
import { Loader2 } from 'lucide-react';
import type { ArtworkMap, FaceKey, FinishId, PackagingPreset } from '../constants/presets';
import { rowFaces } from '../constants/presets';
import type { Placement } from '../lib/artPlacement';
import { textureAspect } from '../lib/artPlacement';
import type { ColorAdjust } from '../lib/colorAdjust';
import { LAYER_LIMITS, PHOTO_LABEL, PHOTO_LAYERS, PHOTO_SHOTS, photoUrl, type PhotoColors, type PhotoId, type PhotoLayer } from '../lib/photo';
import { FULL_WRAP, labelFit } from '../lib/shapes';
import { useAdjustedTextures } from '../lib/useAdjustedTextures';
import { usePrintTextures, useSceneTextures } from './PackagingModel';
import { screenRatio } from './SmoothMotion';
import type { SceneViewportHandle } from './SceneViewport';

const MAX_VIALS = 3;

const VERTEX = /* glsl */ `
varying vec2 vAt;
void main() {
  vAt = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAGMENT = /* glsl */ `
#define VIALS ${MAX_VIALS}
varying vec2 vAt;
uniform sampler2D shine, table, wall, print, cap, depth;
uniform float limits[6];
uniform vec3 wallColor, tableColor, capColor, liquid, paper;
uniform float light;
/** Middle of the part of the photo on show, and its size. */
uniform vec2 middle;
uniform float part;
/** Aspect, view height, distance, height of the camera. */
uniform vec4 lens;
uniform vec2 look;
uniform int vialCount;
uniform float vialX[VIALS];
uniform float turn;
/** Size of the design on each label: arc and height. */
uniform vec2 fit[VIALS];
uniform sampler2D art0, art1, art2, boxArt;
uniform bool has[VIALS];
uniform vec3 mean[VIALS];
uniform bool hasBox, hasBoxArt;
uniform vec3 boxMean;
uniform vec4 box;
uniform float boxFront;

const float R = ${PHOTO_LABEL.radius.toFixed(4)};
const float LOW = ${PHOTO_LABEL.bottom.toFixed(5)};
const float HIGH = ${PHOTO_LABEL.top.toFixed(5)};

float share(sampler2D map, vec2 at, int i) {
  float v = texture2D(map, at).r;
  return v * v * limits[i];
}

vec4 art(int i, vec2 uv, vec2 dx, vec2 dy) {
  if (i == 0) return textureGrad(art0, uv, dx, dy);
  if (i == 1) return textureGrad(art1, uv, dx, dy);
  return textureGrad(art2, uv, dx, dy);
}

/** Where a ray meets a label: turn from the front, height, and how far it passes the side (0 when it hits). */
vec3 wrap(vec3 eye, vec3 dir, float x) {
  vec2 o = vec2(eye.x - x, eye.y);
  float a = dot(dir.xy, dir.xy);
  float b = dot(o, dir.xy);
  float disc = b * b - a * (dot(o, o) - R * R);
  float t = (-b - sqrt(max(disc, 0.0))) / a;
  vec2 p = o + dir.xy * t;
  return vec3(atan(p.x, -p.y), eye.z + dir.z * t, max(length(p) - R, 0.0));
}

vec3 labelColor(int i, vec2 size, vec3 at, float blur) {
  if (!has[i]) return paper;
  float a = at.x - turn;
  a -= 6.2831853 * floor(a / 6.2831853 + 0.5);
  vec2 uv = vec2(a / size.x, (clamp(at.y, LOW + 0.004, HIGH - 0.004) - 0.5 * (LOW + HIGH)) / size.y) + 0.5;
  // The way the design runs, measured before it wraps round so the seam stays clean.
  vec2 dx = vec2(dFdx(at.x) / size.x, dFdx(at.y) / size.y);
  vec2 dy = vec2(dFdy(at.x) / size.x, dFdy(at.y) / size.y);
  if (blur > 0.0) { dx = vec2(blur / size.x, 0.0); dy = vec2(0.0, blur); }
  // A design of its own shape sits on the paper with crisp but smooth edges.
  vec2 soft = max(abs(dx) + abs(dy), 1e-5);
  vec2 inside = clamp((0.5 - abs(uv - 0.5)) / soft + 0.5, 0.0, 1.0);
  bvec2 whole = greaterThan(size, vec2(6.0, HIGH - LOW - 0.01));
  if (whole.x) inside.x = 1.0;
  if (whole.y) inside.y = 1.0;
  vec4 c = art(i, clamp(uv, 0.0, 1.0), dx, dy);
  return mix(paper, c.rgb, c.a * inside.x * inside.y);
}

vec3 encode(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 at = middle + (vAt - 0.5) * part;
  vec3 eye = vec3(look.x, -lens.z, lens.w);
  vec3 dir = vec3((at.x - 0.5) * lens.y * lens.x, lens.z, look.y + (at.y - 0.5) * lens.y - lens.w);
  vec3 ground = eye + dir;

  // Each label colors the light in its own part of the photo.
  vec3 printed = vec3(0.0);
  float nearest = 1e9;
  for (int i = 0; i < VIALS; i++) {
    if (i >= vialCount) break;
    vec3 hit = wrap(eye, dir, vialX[i]);
    vec3 sharp = labelColor(i, fit[i], hit, 0.0);
    // Below it, the table shows the label upside down and out of focus.
    float t = dir.z < 0.0 ? -eye.z / dir.z : 1e4;
    vec3 below = wrap(eye + dir * min(t, 2.0), vec3(dir.xy, -dir.z), vialX[i]);
    vec3 mirrored = mix(labelColor(i, fit[i], below, 0.12), mean[i], 0.45);
    vec3 around = mix(mean[i], mirrored, smoothstep(0.3, 0.0, below.z) * step(ground.z, LOW - 0.25));
    float on = step(hit.z, 0.03) * step(LOW - 0.02, hit.y) * step(hit.y, HIGH + 0.02);
    float far = abs(ground.x - vialX[i]);
    if (far < nearest) { nearest = far; printed = mix(around, sharp, on); }
  }
  if (hasBox) {
    vec3 p = eye + dir * ((boxFront - eye.y) / dir.y);
    vec2 uv = (p.xz - box.xy) / box.zw;
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    vec2 margin = vec2(0.02, 0.01);
    float on = step(-margin.x, uv.x) * step(uv.x, 1.0 + margin.x) * step(-margin.y, uv.y) * step(uv.y, 1.0 + margin.y);
    vec2 inner = clamp(uv, 0.002, 0.998);
    vec4 sharp = hasBoxArt ? textureGrad(boxArt, inner, dx, dy) : vec4(0.0);
    vec4 mirrored = hasBoxArt && uv.y < 0.0 ? textureGrad(boxArt, clamp(vec2(uv.x, -uv.y), 0.002, 0.998), vec2(0.1, 0.0), vec2(0.0, 0.1)) : vec4(boxMean, 1.0);
    vec3 face = mix(paper, sharp.rgb, sharp.a);
    vec3 around = mix(boxMean, mix(paper, mirrored.rgb, mirrored.a), 0.5);
    // Between carton and vial the glow of one runs into that of the other.
    float side = smoothstep(box.x + box.z, box.x + box.z + 0.5, ground.x);
    printed = mix(mix(around, printed, side), face, on);
  }

  vec3 c = vec3(share(shine, at, 0));
  c += share(table, at, 1) * tableColor + share(wall, at, 2) * wallColor;
  // A little brighter than the light alone makes it, so brand colors keep the strength they have on screen.
  c += share(print, at, 3) * 1.2 * printed + share(cap, at, 4) * capColor;
  c *= pow(liquid, vec3(share(depth, at, 5))) * light;
  // Bright spots roll off softly, as on film; everything darker keeps its true color.
  c = mix(c, 0.7 + 0.3 * (1.0 - exp(-(c - 0.7) / 0.3)), step(0.7, c));
  // Fine grain, as in any photo; it also hides the steps between neighbouring tones on the wall.
  vec3 seed = fract(vec3(gl_FragCoord.xyx) * 0.1031);
  seed += dot(seed, seed.yzx + 33.33);
  float grain = fract((seed.x + seed.y) * seed.z) - 0.5;
  gl_FragColor = vec4(encode(c) + grain * 2.4 / 255.0, 1.0);
}`;

const linear = (color: string) => new THREE.Color(color);

/** The six pictures of a photo, once all of them have arrived. */
function useLayers(photo: PhotoId): { photo: PhotoId; maps: Record<PhotoLayer, THREE.Texture> } | null | 'failed' {
  const invalidate = useThree((s) => s.invalidate);
  const [layers, setLayers] = useState<ReturnType<typeof useLayers>>(null);
  useEffect(() => {
    let live = true;
    let maps: THREE.Texture[] = [];
    const loader = new THREE.TextureLoader();
    Promise.all(PHOTO_LAYERS.map((layer) => loader.loadAsync(photoUrl(photo, layer)))).then(
      (loaded) => {
        if (!live) return loaded.forEach((t) => t.dispose());
        maps = loaded;
        for (const map of maps) {
          map.format = THREE.RedFormat;
          map.anisotropy = 4;
        }
        setLayers({ photo, maps: Object.fromEntries(PHOTO_LAYERS.map((layer, i) => [layer, maps[i]])) as Record<PhotoLayer, THREE.Texture> });
        invalidate();
      },
      () => live && setLayers('failed'),
    );
    return () => {
      live = false;
      maps.forEach((t) => t.dispose());
    };
  }, [photo, invalidate]);
  return layers;
}

/** Average color of a design on its paper, for the light it throws on the things around it. */
function meanColor(texture: THREE.Texture | undefined, paper: string): THREE.Color {
  const image = texture?.image as (CanvasImageSource & { width: number }) | undefined;
  if (!texture || !image?.width) return linear(paper);
  const n = 24;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, n, n);
  ctx.drawImage(image, 0, 0, n, n);
  const px = ctx.getImageData(0, 0, n, n).data;
  const sum = new THREE.Color(0, 0, 0);
  const one = new THREE.Color();
  for (let i = 0; i < px.length; i += 4) sum.add(one.setRGB(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, THREE.SRGBColorSpace));
  return sum.multiplyScalar(1 / (n * n));
}

export interface PhotoView {
  x: number;
  y: number;
  zoom: number;
}
const WHOLE: PhotoView = { x: 0.5, y: 0.5, zoom: 1 };

/** Never looks past the edge of the photo. */
function within({ x, y, zoom }: PhotoView): PhotoView {
  const z = THREE.MathUtils.clamp(zoom, 1, 6);
  const half = 0.5 / z;
  return { zoom: z, x: THREE.MathUtils.clamp(x, half, 1 - half), y: THREE.MathUtils.clamp(y, half, 1 - half) };
}

interface PhotoContentProps {
  photo: PhotoId;
  preset: PackagingPreset;
  artwork: ArtworkMap;
  finish: FinishId;
  baseColor: string;
  labelShift: number;
  color: ColorAdjust;
  placement: Placement;
  colors: PhotoColors;
  light: number;
  viewRef: MutableRefObject<PhotoView>;
  onReady: (state: 'loading' | 'ready' | 'failed') => void;
}

function PhotoContent({ photo, preset, artwork, finish, baseColor, labelShift, color, placement, colors, light, viewRef, onReady }: PhotoContentProps) {
  const invalidate = useThree((s) => s.invalidate);
  const layers = useLayers(photo);
  const shot = PHOTO_SHOTS[photo];
  const loaded = useSceneTextures(artwork, preset, placement.dieline);
  const adjusted = useAdjustedTextures(loaded, color);
  const textures = usePrintTextures(adjusted, preset, placement, baseColor, finish);

  const blank = useMemo(() => new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), []);
  useEffect(() => {
    blank.needsUpdate = true;
    return () => blank.dispose();
  }, [blank]);

  const geometry = useMemo(() => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)), []);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        uniforms: {
          ...Object.fromEntries(PHOTO_LAYERS.map((layer) => [layer, { value: null }])),
          limits: { value: PHOTO_LAYERS.map((layer) => LAYER_LIMITS[layer]) },
          wallColor: { value: new THREE.Color() },
          tableColor: { value: new THREE.Color() },
          capColor: { value: new THREE.Color() },
          liquid: { value: new THREE.Color() },
          paper: { value: new THREE.Color() },
          light: { value: 1 },
          middle: { value: new THREE.Vector2(0.5, 0.5) },
          part: { value: 1 },
          lens: { value: new THREE.Vector4() },
          look: { value: new THREE.Vector2() },
          vialCount: { value: 0 },
          vialX: { value: Array(MAX_VIALS).fill(0) },
          turn: { value: 0 },
          fit: { value: Array.from({ length: MAX_VIALS }, () => new THREE.Vector2(6, 3)) },
          art0: { value: null },
          art1: { value: null },
          art2: { value: null },
          has: { value: Array(MAX_VIALS).fill(false) },
          mean: { value: Array.from({ length: MAX_VIALS }, () => new THREE.Color()) },
          hasBox: { value: false },
          hasBoxArt: { value: false },
          boxArt: { value: null },
          boxMean: { value: new THREE.Color() },
          box: { value: new THREE.Vector4() },
          boxFront: { value: 0 },
        },
      }),
    [],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  const ready = layers !== null && layers !== 'failed' && layers.photo === photo;
  useEffect(() => onReady(layers === 'failed' ? 'failed' : ready ? 'ready' : 'loading'), [ready, layers, onReady]);

  useEffect(() => {
    const u = material.uniforms;
    u.lens.value.set(shot.aspect, shot.view, shot.dist, shot.camZ);
    u.look.value.set(...shot.at);
    u.vialCount.value = shot.vials.length;
    shot.vials.forEach((x, i) => (u.vialX.value[i] = x));
    u.hasBox.value = !!shot.box;
    if (shot.box) {
      const [x, z, w, h, front] = shot.box;
      u.box.value.set(x, z, w, h);
      u.boxFront.value = front;
    }
    if (layers && layers !== 'failed') for (const layer of PHOTO_LAYERS) u[layer].value = layers.maps[layer];
    invalidate();
  }, [material, shot, layers, invalidate]);

  useEffect(() => {
    const u = material.uniforms;
    u.wallColor.value.copy(linear(colors.wall));
    u.tableColor.value.copy(linear(colors.table));
    u.capColor.value.copy(linear(colors.cap));
    // Coloring per unit of depth: a color that is quite dark in one channel must still let some light through.
    const tint = linear(colors.liquid ?? '#ffffff');
    u.liquid.value.setRGB(...(['r', 'g', 'b'] as const).map((k) => Math.max(tint[k], 0.004) ** 0.5) as [number, number, number], THREE.LinearSRGBColorSpace);
    u.light.value = light;
    u.turn.value = THREE.MathUtils.degToRad(labelShift);
    invalidate();
  }, [material, colors, light, labelShift, invalidate]);

  useEffect(() => {
    const u = material.uniforms;
    u.paper.value.copy(linear(baseColor));
    const row = rowFaces(preset);
    const faces: FaceKey[] = row.length ? row : [preset.category === 'set' ? 'label' : 'front'];
    const height = PHOTO_LABEL.top - PHOTO_LABEL.bottom;
    const full = Math.PI * 2 * FULL_WRAP;
    for (let i = 0; i < MAX_VIALS; i++) {
      const texture = textures[faces[i]];
      const aspect = textureAspect(texture);
      const size = aspect ? labelFit(aspect, PHOTO_LABEL.radius, height, full) : { arc: full, height };
      u[`art${i}`].value = texture ?? blank;
      u.has.value[i] = !!texture;
      u.fit.value[i].set(size.arc, size.height);
      u.mean.value[i].copy(meanColor(texture, baseColor));
    }
    const front = preset.category === 'set' ? textures.front : undefined;
    u.boxArt.value = front ?? blank;
    u.hasBoxArt.value = !!front;
    u.boxMean.value.copy(meanColor(front, baseColor));
    invalidate();
  }, [material, textures, preset, baseColor, blank, invalidate]);

  useFrame(() => {
    const { x, y, zoom } = viewRef.current;
    material.uniforms.middle.value.set(x, y);
    material.uniforms.part.value = 1 / zoom;
  });

  return <mesh geometry={geometry} material={material} frustumCulled={false} visible={ready} />;
}

function StateBridge({ stateRef }: { stateRef: MutableRefObject<RootState | null> }) {
  stateRef.current = useThree();
  return null;
}

export interface PhotoViewportProps extends Omit<PhotoContentProps, 'viewRef' | 'onReady'> {
  /** Dragging moves the picture instead of turning the label. */
  panMode: boolean;
  onLabelShift: (degrees: number) => void;
}

/** A studio photo with the design on it. Drag to turn the label, scroll or pinch to come closer. */
const PhotoViewport = forwardRef<SceneViewportHandle, PhotoViewportProps>(function PhotoViewport({ panMode, onLabelShift, ...props }, ref) {
  const { aspect, view } = PHOTO_SHOTS[props.photo];
  const stateRef = useRef<RootState | null>(null);
  const viewRef = useRef<PhotoView>(WHOLE);
  const frame = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const shift = useRef(props.labelShift);
  shift.current = props.labelShift;

  const show = (next: PhotoView) => {
    viewRef.current = within(next);
    stateRef.current?.invalidate();
  };
  useEffect(() => show(WHOLE), [props.photo]);

  /** Zooms so that the point under the pointer stays where it is. */
  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const rect = frame.current?.getBoundingClientRect();
    const { x, y, zoom } = viewRef.current;
    const next = THREE.MathUtils.clamp(zoom * factor, 1, 6);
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
    } else if (panMode || e.buttons === 2) show({ zoom, x: x - dx, y: y + dy });
    else {
      // The label follows the pointer: this far across the picture is this far round the vial.
      const next = shift.current + THREE.MathUtils.radToDeg(dx * view * aspect);
      shift.current = next - 360 * Math.round(next / 360);
      onLabelShift(Math.round(shift.current * 10) / 10);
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
        gl.setSize(Math.round(aspect >= 1 ? edge : edge * aspect), Math.round(aspect >= 1 ? edge / aspect : edge), false);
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
        style={{ aspectRatio: aspect, width: `min(100cqw, ${100 * aspect}cqh)` }}
      >
        <Canvas dpr={screenRatio()} frameloop="demand" flat gl={{ preserveDrawingBuffer: true, antialias: false, alpha: false }} className="h-full w-full">
          <StateBridge stateRef={stateRef} />
          <PhotoContent {...props} viewRef={viewRef} onReady={setStatus} />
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

export default PhotoViewport;
