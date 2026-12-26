import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { KEY_LIGHT, STUDIO_LIGHT, type LightSetup } from '../lib/light';
import { ROOM_LIGHT_GLSL, type RoomLight } from '../lib/setBuilder';

/**
 * Ground shadow computed the way an offline renderer does it: for many points on the lights, the model's
 * silhouette is projected onto the floor along that light direction, and the results are averaged. That
 * gives a tight dark contact, an outline that matches the product, and softening that grows with height.
 * Glass lets light through and tints it, more at the walls than in the middle.
 *
 * Moving parts show a quick version each frame; once still, it refines to the final quality.
 */

const QUICK_SAMPLES = 32;
/** Below about 20 frames a second the work per frame drops to a quarter. */
const SLOW_FRAME = 0.05;
const FINAL_SAMPLES = 512;
const SAMPLES_PER_FRAME = 16;
/** Samples after which the final shadow is smoother than the quick one. */
const SWAP_AT = 96;
const QUICK_RESOLUTION = 512;
const FINAL_RESOLUTION = 1024;
const SOFT_RESOLUTION = 256;
/** Reach of the blur for the faint outer shadow, as a share of the shadow's area. */
const SOFT_REACH = 0.026;

/** Evenly spread points in the unit square (Halton sequence). */
function halton(i: number, base: number): number {
  let f = 1;
  let r = 0;
  for (let n = i + 1; n > 0; n = Math.floor(n / base)) {
    f /= base;
    r += f * (n % base);
  }
  return r;
}

const UP = new THREE.Vector3(0, 1, 0);

/** Direction towards sample `i` of the lights: some from the key light, the others from the bright room. */
function lightDirection(i: number, { size, share }: LightSetup, turn: number, out: THREE.Vector3): THREE.Vector3 {
  const keys = Math.floor(i * share);
  if (Math.floor((i + 1) * share) > keys) {
    const side = new THREE.Vector3(KEY_LIGHT.z, 0, -KEY_LIGHT.x).normalize();
    const up = new THREE.Vector3().crossVectors(KEY_LIGHT, side);
    const r = Math.sqrt(halton(keys, 2)) * size;
    const b = halton(keys, 3) * Math.PI * 2;
    out.copy(KEY_LIGHT).addScaledVector(side, Math.cos(b) * r).addScaledVector(up, Math.sin(b) * r).normalize();
    return out.applyAxisAngle(UP, turn);
  }
  // Cosine-weighted dome; light from near the horizon hardly reaches a floor.
  const n = i - keys;
  const r = Math.sqrt(halton(n, 2)) * 0.97;
  const b = halton(n, 3) * Math.PI * 2;
  return out.set(Math.cos(b) * r, Math.sqrt(1 - r * r), Math.sin(b) * r);
}

const PROJECT_VERTEX = /* glsl */ `
  uniform vec3 uLight;
  uniform vec4 uArea; // centre x, centre z, half size, floor height
  uniform vec2 uJitter;
  uniform float uFloor;
  varying vec3 vNormalW;
  void main() {
    vec4 p = modelMatrix * vec4(position, 1.0);
    vNormalW = mat3(modelMatrix) * normal;
    float y = max(p.y - uFloor, 0.0);
    vec2 hit = p.xz - uLight.xz / uLight.y * y;
    gl_Position = vec4((hit - uArea.xy) / uArea.z + uJitter, 0.0, 1.0);
  }`;

const PROJECT_FRAGMENT = /* glsl */ `
  uniform vec3 uLight;
  uniform vec3 uPass; // light let through by one wall, facing the light
  varying vec3 vNormalW;
  void main() {
    vec3 pass = uPass;
    if (pass.r + pass.g + pass.b > 0.0) {
      // The path through a wall gets longer as it turns away from the light.
      float facing = abs(dot(normalize(vNormalW), uLight));
      pass = pow(pass, vec3(min(1.0 / max(facing, 0.12), 6.0)));
    }
    gl_FragColor = vec4(pass, 1.0);
  }`;

const SCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

