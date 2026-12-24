import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** Geometry helpers that give the generic objects moulded corners, ribs, folds and film wrinkles. */

type P2 = [number, number];

/** Replaces the corners of a polyline with small curves. `closed` also rounds the first and last point. */
export function roundCorners(pts: P2[], radius: number, closed = false, steps = 6): P2[] {
  const out: P2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(p);
      continue;
    }
    const a = pts[(i - 1 + n) % n];
    const b = pts[(i + 1) % n];
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]);
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    if (la < 1e-7 || lb < 1e-7) continue;
    const ua: P2 = [(a[0] - p[0]) / la, (a[1] - p[1]) / la];
    const ub: P2 = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb];
    const straight = -(ua[0] * ub[0] + ua[1] * ub[1]);
    if (straight > 0.9995) {
      out.push(p);
      continue;
    }
    const cut = Math.min(radius, la * 0.48, lb * 0.48);
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const s = 1 - t;
      // Quadratic curve from the cut on one side to the cut on the other.
      out.push([
        s * s * (p[0] + ua[0] * cut) + 2 * s * t * p[0] + t * t * (p[0] + ub[0] * cut),
        s * s * (p[1] + ua[1] * cut) + 2 * s * t * p[1] + t * t * (p[1] + ub[1] * cut),
      ]);
    }
  }
  return out;
}

/** Revolves an outline (radius and height in world units). `ribs` adds grip ridges to the outer wall. */
export function revolve(pts: P2[], round: number, ribs = 0): THREE.BufferGeometry {
  const line = roundCorners(pts, round).map(([x, y]) => new THREE.Vector2(Math.max(x, 0), y));
  // The seam sits at the back, away from the label.
  const g = new THREE.LatheGeometry(line, ribs ? ribs * 6 : 96, Math.PI, Math.PI * 2);
  if (ribs) {
    const max = Math.max(...line.map((p) => p.x));
    const ys = line.filter((p) => p.x > max * 0.985).map((p) => p.y);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const soft = (y1 - y0) * 0.12;
    const pos = g.attributes.position;
    // Extra rings are not needed: ridges fade through the rounded edge of the cap.
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < y0 - 1e-6 || y > y1 + 1e-6) continue;
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const wave = Math.pow(0.5 + 0.5 * Math.cos(Math.atan2(x, z) * ribs), 2);
      const fade = Math.min(1, (Math.min(y - y0, y1 - y) + soft) / (soft * 2));
      const k = 1 - 0.035 * wave * fade;
      pos.setX(i, x * k);
      pos.setZ(i, z * k);
    }
    g.computeVertexNormals();
  }
  return g;
}

/** Box with softly rounded edges. */
export function softBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  return new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w * 0.45, h * 0.45, d * 0.45));
}

/** Side profile given as [z, y] points, rounded and extruded across x. */
export function sideProfile(pts: P2[], width: number, round: number, bevel = 0): THREE.BufferGeometry {
  const s = new THREE.Shape(roundCorners(pts, round, true).map(([z, y]) => new THREE.Vector2(-z, y)));
  const g = new THREE.ExtrudeGeometry(s, {
    depth: width - 2 * bevel,
    bevelEnabled: bevel > 0,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 3,
    curveSegments: 6,
  });
  g.translate(0, 0, -(width - 2 * bevel) / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

/** Round tube through points. */
export function tube(points: [number, number, number][], r: number, closed = false, seg = 64): THREE.BufferGeometry {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed), seg, r, 12, closed);
}

/** Flat-shaded surface from quads given corner by corner, counter-clockwise from outside. */
export function facets(quads: [number, number, number][][]): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  for (const q of quads) {
    const order = q.length === 4 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2];
    const uvs: P2[] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    for (const i of order) {
      pos.push(...q[i]);
      uv.push(...uvs[i]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** Hard-edged prism, e.g. a hexagonal box. */
export function prism(r: number, h: number, sides: number, open = false): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, sides, 1, open, Math.PI / sides).toNonIndexed();
  g.computeVertexNormals();
  return g;
}

