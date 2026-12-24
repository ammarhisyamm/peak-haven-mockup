import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { floorCanvas } from './backdrops';
import { KEY_LIGHT } from './light';
import { Random, type GoboId, type Piece, type PodiumStyle, type StudioSet } from './studioSets';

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

function archShape(half: number, height: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-half, 0);
  s.lineTo(-half, height - half);
  s.absarc(0, height - half, half, Math.PI, 0, true);
  s.lineTo(half, 0);
  s.closePath();
  return s;
}

function extrude(shape: THREE.Shape, depth: number, bevel: number): THREE.BufferGeometry {
  return new THREE.ExtrudeGeometry(shape, {
    depth: depth - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 5,
    curveSegments: 48,
  }).translate(0, 0, -depth / 2 + bevel);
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

/** Hanging cloth: soft vertical folds that vary along the wall. */
function curtain(half: number, height: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(half * 2, height, 420, 6).translate(0, height / 2, 0);
  const pos = g.attributes.position;
  const r = new Random(seed);
  const a = r.range(0, 6.28);
  const b = r.range(0, 6.28);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i) / height;
    const u = x * 5.2 + Math.sin(x * 1.3 + a) * 1.5 + Math.sin(x * 0.55 + b) * 1.1 + y * 0.25;
    const fold = Math.sin(u) * 0.11 + Math.sin(u * 2.1 + a) * 0.025;
    pos.setZ(i, fold * (1.1 - y * 0.2));
  }
  g.computeVertexNormals();
  return g;
}