const BLUR_FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec2 uStep;
  varying vec2 vUv;
  void main() {
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = -14; i <= 14; i++) {
      float x = float(i) / 14.0;
      float w = exp(-4.0 * x * x);
      sum += texture2D(uMap, vUv + uStep * x).rgb * w;
      total += w;
    }
    gl_FragColor = vec4(sum / total, 1.0);
  }`;

const PLANE_VERTEX = /* glsl */ `
  uniform mat4 uToSet;
  varying vec2 vUv;
  varying vec3 vSetP;
  void main() {
    vUv = uv;
    vSetP = (uToSet * modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const PLANE_FRAGMENT = /* glsl */ `
  uniform float uEdge;
  uniform sampler2D uSum;
  uniform sampler2D uSoft;
  uniform float uScale;
  uniform float uStrength;
  uniform float uClip;
  uniform float uSquare;
  uniform vec3 uTint;
  uniform float uTexel;
  uniform float uCrisp;
  uniform float uInRoom;
  uniform vec3 uBounce;
  varying vec3 vSetP;
  ${ROOM_LIGHT_GLSL}
  varying vec2 vUv;
  void main() {
    if (vSetP.z > uEdge) discard; // past the edge of the table
    // The projection looks down on the floor, so v runs against world z.
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    vec3 light = texture2D(uSum, uv).rgb * uScale;
    light = light * 2.0 + (texture2D(uSum, uv + vec2(uTexel, 0.0)).rgb + texture2D(uSum, uv - vec2(uTexel, 0.0)).rgb
      + texture2D(uSum, uv + vec2(0.0, uTexel)).rgb + texture2D(uSum, uv - vec2(0.0, uTexel)).rgb) * uScale;
    light /= 6.0;
    // Far from the contact the shadow is faint and very soft; the blurred copy hides the outlines of the
    // single light directions it is made of. Closer in, the darker of the two keeps the falloff even.
    vec3 soft = texture2D(uSoft, uv).rgb * uScale;
    light = uCrisp > 0.5
      ? mix(light, soft, smoothstep(0.55, 0.85, light.g))
      : mix(min(light, soft), soft, smoothstep(0.5, 0.8, light.g));
    // What light is left in the shadow has bounced off the colored surfaces around.
    light *= mix(uBounce, vec3(1.0), clamp(light, 0.0, 1.0));
    // The averages are amounts of light, but the plane is blended in display values, where half the light still
    // looks bright. In the sun a touch darker than exact, to ground the product.
    light = pow(clamp(light, 0.0, 1.0), vec3(mix(0.46, 0.56, uCrisp)));
    // Where no sun falls, there is only the soft light of the room left to hold back.
    float sunny = mix(1.0, mix(0.5, 1.0, smoothstep(0.5, 1.0, roomLight(vSetP).g)), uInRoom);
    float r = length(vUv - 0.5) * 2.0;
    vec2 side = abs(vUv - 0.5) * 2.0;
    float edge = mix(r, max(side.x, side.y), uSquare);
    float fade = (1.0 - smoothstep(0.7, 1.0, r)) * (1.0 - smoothstep(uClip - 0.01, uClip, edge));
    vec3 dark = (1.0 - light) * uStrength * sunny * fade;
    // Dither, so the long soft falloff doesn't show steps.
    dark = max(dark + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0 * step(0.002, dark.g), 0.0);
    // Expressed as a color over the background, so transparent exports keep a real shadow.
    float alpha = max(dark.r, max(dark.g, dark.b));
    // Premultiplied.
    gl_FragColor = vec4((alpha - dark) + uTint * alpha, alpha);
  }`;

/** How much light one wall of this material lets through; null when it casts no shadow of its own. */
function lightThrough(material: THREE.Material): THREE.Color | null {
  const m = material as THREE.MeshPhysicalMaterial;
  if (!m.visible) return null;
  if (!m.transparent) return new THREE.Color(0, 0, 0);
  // See-through prints lie on a surface that already blocks the light.
  if (m.map) return null;
  const white = new THREE.Color(1, 1, 1);
  return white.lerp(m.color.clone().multiplyScalar(0.85), Math.min(0.16 + m.opacity * 0.9, 0.95));
}

/** One average in the making: `mask` holds the current light direction, `sum` all of them so far. */
class Accumulator {
  readonly mask: THREE.WebGLRenderTarget;
  readonly sum: THREE.WebGLRenderTarget;
  count = 0;

  constructor(readonly resolution: number) {
    const flat = { depthBuffer: false, stencilBuffer: false, generateMipmaps: false };
    this.mask = new THREE.WebGLRenderTarget(resolution, resolution, flat);
    this.sum = new THREE.WebGLRenderTarget(resolution, resolution, { ...flat, type: THREE.HalfFloatType });
  }

  /** Scale from the stored sum to 0..1 light. */
  get scale(): number {
    return 512 / Math.max(this.count, 1);
  }

  dispose() {
    this.mask.dispose();
    this.sum.dispose();
  }
}

const SOFT_OPTIONS = { depthBuffer: false, stencilBuffer: false, generateMipmaps: false, type: THREE.HalfFloatType };

export class ShadowBaker {
  readonly quick: Accumulator;
  readonly final: Accumulator;
  /** A blurred copy of whichever average is shown. */
  readonly soft = new THREE.WebGLRenderTarget(SOFT_RESOLUTION, SOFT_RESOLUTION, SOFT_OPTIONS);
  private readonly half = new THREE.WebGLRenderTarget(SOFT_RESOLUTION, SOFT_RESOLUTION, SOFT_OPTIONS);
  private readonly blurMaterial = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: null as THREE.Texture | null }, uStep: { value: new THREE.Vector2() } },
    vertexShader: SCREEN_VERTEX,
    fragmentShader: BLUR_FRAGMENT,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly screen: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly screenScene = new THREE.Scene();
  private readonly shared = {
    uLight: { value: new THREE.Vector3() },
    uArea: { value: new THREE.Vector4() },
    uJitter: { value: new THREE.Vector2() },
    uFloor: { value: 0 },
  };
  private materials: THREE.ShaderMaterial[] = [];
  private signature = '';
  private light = STUDIO_LIGHT;
  private turn = 0;

  constructor(quickResolution = QUICK_RESOLUTION, finalResolution = FINAL_RESOLUTION) {
    this.quick = new Accumulator(quickResolution);
    this.final = new Accumulator(finalResolution);
    this.screen = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: { uMap: { value: this.quick.mask.texture }, uWeight: { value: 1 / 512 } },
        vertexShader: SCREEN_VERTEX,
        fragmentShader: `uniform sampler2D uMap; uniform float uWeight; varying vec2 vUv;
          void main() { gl_FragColor = vec4(texture2D(uMap, vUv).rgb * uWeight, 1.0); }`,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.screen.frustumCulled = false;
    this.screenScene.add(this.screen);
  }

  /** Copies the model's shapes. Returns true when anything changed since the last call. */
  sync(roots: THREE.Object3D[], area: THREE.Vector4, light: LightSetup, turn: number): boolean {
    this.light = light;
    this.turn = turn;
    for (const root of roots) root.updateWorldMatrix(true, true);
    const parts: { mesh: THREE.Mesh; passes: (THREE.Color | null)[] }[] = [];
    let signature = [...area.toArray(), light.size, light.share, turn].map((v) => v.toFixed(3)).join();
    const add = (o: THREE.Object3D) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.noFloorShadow) return;
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const passes = list.map(lightThrough);
      parts.push({ mesh, passes });
      signature += `|${mesh.geometry.id}${passes.map((p) => p?.getHexString() ?? '-').join()}`;
      for (const e of mesh.matrixWorld.elements) signature += e.toFixed(4);
    };
    for (const root of roots) root.traverseVisible(add);
    if (signature === this.signature) return false;
    this.signature = signature;
    this.shared.uArea.value.copy(area);
    this.shared.uFloor.value = area.w;

    this.scene.clear();
    this.materials.forEach((m) => m.dispose());
    this.materials = [];
    const hidden = this.material(null);
    for (const { mesh, passes } of parts) {
      if (passes.every((p) => !p)) continue;
      const mats = passes.map((p) => (p ? this.material(p) : hidden));
      const copy = new THREE.Mesh(mesh.geometry, Array.isArray(mesh.material) ? mats : mats[0]);
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(mesh.matrixWorld);
      copy.frustumCulled = false;
      this.scene.add(copy);
    }
    return true;
  }

  private material(pass: THREE.Color | null): THREE.ShaderMaterial {
    const m = new THREE.ShaderMaterial({
      uniforms: { ...this.shared, uPass: { value: pass ?? new THREE.Color(1, 1, 1) } },
      vertexShader: PROJECT_VERTEX,
      fragmentShader: PROJECT_FRAGMENT,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      // Multiplies the light that is left after each wall.
      blending: THREE.CustomBlending,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.SrcColorFactor,
      toneMapped: false,
      visible: pass !== null,
    });
    this.materials.push(m);
    return m;
  }

  /** Adds `samples` light directions; a count of 0 starts over. */
  bake(gl: THREE.WebGLRenderer, into: Accumulator, samples: number) {
    const target = gl.getRenderTarget();
    const color = gl.getClearColor(new THREE.Color());
    const alpha = gl.getClearAlpha();
    const autoClear = gl.autoClear;
    gl.autoClear = false;
    this.screen.material.uniforms.uMap.value = into.mask.texture;
    if (into.count === 0) {
      gl.setRenderTarget(into.sum);
      gl.setClearColor(0x000000, 0);
      gl.clear();
    }
    gl.setClearColor(0xffffff, 1);
    for (let i = 0; i < samples; i++) {
      const n = into.count++;
      lightDirection(n, this.light, this.turn, this.shared.uLight.value);
      this.shared.uJitter.value.set((halton(n, 7) - 0.5) * 2, (halton(n, 11) - 0.5) * 2).divideScalar(into.resolution);
      gl.setRenderTarget(into.mask);
      gl.clear();
      gl.render(this.scene, this.camera);
      gl.setRenderTarget(into.sum);
      gl.render(this.screenScene, this.camera);
    }
    gl.setRenderTarget(target);
    gl.setClearColor(color, alpha);
    gl.autoClear = autoClear;
  }

  /** Refreshes the blurred copy from `from`. */
  blur(gl: THREE.WebGLRenderer, from: Accumulator) {
    const target = gl.getRenderTarget();
    const { uMap, uStep } = this.blurMaterial.uniforms;
    const accumulate = this.screen.material;
    this.screen.material = this.blurMaterial;
    uMap.value = from.sum.texture;
    uStep.value.set(SOFT_REACH, 0);
    gl.setRenderTarget(this.half);
    gl.render(this.screenScene, this.camera);
    uMap.value = this.half.texture;
    uStep.value.set(0, SOFT_REACH);
    gl.setRenderTarget(this.soft);
    gl.render(this.screenScene, this.camera);
    this.screen.material = accumulate;
    gl.setRenderTarget(target);
  }

  dispose() {
    this.soft.dispose();
    this.half.dispose();
    this.blurMaterial.dispose();
    this.quick.dispose();
    this.final.dispose();
    this.materials.forEach((m) => m.dispose());
    this.screen.geometry.dispose();
    this.screen.material.dispose();
  }
}

