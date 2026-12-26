import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { KEY_LIGHT, STUDIO_LIGHT, SUN_LIGHT, type LightSetup } from './light';
import { FLOOR_EDGE, FLOOR_LIGHT, SURFACES, loadRoom, loadSurface, type RoomAssets, type SurfaceAssets, type SurfaceId } from './rooms';
import { Random, type Paint, type Piece, type PodiumStyle, type StudioSet } from './studioSets';

/** Turns a StudioSet into three.js objects. Used by the viewport and by the small previews alike. */

/* ------------------------------------------------------------------ */
/* Geometry                                                           */
/* ------------------------------------------------------------------ */

/** One colored part, ready to be merged with others into a single mesh. */
function part(geometry: THREE.BufferGeometry, color: string, matrix?: THREE.Matrix4): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  if (g !== geometry) geometry.dispose();
  for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  g.clearGroups();
  if (matrix) g.applyMatrix4(matrix);
  const c = new THREE.Color(color);
  const count = g.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) c.toArray(colors, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return g;
}

const at = (x: number, y: number, z: number, scale = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale));

/** Upright cylinder or cone standing on y = 0, with rounded edges. */
function roundCylinder(bottom: number, top: number, height: number, bevel: number, segments = 96): THREE.BufferGeometry {
  const b = Math.min(bevel, height / 2, bottom, Math.max(top, bevel));
  const profile: THREE.Vector2[] = [new THREE.Vector2(0, 0)];
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * (Math.PI / 2);
    profile.push(new THREE.Vector2(bottom - b + Math.sin(a) * b, b - Math.cos(a) * b));
  }
  const inner = Math.max(top - b, 0);
  for (let i = 0; i <= 8; i++) {
    const a = (i / 8) * (Math.PI / 2);
    profile.push(new THREE.Vector2(inner + Math.cos(a) * Math.min(b, top), height - b + Math.sin(a) * b));
  }
  profile.push(new THREE.Vector2(0, height));
  return new THREE.LatheGeometry(profile, segments);
}

function roundBox(w: number, h: number, d: number, bevel: number): THREE.BufferGeometry {
  return new RoundedBoxGeometry(w, h, d, 5, Math.min(bevel, w / 2.01, h / 2.01, d / 2.01)).translate(0, h / 2, 0);
}

function stone(size: number, r: Random): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 48, 32);
  const pos = g.attributes.position;
  const waves = Array.from({ length: 5 }, () => ({
    dir: new THREE.Vector3(r.range(-1, 1), r.range(-1, 1), r.range(-1, 1)).multiplyScalar(1.9),
    phase: r.range(0, 6.28),
  }));
  const squash = r.range(0.5, 0.68);
  const long = r.range(0.75, 0.95);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    let k = 1;
    for (const w of waves) k += Math.sin(v.dot(w.dir) + w.phase) * 0.045;
    v.multiplyScalar(k * size);
    pos.setXYZ(i, v.x, v.y * squash, v.z * long);
  }
  g.computeVertexNormals();
  // The seam of the sphere has doubled points; give both the same normal so it doesn't show.
  const n = g.attributes.normal;
  for (let row = 0; row <= 32; row++) {
    const a = row * 49;
    const b = a + 48;
    v.set(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(b, v.x, v.y, v.z);
  }
  g.computeBoundingBox();
  return g.translate(0, -g.boundingBox!.min.y - size * 0.02, 0);
}