function pieceGeometry(piece: Piece): THREE.BufferGeometry {
  const { shape, color, size } = piece;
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
      return vaseWithBranches(size, height, color, piece.accent ?? color, r);
    case 'cloud':
      return merged(
        [[0, 0.42, 0, 0.42], [-0.46, 0.3, 0.04, 0.3], [0.47, 0.32, -0.02, 0.32], [-0.2, 0.62, -0.05, 0.3], [0.24, 0.6, 0.05, 0.28], [0.05, 0.26, 0.24, 0.26], [-0.78, 0.19, 0.02, 0.19], [0.8, 0.2, 0.03, 0.2]].map(
          ([x, y, z, s]) => part(new THREE.SphereGeometry(s * size, 40, 28), color, at(x * size, y * size, z * size)),
        ),
      );
    case 'pearls':
      return merged(
        [[0, 0, 1], [2.3, 0.5, 0.7], [1, -1.9, 0.5], [-2, 0.8, 0.6]].map(([x, z, k]) =>
          part(new THREE.SphereGeometry(size * k, 40, 28), color, at(x * size, size * k, z * size)),
        ),
      );
    case 'arch':
      return one(extrude(archShape(size, height), 0.22, 0.035));
    case 'doorway': {
      // One outline around the opening, so both legs end cleanly on the floor.
      const inner = size * 0.7;
      const s = new THREE.Shape();
      s.moveTo(-size, 0);
      s.lineTo(-size, height - size);
      s.absarc(0, height - size, size, Math.PI, 0, true);
      s.lineTo(size, 0);
      s.lineTo(inner, 0);
      s.lineTo(inner, height - size);
      s.absarc(0, height - size, inner, 0, Math.PI, false);
      s.lineTo(-inner, 0);
      s.closePath();
      return one(extrude(s, 0.42, 0.035));
    }
    case 'disc':
      // Stands behind the podium with its centre at `height`; the lower part is hidden by the floor.
      return one(extrude(new THREE.Shape().absarc(0, 0, size, 0, Math.PI * 2, false) as unknown as THREE.Shape, 0.14, 0.035).translate(0, height, 0));
    case 'panel':
      return one(roundBox(size * 2, height, 0.16, 0.05));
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
    case 'curtain':
      return one(curtain(size, height, piece.seed ?? 1));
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
/* Light patterns                                                     */
/* ------------------------------------------------------------------ */

const goboCache = new Map<GoboId, THREE.Texture>();

/** Blurs a square grayscale image in place; blurring by hand because Safari has no canvas filters. */
function blurGray(px: Float32Array, n: number, radius: number) {
  const line = new Float32Array(n);
  for (let pass = 0; pass < 3; pass++) {
    for (const [step, stride] of [[1, n], [n, 1]]) {
      for (let row = 0; row < n; row++) {
        const o = row * stride;
        let sum = 0;
        const get = (i: number) => px[o + Math.min(Math.max(i, 0), n - 1) * step];
        for (let i = -radius; i <= radius; i++) sum += get(i);
        for (let i = 0; i < n; i++) {
          line[i] = sum / (radius * 2 + 1);
          sum += get(i + radius + 1) - get(i - radius);
        }
        for (let i = 0; i < n; i++) px[o + i * step] = line[i];
      }
    }
  }
}

/** The shape of the light falling into the set: white is lit. */
export function goboTexture(id: GoboId): THREE.Texture | null {
  if (id === 'none') return null;
  const hit = goboCache.get(id);
  if (hit) return hit;
  const n = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d')!;
  const r = new Random(7);
  ctx.fillStyle = id === 'leaves' ? '#fff' : '#000';
  ctx.fillRect(0, 0, n, n);
  if (id === 'window') {
    ctx.fillStyle = '#fff';
    for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) ctx.fillRect(92 + i * 112, 48 + j * 106, 100, 94);
  } else if (id === 'blinds') {
    ctx.fillStyle = '#fff';
    for (let j = 0; j < 13; j++) ctx.fillRect(70, 40 + j * 34, 372, 18);
  } else {
    // Palm fronds reaching in from the corners.
    ctx.fillStyle = '#000';
    const frond = (x: number, y: number, heading: number, length: number) => {
      const turn = r.range(-0.5, 0.5);
      for (let i = 4; i < 26; i++) {
        const t = i / 26;
        const a = heading + turn * t;
        const px = x + Math.cos(a) * length * t;
        const py = y + Math.sin(a) * length * t;
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(a + side * (1.05 - t * 0.6));
          ctx.beginPath();
          ctx.ellipse(length * 0.2 * (1.15 - t * 0.7), 0, length * 0.2 * (1.15 - t * 0.7), length * 0.017, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    };
    frond(-30, 90, 0.35, 380);
    frond(60, -40, 1.15, 360);
    frond(540, 140, 2.7, 340);
    frond(520, 540, -2.5, 330);
    frond(-20, 470, -0.35, 280);
  }
  const image = ctx.getImageData(0, 0, n, n);
  const px = new Float32Array(n * n);
  for (let i = 0; i < px.length; i++) px[i] = image.data[i * 4];
  blurGray(px, n, id === 'leaves' ? 5 : id === 'blinds' ? 3 : 6);
  for (let i = 0; i < px.length; i++) image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = px[i];
  ctx.putImageData(image, 0, 0);
  const t = new THREE.CanvasTexture(canvas);
  if (id === 'leaves') t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
  goboCache.set(id, t);
  return t;
}

const LIGHT_SIDE = new THREE.Vector3(KEY_LIGHT.z, 0, -KEY_LIGHT.x).normalize();
const LIGHT_UP = new THREE.Vector3().crossVectors(KEY_LIGHT, LIGHT_SIDE);

/** Shared by everything in the set, so one pattern of light falls over wall, floor and props together. */
const GOBO_GLSL = /* glsl */ `
  uniform sampler2D uGobo;
  uniform float uGoboMix;
  // p: position in the set, in product radii above the floor.
  float setLight(vec3 p) {
    vec2 q = vec2(dot(p, vec3(${LIGHT_SIDE.toArray().map((v) => v.toFixed(5)).join()})), dot(p, vec3(${LIGHT_UP.toArray().map((v) => v.toFixed(5)).join()})));
    float lit = texture2D(uGobo, (q - vec2(1.5, 1.5)) / 5.2 + 0.5).r;
    return mix(1.0, mix(0.86, 1.05, lit), uGoboMix);
  }`;

/* ------------------------------------------------------------------ */
/* Stage: one seamless surface, floor curving into wall               */
/* ------------------------------------------------------------------ */

const WALL_Z = 4;
const CURVE = 1.7;

function stageGeometry(): THREE.BufferGeometry {
  const profile: [number, number][] = [[0, 16], [0, 4], [0, 0], [0, -WALL_Z + CURVE - 0.4]];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * (Math.PI / 2);
    profile.push([CURVE - Math.cos(a) * CURVE, -WALL_Z + CURVE - 0.4 - Math.sin(a) * CURVE]);
  }
  profile.push([16, -WALL_Z - 0.4]);
  const positions: number[] = [];
  const indices: number[] = [];
  profile.forEach(([y, z]) => positions.push(-24, y, z, 24, y, z));
  for (let i = 0; i < profile.length - 1; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  return g;
}

const STAGE_VERTEX = /* glsl */ `
  varying vec3 vP;
  varying vec3 vWorld;
  void main() {
    vP = position;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const MAX_BACKS = 3;

const STAGE_FRAGMENT = /* glsl */ `
  uniform vec3 uWall;
  uniform vec3 uFloor;
  uniform float uBrightness;
  uniform sampler2D uSurface;
  uniform float uSurfaceMix;
  uniform float uTile;
  uniform vec4 uBack[${MAX_BACKS}];   // centre x, centre y, half width, half height
  uniform vec2 uBackSoft[${MAX_BACKS}]; // corner radius, blur
  varying vec3 vP;
  varying vec3 vWorld;
  ${GOBO_GLSL}
  float backShadow(vec2 p, vec4 b, vec2 soft) {
    vec2 q = abs(p - b.xy) - b.zw + soft.x;
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - soft.x;
    return 1.0 - smoothstep(-soft.y, soft.y, d);
  }
  void main() {
    float up = smoothstep(0.0, 2.2, vP.y + max(-vP.z - 1.2, 0.0) * 0.5);
    vec3 color = mix(uFloor, uWall, up);
    // Textured floors keep their detail near the product and melt into the wall behind it.
    float near = (1.0 - smoothstep(1.0, 3.3, -vP.z)) * (1.0 - smoothstep(5.0, 11.0, abs(vP.x))) * uSurfaceMix;
    if (near > 0.0) color = mix(color, texture2D(uSurface, vWorld.xz / uTile).rgb, near);
    // A large soft light on the middle of the set, falling off to the sides.
    float d = length(vec3(vP.x * 0.8, vP.y - 0.9, (vP.z + 0.8) * 0.45));
    float light = mix(0.74, 1.08, 1.0 / (1.0 + d * d * 0.045));
    // Less light reaches into the curve.
    light *= 1.0 - 0.05 * exp(-pow((vP.y - 0.35) * 1.6, 2.0)) * smoothstep(1.8, 3.6, -vP.z);
    // Backdrop pieces shade the wall; on the floor the baked shadow takes over.
    float onWall = smoothstep(0.0, 1.4, vP.y);
    for (int i = 0; i < ${MAX_BACKS}; i++) if (uBack[i].z > 0.0) light *= 1.0 - 0.2 * onWall * backShadow(vP.xy, uBack[i], uBackSoft[i]);
    light *= setLight(vP);
    gl_FragColor = vec4(min(color * light * uBrightness, 1.0), 1.0);
    #include <colorspace_fragment>
    // Fine grain hides the steps of an 8-bit gradient.
    vec3 grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233)) + vec3(0.0, 1.7, 3.1)) * 43758.5453);
    gl_FragColor.rgb += (grain - 0.5) / 128.0;
  }`;

/* ------------------------------------------------------------------ */
/* Assembly                                                           */
/* ------------------------------------------------------------------ */

export interface BuiltSet {
  /** Wall, floor and props; turns with the camera. */
  group: THREE.Group;
  stage: THREE.Mesh;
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
  setBrightness: (value: number) => void;
  /** Shifts a prop from its home, in set units; returns the shift after keeping it clear of the podium and wall. */
  movePiece: (index: number, x: number, z: number) => [number, number];
  /** Call after turning `group`, so the light pattern on the podium follows. */
  updateTurn: () => void;
  dispose: () => void;
}

const surfaceCache = new Map<string, THREE.Texture>();
function surfaceTexture(id: Parameters<typeof floorCanvas>[0], color: string): THREE.Texture {
  const key = `${id}:${color}`;
  let t = surfaceCache.get(key);
  if (!t) {
    t = new THREE.CanvasTexture(floorCanvas(id, color));
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
    t.anisotropy = 8;
    surfaceCache.set(key, t);
  }
  return t;
}

const isBackPiece = (piece: Piece) => piece.x !== undefined;

export function buildSet(set: StudioSet, bounds: THREE.Box3): BuiltSet {
  const { radius: unit } = productSize(bounds);
  const size = podiumSize(set.podium.style, bounds);
  const floorY = -size.height;
  const group = new THREE.Group();
  group.position.y = floorY;

  const gobo = {
    uGobo: { value: goboTexture(set.gobo) },
    uGoboMix: { value: set.gobo === 'none' ? 0 : 1 },
  };

  /* Stage */
  const backs = set.pieces.filter((p) => isBackPiece(p) && p.shape !== 'curtain').slice(0, MAX_BACKS);
  const uBack = Array.from({ length: MAX_BACKS }, () => new THREE.Vector4());
  const uBackSoft = Array.from({ length: MAX_BACKS }, () => new THREE.Vector2(0.1, 0.1));
  /** Shadow of a backdrop piece on the wall, for its place in set units. */
  const castOnWall = (p: Piece, x: number, z: number) => {
    const i = backs.indexOf(p);
    if (i < 0) return;
    const h = p.height ?? 2;
    const gap = WALL_Z + 0.4 + z;
    // The shadow lands away from the key light and gets softer the further the piece stands from the wall.
    const dx = x - gap * 0.5;
    if (p.shape === 'disc') uBack[i].set(dx, h - gap * 0.55, p.size, p.size);
    else uBack[i].set(dx, h / 2 - 4 - gap * 0.55, p.size, h / 2 + 4);
    uBackSoft[i].set(p.size * 0.98, 0.18 + gap * 0.36);
  };
  backs.forEach((p) => castOnWall(p, p.x ?? 0, p.z ?? -2));
  const surface = set.surface;
  const stageMaterial = new THREE.ShaderMaterial({
    uniforms: {
      ...gobo,
      uWall: { value: new THREE.Color(set.wall) },
      uFloor: { value: new THREE.Color(set.floor) },
      uBrightness: { value: 1 },
      uSurface: { value: surface ? surfaceTexture(surface.id, surface.color) : null },
      uSurfaceMix: { value: surface ? 1 : 0 },
      uTile: { value: (surface?.tile ?? 1) * unit },
      uBack: { value: uBack },
      uBackSoft: { value: uBackSoft },
    },
    vertexShader: STAGE_VERTEX,
    fragmentShader: STAGE_FRAGMENT,
    side: THREE.DoubleSide,
    // Always the furthest thing in the picture; without depth the floor's shadow runs on softly over the curve.
    depthWrite: false,
  });
  const stage = new THREE.Mesh(stageGeometry(), stageMaterial);
  stage.scale.setScalar(unit);
  stage.position.y = -0.003 * unit;
  stage.renderOrder = -3;
  stage.userData.noFloorShadow = true;
  stage.frustumCulled = false;
  group.add(stage);

  /* Props and podium share one soft, matte material. Tone mapping is off here and on the stage: it is meant
     for bright artwork highlights and would turn dark sets almost black. */
  const uToSet = { value: new THREE.Matrix4() };
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, side: THREE.DoubleSide, toneMapped: false });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, gobo, { uToSet });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform mat4 uToSet;\nvarying vec3 vSetP;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSetP = (uToSet * modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSetP;\n${GOBO_GLSL}`)
      .replace('void main() {', 'void main() {\nif (vSetP.y < -0.004) discard; // sunk into the floor')
      // Bright tops level off gently instead of turning flat white.
      .replace('#include <tonemapping_fragment>', 'vec3 over = max(gl_FragColor.rgb - 0.72, 0.0);\ngl_FragColor.rgb = min(gl_FragColor.rgb, 0.72) + 0.24 * (1.0 - exp(-over / 0.24));')
      // The floor and neighbours hold back light near the ground.
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= setLight(vSetP) * mix(0.8, 1.0, smoothstep(0.0, 0.55, vSetP.y));');
  };
  material.customProgramCacheKey = () => 'studio-set';

  const pieces = set.pieces.map((piece, i) => {
    const mesh = new THREE.Mesh(pieceGeometry(piece), material);
    mesh.scale.setScalar(unit);
    if (isBackPiece(piece)) mesh.position.set(piece.x! * unit, 0, (piece.z ?? -2) * unit);
    else {
      const a = THREE.MathUtils.degToRad(piece.angle ?? 0);
      const reach = piece.shape === 'cloud' ? 0.95 : piece.shape === 'cube' || piece.shape === 'stairs' ? 1.25 : piece.shape === 'pearls' ? 3 : 1;
      const corner = size.square ? size.radius * Math.min(1 / Math.max(Math.abs(Math.sin(a)), Math.abs(Math.cos(a))), 1.36) : size.outer;
      const distance = corner + ((piece.gap ?? 0.2) + piece.size * reach) * unit;
      mesh.position.set(Math.sin(a) * distance, 0, -Math.cos(a) * distance);
      mesh.rotation.y = piece.turn ?? -a * 0.35 + ((piece.seed ?? 0) % 7) * 0.08;
    }
    mesh.userData = { index: i, home: mesh.position.clone(), reach: piece.size * unit, movable: piece.shape !== 'curtain', large: isBackPiece(piece), noFloorShadow: piece.shape === 'curtain' };
    group.add(mesh);
    return mesh;
  });

  const movePiece = (index: number, x: number, z: number) => {
    const mesh = pieces[index];
    const home = mesh.userData.home as THREE.Vector3;
    const own = mesh.userData.reach / unit;
    x += home.x / unit;
    z += home.z / unit;
    const back = isBackPiece(set.pieces[index]);
    x = THREE.MathUtils.clamp(x, -4.5, 4.5);
    z = THREE.MathUtils.clamp(z, back ? -WALL_Z + 0.1 : own - WALL_Z + 0.6, back ? -size.outer / unit - 0.3 : 4);
    if (!back) {
      // Slides around the podium instead of into it.
      const clear = size.outer / unit + own * 0.95;
      const d = Math.hypot(x, z);
      if (d < clear) {
        const k = clear / Math.max(d, 0.001);
        x *= k;
        z *= k;
      }
    }
    mesh.position.x = x * unit;
    mesh.position.z = z * unit;
    castOnWall(set.pieces[index], x, z);
    return [x - home.x / unit, z - home.z / unit] as [number, number];
  };

  const podiumGeo = podiumGeometry(set.podium.style, size, set.podium.color, unit);
  const podium = podiumGeo && new THREE.Mesh(podiumGeo, material);
  if (podium) podium.position.y = floorY;

  // The curtain hangs clear of the floor's middle; its shadow would only darken the whole set.
  const reach = pieces.reduce((max, m) => (m.userData.movable ? Math.max(max, Math.hypot(m.position.x, m.position.z) + m.userData.reach) : max), size.outer);
  const box = new THREE.Box3(new THREE.Vector3(-reach, floorY, -reach), new THREE.Vector3(reach, floorY + unit * 0.9, reach));

  return {
    group,
    stage,
    pieces,
    podium,
    size,
    unit,
    floorY,
    bounds: box,
    setBrightness: (value) => void (stageMaterial.uniforms.uBrightness.value = value),
    movePiece,
    updateTurn: () => {
      group.updateMatrixWorld();
      uToSet.value.makeScale(1 / unit, 1 / unit, 1 / unit).multiply(group.matrixWorld.clone().invert());
    },
    dispose: () => {
      stage.geometry.dispose();
      stageMaterial.dispose();
      material.dispose();
      pieces.forEach((m) => m.geometry.dispose());
      podiumGeo?.dispose();
    },
  };
}
