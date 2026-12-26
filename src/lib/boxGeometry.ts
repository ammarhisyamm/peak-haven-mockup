import * as THREE from 'three';

/** Geometry for folded boxes: every fold has a small radius, as creased board does. */

/** Collects vertices for a hand-built mesh with one draw group per material. */
class Builder {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private index: number[] = [];
  private groups: { start: number; count: number; mat: number }[] = [];

  /** A strip of quads between two rows of points. Rows run left to right as seen from outside, row a below row b. */
  strip(
    mat: number,
    a: { p: THREE.Vector3; n: THREE.Vector3; u: number }[],
    b: { p: THREE.Vector3; n: THREE.Vector3; u: number }[],
    v0 = 0,
    v1 = 1,
  ) {
    const base = this.pos.length / 3;
    for (const [row, v] of [
      [a, v0],
      [b, v1],
    ] as const) {
      for (const { p, n, u } of row) {
        this.pos.push(p.x, p.y, p.z);
        this.nor.push(n.x, n.y, n.z);
        this.uv.push(u, v);
      }
    }
    const start = this.index.length;
    const m = a.length;
    for (let i = 0; i < m - 1; i++) {
      this.index.push(base + i, base + i + 1, base + m + i, base + i + 1, base + m + i + 1, base + m + i);
    }
    this.groups.push({ start, count: this.index.length - start, mat });
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.index);
    for (const { start, count, mat } of this.groups) g.addGroup(start, count, mat);
    return g;
  }
}

const ARC = 5;

/** One wall seen from outside, from the middle of its left corner to the middle of its right corner. */
function wallRow(half: number, dist: number, r: number, turn: number, y: number, flip = false) {
  const pts: { x: number; z: number; nx: number; nz: number }[] = [];
  for (let i = 0; i <= ARC; i++) {
    const a = (-Math.PI / 4) * (1 - i / ARC);
    pts.push({ x: -(half - r) + r * Math.sin(a), z: dist - r + r * Math.cos(a), nx: Math.sin(a), nz: Math.cos(a) });
  }
  for (let i = ARC; i >= 0; i--) {
    const p = pts[i];
    pts.push({ x: -p.x, z: p.z, nx: -p.nx, nz: p.nz });
  }
  let len = 0;
  const at = pts.map((p, i) => (len += i ? Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0));
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const row = pts.map((p, i) => ({
    p: new THREE.Vector3(p.x * c + p.z * s, y, -p.x * s + p.z * c),
    n: new THREE.Vector3(p.nx * c + p.nz * s, 0, -p.nx * s + p.nz * c).multiplyScalar(flip ? -1 : 1),
    u: at[i] / len,
  }));
  return flip ? row.reverse() : row;
}

/** Material slots of `wallsGeometry`. */
export const WALL_SLOTS = { front: 0, right: 1, back: 2, left: 3, inside: 4, edge: 5, insideFront: 6 } as const;

/** The four walls of a box as one folded tube, standing on y = 0. Artwork wraps halfway round each corner. */
export function wallsGeometry(w: number, h: number, d: number, t: number, radius: number): THREE.BufferGeometry {
  const b = new Builder();
  const r = Math.min(radius, w * 0.2, d * 0.2);
  const ri = Math.max(r - t, t * 0.1);
  const sides = [
    [w / 2, d / 2, 0, WALL_SLOTS.front],
    [d / 2, w / 2, Math.PI / 2, WALL_SLOTS.right],
    [w / 2, d / 2, Math.PI, WALL_SLOTS.back],
    [d / 2, w / 2, -Math.PI / 2, WALL_SLOTS.left],
  ] as const;
  const up = new THREE.Vector3(0, 1, 0);
  for (const [half, dist, turn, slot] of sides) {
    const outer = (y: number) => wallRow(half, dist, r, turn, y);
    b.strip(slot, outer(0), outer(h));
    b.strip(slot === WALL_SLOTS.front ? WALL_SLOTS.insideFront : WALL_SLOTS.inside, wallRow(half - t, dist - t, ri, turn, 0, true), wallRow(half - t, dist - t, ri, turn, h, true));
    const rim = (row: ReturnType<typeof wallRow>) => row.map((v) => ({ ...v, n: up, u: (v.u * half * 2) / Math.max(t * 2.2, 1e-4) }));
    // The print wraps a hair over the rim: a gap between wall and lid then shows print, not bare board.
    const wrap = wallRow(half - t * 0.15, dist - t * 0.15, Math.max(r - t * 0.15, 0), turn, h);
    b.strip(slot, outer(h), wrap.map((v) => ({ ...v, n: up })), 1, 1);
    b.strip(WALL_SLOTS.edge, rim(wrap), rim(wallRow(half - t, dist - t, ri, turn, h)));
  }
  return b.build();
}

/**
 * A flat board panel lying in XZ (x centred, z from 0 to d, y from 0 to t) whose front and back edges are
 * rounded like a crease. Slot 0 is the printed top, slot 1 the plain underside, slot 2 the cut edges.
 */