/** Draws a baked shadow on a plane. */
export function shadowMaterial(baker: ShadowBaker): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSum: { value: baker.quick.sum.texture },
      uSoft: { value: baker.soft.texture },
      uScale: { value: 1 },
      uStrength: { value: 0.8 },
      uClip: { value: 2 },
      uSquare: { value: 0 },
      uTint: { value: NEUTRAL_TINT.clone() },
      uTexel: { value: 1 / baker.quick.resolution },
      uCrisp: { value: 0 },
      uInRoom: { value: 0 },
      uBounce: { value: new THREE.Color(1, 1, 1) },
      uFloorLight: { value: null as THREE.Texture | null },
      uToSet: { value: new THREE.Matrix4() },
      uEdge: { value: 1e6 },
    },
    vertexShader: PLANE_VERTEX,
    fragmentShader: PLANE_FRAGMENT,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    toneMapped: false,
  });
}

const WHITE = new THREE.Color(1, 1, 1);
/** Shadows in a bright room are never pure black. */
const NEUTRAL_TINT = new THREE.Color(0.055, 0.05, 0.06);

/** Fits the shadow to the surface it falls on and the light there. */
export function setSurroundings(material: THREE.ShaderMaterial, light: LightSetup, tint?: THREE.Color, room?: RoomLight) {
  const u = material.uniforms;
  // The plane is drawn in display values, where a surface in half its light keeps about this much of its color.
  if (tint) u.uTint.value.copy(tint).convertLinearToSRGB().multiplyScalar(0.12);
  else u.uTint.value.copy(NEUTRAL_TINT);
  u.uBounce.value.setRGB(1, 1, 1);
  if (tint) u.uBounce.value.copy(tint).multiplyScalar(1 / Math.max(tint.r, tint.g, tint.b, 0.001)).lerp(WHITE, 0.35);
  u.uCrisp.value = light.size < 0.2 ? 1 : 0;
  u.uInRoom.value = room ? 1 : 0;
  u.uFloorLight.value = room?.map ?? null;
  if (room) u.uToSet.value = room.toSet;
  u.uEdge.value = room?.edge ?? 1e6;
}