/** Smooth pseudo-random value in −1..1. */
function noise(x: number, y: number): number {
  return (Math.sin(x * 1.7 + y * 0.9 + 1.3) + Math.sin(x * 3.1 - y * 2.3 + 4.1) * 0.6 + Math.sin(x * 5.9 + y * 4.7) * 0.35) / 1.95;
}

export interface FilmOptions {
  w: number;
  h: number;
  /** How far one side bulges out. */
  depth: number;
  kind: 'pillow' | 'doypack';
  sign: 1 | -1;
}

/** Outline of a doypack's rounded base: how far the front swings out at the bottom, across u. */
const baseCurve = (u: number) => Math.pow(Math.max(Math.sin(Math.PI * u), 0), 0.75);

/**
 * One side of a filled film pack: heat-sealed edges, a full belly and wrinkles running out of the seals.
 * Pillow packs are sealed at top and bottom; doypacks stand on an open rounded base.
 */
export function filmSide({ w, h, depth, kind, sign }: FilmOptions): THREE.BufferGeometry {
  const nx = 90;
  const ny = 110;
  const g = new THREE.PlaneGeometry(w, h, nx, ny);
  const pos = g.attributes.position;
  const sealV = kind === 'pillow' ? 0.055 : 0;
  const topSeal = kind === 'pillow' ? 0.945 : 0.86;
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) / w + 0.5;
    const v = pos.getY(i) / h + 0.5;
    let z = 0;
    let pull = 0;
    if (v > sealV && v < topSeal) {
      const s = (v - sealV) / (topSeal - sealV);
      const across = Math.pow(Math.max(Math.sin(Math.PI * u), 0), 0.62);
      const along =
        kind === 'pillow'
          ? Math.pow(Math.max(Math.sin(Math.PI * s), 0), 0.5)
          : Math.pow(Math.max(Math.cos((s * Math.PI) / 2), 0), 0.55) * (0.9 + 0.1 * s);
      const belly = kind === 'pillow' ? across * along : THREE.MathUtils.lerp(baseCurve(u), across, Math.min(s * 3, 1)) * along;
      // Wrinkles fan out from the seals and fade towards the full middle.
      const nearTop = Math.exp(-(1 - s) * 4.5);
      const nearBottom = kind === 'pillow' ? Math.exp(-s * 4.5) : 0;
      const nearSide = Math.exp(-Math.min(u, 1 - u) * 9);
      const fan = Math.sin(u * 31 + noise(u * 4, 2) * 2.4) * (nearTop + nearBottom) * across;
      const side = Math.sin(v * 38 + noise(v * 5, u * 3) * 2) * nearSide * across;
      const crumple = noise(u * 7 + sign, v * 9) * 0.35;
      z = belly * depth + depth * (fan * 0.15 + side * 0.11 + crumple * 0.16 * across) * Math.min(1, along * 3);
      pull = belly * 0.06;
      z = Math.max(z, 0);
    } else if (kind === 'pillow') {
      // Crimped heat seal.
      z = Math.sin(v * h * (260 / h)) * depth * 0.03;
    } else {
      // Zipper: two pressed lines under the header.
      const line = (at: number) => Math.exp(-Math.pow((v - at) / 0.0035, 2));
      z = (line(0.885) + line(0.9)) * depth * 0.045;
    }
    pos.setX(i, pos.getX(i) * (1 - pull));
    pos.setZ(i, sign * (z + depth * 0.012));
  }
  if (sign < 0) {
    const idx = g.index!;
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, a);
    }
    // Mirror u so the back artwork reads correctly from behind.
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
  }
  g.computeVertexNormals();
  return g;
}

/** Base gusset closing the bottom of a doypack. */
export function filmBase(w: number, depth: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (const s of [1, -1]) {
    for (let i = 0; i <= 32; i++) {
      const u = s > 0 ? i / 32 : 1 - i / 32;
      const b = baseCurve(u) * 0.9;
      pts.push(new THREE.Vector2((u - 0.5) * w * (1 - b * 0.045), s * b * depth));
    }
  }
  return new THREE.ShapeGeometry(new THREE.Shape(pts));
}
