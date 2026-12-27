import { forwardRef, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { ArtworkMap, FinishId, PackagingPreset } from '../constants/presets';
import type { Placement } from '../lib/artPlacement';
import { textureAspect } from '../lib/artPlacement';
import type { ColorAdjust } from '../lib/colorAdjust';
import {
  BOTTLES,
  FULL_ASPECT,
  LAYER_LIMITS,
  MAX_BOTTLES,
  PHOTO_LAYERS,
  PLATE,
  PLATE_LAYERS,
  ROOMS,
  SPRITES,
  framePhoto,
  placeBottles,
  plateUrls,
  spriteFrame,
  spriteUrls,
  type PhotoColors,
  type PhotoItem,
  type PhotoSet,
} from '../lib/photo';
import { FILM } from '../lib/photoFilm';
import { FULL_WRAP, labelFit } from '../lib/shapes';
import { useAdjustedTextures } from '../lib/useAdjustedTextures';
import { usePrintTextures, useSceneTextures } from './PackagingModel';
import PhotoStage, { type PhotoStatus, type PhotoView } from './PhotoStage';
import type { SceneViewportHandle } from './SceneViewport';

/** The room as seen from its camera. `vAt` is a place in the plane where the products stand, in units. */
const ROOM_GLSL = /* glsl */ `
varying vec2 vAt;
uniform sampler2D plateShine, plateTable, plateWall;
uniform float limits[6];
uniform vec3 wallColor, tableColor;
const vec4 PLATE = vec4(${PLATE.map((v) => v.toFixed(1)).join(', ')});

float light(float v, int i) { return v * v * limits[i]; }

/** Light from the reflections, the table and the wall of the empty room. */
vec3 plate(vec2 at, float soft) {
  vec2 uv = clamp((at - PLATE.xy) / (PLATE.zw - PLATE.xy), 0.002, 0.998);
  return vec3(light(texture2D(plateShine, uv, soft).r, 0), light(texture2D(plateTable, uv, soft).r, 1), light(texture2D(plateWall, uv, soft).r, 2));
}

vec3 dye(vec3 share) { return vec3(share.x) + share.y * tableColor + share.z * wallColor; }
`;

const ROOM_VERTEX = /* glsl */ `
varying vec2 vAt;
uniform vec4 view;
void main() {
  vAt = view.xy + position.xy * view.zw * 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const ROOM_FRAGMENT = /* glsl */ `
${ROOM_GLSL}
void main() { gl_FragColor = vec4(dye(plate(vAt, 0.0)), 1.0); }`;

/** A product with the piece of the room around it, scaled to where it stands. */
const SPRITE_VERTEX = /* glsl */ `
varying vec2 vAt;
varying vec2 vRoom;
/** Middle and size of the picture; where the product stands and its scale; the piece of room in its picture. */
uniform vec4 view;
uniform vec3 place;
uniform vec4 frame;
void main() {
  vAt = mix(frame.xy, frame.zw, position.xy * 0.5 + 0.5);
  vRoom = place.xy + vAt * place.z;
  gl_Position = vec4((vRoom - view.xy) / view.zw * 2.0, 0.0, 1.0);
}`;

const SPRITE_GLSL = /* glsl */ `
${ROOM_GLSL}
varying vec2 vRoom;
uniform vec4 frame;
uniform vec3 liquid;
uniform sampler2D mask, depth;

vec2 inFrame() { return (vAt - frame.xy) / (frame.zw - frame.xy); }
/** Fades what a product does to the room before its picture ends. */
float inner() {
  vec2 d = min(vAt - frame.xy, frame.zw - vAt);
  return smoothstep(0.0, 0.9, d.x) * smoothstep(0.0, 0.9, d.y);
}
vec3 through(vec2 uv) { return pow(liquid, vec3(light(texture2D(depth, uv).r, 5))); }
float outline(vec2 uv) { float m = texture2D(mask, uv).r; return m * m; }
`;

/** What is left of the room around a product; the picture so far is multiplied by it. */
const SHADE_FRAGMENT = /* glsl */ `
${SPRITE_GLSL}
uniform sampler2D glow;
void main() {
  vec2 uv = inFrame();
  float edge = inner();
  // Table, wall and reflections, above each other in one picture.
  vec2 cell = vec2(uv.x, clamp(uv.y, 0.004, 0.996) / 3.0);
  vec3 left = vec3(texture2D(glow, cell).r, texture2D(glow, cell + vec2(0.0, 2.0 / 3.0)).r, texture2D(glow, cell + vec2(0.0, 1.0 / 3.0)).r) * 1.9921875;
  vec3 before = plate(vAt, 0.0);
  vec3 k = dye(before * left) * through(uv) / max(dye(before), 1e-4);
  gl_FragColor = vec4(mix(vec3(1.0), k, edge) * (1.0 - outline(uv)), 1.0);
}`;

/** The product itself, and the light its print and cap throw on the room; added to the picture. */
const PRODUCT_FRAGMENT = /* glsl */ `
${SPRITE_GLSL}
uniform sampler2D shine, table, wall, print, cap, art;
uniform vec3 capColor, paper, mean;
/** Distance and height of the camera. */
uniform vec2 lens;
uniform float turn;
/** Radius, bottom and top of the label, or left, bottom, width, height and front of the box. */
uniform bool isBox, hasArt;
uniform vec3 band;
uniform vec4 box;
uniform float boxFront;
/** Size of the design on the label: arc and height. */
uniform vec2 fit;

/** Where a ray meets the label: turn from the front, height, and how far it passes the side (0 when it hits). */
vec3 wrap(vec3 eye, vec3 dir) {
  float a = dot(dir.xy, dir.xy);
  float b = dot(eye.xy, dir.xy);
  float disc = b * b - a * (dot(eye.xy, eye.xy) - band.x * band.x);
  float t = (-b - sqrt(max(disc, 0.0))) / a;
  vec2 p = eye.xy + dir.xy * t;
  return vec3(atan(p.x, -p.y), eye.z + dir.z * t, max(length(p) - band.x, 0.0));
}

vec3 labelColor(vec3 at, float blur) {
  if (!hasArt) return paper;
  float a = at.x - turn;
  a -= 6.2831853 * floor(a / 6.2831853 + 0.5);
  vec2 uv = vec2(a / fit.x, (clamp(at.y, band.y + 0.004, band.z - 0.004) - 0.5 * (band.y + band.z)) / fit.y) + 0.5;
  // The way the design runs, measured before it wraps round so the seam stays clean.
  vec2 dx = vec2(dFdx(at.x) / fit.x, dFdx(at.y) / fit.y);
  vec2 dy = vec2(dFdy(at.x) / fit.x, dFdy(at.y) / fit.y);
  if (blur > 0.0) { dx = vec2(blur / fit.x, 0.0); dy = vec2(0.0, blur); }
  // A design of its own shape sits on the paper with crisp but smooth edges.
  vec2 soft = max(abs(dx) + abs(dy), 1e-5);
  vec2 inside = clamp((0.5 - abs(uv - 0.5)) / soft + 0.5, 0.0, 1.0);
  bvec2 whole = greaterThan(fit, vec2(6.0, band.z - band.y - 0.01));
  if (whole.x) inside.x = 1.0;
  if (whole.y) inside.y = 1.0;
  vec4 c = textureGrad(art, clamp(uv, 0.0, 1.0), dx, dy);
  return mix(paper, c.rgb, c.a * inside.x * inside.y);
}

vec3 printed(vec3 eye, vec3 dir) {
  if (isBox) {
    vec3 p = eye + dir * ((boxFront - eye.y) / dir.y);
    vec2 uv = (p.xz - box.xy) / box.zw;
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    vec2 margin = vec2(0.02, 0.01);
    float on = step(-margin.x, uv.x) * step(uv.x, 1.0 + margin.x) * step(-margin.y, uv.y) * step(uv.y, 1.0 + margin.y);
    vec4 sharp = hasArt ? textureGrad(art, clamp(uv, 0.002, 0.998), dx, dy) : vec4(0.0);
    vec4 mirrored = hasArt && uv.y < 0.0 ? textureGrad(art, clamp(vec2(uv.x, -uv.y), 0.002, 0.998), vec2(0.1, 0.0), vec2(0.0, 0.1)) : vec4(mean, 1.0);
    return mix(mix(mean, mix(paper, mirrored.rgb, mirrored.a), 0.5), mix(paper, sharp.rgb, sharp.a), on);
  }
  vec3 hit = wrap(eye, dir);
  vec3 sharp = labelColor(hit, 0.0);
  // Below it, the table shows the label upside down and out of focus.
  float t = dir.z < 0.0 ? -eye.z / dir.z : 1e4;
  vec3 below = wrap(eye + dir * min(t, 2.0), vec3(dir.xy, -dir.z));
  vec3 mirrored = mix(labelColor(below, 0.12), mean, 0.45);
  vec3 around = mix(mean, mirrored, smoothstep(0.3, 0.0, below.z) * step(vAt.y, band.y - 0.25));
  float on = step(hit.z, 0.03) * step(band.y - 0.02, hit.y) * step(hit.y, band.z + 0.02);
  return mix(around, sharp, on);
}

void main() {
  vec2 uv = inFrame();
  vec3 eye = vec3(0.0, -lens.x, lens.y);
  vec3 own = printed(eye, vec3(vAt.x, lens.x, vAt.y - lens.y));
  // A little brighter than the light alone makes it, so brand colors keep the strength they have on screen.
  vec3 give = light(texture2D(print, uv).r, 3) * 1.2 * own + light(texture2D(cap, uv).r, 4) * capColor;
  // The wall is not as bright everywhere, and it shows through the glass.
  float here = dot(dye(plate(vRoom, 3.0)), vec3(1.0)) / max(dot(dye(plate(vAt, 3.0)), vec3(1.0)), 1e-3);
  vec3 room = light(texture2D(table, uv).r, 1) * tableColor + light(texture2D(wall, uv).r, 2) * wallColor;
  vec3 c = vec3(light(texture2D(shine, uv).r, 0)) + room * clamp(here, 0.6, 1.7) + give;
  float m = outline(uv);
  gl_FragColor = vec4(through(uv) * (c * m + give * inner() * (1.0 - m)), 0.0);
}`;

const FILM_FRAGMENT = /* glsl */ `
varying vec2 vAt;
uniform sampler2D picture;
uniform float brightness;
${FILM}
void main() { gl_FragColor = develop(texture2D(picture, vAt).rgb * brightness); }`;

/** Brown glass is dark by itself; what is in it does not show. */
const AMBER = new THREE.Color().setRGB(0.78, 0.33, 0.04, THREE.LinearSRGBColorSpace);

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

/** Loads grey pictures and keeps them, so a change of products does not start all over. */
function usePictureLibrary(urls: string[]): { maps: Map<string, THREE.Texture>; status: PhotoStatus } {
  const invalidate = useThree((s) => s.invalidate);
  const library = useRef({ maps: new Map<string, THREE.Texture>(), wanted: new Set<string>(), live: true });
  const [, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  const key = urls.join('|');
  useEffect(() => {
    const { maps, wanted } = library.current;
    const loader = new THREE.TextureLoader();
    setFailed(false);
    for (const url of key.split('|')) {
      if (wanted.has(url)) continue;
      wanted.add(url);
      loader.loadAsync(url).then(
        (map) => {
          if (!library.current.live) return map.dispose();
          map.format = THREE.RedFormat;
          map.anisotropy = 4;
          maps.set(url, map);
          setCount((n) => n + 1);
          invalidate();
        },
        () => {
          wanted.delete(url);
          if (library.current.live) setFailed(true);
        },
      );
    }
  }, [key, invalidate]);
  useEffect(() => {
    const current = library.current;
    current.live = true;
    return () => {
      current.live = false;
      current.maps.forEach((t) => t.dispose());
      current.maps.clear();
      current.wanted.clear();
    };
  }, []);
  const { maps } = library.current;
  return { maps, status: urls.every((url) => maps.has(url)) ? 'ready' : failed ? 'failed' : 'loading' };
}

/** The pictures of one product; its two passes share everything they are given. */
interface Sprite {
  shade: THREE.Mesh;
  product: THREE.Mesh;
  uniforms: Record<string, THREE.IUniform>;
}

const TRIANGLES = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0];

/** Puts a photo together: first the room, then each product from back to front, all in plain light. */
class Darkroom {
  readonly scene = new THREE.Scene();
  readonly room: Record<string, THREE.IUniform>;
  readonly sprites: Sprite[];
  readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private camera = new THREE.Camera();
  private geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(TRIANGLES, 3));
  private blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  private materials: THREE.Material[] = [];

  constructor() {
    this.blank.needsUpdate = true;
    this.room = {
      plateShine: { value: null },
      plateTable: { value: null },
      plateWall: { value: null },
      limits: { value: PHOTO_LAYERS.map((layer) => LAYER_LIMITS[layer]) },
      wallColor: { value: new THREE.Color() },
      tableColor: { value: new THREE.Color() },
      capColor: { value: new THREE.Color() },
      paper: { value: new THREE.Color() },
      view: { value: new THREE.Vector4() },
      lens: { value: new THREE.Vector2() },
      turn: { value: 0 },
    };
    this.add(new THREE.ShaderMaterial({ vertexShader: ROOM_VERTEX, fragmentShader: ROOM_FRAGMENT, uniforms: this.room }), -1);
    this.sprites = Array.from({ length: MAX_BOTTLES }, () => {
      const uniforms: Record<string, THREE.IUniform> = {
        ...this.room,
        ...Object.fromEntries([...PHOTO_LAYERS, 'mask', 'glow'].map((layer) => [layer, { value: null }])),
        art: { value: this.blank },
        hasArt: { value: false },
        mean: { value: new THREE.Color() },
        liquid: { value: new THREE.Color() },
        place: { value: new THREE.Vector3() },
        frame: { value: new THREE.Vector4() },
        isBox: { value: false },
        band: { value: new THREE.Vector3(1, 0, 1) },
        box: { value: new THREE.Vector4() },
        boxFront: { value: 0 },
        fit: { value: new THREE.Vector2(6, 3) },
      };
      const blend = { vertexShader: SPRITE_VERTEX, uniforms, blending: THREE.CustomBlending, transparent: true };
      const shade = this.add(new THREE.ShaderMaterial({ ...blend, fragmentShader: SHADE_FRAGMENT, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor }));
      const product = this.add(new THREE.ShaderMaterial({ ...blend, fragmentShader: PRODUCT_FRAGMENT, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor }));
      return { shade, product, uniforms };
    });
  }

  private add(material: THREE.ShaderMaterial, order = 0) {
    material.depthTest = material.depthWrite = false;
    this.materials.push(material);
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    this.scene.add(mesh);
    return mesh;
  }

  /** Draws the part of the room around a point into a picture as large as the screen's. */
  develop(gl: THREE.WebGLRenderer, view: THREE.Vector4) {
    const size = gl.getDrawingBufferSize(new THREE.Vector2());
    this.target.setSize(size.x, size.y);
    this.room.view.value.copy(view);
    const before = gl.getRenderTarget();
    gl.setRenderTarget(this.target);
    gl.render(this.scene, this.camera);
    gl.setRenderTarget(before);
  }

  setArt(sprite: Sprite, texture: THREE.Texture | undefined) {
    sprite.uniforms.art.value = texture ?? this.blank;
    sprite.uniforms.hasArt.value = !!texture;
  }

  dispose() {
    this.materials.forEach((m) => m.dispose());
    this.geometry.dispose();
    this.blank.dispose();
    this.target.dispose();
  }
}

interface PhotoContentProps {
  set: PhotoSet;
  items: PhotoItem[];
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

function PhotoContent({ set, items, preset, artwork, finish, baseColor, labelShift, color, placement, colors, light, viewRef, onReady }: PhotoContentProps) {
  const invalidate = useThree((s) => s.invalidate);
  const stage = useThree((s) => s.size.width / s.size.height);
  const { room } = set;
  const { maps, status } = usePictureLibrary([...plateUrls(room), ...new Set(items.flatMap(({ kind }) => spriteUrls(room, BOTTLES[kind].sprite)))]);
  const loaded = useSceneTextures(artwork, preset, placement.dieline);
  const adjusted = useAdjustedTextures(loaded, color);
  const textures = usePrintTextures(adjusted, preset, placement, baseColor, finish);

  const darkroom = useMemo(() => new Darkroom(), []);
  const geometry = useMemo(() => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)), []);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vAt; void main() { vAt = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: FILM_FRAGMENT,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        uniforms: { picture: { value: darkroom.target.texture }, brightness: { value: 1 } },
      }),
    [darkroom],
  );
  useEffect(
    () => () => {
      darkroom.dispose();
      geometry.dispose();
      material.dispose();
    },
    [darkroom, geometry, material],
  );

  // Once there is a photo it stays while the pictures of another product arrive.
  const shown = useRef(false);
  const visible = plateUrls(room).every((url) => maps.has(url));
  if (status === 'ready') shown.current = true;
  useEffect(() => onReady(status === 'loading' && shown.current && visible ? 'ready' : status), [status, visible, onReady]);

  useEffect(() => {
    const u = darkroom.room;
    plateUrls(room).forEach((url, i) => (u[`plate${PLATE_LAYERS[i][0].toUpperCase()}${PLATE_LAYERS[i].slice(1)}`].value = maps.get(url) ?? null));
    u.lens.value.set(ROOMS[room].dist, ROOMS[room].camZ);
    u.wallColor.value.copy(linear(colors.wall));
    u.tableColor.value.copy(linear(colors.table));
    u.capColor.value.copy(linear(colors.cap));
    u.paper.value.copy(linear(baseColor));
    u.turn.value = THREE.MathUtils.degToRad(labelShift);
    material.uniforms.brightness.value = light;

    const { places } = placeBottles(set);
    darkroom.sprites.forEach((s, i) => {
      const place = places[i];
      const item = place && items[place.index];
      const spec = item && BOTTLES[item.kind];
      const urls = spec ? spriteUrls(room, spec.sprite) : [];
      s.shade.visible = s.product.visible = !!spec && urls.every((url) => maps.has(url));
      if (!item || !spec) return;
      [s.shade.renderOrder, s.product.renderOrder] = [2 * i, 2 * i + 1];
      const v = s.uniforms;
      [...PHOTO_LAYERS, 'mask', 'glow'].forEach((layer, k) => (v[layer].value = maps.get(urls[k]) ?? null));
      v.place.value.set(place.x, place.foot, place.scale);
      v.frame.value.set(...spriteFrame(room, spec.sprite));
      // Coloring per unit of depth: a color that is quite dark in one channel must still let some light through.
      const tint = linear((item.liquid === undefined ? colors.liquid : item.liquid) ?? '#ffffff');
      if (spec.sprite === 'dropper') v.liquid.value.copy(AMBER);
      else v.liquid.value.setRGB(...(['r', 'g', 'b'] as const).map((k) => Math.max(tint[k], 0.004) ** 0.5) as [number, number, number], THREE.LinearSRGBColorSpace);

      const texture = textures[item.face];
      darkroom.setArt(s, texture);
      const { label, box } = SPRITES[spec.sprite];
      v.isBox.value = !!box;
      if (box) {
        v.box.value.set(box[0], box[1], box[2], box[3]);
        v.boxFront.value = box[4];
      } else if (label) {
        const [height, full] = [label.top - label.bottom, Math.PI * 2 * FULL_WRAP];
        const aspect = textureAspect(texture);
        const size = aspect ? labelFit(aspect, label.radius, height, full) : { arc: full, height };
        v.band.value.set(label.radius, label.bottom, label.top);
        v.fit.value.set(size.arc, size.height);
      }
    });
    invalidate();
  });

  // Reading the design back takes a moment, so only when it is another one.
  useEffect(() => {
    placeBottles(set).places.forEach((place, i) => darkroom.sprites[i]?.uniforms.mean.value.copy(meanColor(textures[items[place.index]?.face], baseColor)));
    invalidate();
  }, [darkroom, set, items, textures, baseColor, invalidate]);

  const whole = useMemo(() => framePhoto(set, stage), [set, stage]);
  const draw = (gl: THREE.WebGLRenderer) => {
    const { x, y, zoom } = viewRef.current;
    const buffer = gl.getDrawingBufferSize(new THREE.Vector2());
    // A download may be wider than the stage: it is as high and has more room at the sides.
    const width = whole.height * stage;
    darkroom.develop(gl, new THREE.Vector4(whole.x + (x - 0.5) * width, whole.z + (y - 0.5) * whole.height, (whole.height * buffer.x) / buffer.y / zoom, whole.height / zoom));
  };

  return <mesh geometry={geometry} material={material} frustumCulled={false} visible={visible} onBeforeRender={draw} />;
}

export interface PhotoViewportProps extends Omit<PhotoContentProps, 'viewRef' | 'onReady'> {
  /** Shape of the picture; null fills the stage. */
  aspect: number | null;
  /** Dragging moves the picture instead of turning the label. */
  panMode: boolean;
  onLabelShift: (degrees: number) => void;
}

/** A studio photo of bottles with the design on them. Drag to turn the label, scroll or pinch to come closer. */
const PhotoViewport = forwardRef<SceneViewportHandle, PhotoViewportProps>(function PhotoViewport({ aspect, panMode, onLabelShift, ...props }, ref) {
  return (
    <PhotoStage
      ref={ref}
      photoKey={`${props.set.room}:${props.set.arrange}:${props.items.map((i) => i.kind).join()}:${aspect}`}
      aspect={aspect}
      wide={FULL_ASPECT}
      roomy
      panMode={panMode}
      turn={{ value: props.labelShift, perWidth: (stage) => THREE.MathUtils.radToDeg(framePhoto(props.set, stage).height * stage), onChange: onLabelShift }}
    >
      {(stage) => <PhotoContent {...props} {...stage} />}
    </PhotoStage>
  );
});

export default PhotoViewport;