/** Room for the footprint plus the shadow thrown by the height: centre x, centre z, half size, floor. */
export function shadowArea(bounds: THREE.Box3, floorY: number): THREE.Vector4 {
  const c = bounds.getCenter(new THREE.Vector3());
  const s = bounds.getSize(new THREE.Vector3());
  return new THREE.Vector4(c.x, c.z, Math.hypot(s.x, s.z) / 2 + s.y * 1.55, floorY);
}

export interface FloorShadowHandle {
  /** Finishes the shadow at final quality right away, for a still export. */
  finish: () => void;
}

export default function FloorShadow({
  target,
  also,
  bounds,
  strength,
  clipRadius,
  clipSquare = false,
  tint,
  light = STUDIO_LIGHT,
  room,
  lightTurn,
  shadesItself = false,
  floorY = 0,
  onReady,
}: {
  /** The model that casts the shadow. */
  target: RefObject<THREE.Object3D | null>;
  /** Other objects that cast on the same floor. */
  also?: RefObject<THREE.Object3D | null>;
  bounds: THREE.Box3;
  /** 0..1 darkness where no light arrives. */
  strength: number;
  /** Radius of the surface the model stands on, when it is not an endless floor. */
  clipRadius?: number;
  clipSquare?: boolean;
  /** Color of the surface, which its own bounced light gives to the shadow. */
  tint?: THREE.Color;
  light?: LightSetup;
  /** Set inside a room, whose own light and shade the shadow has to respect. */
  room?: RoomLight;
  /** How far the light has turned around the product, in radians. */
  lightTurn: RefObject<number>;
  /** The target also has shadows on its own surfaces, which are redrawn when it changes. */
  shadesItself?: boolean;
  /** Height of the surface that receives the shadow. */
  floorY?: number;
  /** Receives the handle on mount; returns the clean-up. */
  onReady: (handle: FloorShadowHandle) => () => void;
}) {
  const gl = useThree((s) => s.gl);
  const baker = useMemo(() => new ShadowBaker(), []);
  useEffect(() => () => baker.dispose(), [baker]);

  const area = useMemo(() => shadowArea(bounds, floorY), [bounds, floorY]);

  const material = useMemo(
    () => shadowMaterial(baker),
    [baker],
  );
  useEffect(() => () => material.dispose(), [material]);
  material.uniforms.uStrength.value = strength;
  material.uniforms.uSquare.value = clipSquare ? 1 : 0;
  setSurroundings(material, light, tint, room);
  material.uniforms.uClip.value = clipRadius ? clipRadius / area.z : 2;

  const step = useRef((_finish: boolean, _slow?: boolean) => {});
  step.current = (finish, slow = false) => {
    if (!target.current) return;
    const { quick, final } = baker;
    const changed = baker.sync(also?.current ? [target.current, also.current] : [target.current], area, light, lightTurn.current ?? 0);
    if (changed) {
      quick.count = final.count = 0;
      baker.bake(gl, quick, slow ? QUICK_SAMPLES / 4 : QUICK_SAMPLES);
      // The shadows on the model itself only need redrawing at the same moments.
      if (shadesItself) gl.shadowMap.needsUpdate = true;
    }
    const left = FINAL_SAMPLES - final.count;
    if (left > 0 && (finish || !changed)) baker.bake(gl, final, finish ? left : Math.min(left, slow ? SAMPLES_PER_FRAME / 4 : SAMPLES_PER_FRAME));
    const shown = final.count >= SWAP_AT ? final : quick;
    if (changed || left > 0) baker.blur(gl, shown);
    material.uniforms.uSum.value = shown.sum.texture;
    material.uniforms.uScale.value = shown.scale;
    material.uniforms.uTexel.value = 1 / shown.resolution;
  };
  useFrame((_, delta) => step.current(false, delta > SLOW_FRAME));
  useEffect(() => {
    gl.shadowMap.autoUpdate = false;
    return () => {
      gl.shadowMap.autoUpdate = true;
    };
  }, [gl]);
  useEffect(() => onReady({ finish: () => step.current(true) }), [onReady]);

  return (
    <mesh position={[area.x, floorY + 0.0008, area.y]} rotation={[-Math.PI / 2, 0, 0]} scale={area.z * 2} material={material} renderOrder={-1}>
      <planeGeometry />
    </mesh>
  );
}