/** A leaf along +y with a slight fold and bend, one unit long. */
function leaf(): THREE.BufferGeometry {
  const rows = 8;
  const positions: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const w = Math.sin(Math.PI * Math.pow(t, 0.8)) * 0.24;
    const bend = t * t * 0.22;
    positions.push(-w, t, bend + w * 0.35, 0, t, bend, w, t, bend + w * 0.35);
    if (i < rows) {
      const a = i * 3;
      index.push(a, a + 1, a + 3, a + 1, a + 4, a + 3, a + 1, a + 2, a + 4, a + 2, a + 5, a + 4);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function vaseWithBranches(size: number, height: number, color: string, leafColor: string, r: Random): THREE.BufferGeometry {
  const vaseH = size * 2.7;
  const outline: [number, number][] = [[0, 0], [0.5, 0], [0.62, 0.03], [0.86, 0.2], [1, 0.42], [0.9, 0.64], [0.56, 0.82], [0.4, 0.92], [0.46, 1], [0.38, 0.995], [0.3, 0.9]];
  const curve = new THREE.SplineCurve(outline.map(([x, y]) => new THREE.Vector2(x * size, y * vaseH)));
  const parts = [part(new THREE.LatheGeometry(curve.getPoints(60).map((v) => new THREE.Vector2(Math.max(v.x, 0), v.y)), 64), color)];
  const up = new THREE.Vector3(0, 1, 0);
  const stems = 3;
  for (let s = 0; s < stems; s++) {
    const heading = (s / stems) * Math.PI * 2 + r.range(-0.5, 0.5);
    const lean = r.range(0.22, 0.5) * height * 0.62;
    const tip = height * r.range(0.8, 1);
    const path = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(0, vaseH * 0.7, 0),
      new THREE.Vector3(Math.cos(heading) * lean * 0.15, vaseH + (tip - vaseH) * 0.55, Math.sin(heading) * lean * 0.15),
      new THREE.Vector3(Math.cos(heading) * lean, tip, Math.sin(heading) * lean),
    );
    parts.push(part(new THREE.TubeGeometry(path, 20, size * 0.035, 6), leafColor));
    const leaves = 13;
    for (let i = 0; i < leaves; i++) {
      const t = 0.42 + (i / (leaves - 1)) * 0.58;
      const point = path.getPoint(t);
      const tangent = path.getTangent(t);
      const turn = i * 2.4 + s;
      const out = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn)).addScaledVector(tangent, 0.75).normalize();
      if (i === leaves - 1) out.copy(tangent);
      const q = new THREE.Quaternion().setFromUnitVectors(up, out);
      const length = size * r.range(1.05, 1.45) * (1.1 - t * 0.35);
      const shade = `#${new THREE.Color(leafColor).multiplyScalar(r.range(0.82, 1.15)).getHexString()}`;
      parts.push(part(leaf(), shade, new THREE.Matrix4().compose(point, q, new THREE.Vector3(length, length, length))));
    }
  }
  return merged(parts);
}

