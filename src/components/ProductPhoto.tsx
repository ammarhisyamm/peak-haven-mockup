import { forwardRef, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { createPortal, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { ArtworkMap, FinishId, PackagingPreset } from '../constants/presets';
import type { Placement } from '../lib/artPlacement';
import type { ColorAdjust } from '../lib/colorAdjust';
import { FULL_ASPECT, LAYER_LIMITS, type PhotoColors } from '../lib/photo';
import { FILM } from '../lib/photoFilm';
import { PhotoMode } from '../lib/photoMode';
import { PRODUCT_LAYERS, opensInPhoto, productPhotoUrl, type ProductShot } from '../lib/productPhotos';
import { useAdjustedTextures } from '../lib/useAdjustedTextures';
import PackagingModel, { usePrintTextures, useSceneTextures } from './PackagingModel';
import PhotoStage, { usePictures, type PhotoStatus, type PhotoView } from './PhotoStage';
import type { SceneViewportHandle } from './SceneViewport';

/** The colors of the product are drawn at most this large; bigger pictures scale them up. */
const MAX_COLORS_EDGE = 4096;
/** Up to this size their edges are smoothed with four samples. */
const SMOOTH_EDGE = 2800;

const VERTEX = /* glsl */ `
varying vec2 vAt;
void main() {
  vAt = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAGMENT = /* glsl */ `
varying vec2 vAt;
uniform sampler2D shine, table, wall, print;
/** The product in its own flat colors, and what its glass and metal do to the light; metal has no alpha there. */
uniform sampler2D colors, filters;
uniform float limits[4];
uniform vec3 wallColor, tableColor;
uniform float light;
uniform vec2 middle, texel;
uniform vec2 part;

/** Past the edge of the photo the empty wall and table simply go on, softer and softer. */
float share(sampler2D map, vec2 at, int i) {
  vec2 past = max(max(-at, at - 1.0), 0.0);
  vec2 edge = clamp(at, 0.004, 0.996);
  float soft = clamp((past.x + past.y) * 40.0, 0.0, 5.0);
  float v = texture2D(map, edge, soft).r;
  // A shadow that leaves the photo on one side fades out: the other side shows the room without it.
  if (past.x > 0.0) v = mix(v, max(v, texture2D(map, vec2(1.0 - edge.x, edge.y), soft).r), 0.8 * smoothstep(0.0, 0.45, past.x));
  return v * v * limits[i];
}

/** Color of the product around a point that it does not cover: what it throws on the table and the wall. */
vec3 around(vec2 at) {
  vec4 sum = vec4(1e-5);
  float weight = 1.0;
  for (int i = 3; i < 11; i++) {
    sum += textureLod(colors, at, float(i)) * weight;
    weight *= 0.22;
  }
  return sum.rgb / sum.a;
}

vec3 printed(vec2 at, out float covered) {
  vec4 c = texture2D(colors, at);
  covered = c.a;
  if (c.a > 0.02) return c.rgb / c.a;
  // Just past the edge the photo is still a little of the product.
  vec4 sum = vec4(0.0);
  for (int ring = 1; ring < 4; ring++) {
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.785398;
      sum += texture2D(colors, at + vec2(cos(a), sin(a)) * texel * float(ring) * 1.4);
    }
    if (sum.a > 0.1) return sum.rgb / sum.a;
  }
  return around(at);
}

${FILM}

void main() {
  vec2 at = middle + (vAt - 0.5) * part;
  float covered;
  vec3 own = printed(vAt, covered);
  vec4 pane = texture2D(filters, vAt);
  vec3 room = share(table, at, 1) * tableColor + share(wall, at, 2) * wallColor;
  // Dark surfaces also give back less of the light that comes off the table and the wall.
  float metal = 1.0 - pane.a;
  float paper = covered * (1.0 - max(metal, step(0.001, 1.0 - min(pane.r, min(pane.g, pane.b)))));
  room *= mix(vec3(1.0), 0.3 + 0.7 * own, paper);
  vec3 c = room + share(print, at, 3) * 0.92 * own;
  // Prints keep more of their depth than the wide lamps would leave them.
  c = c * pane.rgb + share(shine, at, 0) * (1.0 - 0.5 * paper) * mix(vec3(1.0), pane.rgb, metal);
  gl_FragColor = develop(c * light);
}`;

const isGlass = (m: THREE.Material) => m.customProgramCacheKey() === 'moqzuno-glass';

/** What light keeps of its color on the way through a glass. */
function glassFilter({ color, opacity }: THREE.MeshPhysicalMaterial): THREE.Color {
  const most = Math.max(color.r, color.g, color.b, 1e-3);
  const strength = opacity < 0.18 ? 0 : Math.min(1, opacity * 1.15);
  const keep = (v: number) => 1 - strength + strength * (v / most) * (0.45 + 0.55 * most);
  return new THREE.Color().setRGB(keep(color.r), keep(color.g), keep(color.b), THREE.LinearSRGBColorSpace);
}

type Flat = THREE.MeshBasicMaterial;

/** Draws the materials of the 3D model without any light: once their colors, once what they do to light behind or on them. */
class FlatMaterials {
  private colors = new WeakMap<THREE.Material, Flat>();
  private filters = new WeakMap<THREE.Material, Flat>();
  private metals = new WeakMap<THREE.Material, THREE.ShaderMaterial>();
  private made: THREE.Material[] = [];
  private nothing = new THREE.ShaderMaterial({ fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }', side: THREE.DoubleSide, blending: THREE.NoBlending });

  private get(cache: WeakMap<THREE.Material, Flat>, from: THREE.Material): Flat {
    let flat = cache.get(from);
    if (!flat) {
      flat = new THREE.MeshBasicMaterial({ toneMapped: false });
      cache.set(from, flat);
      this.made.push(flat);
    }
    flat.side = from.side;
    flat.polygonOffset = from.polygonOffset;
    flat.polygonOffsetFactor = from.polygonOffsetFactor;
    // The cut of the board ends right where the next panel starts: a clear step back keeps it from showing in the seam.
    flat.polygonOffsetUnits = from.polygonOffset && from.polygonOffsetUnits > 0 ? 3000 : from.polygonOffsetUnits;
    return flat;
  }

  /** The color of a surface; null for glass and film. */
  color(from: THREE.Material): THREE.Material | null {
    const m = from as THREE.MeshPhysicalMaterial;
    if (isGlass(m) || !m.isMeshStandardMaterial) return null;
    const flat = this.get(this.colors, m);
    if (flat.map !== m.map || flat.transparent !== m.transparent || flat.alphaMap !== m.alphaMap || flat.alphaTest !== m.alphaTest) flat.needsUpdate = true;
    flat.color.copy(m.color);
    flat.map = m.map;
    flat.alphaMap = m.alphaMap;
    flat.alphaTest = m.alphaTest;
    flat.transparent = m.transparent;
    flat.depthWrite = m.depthWrite;
    flat.opacity = m.opacity;
    return flat;
  }

  filter(from: THREE.Material): THREE.Material | null {
    const m = from as THREE.MeshPhysicalMaterial;
    if (isGlass(m)) {
      const flat = this.get(this.filters, m);
      flat.color.copy(glassFilter(m));
      flat.side = THREE.FrontSide;
      flat.transparent = true;
      flat.depthWrite = false;
      flat.blending = THREE.CustomBlending;
      flat.blendSrc = THREE.ZeroFactor;
      flat.blendDst = THREE.SrcColorFactor;
      flat.blendSrcAlpha = THREE.ZeroFactor;
      flat.blendDstAlpha = THREE.OneFactor;
      return flat;
    }
    if (!m.isMeshStandardMaterial || m.transparent) return null;
    if (m.metalness <= 0.4) {
      if (!m.alphaMap) return this.nothing;
      // Board with a window: what lies behind it still counts.
      const flat = this.get(this.filters, m);
      if (flat.alphaMap !== m.alphaMap) flat.needsUpdate = true;
      flat.alphaMap = m.alphaMap;
      flat.alphaTest = m.alphaTest;
      return flat;
    }
    let metal = this.metals.get(m);
    if (!metal) {
      metal = new THREE.ShaderMaterial({ uniforms: { tint: { value: m.color } }, fragmentShader: 'uniform vec3 tint; void main() { gl_FragColor = vec4(tint, 0.0); }', side: THREE.DoubleSide, blending: THREE.NoBlending });
      this.metals.set(m, metal);
      this.made.push(metal);
    }
    return metal;
  }

  dispose() {
    this.made.forEach((m) => m.dispose());
    this.nothing.dispose();
  }
}

interface ProductPhotoContentProps {
  preset: PackagingPreset;
  shot: ProductShot;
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

function ProductPhotoContent({ preset, shot, artwork, finish, baseColor, labelShift, color, placement, colors, light, viewRef, onReady }: ProductPhotoContentProps) {
  const invalidate = useThree((s) => s.invalidate);
  const stage = useThree((s) => s.size.width / s.size.height);
  const pictures = usePictures(PRODUCT_LAYERS.map((layer) => productPhotoUrl(preset.id, layer)));
  const loaded = useSceneTextures(artwork, preset, placement.dieline);
  const adjusted = useAdjustedTextures(loaded, color);
  const textures = usePrintTextures(adjusted, preset, placement, baseColor, finish);
  const openRef = useRef(0);
  openRef.current = opensInPhoto(preset) ? 1 : 0;

  const model = useMemo(() => new THREE.Scene(), []);
  const camera = useMemo(() => {
    const cam = new THREE.PerspectiveCamera();
    cam.matrixAutoUpdate = true;
    cam.position.set(...shot.eye);
    cam.rotation.set(-shot.down, 0, 0);
    cam.updateMatrixWorld(true);
    return cam;
  }, [shot]);

  const flats = useMemo(() => new FlatMaterials(), []);
  const targets = useMemo(() => {
    const make = (type: THREE.TextureDataType, mipmaps: boolean) =>
      new THREE.WebGLRenderTarget(1, 1, { type, samples: 4, generateMipmaps: mipmaps, minFilter: mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter });
    return { colors: make(THREE.HalfFloatType, true), filters: make(THREE.UnsignedByteType, false) };
  }, []);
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
          ...Object.fromEntries(PRODUCT_LAYERS.map((layer) => [layer, { value: null }])),
          limits: { value: PRODUCT_LAYERS.map((layer) => LAYER_LIMITS[layer]) },
          colors: { value: targets.colors.texture },
          filters: { value: targets.filters.texture },
          wallColor: { value: new THREE.Color() },
          tableColor: { value: new THREE.Color() },
          light: { value: 1 },
          middle: { value: new THREE.Vector2(0.5, 0.5) },
          texel: { value: new THREE.Vector2() },
          part: { value: new THREE.Vector2(1, 1) },
        },
      }),
    [targets],
  );
  useEffect(
    () => () => {
      flats.dispose();
      targets.colors.dispose();
      targets.filters.dispose();
      geometry.dispose();
      material.dispose();
    },
    [flats, targets, geometry, material],
  );

  const ready = Array.isArray(pictures);
  useEffect(() => onReady(ready ? 'ready' : pictures === 'failed' ? 'failed' : 'loading'), [ready, pictures, onReady]);

  useEffect(() => {
    const u = material.uniforms;
    if (Array.isArray(pictures)) PRODUCT_LAYERS.forEach((layer, i) => (u[layer].value = pictures[i]));
    u.wallColor.value.set(colors.wall);
    u.tableColor.value.set(colors.table);
    u.light.value = light;
    invalidate();
  }, [material, pictures, colors, light, invalidate]);
  // Materials take their new colors in effects of their own, right before this one.
  useEffect(() => invalidate());

  /** The product, drawn by the same model as in 3D, exactly where it stood in front of the camera. */
  const drawColors = (gl: THREE.WebGLRenderer) => {
    const buffer = gl.getDrawingBufferSize(new THREE.Vector2());
    const longest = Math.max(buffer.x, buffer.y);
    const k = Math.min(1, MAX_COLORS_EDGE / longest);
    const [w, h] = [Math.max(1, Math.round(buffer.x * k)), Math.max(1, Math.round(buffer.y * k))];
    for (const target of [targets.colors, targets.filters]) {
      const samples = longest > SMOOTH_EDGE ? 2 : 4;
      if (target.samples !== samples) {
        target.samples = samples;
        target.dispose();
      }
      target.setSize(w, h);
    }

    const { x, y, zoom } = viewRef.current;
    const u = material.uniforms;
    // The picture is as high as the photo, or as wide where the stage is narrower; the room goes on around it.
    const more = Math.max(1, shot.aspect / stage);
    const wide = buffer.x / buffer.y / shot.aspect;
    u.middle.value.set(0.5 + ((x - 0.5) * more * stage) / shot.aspect, 0.5 + (y - 0.5) * more);
    u.part.value.set((more * wide) / zoom, more / zoom);
    u.texel.value.set(1 / w, 1 / h);
    const [cx, cy, height] = shot.view;
    const [mx, my] = [cx + (x - 0.5) * height * more * stage, cy + (y - 0.5) * height * more];
    const [hx, hy] = [(height * more * buffer.x) / buffer.y / zoom / 2, (height * more) / zoom / 2];
    // Everything stands about 24 away; a short range keeps folded board from flickering through its cover.
    const near = 12;
    camera.projectionMatrix.makePerspective((mx - hx) * near, (mx + hx) * near, (my + hy) * near, (my - hy) * near, near, 50);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    const meshes: { mesh: THREE.Mesh; own: THREE.Material | THREE.Material[] }[] = [];
    model.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) meshes.push({ mesh, own: mesh.material });
    });
    const target = gl.getRenderTarget();
    const clear = gl.getClearColor(new THREE.Color());
    const clearAlpha = gl.getClearAlpha();
    const hidden = new Set<THREE.Mesh>();
    const pass = (to: THREE.WebGLRenderTarget, white: boolean, pick: (m: THREE.Material) => THREE.Material | null) => {
      for (const { mesh, own } of meshes) {
        const flat = [own].flat().map(pick);
        const none = flat.some((m) => !m);
        mesh.visible = !none;
        if (none) hidden.add(mesh);
        else mesh.material = Array.isArray(own) ? (flat as THREE.Material[]) : flat[0]!;
      }
      gl.setRenderTarget(to);
      gl.setClearColor(0xffffff, white ? 1 : 0);
      gl.clear();
      gl.render(model, camera);
    };
    pass(targets.colors, false, (m) => flats.color(m));
    pass(targets.filters, true, (m) => flats.filter(m));
    for (const { mesh, own } of meshes) {
      mesh.material = own;
      mesh.visible = true;
    }
    gl.setClearColor(clear, clearAlpha);
    gl.setRenderTarget(target);
  };

  const lay = shot.lay;
  return (
    <>
      {createPortal(
        <PhotoMode.Provider value>
          <group position={[0, shot.lift, 0]} scale={shot.scale} rotation={[0, shot.turn, 0]}>
            <group position={lay ? [0, lay[0], lay[1]] : [0, 0, 0]} rotation={[lay ? -Math.PI / 2 : 0, 0, 0]}>
              <PackagingModel preset={preset} textures={textures} finish={finish} baseColor={baseColor} openRef={openRef} labelShift={labelShift} placement={placement} />
            </group>
          </group>
        </PhotoMode.Provider>,
        model,
      )}
      <mesh geometry={geometry} material={material} frustumCulled={false} visible={ready} onBeforeRender={drawColors} />
    </>
  );
}

export interface ProductPhotoProps extends Omit<ProductPhotoContentProps, 'viewRef' | 'onReady'> {
  /** Shape of the picture; null fills the stage. */
  aspect: number | null;
  panMode: boolean;
  /** Set for round products, whose label can be turned. */
  onLabelShift?: (degrees: number) => void;
}

/**
 * A studio photo of any product in the library. The light comes from a Blender render (tools/photos/product.py); the
 * product's colors and designs are drawn live by its 3D model, from where the camera stood.
 */
const ProductPhoto = forwardRef<SceneViewportHandle, ProductPhotoProps>(function ProductPhoto({ aspect, panMode, onLabelShift, ...props }, ref) {
  return (
    <PhotoStage ref={ref} photoKey={`${props.preset.id}:${aspect}`} aspect={aspect} wide={FULL_ASPECT} roomy panMode={panMode} turn={onLabelShift && { value: props.labelShift, perWidth: (stage) => 180 * stage, onChange: onLabelShift }}>
      {(stage) => <ProductPhotoContent key={props.preset.id} {...props} {...stage} />}
    </PhotoStage>
  );
});

export default ProductPhoto;