export function lidGeometry(w: number, d: number, t: number): THREE.BufferGeometry {
  const b = new Builder();
  const path: { z: number; y: number; nz: number; ny: number }[] = [];
  for (let i = 0; i <= ARC; i++) {
    const a = (Math.PI / 2) * (i / ARC);
    path.push({ z: d - t + t * Math.cos(a), y: t * Math.sin(a), nz: Math.cos(a), ny: Math.sin(a) });
  }
  for (let i = ARC; i >= 0; i--) path.push({ z: d - path[i].z, y: path[i].y, nz: -path[i].nz, ny: path[i].ny });
  const row = (p: (typeof path)[number], x0: number, x1: number) =>
    [x0, x1].map((x) => ({ p: new THREE.Vector3(x, p.y, p.z), n: new THREE.Vector3(0, p.ny, p.nz), u: x / w + 0.5 }));
  for (let i = 0; i < path.length - 1; i++) {
    b.strip(0, row(path[i], -w / 2, w / 2), row(path[i + 1], -w / 2, w / 2), 1 - path[i].z / d, 1 - path[i + 1].z / d);
  }
  const down = new THREE.Vector3(0, -1, 0);
  const under = (z: number) => [-w / 2, w / 2].map((x) => ({ p: new THREE.Vector3(x, 0, z), n: down, u: x / w + 0.5 }));
  // The print wraps a little under the creases, so the plain board never shows as a hairline above the walls.
  const wrap = t * 0.2;
  b.strip(0, under(d - wrap), under(d), wrap / d, 0);
  b.strip(1, under(wrap), under(d - wrap));
  b.strip(0, under(0), under(wrap), 1, 1 - wrap / d);
  for (const s of [1, -1]) {
    const n = new THREE.Vector3(s, 0, 0);
    const side = (y: number) => {
      const pts = [t, d - t].map((z) => ({ p: new THREE.Vector3((s * w) / 2, y, z), n, u: z / (t * 2.2) }));
      return s > 0 ? pts.reverse() : pts;
    };
    b.strip(2, side(0), side(t));
  }
  return b.build();
}

/** A flap hanging from its top edge at y = 0 down to −len, with rounded and slightly tapered free corners. */
export function flapGeometry(w: number, len: number, t: number, radius: number, taper = 0): THREE.BufferGeometry {
  const r = Math.min(radius, w * 0.3, len * 0.6);
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(-w / 2 + taper, -len + r);
  s.quadraticCurveTo(-w / 2 + taper, -len, -w / 2 + taper + r, -len);
  s.lineTo(w / 2 - taper - r, -len);
  s.quadraticCurveTo(w / 2 - taper, -len, w / 2 - taper, -len + r);
  s.lineTo(w / 2, 0);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false, curveSegments: 10 });
  g.translate(0, 0, -t);
  return g;
}

/** Adds a rounded rectangle around (x, y), drawn clockwise when it is a hole. */
export function roundedRect<T extends THREE.Path>(path: T, x: number, y: number, hw: number, hh: number, r: number): T {
  path.moveTo(x - hw + r, y - hh);
  path.lineTo(x + hw - r, y - hh).absarc(x + hw - r, y - hh + r, r, -Math.PI / 2, 0, false);
  path.lineTo(x + hw, y + hh - r).absarc(x + hw - r, y + hh - r, r, 0, Math.PI / 2, false);
  path.lineTo(x - hw + r, y + hh).absarc(x - hw + r, y + hh - r, r, Math.PI / 2, Math.PI, false);
  path.lineTo(x - hw, y - hh + r).absarc(x - hw + r, y - hh + r, r, Math.PI, Math.PI * 1.5, false);
  return path;
}

export interface Pocket {
  x: number;
  y: number;
  /** Half width and half height. */
  hw: number;
  hh: number;
  r: number;
}

/**
 * A moulded tray lying in XZ from y = 0 to `height`, with soft-edged pockets right through it. `y` of a pocket
 * points to the back. The pockets get darker towards the bottom, where little light comes in.
 */
export function trayGeometry(w: number, d: number, height: number, pockets: Pocket[], soft: number): THREE.BufferGeometry {
  const shape = roundedRect(new THREE.Shape(), 0, 0, w / 2, d / 2, Math.min(w, d) * 0.01);
  for (const p of pockets) shape.holes.push(roundedRect(new THREE.Path(), p.x, p.y, p.hw, p.hh, p.r));
  const g = new THREE.ExtrudeGeometry(shape, { depth: height - soft, bevelSize: soft, bevelOffset: -soft, bevelThickness: soft, bevelSegments: 5, curveSegments: 10 });
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i), pos.getZ(i));
    const lit = 0.16 + 0.84 * THREE.MathUtils.smoothstep(pos.getY(i), height * 0.1, height - soft * 0.6);
    colors.fill(lit, i * 3, i * 3 + 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}
