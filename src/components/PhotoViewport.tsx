import { forwardRef, useEffect, useMemo, type MutableRefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { ArtworkMap, FaceKey, FinishId, PackagingPreset } from '../constants/presets';
import { rowFaces } from '../constants/presets';
import type { Placement } from '../lib/artPlacement';
import { textureAspect } from '../lib/artPlacement';
import type { ColorAdjust } from '../lib/colorAdjust';
import { LAYER_LIMITS, PHOTO_LABEL, PHOTO_LAYERS, PHOTO_SHOTS, photoUrl, type PhotoColors, type PhotoId } from '../lib/photo';
import { FILM } from '../lib/photoFilm';
import { FULL_WRAP, labelFit } from '../lib/shapes';
import { useAdjustedTextures } from '../lib/useAdjustedTextures';
import { usePrintTextures, useSceneTextures } from './PackagingModel';
import PhotoStage, { usePictures, type PhotoStatus, type PhotoView } from './PhotoStage';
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

${FILM}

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
  gl_FragColor = develop(c);
}`;

const linear = (color: string) => new THREE.Color(color);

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
  onReady: (status: PhotoStatus) => void;
}

function PhotoContent({ photo, preset, artwork, finish, baseColor, labelShift, color, placement, colors, light, viewRef, onReady }: PhotoContentProps) {
  const invalidate = useThree((s) => s.invalidate);
  const layers = usePictures(PHOTO_LAYERS.map((layer) => photoUrl(photo, layer)));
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

  const ready = Array.isArray(layers);
  useEffect(() => onReady(ready ? 'ready' : layers === 'failed' ? 'failed' : 'loading'), [ready, layers, onReady]);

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
    if (Array.isArray(layers)) PHOTO_LAYERS.forEach((layer, i) => (u[layer].value = layers[i]));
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

export interface PhotoViewportProps extends Omit<PhotoContentProps, 'viewRef' | 'onReady'> {
  /** Dragging moves the picture instead of turning the label. */
  panMode: boolean;
  onLabelShift: (degrees: number) => void;
}

/** A studio photo of vials with the design on them. Drag to turn the label, scroll or pinch to come closer. */
const PhotoViewport = forwardRef<SceneViewportHandle, PhotoViewportProps>(function PhotoViewport({ panMode, onLabelShift, ...props }, ref) {
  const { aspect, view } = PHOTO_SHOTS[props.photo];
  return (
    <PhotoStage ref={ref} photoKey={props.photo} aspect={aspect} panMode={panMode} turn={{ value: props.labelShift, perWidth: THREE.MathUtils.radToDeg(view * aspect), onChange: onLabelShift }}>
      {(stage) => <PhotoContent {...props} {...stage} />}
    </PhotoStage>
  );
});

export default PhotoViewport;
