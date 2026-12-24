import * as THREE from 'three';
import filmPacks from './filmPacks.json';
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

type PackKind = keyof typeof filmPacks.packs;

/** Vertices of one film sheet, row by row from the bottom: x, height and depth as fractions of the pack's size. */
function packSheet(kind: PackKind, side: 'front' | 'back'): Float32Array {
  const pack = filmPacks.packs[kind];
  const bytes = Uint8Array.from(atob(pack[side]), (c) => c.charCodeAt(0));
  const raw = new Int16Array(bytes.buffer);
  const scale = pack.size.map((s) => 1 / (filmPacks.unit * s));
  return Float32Array.from(raw, (v, i) => v * scale[i % 3]);
}

/**
 * One side of a filled film pack. The shape comes from a Blender cloth simulation (tools/film_packs.py):
 * flat printed film, sealed at the edges and inflated, so folds and highlights fall as on a real pack.
 */
export function filmSide(kind: PackKind, side: 'front' | 'back', w: number, h: number, d: number): THREE.BufferGeometry {
  const { nx, ny } = filmPacks;
  const sheet = packSheet(kind, side);
  const g = new THREE.PlaneGeometry(1, 1, nx, ny);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  const back = side === 'back';
  for (let i = 0; i < pos.count; i++) {
    const col = i % (nx + 1);
    const row = ny - Math.floor(i / (nx + 1));
    // Columns of the back run the other way, so it faces outwards and its artwork reads correctly.
    const at = (row * (nx + 1) + (back ? nx - col : col)) * 3;
    pos.setXYZ(i, sheet[at] * w, sheet[at + 1] * h, sheet[at + 2] * d);
    uv.setXY(i, col / nx, row / ny);
  }
  g.computeVertexNormals();
  return g;
}

/** Closes the bottom of a stand-up pouch between both sheets. */
export function filmBase(kind: PackKind, w: number, d: number): THREE.BufferGeometry {
  const { nx } = filmPacks;
  const pts: THREE.Vector2[] = [];
  for (const side of ['front', 'back'] as const) {
    const sheet = packSheet(kind, side);
    for (let i = 0; i <= nx; i++) {
      const at = (side === 'front' ? i : nx - i) * 3;
      pts.push(new THREE.Vector2(sheet[at] * w, sheet[at + 2] * d));
    }
  }
  return new THREE.ShapeGeometry(new THREE.Shape(pts));
}