function pieceGeometry(piece: Piece): THREE.BufferGeometry {
  const { shape, size } = piece;
  const color = piece.paint.color ?? '#ffffff';
  const height = piece.height ?? size * 2;
  const r = new Random(piece.seed ?? 1);
  const one = (g: THREE.BufferGeometry) => merged([part(g, color)]);
  switch (shape) {
    case 'ball':
      return one(new THREE.SphereGeometry(size, 64, 48).translate(0, size, 0));
    case 'cylinder':
      return one(roundCylinder(size, size, height, size * 0.14));
    case 'cube':
      return one(roundBox(size * 1.8, height, size * 1.8, size * 0.16));
    case 'cone':
      return one(roundCylinder(size, size * 0.12, height, size * 0.12));
    case 'ring':
      return one(new THREE.TorusGeometry(size * 0.74, size * 0.26, 32, 96).translate(0, size, 0));
    case 'dome':
      return one(new THREE.SphereGeometry(size, 64, 32, 0, Math.PI * 2, 0, Math.PI / 2));
    case 'stone':
      return one(stone(size, r));
    case 'cairn': {
      const parts: THREE.BufferGeometry[] = [];
      let y = 0;
      for (const k of [1, 0.72, 0.46]) {
        const g = stone(size * k, r);
        g.computeBoundingBox();
        const top = g.boundingBox!.max.y;
        parts.push(part(g, color, at(r.range(-0.08, 0.08) * size, y, r.range(-0.08, 0.08) * size)));
        y += top * 0.95;
      }
      return merged(parts);
    }
    case 'stairs':
      return merged([0, 1, 2].map((i) => part(roundBox(size * 1.7, (height * (i + 1)) / 3, size * 0.7, size * 0.07), color, at(0, 0, size * 0.62 * (1 - i)))));
    case 'branch':
      return vaseWithBranches(size, height, color, piece.leaf ?? color, r);
    case 'pearls':
      return merged(
        [[0, 0, 1], [2.3, 0.5, 0.7], [1, -1.9, 0.5], [-2, 0.8, 0.6]].map(([x, z, k]) =>
          part(new THREE.SphereGeometry(size * k, 40, 28), color, at(x * size, size * k, z * size)),
        ),
      );
    case 'pillar': {
      const g = new THREE.CylinderGeometry(size * 0.84, size * 0.84, height, 192, 1, true).translate(0, height / 2, 0);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const k = 1 - Math.pow(Math.abs(Math.sin(Math.atan2(pos.getZ(i), pos.getX(i)) * 8)), 0.8) * 0.07;
        pos.setX(i, pos.getX(i) * k);
        pos.setZ(i, pos.getZ(i) * k);
      }
      g.computeVertexNormals();
      const cap = size * 0.24;
      return merged([
        part(g, color),
        part(roundCylinder(size, size, cap, cap * 0.35), color),
        part(roundCylinder(size, size, cap, cap * 0.35), color, at(0, height - cap, 0)),
      ]);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Podium                                                             */
/* ------------------------------------------------------------------ */

export interface PodiumSize {
  /** Half the width of the surface the product stands on. */
  radius: number;
  /** How far the whole podium reaches from its centre. */
  outer: number;
  height: number;
  square: boolean;
}

export function podiumSize(style: PodiumStyle, bounds: THREE.Box3): PodiumSize {
  const { radius: r, footprint } = productSize(bounds);
  const top = Math.max(footprint, r * 0.62);
  switch (style) {
    case 'none':
      return { radius: 0, outer: footprint, height: 0, square: false };
    case 'disc':
      return { radius: top, outer: top, height: r * 0.24, square: false };
    case 'steps':
      return { radius: top, outer: top * 1.32, height: r * 0.34, square: false };
    case 'block':
      return { radius: top * 0.92, outer: top * 1.25, height: r * 0.3, square: true };
    case 'column':
      return { radius: top * 0.92, outer: top * 0.98, height: r * 0.85, square: false };
  }
}

/** Radius of the product's bounding sphere, and the podium radius that holds all of its footprint. */
function productSize(bounds: THREE.Box3) {
  const radius = Math.max(bounds.getBoundingSphere(new THREE.Sphere()).radius, 0.05);
  const w = Math.max(-bounds.min.x, bounds.max.x) * 2;
  const d = Math.max(-bounds.min.z, bounds.max.z) * 2;
  return { radius, footprint: Math.max(Math.max(w, d) * 0.62, Math.hypot(w, d) * 0.57) };
}

function podiumGeometry(style: PodiumStyle, size: PodiumSize, color: string, r: number): THREE.BufferGeometry | null {
  const { radius, height } = size;
  const bevel = Math.min(r * 0.035, height * 0.3);
  switch (style) {
    case 'none':
      return null;
    case 'disc':
      return merged([part(roundCylinder(radius, radius, height, bevel, 160), color)]);
    case 'steps':
      return merged([
        part(roundCylinder(size.outer, size.outer, height * 0.5, bevel, 160), color),
        part(roundCylinder(radius, radius, height * 0.6, bevel, 160), color, at(0, height * 0.4, 0)),
      ]);
    case 'block':
      return merged([part(roundBox(radius * 2, height, radius * 2, bevel), color)]);
    case 'column':
      return merged([
        part(roundCylinder(radius * 0.86, radius * 0.86, height, bevel, 128), color),
        part(roundCylinder(size.outer, size.outer, r * 0.12, bevel, 160), color, at(0, height - r * 0.12, 0)),
      ]);
  }
}

/* ------------------------------------------------------------------ */
/* Shaders                                                            */
/* ------------------------------------------------------------------ */

const vec = (v: THREE.Vector3) => `vec3(${v.toArray().map((n) => n.toFixed(5)).join()})`;

/** Light on a point of the set, read from the floor's light picture along the sun's direction. */
export const ROOM_LIGHT_GLSL = /* glsl */ `
  uniform sampler2D uFloorLight;
  vec3 roomLight(vec3 p) {
    vec2 q = p.xz - ${vec(KEY_LIGHT)}.xz * max(p.y, 0.0) / ${KEY_LIGHT.y.toFixed(5)};
    vec2 uv = (q - vec2(${FLOOR_LIGHT[0].toFixed(1)}, ${FLOOR_LIGHT[3].toFixed(1)})) / vec2(${(FLOOR_LIGHT[1] - FLOOR_LIGHT[0]).toFixed(1)}, ${(FLOOR_LIGHT[2] - FLOOR_LIGHT[3]).toFixed(1)});
    return texture2D(uFloorLight, clamp(uv, 0.002, 0.998)).rgb * 2.0;
  }`;

/** A surface laid onto any shape from its three sides. */
const SURFACE_GLSL = /* glsl */ `
  uniform sampler2D uSurface;
  uniform float uTile;
  uniform float uGrain;
  uniform vec3 uGain;
  uniform vec3 uMean;
  uniform float uCalm;
  vec3 surfaceColor(vec3 p, vec3 n) {
    vec3 w = pow(abs(n), vec3(6.0));
    w /= w.x + w.y + w.z;
    vec2 zy = mix(p.zy, p.yz, uGrain);
    vec2 xy = mix(p.xy, p.yx, uGrain);
    vec3 c = texture2D(uSurface, p.xz / uTile).rgb * w.y + texture2D(uSurface, zy / uTile + 0.31).rgb * w.x + texture2D(uSurface, xy / uTile + 0.17).rgb * w.z;
    return mix(c, uMean, uCalm) * uGain;
  }
  // Bright tops level off gently instead of turning flat white.
  vec3 shoulder(vec3 c) {
    return min(c, 0.72) + 0.24 * (1.0 - exp(-max(c - 0.72, 0.0) / 0.24));
  }`;

const ROOM_VERTEX = /* glsl */ `
  uniform mat4 uMirrorMatrix;
  varying vec3 vP;
  varying vec3 vN;
  varying vec2 vUv;
  varying vec4 vMirror;
  varying vec3 vToEye;
  void main() {
    vP = position;
    vN = normal;
    vUv = uv;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vMirror = uMirrorMatrix * w;
    vToEye = cameraPosition - w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const ROOM_FRAGMENT = /* glsl */ `
  uniform sampler2D uLight;
  uniform vec3 uBounce;
  uniform float uBrightness;
  uniform sampler2D uMirror;
  uniform float uGloss;
  varying vec3 vP;
  varying vec3 vN;
  varying vec2 vUv;
  varying vec4 vMirror;
  varying vec3 vToEye;
  ${SURFACE_GLSL}
  void main() {
    vec3 light = texture2D(uLight, clamp(vUv, 0.002, 0.998)).rgb * 2.0;
    // Light in the shade has bounced off the colored walls.
    light *= mix(uBounce, vec3(1.0), smoothstep(0.35, 0.95, light.g));
    vec3 color = surfaceColor(vP, normalize(vN)) * light;
    if (uGloss > 0.0) {
      float facing = clamp(normalize(vToEye).y, 0.0, 1.0);
      float fresnel = (0.04 + 0.96 * pow(1.0 - facing, 5.0)) * uGloss;
      vec2 uv = vMirror.xy / vMirror.w;
      // Fine wear spreads the reflection.
      float spread = 0.006 * (1.2 - uGloss);
      vec3 mirror = vec3(0.0);
      for (int i = 0; i < 6; i++) {
        float a = float(i) * 2.4;
        mirror += texture2D(uMirror, uv + vec2(cos(a), sin(a)) * spread * sqrt(float(i) / 5.0), 1.0 + (1.0 - uGloss) * 2.5).rgb;
      }
      color = mix(color, mirror / 6.0, fresnel);
    }
    gl_FragColor = vec4(shoulder(color * uBrightness), 1.0);
    #include <colorspace_fragment>
    // Fine grain hides the steps of an 8-bit gradient.
    vec3 grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233)) + vec3(0.0, 1.7, 3.1)) * 43758.5453);
    gl_FragColor.rgb += (grain - 0.5) / 128.0;
  }`;

/* ------------------------------------------------------------------ */
/* Reflection                                                         */
/* ------------------------------------------------------------------ */

const MIRROR_WIDTH = 1024;

/** The room and product seen from below the floor, for polished floors. After three's Reflector example. */
class FloorMirror {
  readonly target = new THREE.WebGLRenderTarget(MIRROR_WIDTH, MIRROR_WIDTH / 2, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  readonly matrix = new THREE.Matrix4();
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly plane = new THREE.Plane();
  private busy = false;

  render(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, floor: THREE.Mesh) {
    const height = floor.getWorldPosition(new THREE.Vector3()).y;
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    if (this.busy || eye.y <= height) return;
    const ahead = new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld).add(eye);
    const flip = (v: THREE.Vector3) => v.setY(2 * height - v.y);
    const mirrored = this.camera;
    mirrored.position.copy(flip(eye));
    mirrored.up.set(0, 1, 0).transformDirection(camera.matrixWorld).multiply(new THREE.Vector3(1, -1, 1));
    mirrored.lookAt(flip(ahead));
    mirrored.updateMatrixWorld();
    mirrored.projectionMatrix.copy(camera.projectionMatrix);
    this.matrix
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(mirrored.projectionMatrix)
      .multiply(mirrored.matrixWorldInverse);

    // Clip at the floor, so nothing below it shows.
    this.plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, height, 0)).applyMatrix4(mirrored.matrixWorldInverse);
    const clip = new THREE.Vector4(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const e = mirrored.projectionMatrix.elements;
    const q = new THREE.Vector4((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    e[2] = clip.x;
    e[6] = clip.y;
    e[10] = clip.z + 1;
    e[14] = clip.w;

    const before = gl.getRenderTarget();
    this.busy = true;
    floor.visible = false;
    gl.setRenderTarget(this.target);
    gl.clear();
    gl.render(scene, mirrored);
    gl.setRenderTarget(before);
    floor.visible = true;
    this.busy = false;
  }

  dispose() {
    this.target.dispose();
  }
}

/* ------------------------------------------------------------------ */
/* Assembly                                                           */
/* ------------------------------------------------------------------ */

export interface SetAssets {
  room: RoomAssets;
  surfaces: Map<SurfaceId, SurfaceAssets>;
}

/** Downloads what a set needs; everything is kept for the next set. */
export async function loadSet(set: StudioSet): Promise<SetAssets> {
  const ids = new Set<SurfaceId>(['plaster', set.wall.surface, set.floor.surface, set.podium.paint.surface, ...set.pieces.map((p) => p.paint.surface)]);
  const [room, ...surfaces] = await Promise.all([loadRoom(set.room), ...[...ids].map(loadSurface)]);
  return { room, surfaces: new Map([...ids].map((id, i) => [id, surfaces[i]])) };
}

export interface RoomLight {
  map: THREE.Texture;
  toSet: THREE.Matrix4;
  /** The floor ends here towards the viewer. */
  edge?: number;
}

export interface BuiltSet {
  /** Room and props; turns with the camera, and the light with it. */
  group: THREE.Group;
  /** Props, in the order of `set.pieces`. `userData.home` holds the place each was given. */
  pieces: THREE.Mesh[];
  /** Stays under the product. */
  podium: THREE.Mesh | null;
  size: PodiumSize;
  /** Product radius: the unit of the set. */
  unit: number;
  floorY: number;
  /** Space taken by podium and props, for the shadow on the floor. */
  bounds: THREE.Box3;
  /** Lets shadows know where the room is sunny. */
  roomLight: RoomLight;
  light: LightSetup;
  floorColor: THREE.Color;
  podiumColor: THREE.Color;
  setBrightness: (value: number) => void;
  /** Shifts a prop from its home, in set units; returns the shift after keeping it clear of the podium and wall. */
  movePiece: (index: number, x: number, z: number) => [number, number];
  /** Call after turning `group`, so the light on the podium follows. */
  updateTurn: () => void;
  dispose: () => void;
}

/** How far props may go back before they meet the walls. */
const BACK_LIMIT: Record<StudioSet['room'], number> = { studio: -2.6, window: -3.6, leaves: -3, arches: -3, steps: -1, curtain: -2.9, slats: -3.6, plinths: -0.9, table: -1.6 };

/** The triangles of a shape behind and in front of `z`, as two shapes sharing the same points. */
function splitByDepth(g: THREE.BufferGeometry, z: number): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const index = g.index!;
  const pos = g.attributes.position;
  const sides: [number[], number[]] = [[], []];
  for (let i = 0; i < index.count; i += 3) {
    const t = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    sides[pos.getZ(t[0]) + pos.getZ(t[1]) + pos.getZ(t[2]) > 3 * z ? 1 : 0].push(...t);
  }
  return sides.map((list) => {
    const part = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(g.attributes)) part.setAttribute(name, attribute);
    return part.setIndex(list);
  }) as [THREE.BufferGeometry, THREE.BufferGeometry];
}

export function buildSet(set: StudioSet, bounds: THREE.Box3, { room, surfaces }: SetAssets): BuiltSet {
  const { radius: unit } = productSize(bounds);
  const size = podiumSize(set.podium.style, bounds);
  const floorY = -size.height;
  const group = new THREE.Group();
  group.position.y = floorY;
  const trash: { dispose: () => void }[] = [];

  /** Shader inputs for a surface; painted ones keep only the light and dark of the picture. */
  const paintUniforms = (paint: Paint, color = paint.color) => {
    const s = surfaces.get(paint.surface)!;
    const gain = new THREE.Vector3(1, 1, 1);
    if (paint.color) gain.set(1 / s.mean.r, 1 / s.mean.g, 1 / s.mean.b);
    if (color) gain.multiply(new THREE.Vector3(...new THREE.Color(color).toArray()));
    return {
      uSurface: { value: s.map },
      uTile: { value: s.tile },
      uGrain: { value: s.grain ? 1 : 0 },
      uGain: { value: gain },
      uMean: { value: s.mean },
      uCalm: { value: paint.calm ?? 0 },
    };
  };
  const looks = (paint: Paint) => (paint.color ? new THREE.Color(paint.color) : surfaces.get(paint.surface)!.mean.clone());

  /* Room */
  const bounceColor = looks(set.floor).lerp(looks(set.wall), 0.5);
  bounceColor.multiplyScalar(1 / Math.max(bounceColor.r, bounceColor.g, bounceColor.b)).lerp(new THREE.Color(1, 1, 1), 0.55);
  const uBrightness = { value: 1 };
  const mirror = SURFACES[set.floor.surface].gloss > 0 ? new FloorMirror() : null;
  if (mirror) trash.push(mirror);
  const roomMaterial = (paint: Paint, light: THREE.Texture, gloss: number) => {
    const m = new THREE.ShaderMaterial({
      uniforms: {
        ...paintUniforms(paint),
        uLight: { value: light },
        uBounce: { value: bounceColor },
        uBrightness,
        uGloss: { value: gloss },
        uMirror: { value: gloss ? mirror!.target.texture : null },
        uMirrorMatrix: { value: gloss ? mirror!.matrix : new THREE.Matrix4() },
      },
      vertexShader: ROOM_VERTEX,
      fragmentShader: ROOM_FRAGMENT,
      side: THREE.DoubleSide,
    });
    trash.push(m);
    return m;
  };

  // The floor runs on past its light picture; the last pixels carry on to the edge.
  const [x0, x1, z0, z1] = FLOOR_LIGHT;
  const edge = FLOOR_EDGE[set.room];
  const floorGeometry =
    edge === undefined
      ? new THREE.PlaneGeometry(80, 46).rotateX(-Math.PI / 2).translate(0, 0, 17)
      : new THREE.PlaneGeometry(26, edge + 6).rotateX(-Math.PI / 2).translate(0, 0, (edge - 6) / 2);
  const fp = floorGeometry.attributes.position;
  floorGeometry.setAttribute(
    'uv',
    new THREE.Float32BufferAttribute(Array.from({ length: fp.count }, (_, i) => [(fp.getX(i) - x0) / (x1 - x0), (z1 - fp.getZ(i)) / (z1 - z0)]).flat(), 2),
  );
  trash.push(floorGeometry);
  const floor = new THREE.Mesh(floorGeometry, roomMaterial(set.floor, room.floorLight, mirror ? SURFACES[set.floor.surface].gloss : 0));
  floor.position.y = -0.003 * unit;
  if (mirror) {
    floor.onBeforeRender = (gl, scene, camera) => mirror.render(gl, scene as THREE.Scene, camera as THREE.PerspectiveCamera, floor);
  }
  const roomMeshes: THREE.Mesh[] = [floor];
  if (edge === undefined) roomMeshes.push(new THREE.Mesh(room.walls, roomMaterial(set.wall, room.wallLight, 0)));
  else {
    // The front of the table is made of the same stuff as its top.
    const [back, front] = splitByDepth(room.walls, 0);
    trash.push(back, front);
    roomMeshes.push(new THREE.Mesh(back, roomMaterial(set.wall, room.wallLight, 0)), new THREE.Mesh(front, roomMaterial(set.floor, room.wallLight, 0)));
  }
  for (const mesh of roomMeshes) {
    mesh.scale.setScalar(unit);
    mesh.renderOrder = -3;
    mesh.userData.noFloorShadow = true;
    group.add(mesh);
  }

  /* Props and podium are lit by the app's own lights, dimmed where the room is in shade */
  const uToSet = { value: new THREE.Matrix4() };
  const solidMaterial = (paint: Paint, shiny: boolean, scale: number) => {
    const s = surfaces.get(paint.surface)!;
    const m = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: shiny ? 0.42 : 0.88 - s.gloss * 0.45,
      clearcoat: shiny ? 0.7 : s.gloss > 0.5 ? 0.35 : 0,
      clearcoatRoughness: 0.18,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    m.onBeforeCompile = (shader) => {
      // The paint color sits in the vertices, so a vase and its leaves can share one material.
      Object.assign(shader.uniforms, paintUniforms(paint, undefined), { uToSet, uFloorLight: { value: room.floorLight }, uBounce: { value: bounceColor }, uLocal: { value: scale } });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform mat4 uToSet;\nuniform float uLocal;\nvarying vec3 vSetP;\nvarying vec3 vOwnP;\nvarying vec3 vOwnN;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvSetP = (uToSet * modelMatrix * vec4(transformed, 1.0)).xyz;\nvOwnP = transformed * uLocal;\nvOwnN = normal;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vSetP;\nvarying vec3 vOwnP;\nvarying vec3 vOwnN;\nuniform vec3 uBounce;\n${ROOM_LIGHT_GLSL}\n${SURFACE_GLSL}`)
        .replace('void main() {', 'void main() {\nif (vSetP.y < -0.004) discard; // sunk into the floor')
        .replace('#include <tonemapping_fragment>', 'gl_FragColor.rgb = shoulder(gl_FragColor.rgb);')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          diffuseColor.rgb *= surfaceColor(vOwnP, normalize(vOwnN));
          vec3 sun = roomLight(vSetP);
          diffuseColor.rgb *= mix(uBounce * 0.68, sun / max(sun.g, 0.01) * 1.02, smoothstep(0.45, 1.0, sun.g));
          // The floor holds back light near the ground, and gives some of its own color.
          diffuseColor.rgb *= mix(uBounce * 0.74, vec3(1.0), smoothstep(0.0, 0.5, vSetP.y));`,
        );
    };
    m.customProgramCacheKey = () => 'studio-set';
    trash.push(m);
    return m;
  };

  const pieces = set.pieces.map((piece, i) => {
    const geometry = pieceGeometry(piece);
    trash.push(geometry);
    const mesh = new THREE.Mesh(geometry, solidMaterial(piece.paint, piece.shiny ?? false, 1));
    mesh.scale.setScalar(unit);
    const a = THREE.MathUtils.degToRad(piece.angle);
    const reach = piece.shape === 'cube' || piece.shape === 'stairs' ? 1.25 : piece.shape === 'pearls' ? 3 : 1;
    const corner = size.square ? size.radius * Math.min(1 / Math.max(Math.abs(Math.sin(a)), Math.abs(Math.cos(a))), 1.36) : size.outer;
    const distance = corner + (piece.gap + piece.size * reach) * unit;
    mesh.position.set(Math.sin(a) * distance, 0, Math.max(-Math.cos(a) * distance, (BACK_LIMIT[set.room] + piece.size) * unit));
    mesh.rotation.y = -a * 0.35 + ((piece.seed ?? 0) % 7) * 0.08;
    mesh.userData = { index: i, home: mesh.position.clone(), reach: piece.size * unit };
    group.add(mesh);
    return mesh;
  });

  const movePiece = (index: number, x: number, z: number) => {
    const mesh = pieces[index];
    const home = mesh.userData.home as THREE.Vector3;
    const own = mesh.userData.reach / unit;
    x = THREE.MathUtils.clamp(x + home.x / unit, -4.5, 4.5);
    z = THREE.MathUtils.clamp(z + home.z / unit, Math.min(BACK_LIMIT[set.room] + own, home.z / unit), edge === undefined ? 4 : edge - own);
    // Slides around the podium instead of into it.
    const clear = size.outer / unit + own * 0.95;
    const d = Math.hypot(x, z);
    if (d < clear) {
      const k = clear / Math.max(d, 0.001);
      x *= k;
      z *= k;
    }
    mesh.position.x = x * unit;
    mesh.position.z = z * unit;
    return [x - home.x / unit, z - home.z / unit] as [number, number];
  };

  const podiumGeo = podiumGeometry(set.podium.style, size, set.podium.paint.color ?? '#ffffff', unit);
  if (podiumGeo) trash.push(podiumGeo);
  const podium = podiumGeo && new THREE.Mesh(podiumGeo, solidMaterial(set.podium.paint, false, 1 / unit));
  if (podium) podium.position.y = floorY;

  const reach = pieces.reduce((max, m) => Math.max(max, Math.hypot(m.position.x, m.position.z) + m.userData.reach), size.outer);
  const box = new THREE.Box3(new THREE.Vector3(-reach, floorY, -reach), new THREE.Vector3(reach, floorY + unit * 0.9, reach));

  const updateTurn = () => {
    group.updateMatrixWorld();
    uToSet.value.makeScale(1 / unit, 1 / unit, 1 / unit).multiply(group.matrixWorld.clone().invert());
  };
  updateTurn();

  return {
    group,
    pieces,
    podium,
    size,
    unit,
    floorY,
    bounds: box,
    roomLight: { map: room.floorLight, toSet: uToSet.value, edge },
    light: set.room === 'studio' ? STUDIO_LIGHT : SUN_LIGHT,
    floorColor: looks(set.floor),
    podiumColor: looks(set.podium.paint),
    setBrightness: (value) => void (uBrightness.value = value),
    movePiece,
    updateTurn,
    dispose: () => trash.forEach((t) => t.dispose()),
  };
}
