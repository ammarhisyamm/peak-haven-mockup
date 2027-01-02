import { Suspense, useContext, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FINISHES, type FinishId } from '../constants/presets';
import { getFabricTexture } from '../lib/paperTexture';
import {
  GARMENT_PRINT,
  GARMENT_SHAPES,
  LATHE_SPECS,
  isGarment,
  isLathe,
  rollShape,
  type CompositeKind,
  type GarmentKind,
  type LatheKind,
  type LatheSpec,
  type MatName,
  type ObjectKind,
} from '../lib/objectSpecs';
import { applyCoat, makeGlass } from '../lib/materials';
import { PhotoMode, VialLook } from '../lib/photoMode';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { lidGeometry, wallsGeometry } from '../lib/boxGeometry';
import { facets, filmBase, filmSide, prism, revolve, roundCorners, sideProfile, softBox, tube } from '../lib/objectGeometry';
import { textureAspect, uvAspect, uvSize, type Placement, type SafeArea, type Surfaces } from '../lib/artPlacement';
import { labelFit } from '../lib/shapes';
import { sheetShell } from '../lib/sheetGeometry';
import type { TextureMap } from './PackagingModel';
import { GarmentModel, ModelBoundary, garmentModel } from './GarmentModel';

/**
 * Generic object models: every shape is built by a pure function into a list of meshes
 * that reference named materials, so geometry is rebuilt only when the shape or size changes.
 * Sizes are in world units; models stand on y = 0, centered on x/z, facing +Z.
 */

type Vec3 = [number, number, number];

interface MeshDesc {
  geometry: THREE.BufferGeometry;
  mat: MatName;
  /** One material per geometry group, for folded board with a printed outside and a plain inside. */
  mats?: MatName[];
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
  renderOrder?: number;
  /** How far this part moves when the object is fully open. */
  open?: Vec3;
}

interface BuildContext {
  /** Width / height of the front and back artwork (null when there is none). */
  frontAspect: number | null;
  backAspect: number | null;
  /** In a studio photo, see-through products carry a blank label of the largest size under the design. */
  photo?: boolean;
}

const EPS = 0.0015;

/** Material slots for wallsGeometry and lidGeometry: printed outside, plain board inside and on the edges. */
const WALL_MATS: MatName[] = ['body', 'body', 'body', 'body', 'interior', 'interior', 'interior'];
/** A wrapped lid is covered on its outer edges too. */
const LID_WALL_MATS: MatName[] = ['body', 'body', 'body', 'body', 'interior', 'body', 'interior'];
const TRAY_MATS: MatName[] = ['interior', 'interior', 'interior', 'interior', 'shade', 'interior', 'shade'];
const LID_MATS: MatName[] = ['body', 'interior', 'body'];

/* ------------------------------------------------------------------ */
/* Geometry helpers                                                   */
/* ------------------------------------------------------------------ */

function roundedRectShape(w: number, h: number, r: number, cx = 0, cy = 0): THREE.Shape {
  const s = new THREE.Shape();
  roundedRectPath(s, w, h, r, cx, cy);
  return s;
}

function roundedRectPath(p: THREE.Path, w: number, h: number, r: number, cx = 0, cy = 0) {
  const x = cx - w / 2;
  const y = cy - h / 2;
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  p.moveTo(x + r, y);
  p.lineTo(x + w - r, y);
  p.quadraticCurveTo(x + w, y, x + w, y + r);
  p.lineTo(x + w, y + h - r);
  p.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  p.lineTo(x + r, y + h);
  p.quadraticCurveTo(x, y + h, x, y + h - r);
  p.lineTo(x, y + r);
  p.quadraticCurveTo(x, y, x + r, y);
  return p;
}

/** Sets UVs from x/y positions so the bounding rect maps to [u0..u1] × [v0..v1]. */
function planarUV(g: THREE.BufferGeometry, w: number, h: number, cx = 0, cy = 0, u0 = 0, u1 = 1, v0 = 0, v1 = 1) {
  const pos = g.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const u = (pos.getX(i) - (cx - w / 2)) / w;
    const v = (pos.getY(i) - (cy - h / 2)) / h;
    uv[i * 2] = u0 + u * (u1 - u0);
    uv[i * 2 + 1] = v0 + v * (v1 - v0);
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** A flat artwork panel in the XY plane facing +Z (optionally rounded or with holes). */
function artPlane(w: number, h: number, r = 0, uv: [number, number, number, number] = [0, 1, 0, 1]) {
  const g = r > 0 ? new THREE.ShapeGeometry(roundedRectShape(w, h, r), 10) : new THREE.PlaneGeometry(w, h);
  return planarUV(g, w, h, 0, 0, ...uv);
}

function shapeArt(shape: THREE.Shape, w: number, h: number) {
  return planarUV(new THREE.ShapeGeometry(shape, 16), w, h);
}

/** Rounded slab in the XY plane, centered, `d` thick along Z. */
function slab(w: number, h: number, d: number, r: number, bevel = 0) {
  const b = Math.min(bevel, d * 0.45, w * 0.2, h * 0.2);
  const shape = roundedRectShape(w - 2 * b, h - 2 * b, Math.max(r - b, 0));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(d - 2 * b, 1e-4),
    bevelEnabled: b > 0,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 3,
    curveSegments: 10,
  });
  g.translate(0, 0, -(d - 2 * b) / 2);
  return g;
}

/** Shape extruded upward from y = 0 to `height` (shape x → x, shape y → −z). */
function upright(shape: THREE.Shape, height: number) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 12 });
  g.rotateX(-Math.PI / 2);
  return g;
}

function box(w: number, h: number, d: number) {
  return new THREE.BoxGeometry(w, h, d);
}

/** Box with some faces removed (BoxGeometry order +X, −X, +Y, −Y, +Z, −Z). */
function openBox(w: number, h: number, d: number, remove: number[]) {
  const g = new THREE.BoxGeometry(w, h, d);
  const index = g.index!.array;
  const kept: number[] = [];
  for (const gr of g.groups) {
    if (remove.includes(gr.materialIndex ?? -1)) continue;
    for (let i = gr.start; i < gr.start + gr.count; i++) kept.push(index[i]);
  }
  g.setIndex(kept);
  g.clearGroups();
  return g;
}

function cyl(rTop: number, rBottom: number, h: number, seg = 96, open = false, thetaStart = 0, thetaLen = Math.PI * 2) {
  return new THREE.CylinderGeometry(rTop, rBottom, h, seg, 1, open, thetaStart, thetaLen);
}

/** Fits an artwork of `aspect` inside a max area, keeping its proportions. */
function fit(maxW: number, maxH: number, aspect: number | null): [number, number] {
  const a = aspect ?? maxW / maxH;
  return a > maxW / maxH ? [maxW, maxW / a] : [maxH * a, maxH];
}

/** Default corner radius of revolved parts, as a fraction of the object's radius. */
const PART_ROUND: Partial<Record<MatName, number>> = {
  body: 0.3,
  glass: 0.3,
  glassGreen: 0.4,
  glassAmber: 0.4,
  clear: 0.3,
  liquid: 0.25,
  wax: 0.06,
  cork: 0.06,
};

/* ------------------------------------------------------------------ */
/* Builders                                                           */
/* ------------------------------------------------------------------ */

/** Outer radius of a set of outlines at height `y`. */
function wallRadius(outlines: [number, number][][], y: number): number {
  let max = 0;
  for (const pts of outlines) {
    for (let i = 1; i < pts.length; i++) {
      const [xa, ya] = pts[i - 1];
      const [xb, yb] = pts[i];
      if (ya === yb || y < Math.min(ya, yb) || y > Math.max(ya, yb)) continue;
      max = Math.max(max, xa + ((xb - xa) * (y - ya)) / (yb - ya));
    }
  }
  return max;
}

/** Label outline from bottom to top: hugs convex walls and bridges hollows, as a wrapped label does. */
function labelProfile(outlines: [number, number][][], y0: number, y1: number): THREE.Vector2[] {
  const n = 32;
  const at = Array.from({ length: n + 1 }, (_, i) => {
    const y = y0 + ((y1 - y0) * i) / n;
    return { x: wallRadius(outlines, y), y };
  });
  return at.map(({ y }, i) => {
    let x = at[i].x;
    for (let a = 0; a < i; a++) {
      for (let b = i + 1; b <= n; b++) x = Math.max(x, at[a].x + ((at[b].x - at[a].x) * (i - a)) / (b - a));
    }
    return new THREE.Vector2(x * 1.006 + 0.0008, y);
  });
}

/** Radius halfway up a label. */
function profileRadius(profile: THREE.Vector2[]): number {
  return profile[Math.floor(profile.length / 2)].x;
}

/** Length of a label's outline, measured along the wall. */
function profileLength(profile: THREE.Vector2[]): number {
  let length = 0;
  for (let i = 1; i < profile.length; i++) length += profile[i].distanceTo(profile[i - 1]);
  return length;
}

/**
 * Label wrapped on a body whose radius may change with height. Artwork keeps its proportions on cones and
 * bowls: a partial label has straight, upright sides, and a full wrap is undistorted at the front with the
 * difference taken up towards the seam at the back.
 */
function wrapLabel(profile: THREE.Vector2[], arc: number): THREE.BufferGeometry {
  const cols = 96;
  const full = arc > Math.PI * 1.9;
  const g = new THREE.PlaneGeometry(1, 1, cols, profile.length - 1);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  const mid = profileRadius(profile);
  const total = profileLength(profile);
  const along = profile.map(() => 0);
  for (let i = 1; i < profile.length; i++) along[i] = along[i - 1] + profile[i].distanceTo(profile[i - 1]);
  for (let i = 0; i < pos.count; i++) {
    // Plane rows run from top to bottom.
    const row = profile.length - 1 - Math.floor(i / (cols + 1));
    const s = ((i % (cols + 1)) / cols) * 2 - 1;
    const { x: radius, y } = profile[row];
    const k = radius / mid;
    const angle = (s * arc * (full ? 1 : 1 / k)) / 2;
    pos.setXYZ(i, Math.sin(angle) * radius, y, Math.cos(angle) * radius);
    uv.setXY(i, 0.5 + (full ? k * s + (1 - k) * s ** 3 : s) / 2, along[row] / total);
  }
  g.computeVertexNormals();
  return g;
}

const GLASS_MATS: ReadonlySet<MatName> = new Set<MatName>(['glass', 'clear', 'glassGreen', 'glassAmber']);

/** Outlines of the solid parts of a revolved product. */
function lathWalls(spec: LatheSpec, r: number, h: number): [number, number][][] {
  return spec.parts
    .filter((p) => p.mat !== 'liquid' && p.mat !== 'wax')
    .map((p) => roundCorners(p.pts.map(([x, y]) => [x * r, y * h]), (p.round ?? PART_ROUND[p.mat] ?? 0.05) * r));
}

function buildLathe(kind: LatheKind, w: number, h: number, ctx: BuildContext): MeshDesc[] {
  const spec = LATHE_SPECS[kind];
  const r = w / 2;
  // Real clear glass bends what it holds out to its very edge; the photo has no such lens, so there the contents are wider.
  const clear = ctx.photo && spec.parts.some((p) => p.mat === 'glass' || p.mat === 'clear');
  const swell = (p: LatheSpec['parts'][number]) => {
    const most = Math.max(...p.pts.map(([x]) => x));
    return clear && (p.mat === 'liquid' || p.mat === 'wax') && most > 0.85 ? 0.98 / most : 1;
  };
  const out: MeshDesc[] = spec.parts.map((p) => ({
    geometry: revolve(p.pts.map(([x, y]) => [x * r * swell(p), y * h]), (p.round ?? PART_ROUND[p.mat] ?? 0.05) * r, p.ribs),
    mat: p.mat,
    renderOrder: p.mat === 'liquid' || p.mat === 'wax' ? 1 : GLASS_MATS.has(p.mat) ? 2 : 0,
  }));

  const label = spec.label;
  if (label && ctx.photo && (label.always || spec.parts.some((p) => GLASS_MATS.has(p.mat)))) {
    const walls = lathWalls(spec, r, h);
    const blank = wrapLabel(labelProfile(walls, label.y0 * h, label.y1 * h), Math.PI * 2);
    out.push({ geometry: blank.scale(0.998, 1, 0.998), mat: 'band' });
  }
  if (label && (label.always || ctx.frontAspect !== null)) {
    // Follow the real wall, so the label neither sinks into it nor floats.
    const walls = lathWalls(spec, r, h);
    let y0 = label.y0 * h;
    let y1 = label.y1 * h;
    let arc = Math.PI * 2;
    if (label.wrap !== 'full' && ctx.frontAspect !== null) {
      const band = labelProfile(walls, y0, y1);
      const fitted = labelFit(ctx.frontAspect, profileRadius(band), profileLength(band), Math.PI * 2);
      const trim = ((y1 - y0) * (1 - fitted.height / profileLength(band))) / 2;
      arc = fitted.arc;
      y0 += trim;
      y1 -= trim;
    }
    out.push({ geometry: wrapLabel(labelProfile(walls, y0, y1), arc), mat: 'art', renderOrder: 3 });
  }

  for (const extra of spec.extras ?? []) {
    const first = out.length;
    switch (extra) {
      case 'mug-handle': {
        const g = tube(
          [
            [r * 0.9, h * 0.82, 0],
            [r * 1.2, h * 0.84, 0],
            [r * 1.52, h * 0.72, 0],
            [r * 1.58, h * 0.5, 0],
            [r * 1.42, h * 0.29, 0],
            [r * 1.14, h * 0.2, 0],
            [r * 0.9, h * 0.2, 0],
          ],
          h * 0.052,
        );
        // Handles are flatter than they are wide.
        g.scale(1, 1, 1.45);
        out.push({ geometry: g, mat: 'body' });
        break;
      }
      case 'trigger': {
        const y = h * 0.8;
        const at = (pts: [number, number][]): [number, number][] => pts.map(([z, dy]) => [z * r, y + dy * r]);
        out.push({
          geometry: sideProfile(
            at([[-0.3, 0], [0.3, 0], [0.36, 0.5], [1.2, 0.72], [1.2, 1.12], [0.7, 1.3], [-0.35, 1.36], [-0.8, 1.18], [-0.85, 0.92], [-0.36, 0.7]]),
            r * 0.56,
            r * 0.14,
            r * 0.07,
          ),
          mat: 'white',
        });
        out.push({
          geometry: sideProfile(at([[0.4, 0.62], [0.74, 0.66], [0.8, 0.3], [1.04, -0.36], [0.92, -0.42], [0.62, 0.06], [0.46, 0.3]]), r * 0.34, r * 0.08, r * 0.05),
          mat: 'cap',
        });
        out.push({ geometry: softBox(r * 0.4, r * 0.4, r * 0.24, r * 0.05), mat: 'cap', position: [0, y + r * 0.92, r * 1.28] });
        break;
      }
      case 'pump-head': {
        out.push({
          geometry: revolve([[0, h * 0.885], [r * 0.36, h * 0.885], [r * 0.4, h * 0.935], [r * 0.34, h * 0.965], [0, h * 0.97]], r * 0.08),
          mat: 'white',
        });
        const y = h * 0.935;
        out.push({
          geometry: tube([[0, y, r * 0.1], [0, y + r * 0.03, r * 0.6], [0, y, r * 1.02], [0, y - r * 0.12, r * 1.2], [0, y - r * 0.24, r * 1.25]], r * 0.1),
          mat: 'white',
        });
        break;
      }
      case 'can-tab': {
        const y = h * 0.965;
        const shape = new THREE.Shape(
          roundCorners([[-0.13, -0.34], [0.13, -0.34], [0.17, 0.02], [0.1, 0.2], [-0.1, 0.2], [-0.17, 0.02]], 0.12, true).map(([x, z]) => new THREE.Vector2(x * r, z * r)),
        );
        const hole = new THREE.Path();
        hole.absellipse(0, -r * 0.18, r * 0.09, r * 0.1, 0, Math.PI * 2, true);
        shape.holes.push(hole);
        const g = new THREE.ExtrudeGeometry(shape, { depth: r * 0.03, bevelEnabled: true, bevelSize: r * 0.012, bevelThickness: r * 0.012, bevelSegments: 2, curveSegments: 16 });
        g.rotateX(-Math.PI / 2);
        out.push({ geometry: g, mat: 'metal', position: [0, y + r * 0.02, 0] });
        out.push({ geometry: cyl(r * 0.05, r * 0.06, r * 0.07, 20), mat: 'metal', position: [0, y + r * 0.03, -r * 0.06] });
        // Scored opening.
        out.push({ geometry: new THREE.TorusGeometry(r * 0.26, r * 0.008, 6, 48), mat: 'metal', position: [0, y + r * 0.003, -r * 0.36], rotation: [Math.PI / 2, 0, 0], scale: [0.85, 1, 1] });
        break;
      }
      case 'ring-pull': {
        const y = h * 0.965;
        out.push({ geometry: new THREE.TorusGeometry(r * 0.2, r * 0.03, 10, 48), mat: 'metal', position: [0, y + r * 0.04, r * 0.3], rotation: [Math.PI / 2, 0, 0] });
        out.push({ geometry: softBox(r * 0.16, r * 0.04, r * 0.24, r * 0.02), mat: 'metal', position: [0, y + r * 0.03, r * 0.62] });
        break;
      }
      case 'straw': {
        out.push({ geometry: cyl(r * 0.07, r * 0.07, h * 0.42, 24, true), mat: 'white', position: [r * 0.12, h * 1.0, 0], rotation: [0, 0, -0.12] });
        break;
      }
      case 'bucket-handle': {
        const g = new THREE.TorusGeometry(r * 0.99, Math.max(r * 0.02, 0.004), 8, 48, Math.PI);
        out.push({ geometry: g, mat: 'metal', position: [0, h * 0.94, 0], rotation: [0, 0, 0] });
        break;
      }
      case 'hoops': {
        for (const y of [0.1, 0.9]) {
          const rr = r * (y < 0.5 ? 0.9 : 0.9);
          out.push({ geometry: new THREE.TorusGeometry(rr, r * 0.025, 8, 64), mat: 'dark', position: [0, h * y, 0], rotation: [Math.PI / 2, 0, 0] });
        }
        break;
      }
      case 'wick': {
        out.push({ geometry: cyl(r * 0.02, r * 0.02, h * 0.08, 8), mat: 'dark', position: [0, h * 0.86, 0] });
        break;
      }
    }
    if (ctx.photo && (extra === 'trigger' || extra === 'pump-head')) {
      // Seen from straight ahead a spout is hard to read: in the photo it points to the side.
      for (const part of out.slice(first)) {
        if (part.position) part.geometry.translate(...part.position);
        part.position = undefined;
        part.geometry.rotateY(1.1);
      }
    }
  }
  return out;
}

/** Smooth-normal triangle panel over a 2D outline, subdivided so it can bulge. `zFn` gives the surface height. */
function garmentPanel(shape: THREE.Shape, w: number, h: number, zFn: (x: number, y: number) => number, levels = 3): THREE.BufferGeometry {
  const flat = new THREE.ShapeGeometry(shape, 8).toNonIndexed();
  const p = flat.attributes.position.array as Float32Array;
  type Pt = [number, number];
  let tris: [Pt, Pt, Pt][] = [];
  for (let i = 0; i < p.length; i += 9) tris.push([[p[i], p[i + 1]], [p[i + 3], p[i + 4]], [p[i + 6], p[i + 7]]]);
  const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  for (let k = 0; k < levels; k++) {
    const next: [Pt, Pt, Pt][] = [];
    for (const [a, b, c] of tris) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
    }
    tris = next;
  }
  const pos = new Float32Array(tris.length * 9);
  const uv = new Float32Array(tris.length * 6);
  tris.forEach(([a, b, c], t) => {
    [a, b, c].forEach((v, j) => {
      const o = t * 9 + j * 3;
      pos[o] = v[0];
      pos[o + 1] = v[1];
      pos[o + 2] = zFn(v[0], v[1]);
      uv[t * 6 + j * 2] = v[0] / w + 0.5;
      uv[t * 6 + j * 2 + 1] = v[1] / h;
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const merged = mergeVertices(g, 1e-3);
  merged.computeVertexNormals();
  return merged;
}

/** Print on a bulging panel: a small grid that follows the surface, so the art never floats or sinks. */
function garmentArt(cx: number, cy: number, pw: number, ph: number, zFn: (x: number, y: number) => number, back: boolean): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(pw, ph, 16, 16);
  planarUV(g, pw, ph);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const X = cx + pos.getX(i);
    const Y = cy + pos.getY(i);
    pos.setXYZ(i, X, Y, zFn(X, Y) + EPS);
  }
  if (back) g.rotateY(Math.PI);
  return g;
}

function buildGarment(kind: GarmentKind, w: number, h: number, d: number, ctx: BuildContext): MeshDesc[] {
  const pts = GARMENT_SHAPES[kind];
  // The sewn rim is thin; the front and back panels carry the volume out to the full depth.
  const rim = Math.min(d * 0.1, w * 0.02);
  const Wd = w - 2 * rim;
  const Hd = h - 2 * rim;
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x * Wd, rim + y * Hd)));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(d * 0.5 - 2 * rim, 1e-4),
    bevelEnabled: true,
    bevelThickness: rim,
    bevelSize: rim,
    bevelSegments: 4,
  });
  g.translate(0, 0, -(d * 0.5 - 2 * rim) / 2);
  const out: MeshDesc[] = [{ geometry: g, mat: 'body' }];

  const base = d * 0.25; // height of the sewn edge
  const V = d * 0.35; // how far the panel bellies out at the centre
  const trimD = d * 0.56; // trims sit just proud of the body at their height

  // Horizontal extent of the outline at a height (0 = hem, 1 = top), in normalised x.
  const spanAt = (yn: number): [number, number] => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [px, py] = pts[i];
      const [qx, qy] = pts[(i + 1) % pts.length];
      if ((py - yn) * (qy - yn) > 0 || py === qy) continue;
      const t = (yn - py) / (qy - py);
      const x = px + t * (qx - px);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    return Number.isFinite(lo) ? [lo, hi] : [-0.5, 0.5];
  };
  // Dome across the panel and up its height: flat at the seams, fullest at the chest.
  const dome = (X: number, Y: number) => {
    const yn = Math.min(Math.max((Y - rim) / Hd, 0), 1);
    const [lo, hi] = spanAt(yn);
    const mid = (lo + hi) / 2;
    const half = Math.max((hi - lo) / 2, 1e-3);
    const nx = (X / Wd - mid) / half;
    return Math.max(0, 1 - nx * nx) * Math.pow(Math.sin(Math.PI * yn), 0.6);
  };
  // Neckline dips on the front of tops so the collar sits in a visible hollow.
  const hasNeck = kind === 't-shirt' || kind === 'polo' || kind === 'tank-top';
  const neckDip = (X: number, Y: number) => {
    if (!hasNeck) return 0;
    const t = Math.min(Math.max((Y / h - 0.84) / 0.12, 0), 1);
    const xr = X / (w * 0.2);
    return d * 0.18 * t * t * Math.exp(-xr * xr * 2);
  };
  // Soft creases where cloth bunches: a few diagonal folds from the chest down, stronger on the legs.
  const creaseAmp = d * (kind === 'sweatpants' || kind === 'shorts' ? 0.16 : 0.12);
  const crease = (X: number, Y: number, side: number) => {
    const yn = Math.min(Math.max((Y - rim) / Hd, 0), 1);
    const u = X / w;
    const env = Math.sqrt(dome(X, Y));
    const f = Math.sin(u * 9 + side * 1.3 + 2.2 * Math.sin(yn * 5 + u * 3)) * Math.sin(yn * 11 - u * 4 + side);
    return creaseAmp * env * f * (0.4 + 0.6 * Math.sin(Math.PI * Math.min(yn * 1.2, 1)));
  };
  const frontZ = (X: number, Y: number) => base + V * dome(X, Y) + crease(X, Y, 1) - neckDip(X, Y);
  const backZ = (X: number, Y: number) => base + V * dome(X, Y) + crease(X, Y, -1);

  // Panels are subdivided finer than the default so the creases read smoothly.
  out.push({ geometry: garmentPanel(shape, w, h, frontZ, 4), mat: 'body' });
  out.push({ geometry: garmentPanel(shape, w, h, (x, y) => -backZ(x, y), 4), mat: 'body' });

  // Hem band: a darker strip of rib knit across the bottom of tops.
  if (kind === 't-shirt' || kind === 'polo' || kind === 'hoodie' || kind === 'tank-top') {
    const hemW = pts.filter(([, y]) => y < 0.01).reduce((m, [x]) => Math.max(m, Math.abs(x)), 0) * w * 2 + d * 0.02;
    out.push({ geometry: box(hemW, h * 0.035, trimD), mat: 'trim', position: [0, h * 0.0175, 0] });
  }
  // Waistband and ankle cuffs on sweatpants and shorts.
  if (kind === 'sweatpants' || kind === 'shorts') {
    const top = kind === 'sweatpants' ? 0.955 : 0.93;
    out.push({ geometry: box(w * 0.72, h * 0.06, trimD), mat: 'trim', position: [0, top * h, 0] });
    if (kind === 'sweatpants') {
      for (const x of [-0.2, 0.2]) {
        out.push({ geometry: box(w * 0.3, h * 0.035, trimD), mat: 'trim', position: [x * w, h * 0.0175, 0] });
      }
    }
  }
  // Sleeve hems on t-shirts and polos.
  if (kind === 't-shirt' || kind === 'polo') {
    for (const s of [-1, 1]) {
      out.push({ geometry: box(w * 0.19, h * 0.025, trimD), mat: 'trim', position: [s * w * 0.45, h * 0.68, 0], rotation: [0, 0, s * 1.0] });
    }
  }

  if (ctx.frontAspect !== null) {
    const print = GARMENT_PRINT[kind];
    const [pw, ph] = fit(print.w * w, print.h * h, ctx.frontAspect);
    out.push({ geometry: garmentArt(print.x * w, print.y * h, pw, ph, frontZ, false), mat: 'art' });
  }
  if (ctx.backAspect !== null && kind !== 'apron') {
    const [pw, ph] = fit(0.46 * w, 0.4 * h, ctx.backAspect);
    const cy = (kind === 'sweatpants' || kind === 'shorts' ? 0.8 : 0.6) * h;
    out.push({ geometry: garmentArt(0, cy, pw, ph, backZ, true), mat: 'artBack' });
  }

  if (kind === 'hoodie') {
    // Kangaroo pocket: a raised panel sitting on the front of the hoodie.
    const pocketZ = frontZ(0, 0.22 * h) - d * 0.04;
    const pocket = new THREE.Shape([
      new THREE.Vector2(-0.2 * w, 0.12 * h),
      new THREE.Vector2(0.2 * w, 0.12 * h),
      new THREE.Vector2(0.15 * w, 0.32 * h),
      new THREE.Vector2(-0.15 * w, 0.32 * h),
    ]);
    const pg = new THREE.ExtrudeGeometry(pocket, { depth: d * 0.1, bevelEnabled: true, bevelThickness: d * 0.03, bevelSize: d * 0.03, bevelSegments: 3 });
    out.push({ geometry: pg, mat: 'body', position: [0, 0, pocketZ] });
    for (const x of [-0.05, 0.05]) {
      out.push({ geometry: cyl(w * 0.006, w * 0.006, h * 0.2, 8), mat: 'white', position: [x * w, 0.8 * h, frontZ(x * w, 0.8 * h) + w * 0.006] });
    }
    // Cuffs.
    for (const s of [-1, 1]) {
      out.push({ geometry: box(w * 0.1, h * 0.03, trimD), mat: 'trim', position: [s * w * 0.45, h * 0.12, 0] });
    }
  }
  if (kind === 'polo') {
    for (const s of [-1, 1]) {
      const collar = new THREE.Shape([
        new THREE.Vector2(0, 0.95 * h),
        new THREE.Vector2(s * 0.16 * w, 1.0 * h - rim),
        new THREE.Vector2(s * 0.13 * w, 0.88 * h),
      ]);
      const z = frontZ(0, 0.93 * h);
      out.push({ geometry: new THREE.ExtrudeGeometry(collar, { depth: d * 0.06, bevelEnabled: true, bevelThickness: d * 0.02, bevelSize: d * 0.02, bevelSegments: 2 }), mat: 'body', position: [0, 0, z] });
    }
    // Placket with a three-button opening.
    const pz = frontZ(0, 0.86 * h);
    out.push({ geometry: box(w * 0.05, h * 0.16, d * 0.04), mat: 'body', position: [0, 0.86 * h, pz + d * 0.02] });
    for (const y of [0.9, 0.84]) {
      out.push({ geometry: cyl(w * 0.009, w * 0.009, d * 0.06, 12), mat: 'white', position: [0, y * h, pz + d * 0.05], rotation: [Math.PI / 2, 0, 0] });
    }
  }
  if (kind === 'apron') {
    out.push({ geometry: new THREE.TorusGeometry(w * 0.2, w * 0.008, 8, 32, Math.PI), mat: 'body', position: [0, h * 0.99, 0] });
    for (const s of [-1, 1]) {
      out.push({ geometry: box(w * 0.3, h * 0.02, d * 0.3), mat: 'body', position: [s * w * 0.46, h * 0.61, 0], rotation: [0, 0, s * -0.6] });
    }
    out.push({ geometry: box(w * 0.5, h * 0.16, d * 0.2), mat: 'body', position: [0, h * 0.2, frontZ(0, 0.2 * h) + d * 0.1] });
  }
  return out;
}

/** Front art covering a face (stretched to it), or nothing when there is no artwork. */
function faceArt(out: MeshDesc[], ctx: BuildContext, w: number, h: number, pos: Vec3, rot: Vec3 = [0, 0, 0], back = false, r = 0) {
  if ((back ? ctx.backAspect : ctx.frontAspect) === null) return;
  out.push({ geometry: artPlane(w, h, r), mat: back ? 'artBack' : 'art', position: pos, rotation: rot });
}

/** Leaning panel that narrows towards the bottom. The print stays straight and the panel's sides crop it. */
function taperedFace(top: number, bottom: number, height: number, zTop: number, zBottom: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(top, height);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const up = pos.getY(i) > 0;
    const x = (Math.sign(pos.getX(i)) * (up ? top : bottom)) / 2;
    pos.setXYZ(i, x, up ? height : 0, (up ? zTop : zBottom) + EPS);
    uv.setX(i, 0.5 + x / top);
  }
  g.computeVertexNormals();
  return g;
}

/** Artwork that always shows (base color when empty), e.g. printed packaging faces. */
function printedFace(out: MeshDesc[], w: number, h: number, pos: Vec3, rot: Vec3 = [0, 0, 0], back = false, r = 0, uv?: [number, number, number, number]) {
  out.push({ geometry: artPlane(w, h, r, uv), mat: back ? 'artBack' : 'art', position: pos, rotation: rot });
}

/** Gives every facet its own shading, so ridges and rims stay crisp. */
function creased(g: THREE.BufferGeometry) {
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  g.dispose();
  return flat;
}

/** A roll of labels on backing paper, with the end of the strip unrolled towards the viewer. */
function buildLabelRoll(w: number, h: number, d: number): MeshDesc[] {
  const out: MeshDesc[] = [];
  const { r, leave, bend, flat, depth } = rollShape(h, d);
  const cz = -depth / 2 + r;
  const width = w * 1.08;
  const lift = d * 0.004;
  const leaveZ = cz + r * Math.sin(leave);
  const bendZ = leaveZ + bend * Math.sin(leave);
  const [bendLength, end] = [bend * leave, bend * leave + flat];
  /** A point on the strip and its outward normal, `s` along the strip from where it leaves the roll. */
  const at = (s: number, off: number): { p: [number, number]; n: [number, number] } => {
    let n: [number, number];
    let p: [number, number];
    if (s <= 0) {
      const a = leave + s / r;
      n = [Math.sin(a), Math.cos(a)];
      p = [cz + r * n[0], r + r * n[1]];
    } else {
      const a = Math.max(leave - s / bend, 0);
      n = [Math.sin(a), Math.cos(a)];
      p = s < bendLength ? [bendZ - bend * n[0], bend - bend * n[1]] : [bendZ + s - bendLength, 0];
    }
    return { p: [p[0] + n[0] * off, p[1] + n[1] * off], n };
  };
  /** A piece of the strip; its top is the end nearest the roll. */
  const patch = (from: number, to: number, across: number, off: number) => {
    const steps = Math.max(2, Math.ceil((to - from) / (r * 0.05)));
    const g = new THREE.PlaneGeometry(across, 1, 1, steps);
    const { position, normal } = g.attributes;
    for (let i = 0; i <= steps; i++) {
      const { p, n } = at(from + ((to - from) * i) / steps, off);
      for (const k of [0, 1]) {
        position.setXYZ(i * 2 + k, position.getX(i * 2 + k), p[1], p[0]);
        normal.setXYZ(i * 2 + k, 0, n[1], n[0]);
      }
    }
    return g;
  };
  // Once around the roll, meeting itself underneath.
  const start = -(leave + Math.PI * 0.98) * r;
  out.push({ geometry: patch(start, end, width, lift), mat: 'interior' });
  const pitch = h * 1.1;
  for (let to = end - h * 0.09; to - h > start; to -= pitch) {
    out.push({ geometry: patch(to - h, to, w, lift * 1.6), mat: 'art' });
  }

  // The wound layers show as fine rings on the sides, around a cardboard core.
  const core = r * 0.42;
  const half = width / 2;
  const rings: THREE.Vector2[] = [];
  const count = 26;
  for (let i = 0; i <= count; i++) {
    const x = half - (i % 2) * d * 0.0035;
    rings.push(new THREE.Vector2(core + ((r - core) * i) / count, x));
  }
  const side: Vec3 = [0, 0, -Math.PI / 2];
  const layers = new THREE.LatheGeometry(
    [...rings.map((p) => new THREE.Vector2(p.x, -p.y)), ...rings.reverse()],
    96,
  );
  out.push({ geometry: creased(layers), mat: 'interior', position: [0, r, cz], rotation: side });
  const tubeR = [core * 0.86, core];
  const tubeProfile = [
    [tubeR[0], -half],
    [tubeR[1], -half * 1.004],
    [tubeR[1], half * 1.004],
    [tubeR[0], half],
    [tubeR[0], -half],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  out.push({ geometry: creased(new THREE.LatheGeometry(tubeProfile, 72)), mat: 'cork', position: [0, r, cz], rotation: side });
  return out;
}

/** A sticker on its backing paper, with one corner curling up to show its back. */
function buildPeelSticker(w: number, h: number): MeshDesc[] {
  const n = 72;
  const small = Math.min(w, h);
  const corner = small * 0.07;
  const peel = small * 0.52;
  const curl = peel / 2.7;
  const base = small * 0.008;
  const surface = (off: number, back: boolean) => {
    const g = new THREE.PlaneGeometry(w, h, n, n);
    const pos = g.attributes.position;
    const e = Math.SQRT1_2;
    // Distance along the diagonal from the middle to where the corner starts to lift.
    const fold = ((w + h) / 2) * e - peel;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const over = Math.max(Math.abs(y) - (h / 2 - corner), 0);
      const x = pos.getX(i) * ((w / 2 - corner + Math.sqrt(Math.max(corner * corner - over * over, 0))) / (w / 2));
      const u = (x - y) * e - fold;
      let [dx, up, nu, nz] = [0, 0, 0, 1];
      if (u > 0) {
        const a = u / curl;
        dx = curl * Math.sin(a) - u;
        up = curl * (1 - Math.cos(a));
        nu = -Math.sin(a);
        nz = Math.cos(a);
      }
      pos.setXYZ(i, x + (dx + nu * off) * e, y - (dx + nu * off) * e, up + nz * off);
      g.attributes.uv.setXY(i, x / w + 0.5, y / h + 0.5);
    }
    if (back) {
      const index = g.index!;
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i);
        index.setX(i, index.getX(i + 1));
        index.setX(i + 1, a);
      }
    }
    g.computeVertexNormals();
    return g;
  };
  const flat: Vec3 = [-Math.PI / 2, 0, 0];
  return [
    { geometry: slab(w * 1.2, h * 1.2, base, corner * 0.6), mat: 'interior', position: [0, base / 2, 0], rotation: flat },
    { geometry: surface(0, true), mat: 'paper', position: [0, base + EPS * 0.5, 0], rotation: flat },
    { geometry: surface(small * 0.016, false), mat: 'art', position: [0, base + EPS * 0.5, 0], rotation: flat },
  ];
}

function buildBook(w: number, h: number, d: number, _ctx: BuildContext, kind: 'book' | 'magazine' | 'notebook'): MeshDesc[] {
  const out: MeshDesc[] = [];
  const ct = kind === 'magazine' ? d * 0.12 : Math.min(d * 0.1, w * 0.012);
  const inset = kind === 'magazine' ? 0 : h * 0.012;
  out.push({ geometry: box(w, h, ct), mat: 'body', position: [0, h / 2, d / 2 - ct / 2] });
  out.push({ geometry: box(w, h, ct), mat: 'body', position: [0, h / 2, -d / 2 + ct / 2] });
  if (kind !== 'notebook') out.push({ geometry: softBox(ct * 1.6, h, d, d * 0.12), mat: 'body', position: [-w / 2 - ct * 0.1, h / 2, 0] });
  // The open side of the pages leans in a little: seen exactly edge-on it would flicker through the cover.
  const pages = box(w - ct - inset, h - 2 * inset, d - 2 * ct);
  const at = pages.attributes.position;
  for (let i = 0; i < at.count; i++) if (at.getX(i) > 0 && at.getZ(i) > 0) at.setX(i, at.getX(i) - Math.min(d * 0.25, w * 0.04));
  pages.computeVertexNormals();
  out.push({ geometry: pages, mat: 'paper', position: [ct / 2 - inset / 2, h / 2, 0] });
  printedFace(out, w, h, [0, h / 2, d / 2 + EPS * 2]);
  printedFace(out, w, h, [0, h / 2, -d / 2 - EPS * 2], [0, Math.PI, 0], true);
  if (kind === 'notebook') {
    const n = Math.max(8, Math.round(h / (w * 0.07)));
    for (let i = 0; i < n; i++) {
      const y = h * (0.05 + (0.9 * i) / (n - 1));
      out.push({ geometry: new THREE.TorusGeometry(d * 0.75, Math.max(d * 0.06, 0.003), 8, 24), mat: 'metal', position: [-w / 2 + d * 0.15, y, 0], rotation: [Math.PI / 2, 0, 0] });
    }
  }
  return out;
}

/** Flat strap following a path in the YZ plane, `width` across x. */
function bandGeometry(path: Vec3[], width: number, thickness: number): THREE.BufferGeometry {
  const line = path.map(([, y, z]) => new THREE.Vector2(-z, y));
  const inner: THREE.Vector2[] = [];
  line.forEach((p, i) => {
    const dir = line[Math.min(i + 1, line.length - 1)].clone().sub(line[Math.max(i - 1, 0)]).normalize();
    inner.push(new THREE.Vector2(p.x - dir.y * thickness, p.y + dir.x * thickness));
  });
  const g = new THREE.ExtrudeGeometry(new THREE.Shape([...line, ...inner.reverse()]), {
    depth: width - thickness * 0.5,
    bevelEnabled: true,
    bevelSize: thickness * 0.2,
    bevelThickness: thickness * 0.25,
    bevelSegments: 3,
  });
  g.translate(0, 0, -(width - thickness * 0.5) / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

/** Thin ribbon along a path in the XY plane, `width` across z. */
function ribbonStrip(path: Vec3[], width: number, closed: boolean): THREE.BufferGeometry {
  const pts = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(...p)), closed).getPoints(48);
  const g = new THREE.PlaneGeometry(1, 1, pts.length - 1, 4);
  const pos = g.attributes.position;
  const n = pts.length;
  for (let i = 0; i < pos.count; i++) {
    const p = pts[i % n];
    const v = Math.floor(i / n) / 4 - 0.5;
    // Pinched at the knot, full at the end of the loop.
    const pinch = 0.45 + 0.55 * Math.min(1, Math.abs(p.x) / (width * 1.2));
    pos.setXYZ(i, p.x, p.y, p.z + v * width * pinch);
  }
  g.computeVertexNormals();
  return g;
}

/** Closed, flexible printed sheet with distinct rear and edge materials. */
function printedSheet(out: MeshDesc[], thickness: number, surface: (u: number, v: number) => Vec3, pos: Vec3, rot: Vec3, back: MatName = 'paper', nx = 32, ny = 12) {
  const g = sheetShell(surface, thickness, nx, ny);
  out.push(
    { geometry: g.front, mat: 'art', position: pos, rotation: rot },
    { geometry: g.back, mat: back, position: pos, rotation: rot },
    { geometry: g.edge, mat: 'paper', position: pos, rotation: rot },
  );
}

/** A protective shell, not a phone with a printed back. */
function buildPhoneCase(w: number, h: number, d: number, ctx: BuildContext): MeshDesc[] {
  const out: MeshDesc[] = [];
  const r = w * 0.15, wall = Math.min(w * 0.045, d * 0.28), backT = d * 0.22;
  const cam = w * 0.4, cx = w / 2 - w * 0.04 - cam / 2, cy = h / 2 - w * 0.04 - cam / 2;
  const cut = cam * 0.94;
  const hole = (x: number) => roundedRectPath(new THREE.Path(), cut, cut, cut * 0.24, x, cy);
  const extrude = (shape: THREE.Shape, depth: number, z: number) => {
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 12 });
    g.translate(0, h / 2, z);
    return g;
  };
  const rim = roundedRectShape(w, h, r);
  rim.holes.push(roundedRectPath(new THREE.Path(), w - wall * 2, h - wall * 2, r - wall));
  out.push({ geometry: extrude(rim, d, -d / 2), mat: 'body' });
  const plate = roundedRectShape(w - wall * 0.35, h - wall * 0.35, r - wall * 0.2);
  plate.holes.push(hole(cx));
  out.push({ geometry: extrude(plate, backT, -d / 2), mat: 'body' });
  if (ctx.frontAspect !== null) {
    const aw = w - w * 0.024, ah = h - w * 0.024;
    const print = roundedRectShape(aw, ah, r * 0.95);
    print.holes.push(hole(-cx));
    out.push({ geometry: shapeArt(print, aw, ah), mat: 'art', position: [0, h / 2, -d / 2 - EPS * 0.25], rotation: [0, Math.PI, 0] });
  }
  const lip = roundedRectShape(cam * 1.08, cam * 1.08, cam * 0.27, cx, cy);
  lip.holes.push(hole(cx));
  out.push({ geometry: extrude(lip, d * 0.12, -d / 2 - d * 0.12), mat: 'trim' });
  return out;
}

function buildDevice(kind: 'phone' | 'phone-case' | 'tablet' | 'watch', w: number, h: number, d: number, ctx: BuildContext): MeshDesc[] {
  if (kind === 'phone-case' && ctx.photo === false) return buildPhoneCase(w, h, d, ctx);
  const out: MeshDesc[] = [];
  const isWatch = kind === 'watch';
  const yc = isWatch ? h * 0.86 : h / 2;
  const radius = w * (kind === 'tablet' ? 0.07 : isWatch ? 0.24 : 0.15);
  const frameMat: MatName = kind === 'phone-case' ? 'body' : 'metal';
  out.push({ geometry: slab(w, h, d, radius, d * 0.25), mat: frameMat, position: [0, yc, 0] });
  const bezel = w * (kind === 'tablet' ? 0.05 : isWatch ? 0.09 : 0.04);
  const sw = w - 2 * bezel;
  const sh = h - 2 * bezel;
  const sr = Math.max(radius - bezel, 0);
  out.push({ geometry: artPlane(w - bezel * 0.6, h - bezel * 0.6, radius * 0.95), mat: 'screen', position: [0, yc, d / 2 + EPS] });
  if (kind !== 'phone-case') faceArt(out, ctx, sw, sh, [0, yc, d / 2 + EPS * 2], [0, 0, 0], false, sr);
  if (kind === 'phone') {
    out.push({ geometry: artPlane(w * 0.3, w * 0.09, w * 0.045), mat: 'screen', position: [0, yc + sh / 2 - w * 0.08, d / 2 + EPS * 3] });
  }
  // Back: color (or back artwork), and a camera block on phones and cases.
  if (!isWatch) {
    const backArt = kind === 'phone-case' ? ctx.frontAspect !== null : ctx.backAspect !== null;
    out.push({
      geometry: artPlane(w - bezel * 0.6, h - bezel * 0.6, radius * 0.95),
      mat: backArt ? (kind === 'phone-case' ? 'art' : 'artBack') : 'body',
      position: [0, yc, -d / 2 - EPS],
      rotation: [0, Math.PI, 0],
    });
    const cam = w * (kind === 'tablet' ? 0.16 : 0.4);
    const cx = w / 2 - bezel - cam / 2;
    const cy = yc + h / 2 - bezel - cam / 2;
    out.push({ geometry: slab(cam, cam, d * 0.25, cam * 0.25, d * 0.05), mat: kind === 'phone-case' ? 'body' : 'metal', position: [cx, cy, -d / 2 - d * 0.1] });
    const lens = kind === 'tablet' ? [[0, 0]] : [[-0.22, 0.22], [-0.22, -0.22], [0.22, 0]];
    for (const [lx, ly] of lens) {
      out.push({ geometry: cyl(cam * 0.17, cam * 0.17, d * 0.3, 32), mat: 'screen', position: [cx + lx * cam, cy + ly * cam, -d / 2 - d * 0.2], rotation: [Math.PI / 2, 0, 0] });
      const at = (z: number): Vec3 => [cx + lx * cam, cy + ly * cam, z];
      out.push({ geometry: new THREE.TorusGeometry(cam * 0.172, cam * 0.018, 12, 48), mat: 'metal', position: at(-d * 0.85) });
      out.push({ geometry: new THREE.TorusGeometry(cam * 0.09, cam * 0.012, 10, 40), mat: 'dark', position: at(-d * 0.852) });
      out.push({ geometry: new THREE.SphereGeometry(cam * 0.07, 24, 12), mat: 'lens', position: at(-d * 0.84), scale: [1, 1, 0.25] });
    }
    // Side keys.
    const keys: [number, number, number][] =
      kind === 'tablet'
        ? [[1, 0.36, 0.05]]
        : [
            [1, 0.2, 0.11],
            [-1, 0.3, 0.035],
            [-1, 0.22, 0.07],
            [-1, 0.13, 0.07],
          ];
    for (const [side, y, len] of keys) {
      out.push({ geometry: softBox(w * 0.018, h * len, d * 0.34, w * 0.006), mat: frameMat, position: [(side * w) / 2, yc + h * y, 0] });
    }
  } else {
    out.push({ geometry: cyl(w * 0.075, w * 0.075, w * 0.07, 32), mat: 'metal', position: [w / 2 + w * 0.025, yc + h * 0.16, 0], rotation: [0, 0, Math.PI / 2] });
    // One band that curves round behind the case, as if closed on a wrist.
    const pts: Vec3[] = [];
    const ry = h * 0.8;
    const rz = h * 0.66;
    for (let i = 0; i <= 48; i++) {
      const a = 0.5 + ((Math.PI * 2 - 1) * i) / 48;
      pts.push([0, yc + Math.sin(a) * ry, -rz + Math.cos(a) * rz]);
    }
    out.push({ geometry: bandGeometry(pts, w * 0.62, d * 0.26), mat: 'body' });
    // Centre the loop on the floor spot.
    for (const m of out) m.position = [m.position?.[0] ?? 0, m.position?.[1] ?? 0, (m.position?.[2] ?? 0) + rz];
  }
  return out;
}

function buildTent(w: number, h: number, d: number, _ctx: BuildContext, rings: boolean): MeshDesc[] {
  const out: MeshDesc[] = [];
  const t = Math.max(d * 0.03, 0.004);
  const L = Math.hypot(h, d / 2);
  const tilt = Math.atan2(d / 2, h);
  for (const s of [1, -1]) {
    const group: MeshDesc[] = [];
    group.push({ geometry: box(w, L, t), mat: 'body', position: [0, L / 2, 0] });
    printedFace(group, w, L, [0, L / 2, t / 2 + EPS], [0, 0, 0], s < 0);
    for (const m of group) {
      // Rotate around the bottom edge, then place at z = ±d/2.
      const g = m.geometry.clone();
      const mtx = new THREE.Matrix4()
        .makeTranslation(0, 0, s * d / 2)
        .multiply(new THREE.Matrix4().makeRotationX(-s * tilt))
        .multiply(new THREE.Matrix4().makeRotationY(s > 0 ? 0 : Math.PI))
        .multiply(new THREE.Matrix4().makeTranslation(...(m.position ?? [0, 0, 0])));
      g.applyMatrix4(mtx);
      m.geometry.dispose();
      out.push({ geometry: g, mat: m.mat });
    }
  }
  if (rings) {
    const n = Math.max(8, Math.round(w / (h * 0.06)));
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + w * (0.06 + (0.88 * i) / (n - 1));
      out.push({ geometry: new THREE.TorusGeometry(h * 0.035, h * 0.004, 8, 20), mat: 'metal', position: [x, h, 0], rotation: [0, Math.PI / 2, 0] });
    }
  } else {
    out.push({ geometry: box(w * 0.9, h * 0.02, d * 0.5), mat: 'dark', position: [0, h * 0.45, 0] });
  }
  return out;
}

function buildComposite(kind: CompositeKind, w: number, h: number, d: number, ctx: BuildContext): MeshDesc[] {
  const out: MeshDesc[] = [];
  const add = (geometry: THREE.BufferGeometry, mat: MatName, position?: Vec3, rotation?: Vec3, renderOrder?: number): MeshDesc => {
    const part: MeshDesc = { geometry, mat, position, rotation, renderOrder };
    out.push(part);
    return part;
  };

  switch (kind) {
    case 'gift-box':
    case 'lid-box': {
      // Rigid board box: an open base and a lid that lifts straight up.
      const lidH = h * 0.3;
      const t = Math.max(Math.min(w, d) * 0.014, 0.012);
      const lift: Vec3 = [0, h * 0.75, 0];
      const bw = w - 2.4 * t;
      const bd = d - 2.4 * t;
      const baseH = h - 1.4 * t;
      const fold = t * 0.7;
      add(wallsGeometry(bw, baseH, bd, t, fold), 'body').mats = WALL_MATS;
      add(box(bw - 2 * t, t, bd - 2 * t), 'interior', [0, t / 2, 0]);
      Object.assign(add(wallsGeometry(w, lidH - t, d, t, fold), 'body', [0, h - lidH, 0]), { mats: LID_WALL_MATS, open: lift });
      Object.assign(add(lidGeometry(w, d, t), 'body', [0, h - t, -d / 2]), { mats: LID_MATS, open: lift });
      // The front print sits below the lid, so the design is never cut by its edge.
      const baseFace = h - lidH;
      printedFace(out, bw - 2 * fold, baseFace, [0, baseFace / 2, bd / 2 + EPS]);
      if (ctx.backAspect !== null) {
        const [pw, ph] = fit(w * 0.8, d * 0.8, ctx.backAspect);
        add(artPlane(pw, ph), 'artBack', [0, h + EPS, 0], [-Math.PI / 2, 0, 0]).open = lift;
      } else if (kind === 'gift-box') {
        // Satin ribbon around the lid with a tied bow.
        const rw = Math.min(w, d) * 0.085;
        const rt = t * 0.25;
        const ribbon = (g: THREE.BufferGeometry, p: Vec3, rot?: Vec3) => (add(g, 'ribbon', p, rot).open = lift);
        ribbon(box(rw, rt, d + rt), [0, h + rt / 2, 0]);
        ribbon(box(w + rt, rt, rw), [0, h + rt / 2 + EPS, 0]);
        for (const s of [1, -1]) {
          ribbon(box(rw, lidH, rt), [0, h - lidH / 2 + rt, (s * (d + rt)) / 2 + EPS]);
          ribbon(box(rt, lidH, rw), [(s * (w + rt)) / 2 + EPS * s, h - lidH / 2 + rt, 0]);
          const L = Math.min(w, d) * 0.24;
          const loop: Vec3[] = [
            [0, 0, 0],
            [s * L * 0.45, L * 0.4, 0],
            [s * L * 0.95, L * 0.42, 0],
            [s * L * 1.05, L * 0.16, 0],
            [s * L * 0.6, L * 0.04, 0],
          ];
          ribbon(ribbonStrip(loop, rw * 1.05, true), [0, h + rt * 2, 0], [0, s * 0.25, 0]);
          ribbon(ribbonStrip([[0, L * 0.02, 0], [s * L * 0.4, L * 0.1, 0], [s * L * 0.75, L * 0.02, 0], [s * L * 1.05, L * 0.05, 0]], rw * 0.9, false), [0, h + rt * 2, 0], [0, s * -0.75, 0]);
        }
        ribbon(softBox(rw * 0.9, rw * 0.6, rw * 1.1, rw * 0.25), [0, h + rw * 0.28, 0]);
      }
      break;
    }
    case 'window-box': {
      add(openBox(w, h, d, [4]), 'body', [0, h / 2, 0]);
      add(openBox(w * 0.985, h * 0.985, d * 0.985, [4]), 'interior', [0, h / 2, 0]);
      const shape = roundedRectShape(w, h, 0);
      shape.holes.push(roundedRectPath(new THREE.Path(), w * 0.62, h * 0.42, w * 0.06, 0, h * 0.06));
      add(shapeArt(shape, w, h), 'art', [0, h / 2, d / 2 + EPS]);
      add(new THREE.PlaneGeometry(w * 0.64, h * 0.44), 'clear', [0, h / 2 + h * 0.06, d / 2 - EPS], undefined, 2);
      // The product seen through the window.
      const pr = Math.min(w * 0.26, d * 0.4);
      add(revolve([[0, 0], [pr, 0], [pr, h * 0.56], [pr * 0.5, h * 0.64], [0, h * 0.64]], pr * 0.35), 'white', [0, h * 0.015, -d * 0.05]);
      add(revolve([[0, h * 0.64], [pr * 0.62, h * 0.64], [pr * 0.62, h * 0.8], [0, h * 0.8]], pr * 0.06), 'gold', [0, h * 0.015, -d * 0.05]);
      break;
    }
    case 'handle-box': {
      // Gable carton: straight walls, a sloped roof with folded-in gussets, and a carry handle on the ridge.
      const y0 = h * 0.6;
      const y1 = h * 0.82;
      const t = Math.max(d * 0.022, 0.012);
      const hw = w / 2;
      const hd = d / 2;
      const fold = Math.min(w, d) * 0.012;
      add(wallsGeometry(w, y0, d, t * 0.4, fold), 'body');
      add(box(w * 0.98, t * 0.3, d * 0.98), 'body', [0, t * 0.15, 0]);
      const roof: Vec3[][] = [];
      for (const s of [1, -1]) {
        const a: Vec3 = [-hw * s, y0, hd * s];
        const b: Vec3 = [hw * s, y0, hd * s];
        roof.push([a, b, [hw * s, y1, t * s], [-hw * s, y1, t * s]]);
        // Gusset: each side folds inward along its middle.
        const apex: Vec3 = [s * (hw - d * 0.3), y0 + (y1 - y0) * 0.52, 0];
        const f: Vec3 = [s * hw, y0, s * hd];
        const k: Vec3 = [s * hw, y0, -s * hd];
        roof.push([f, k, apex], [[s * hw, y1, s * t], f, apex], [k, [s * hw, y1, -s * t], apex]);
      }
      add(facets(roof), 'body');
      const fin = new THREE.Shape(
        roundCorners([[-hw, y1], [hw, y1], [hw * 0.9, h * 0.9], [hw * 0.62, h], [-hw * 0.62, h], [-hw * 0.9, h * 0.9]], h * 0.03, true).map(([x, y]) => new THREE.Vector2(x, y)),
      );
      fin.holes.push(roundedRectPath(new THREE.Path(), w * 0.36, h * 0.07, h * 0.035, 0, h * 0.925));
      const g = new THREE.ExtrudeGeometry(fin, { depth: t * 1.6, bevelEnabled: false, curveSegments: 16 });
      g.translate(0, 0, -t * 0.8);
      add(g, 'body');
      printedFace(out, w - 2 * fold, y0, [0, y0 / 2, hd + EPS]);
      printedFace(out, w - 2 * fold, y0, [0, y0 / 2, -hd - EPS], [0, Math.PI, 0], true);
      break;
    }
    case 'hanging-box': {
      const tabH = h * 0.17;
      const bodyH = h - tabH;
      const t = Math.max(d * 0.03, 0.012);
      const fold = Math.min(w, d) * 0.03;
      add(softBox(w, bodyH, d, fold), 'body', [0, bodyH / 2, 0]);
      printedFace(out, w - 2 * fold, bodyH - 2 * fold, [0, bodyH / 2, d / 2 + EPS]);
      printedFace(out, w - 2 * fold, bodyH - 2 * fold, [0, bodyH / 2, -d / 2 - EPS], [0, Math.PI, 0], true);
      // The hang tab continues the back panel and carries a euro slot.
      const tab = new THREE.Shape();
      const c = tabH * 0.35;
      tab.moveTo(-w / 2 + fold, bodyH - fold * 2);
      tab.lineTo(w / 2 - fold, bodyH - fold * 2);
      tab.lineTo(w / 2 - fold, h - c);
      tab.quadraticCurveTo(w / 2 - fold, h, w / 2 - fold - c, h);
      tab.lineTo(-w / 2 + fold + c, h);
      tab.quadraticCurveTo(-w / 2 + fold, h, -w / 2 + fold, h - c);
      const y = bodyH + tabH * 0.45;
      const sw = w * 0.24;
      const sh = tabH * 0.09;
      const dome = w * 0.075;
      const slot = new THREE.Path();
      slot.moveTo(-sw, y - sh);
      slot.lineTo(sw, y - sh);
      slot.absarc(sw, y, sh, -Math.PI / 2, Math.PI / 2, false);
      slot.lineTo(dome, y + sh);
      slot.absarc(0, y + sh, dome, 0, Math.PI, false);
      slot.lineTo(-sw, y + sh);
      slot.absarc(-sw, y, sh, Math.PI / 2, Math.PI * 1.5, false);
      tab.holes.push(slot);
      const g = new THREE.ExtrudeGeometry(tab, { depth: t, bevelEnabled: false, curveSegments: 16 });
      g.translate(0, 0, -d / 2);
      add(g, 'body');
      break;
    }
    case 'hex-box': {
      const r = Math.min(w, d) / 2 / 1.03;
      const t = r * 0.035;
      const lidH = h * 0.26;
      const lift: Vec3 = [0, h * 0.7, 0];
      const baseH = h - t * 1.5;
      const ring = (ro: number, ri: number) => {
        const g = new THREE.RingGeometry(ri, ro, 6, 1, 0);
        g.rotateX(-Math.PI / 2);
        return g;
      };
      add(prism(r, baseH, 6, true), 'body', [0, baseH / 2, 0]);
      add(prism(r - t, baseH, 6, true), 'interior', [0, baseH / 2, 0]);
      add(prism(r - t * 0.5, t, 6), 'interior', [0, t / 2, 0]);
      add(ring(r, r - t), 'interior', [0, baseH, 0]);
      add(prism(r * 1.035, lidH, 6, true), 'body', [0, h - lidH / 2, 0]).open = lift;
      add(prism(r * 1.035, t, 6), 'body', [0, h - t / 2, 0]).open = lift;
      // Flat front face (side length = r), apothem r·cos30.
      const apo = r * Math.cos(Math.PI / 6);
      printedFace(out, r * 0.99, h - lidH, [0, (h - lidH) / 2, apo + EPS]);
      break;
    }
    case 'clear-box': {
      add(softBox(w, h, d, w * 0.02), 'clear', [0, h / 2, 0], undefined, 2);
      // Folded edges of the plastic sheet catch the light.
      for (const x of [-1, 1]) {
        for (const z of [-1, 1]) add(cyl(w * 0.006, w * 0.006, h * 0.98, 8), 'clear', [(x * w) / 2, h / 2, (z * d) / 2], undefined, 2);
      }
      add(box(w * 0.96, h * 0.03, d * 0.96), 'white', [0, h * 0.015, 0]);
      const pr = Math.min(w, d) * 0.36;
      add(revolve([[0, 0], [pr, 0], [pr, h * 0.44], [0, h * 0.44]], pr * 0.2), 'body', [0, h * 0.032, 0]);
      add(revolve([[0, h * 0.44], [pr * 1.03, h * 0.44], [pr * 1.03, h * 0.66], [0, h * 0.66]], pr * 0.06), 'gold', [0, h * 0.032, 0]);
      if (ctx.photo) add(artPlane(w * 0.8, h * 0.5), 'band', [0, h * 0.5, d / 2 + EPS / 2]);
      if (ctx.frontAspect !== null) {
        const [pw, ph] = fit(w * 0.8, h * 0.5, ctx.frontAspect);
        add(artPlane(pw, ph), 'art', [0, h * 0.5, d / 2 + EPS], undefined, 3);
      }
      break;
    }
    case 'sleeve-box': {
      // A drawer that slides out of a printed sleeve; it rests slightly pulled out.
      const t = Math.max(h * 0.025, 0.012);
      const rest = w * 0.16;
      const x0 = -rest / 2;
      const slide: Vec3 = [w * 0.55, 0, 0];
      const th = h - 2.6 * t;
      const tray = wallsGeometry(w * 0.985, th, d - 2.6 * t, t, t * 0.8);
      Object.assign(add(tray, 'interior', [x0 + rest, 1.3 * t, 0]), { mats: TRAY_MATS, open: slide });
      add(box(w * 0.98 - 2 * t, t, d - 4.6 * t), 'shade', [x0 + rest, 1.3 * t + t / 2, 0]).open = slide;
      const sleeve = wallsGeometry(d, w, h, t, t * 0.9);
      // Lay the folded tube on its side so its openings face left and right.
      sleeve.rotateY(Math.PI / 2);
      sleeve.rotateZ(-Math.PI / 2);
      add(sleeve, 'body', [x0 - w / 2, h / 2, 0]).mats = WALL_MATS;
      const e = t * 0.9;
      printedFace(out, w, h - 2 * e, [x0, h / 2, d / 2 + EPS]);
      printedFace(out, w, d - 2 * e, [x0, h + EPS, 0], [-Math.PI / 2, 0, 0], true);
      break;
    }
    case 'display-box': {
      const t = Math.max(w * 0.01, 0.006);
      const lip = h * 0.22;
      add(box(w, t, d), 'body', [0, t / 2, 0]);
      add(box(w, h, t), 'body', [0, h / 2, -d / 2 + t / 2]);
      add(box(w, lip, t), 'body', [0, lip / 2, d / 2 - t / 2]);
      for (const s of [-1, 1]) {
        const side = new THREE.Shape([
          new THREE.Vector2(-d / 2, 0),
          new THREE.Vector2(d / 2, 0),
          new THREE.Vector2(d / 2, lip),
          new THREE.Vector2(-d / 2, h * 0.62),
        ]);
        const g = new THREE.ExtrudeGeometry(side, { depth: t, bevelEnabled: false });
        g.rotateY(-Math.PI / 2);
        add(g, 'body', [s * (w / 2) - (s > 0 ? 0 : -t), 0, 0]);
      }
      printedFace(out, w, h - h * 0.62, [0, h * 0.81, -d / 2 + t + EPS]);
      printedFace(out, w, lip, [0, lip / 2, d / 2 + EPS], [0, 0, 0], true);
      // Products inside.
      const cols = 4;
      for (let row = 0; row < 2; row++) {
        for (let c = 0; c < cols; c++) {
          const pw = (w * 0.86) / cols;
          add(box(pw * 0.85, h * 0.32, d * 0.3), 'white', [-w * 0.43 + pw * (c + 0.5), t + h * 0.16 + row * h * 0.04, d * 0.18 - row * d * 0.42]);
        }
      }
      break;
    }
    case 'perfume-bottle': {
      const bodyH = h * 0.7;
      // Thick glass: the perfume sits inside with a heavy clear base below it.
      const liquidH = bodyH * 0.72;
      add(softBox(w * 0.84, liquidH, d * 0.68, w * 0.05), 'liquid', [0, bodyH * 0.12 + liquidH / 2, 0], undefined, 1);
      add(softBox(w * 0.86, bodyH * 0.82, d * 0.7, w * 0.055), 'clear', [0, bodyH * 0.12 + bodyH * 0.41, 0], undefined, 1);
      add(softBox(w, bodyH, d, w * 0.07), 'glass', [0, bodyH / 2, 0], undefined, 2);
      add(cyl(w * 0.012, w * 0.012, bodyH * 0.8, 10), 'white', [0, bodyH * 0.56, 0]);
      add(revolve([[0, bodyH], [w * 0.17, bodyH], [w * 0.17, bodyH + h * 0.05], [0, bodyH + h * 0.05]], w * 0.015), 'gold');
      add(softBox(w * 0.46, h * 0.25, d * 0.72, w * 0.03), 'cap', [0, bodyH + h * 0.05 + h * 0.125, 0]);
      if (ctx.photo) add(artPlane(w * 0.7, bodyH * 0.55), 'band', [0, bodyH * 0.5, d / 2 + EPS / 2]);
      if (ctx.frontAspect !== null) {
        const [pw, ph] = fit(w * 0.7, bodyH * 0.55, ctx.frontAspect);
        add(artPlane(pw, ph), 'art', [0, bodyH * 0.5, d / 2 + EPS], undefined, 3);
      }
      break;
    }
    case 'jerry-can': {
      const bodyH = h * 0.82;
      add(slab(w, bodyH, d, w * 0.08, d * 0.08), 'body', [0, bodyH / 2, 0]);
      const handle = roundedRectShape(w * 0.62, h * 0.22, h * 0.05, -w * 0.08, bodyH + h * 0.08);
      handle.holes.push(roundedRectPath(new THREE.Path(), w * 0.44, h * 0.1, h * 0.04, -w * 0.08, bodyH + h * 0.11));
      const g = new THREE.ExtrudeGeometry(handle, { depth: d * 0.22, bevelEnabled: true, bevelSize: d * 0.03, bevelThickness: d * 0.03, bevelSegments: 2 });
      g.translate(0, 0, -d * 0.11);
      add(g, 'body');
      add(cyl(w * 0.07, w * 0.08, h * 0.14, 24), 'cap', [w * 0.36, bodyH + h * 0.05, 0]);
      faceArt(out, ctx, ...fit(w * 0.7, bodyH * 0.6, ctx.frontAspect), [0, bodyH * 0.48, d / 2 + EPS]);
      break;
    }
    case 'pouch':
    case 'chip-bag': {
      add(filmSide(kind, 'front', w, h, d), 'art');
      add(filmSide(kind, 'back', w, h, d), 'artBack');
      if (kind === 'pouch') add(filmBase(kind, w, d), 'body', [0, h * 0.004, 0], [Math.PI / 2, 0, 0]);
      break;
    }
    case 'paper-bag': {
      // Straight at the base, with the side gussets creased inward towards the top.
      const hw = w / 2;
      const hd = d / 2;
      const top = hd * 0.86;
      const tuck = d * 0.13;
      const mid = h * 0.24;
      const sides: Vec3[][] = [];
      for (const s of [1, -1]) {
        const f0: Vec3 = [s * hw, 0, s * hd];
        const b0: Vec3 = [s * hw, 0, -s * hd];
        const f1: Vec3 = [s * hw, h, s * top];
        const b1: Vec3 = [s * hw, h, -s * top];
        const crease0: Vec3 = [s * hw, mid, 0];
        const crease1: Vec3 = [s * (hw - tuck), h, 0];
        sides.push([f0, b0, crease0], [f0, crease0, crease1, f1], [crease0, b0, b1, crease1]);
      }
      add(facets(sides), 'body');
      const lean = Math.atan2(hd - top, h);
      const face = Math.hypot(h, hd - top);
      const zMid = (hd + top) / 2;
      printedFace(out, w, face, [0, h / 2, zMid], [-lean, 0, 0]);
      printedFace(out, w, face, [0, h / 2, -zMid], [lean, Math.PI, 0], true);
      // Inside of the panels, the folded-over rim and the base.
      add(artPlane(w * 0.998, face), 'interior', [0, h / 2, zMid - 0.006], [-lean, 0, 0]);
      add(artPlane(w * 0.998, face), 'interior', [0, h / 2, -zMid + 0.006], [lean, Math.PI, 0]);
      add(box(w * 0.99, h * 0.004, d * 0.99), 'interior', [0, h * 0.004, 0]);
      for (const s of [1, -1]) {
        const z = s * (top - 0.012);
        const handle = tube(
          [
            [-w * 0.17, h * 0.9, z],
            [-w * 0.17, h * 1.0, z],
            [-w * 0.12, h * 1.09, z * 0.96],
            [0, h * 1.12, z * 0.94],
            [w * 0.12, h * 1.09, z * 0.96],
            [w * 0.17, h * 1.0, z],
            [w * 0.17, h * 0.9, z],
          ],
          Math.max(w * 0.009, 0.005),
        );
        add(handle, 'trim');
        add(box(w * 0.46, h * 0.09, 0.004), 'trim', [0, h * 0.93, z - s * 0.01]);
      }
      break;
    }
    case 'takeout-box': {
      const bodyH = h * 0.8;
      const flare = 0.74;
      const rt = w / Math.SQRT2;
      const rb = (w * flare) / Math.SQRT2;
      const walls = cyl(rt, rb, bodyH, 4, true, Math.PI / 4).toNonIndexed();
      walls.computeVertexNormals();
      add(walls, 'body', [0, bodyH / 2, 0]);
      add(box(w * flare, 0.01, d * flare), 'body', [0, 0.005, 0]);
      add(taperedFace(w, w * flare, bodyH, d / 2, (d / 2) * flare), 'art');
      add(taperedFace(w, w * flare, bodyH, d / 2, (d / 2) * flare), 'artBack', undefined, [0, Math.PI, 0]);
      // Folded top: two side flaps under a lid whose tongue tucks over the front.
      const t = Math.max(w * 0.008, 0.005);
      const hw = w / 2;
      const rise = h * 0.07;
      add(
        facets([
          [[-hw, bodyH, hw], [hw, bodyH, hw], [hw * 0.82, bodyH + rise, hw * 0.5], [-hw * 0.82, bodyH + rise, hw * 0.5]],
          [[-hw * 0.82, bodyH + rise, hw * 0.5], [hw * 0.82, bodyH + rise, hw * 0.5], [hw * 0.82, bodyH + rise, -hw * 0.5], [-hw * 0.82, bodyH + rise, -hw * 0.5]],
          [[hw, bodyH, -hw], [-hw, bodyH, -hw], [-hw * 0.82, bodyH + rise, -hw * 0.5], [hw * 0.82, bodyH + rise, -hw * 0.5]],
          [[hw, bodyH, hw], [hw, bodyH, -hw], [hw * 0.82, bodyH + rise, -hw * 0.5], [hw * 0.82, bodyH + rise, hw * 0.5]],
          [[-hw, bodyH, -hw], [-hw, bodyH, hw], [-hw * 0.82, bodyH + rise, hw * 0.5], [-hw * 0.82, bodyH + rise, -hw * 0.5]],
        ]),
        'body',
      );
      const tongue = new THREE.Shape(
        roundCorners([[-w * 0.34, 0], [w * 0.34, 0], [w * 0.2, -d * 0.36], [-w * 0.2, -d * 0.36]], w * 0.07, true).map(([x, y]) => new THREE.Vector2(x, y)),
      );
      const tg = new THREE.ExtrudeGeometry(tongue, { depth: t, bevelEnabled: false, curveSegments: 10 });
      add(tg, 'body', [0, bodyH + rise * 1.12, hw * 0.42], [-Math.PI / 2 + Math.atan2(rise, hw * 0.5) * 1.02 + 0.02, 0, 0], undefined);
      // Wire bail, hooked into the sides.
      add(
        tube(
          [
            [-hw * 0.97, bodyH * 0.86, 0],
            [-hw * 1.03, bodyH * 0.95, 0],
            [-hw * 0.86, h * 1.0, 0],
            [-hw * 0.4, h * 1.09, 0],
            [0, h * 1.1, 0],
            [hw * 0.4, h * 1.09, 0],
            [hw * 0.86, h * 1.0, 0],
            [hw * 1.03, bodyH * 0.95, 0],
            [hw * 0.97, bodyH * 0.86, 0],
          ],
          Math.max(w * 0.007, 0.004),
        ),
        'metal',
      );
      break;
    }
    case 'food-container': {
      const lidH = h * 0.18;
      const bodyH = h - lidH * 0.6;
      add(upright(roundedRectShape(w * 0.97, d * 0.97, w * 0.12), bodyH), 'clear', [0, 0, 0], undefined, 2);
      add(upright(roundedRectShape(w * 0.94, d * 0.94, w * 0.11), bodyH * 0.72), 'interior', [0, 0.002, 0], undefined, 1);
      add(upright(roundedRectShape(w, d, w * 0.13), lidH), 'body', [0, h - lidH, 0]);
      if (ctx.photo) add(artPlane(w * 0.72, bodyH * 0.78), 'band', [0, bodyH * 0.41, d * 0.485 + EPS / 2]);
      if (ctx.frontAspect !== null) {
        const [pw, ph] = fit(w * 0.72, bodyH * 0.78, ctx.frontAspect);
        add(artPlane(pw, ph), 'art', [0, bodyH * 0.41, d * 0.485 + EPS], undefined, 3);
      }
      break;
    }
    case 'hat': {
      const R = w / 2;
      const crownH = h * 0.95;
      const sy = crownH / R;
      const crown = new THREE.SphereGeometry(R, 96, 40, 0, Math.PI * 2, 0, Math.PI / 2);
      add(crown, 'body', [0, h * 0.05, 0]);
      out[out.length - 1].scale = [1, sy, 1];
      const brimLen = Math.max(d - 2 * R, R * 0.6);
      const brim = new THREE.Shape();
      brim.moveTo(-R * 0.9, 0);
      brim.quadraticCurveTo(-R * 0.95, -R * 0.5 - brimLen, 0, -R * 0.62 - brimLen);
      brim.quadraticCurveTo(R * 0.95, -R * 0.5 - brimLen, R * 0.9, 0);
      brim.quadraticCurveTo(0, -R * 0.7, -R * 0.9, 0);
      const bg = new THREE.ExtrudeGeometry(brim, { depth: h * 0.03, bevelEnabled: true, bevelSize: h * 0.01, bevelThickness: h * 0.01, bevelSegments: 2 });
      bg.rotateX(-Math.PI / 2 - 0.12);
      add(bg, 'body', [0, h * 0.05, 0]);
      add(new THREE.SphereGeometry(R * 0.07, 12, 8), 'body', [0, h * 0.05 + crownH, 0]);
      if (ctx.frontAspect !== null) {
        const patch = new THREE.SphereGeometry(R * 1.006, 24, 12, Math.PI / 2 - 0.55, 1.1, 0.5, 0.75);
        add(patch, 'art', [0, h * 0.05, 0]);
        out[out.length - 1].scale = [1, sy, 1];
      }
      break;
    }
    case 'tote-bag': {
      const bagH = h / 1.35;
      add(slab(w, bagH, d, w * 0.01, d * 0.4), 'body', [0, bagH / 2, 0]);
      for (const s of [1, -1]) {
        add(new THREE.TorusGeometry(w * 0.2, Math.max(w * 0.012, 0.004), 8, 32, Math.PI), 'body', [0, bagH, s * d * 0.25]);
      }
      if (ctx.frontAspect !== null) {
        const [pw, ph] = fit(w * 0.7, bagH * 0.6, ctx.frontAspect);
        add(artPlane(pw, ph), 'art', [0, bagH * 0.48, d / 2 + EPS]);
      }
      if (ctx.backAspect !== null) {
        const [pw, ph] = fit(w * 0.7, bagH * 0.6, ctx.backAspect);
        add(artPlane(pw, ph), 'artBack', [0, bagH * 0.48, -d / 2 - EPS], [0, Math.PI, 0]);
      }
      break;
    }
    case 'phone':
    case 'phone-case':
    case 'tablet':
    case 'watch':
      return buildDevice(kind, w, h, d, ctx);
    case 'laptop': {
      const t = Math.max(d * 0.04, 0.008);
      const lidT = t * 0.6;
      const tilt = 0.26;
      const shiftZ = (h * Math.sin(tilt)) / 2;
      add(upright(roundedRectShape(w, d, w * 0.02), t), 'metal', [0, 0, shiftZ]);
      // Recessed keyboard with separate keys, and a glass trackpad the color of the case.
      const kw = w * 0.84;
      const kd = d * 0.4;
      const kz = shiftZ - d * 0.13;
      add(artPlane(kw, kd, w * 0.008), 'screen', [0, t + EPS, kz], [-Math.PI / 2, 0, 0]);
      const rows = [14, 14, 14, 13, 12, 10];
      const rowD = kd / rows.length;
      const keys: THREE.BufferGeometry[] = [];
      rows.forEach((n, row) => {
        const unit = kw / n;
        for (let c = 0; c < n; c++) {
          const space = row === 5 && c >= 3 && c <= 6;
          if (space && c > 3) continue;
          const span = space ? 4 : 1;
          const k = softBox(unit * span - kw * 0.01, t * 0.16, rowD * 0.84, t * 0.05);
          k.translate(-kw / 2 + unit * (c + span / 2), t + t * 0.06, kz - kd / 2 + rowD * (row + 0.5));
          keys.push(k);
        }
      });
      add(mergeGeometries(keys), 'key');
      keys.forEach((k) => k.dispose());
      add(artPlane(w * 0.36, d * 0.3, w * 0.01), 'trackpad', [0, t + EPS, shiftZ + d * 0.28], [-Math.PI / 2, 0, 0]);
      add(cyl(t * 0.35, t * 0.35, w * 0.7, 16), 'dark', [0, t, shiftZ - d / 2 + t * 0.3], [0, 0, Math.PI / 2]);
      // Lid hinged at the back edge, leaning back.
      const lid: MeshDesc[] = [];
      lid.push({ geometry: slab(w, h, lidT, w * 0.02), mat: 'metal', position: [0, h / 2, 0] });
      lid.push({ geometry: artPlane(w * 0.985, h * 0.975, w * 0.015), mat: 'screen', position: [0, h / 2, lidT / 2 + EPS] });
      if (ctx.frontAspect !== null) lid.push({ geometry: artPlane(w * 0.94, h * 0.9), mat: 'art', position: [0, h / 2 + h * 0.01, lidT / 2 + EPS * 2] });
      if (ctx.backAspect !== null) {
        const [pw, ph] = fit(w * 0.5, h * 0.5, ctx.backAspect);
        lid.push({ geometry: artPlane(pw, ph), mat: 'artBack', position: [0, h / 2, -lidT / 2 - EPS], rotation: [0, Math.PI, 0] });
      }
      for (const m of lid) {
        const g = m.geometry.clone();
        const mtx = new THREE.Matrix4()
          .makeTranslation(0, t, shiftZ - d / 2 + lidT / 2)
          .multiply(new THREE.Matrix4().makeRotationX(-tilt))
          .multiply(new THREE.Matrix4().makeTranslation(...(m.position ?? [0, 0, 0])))
          .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...(m.rotation ?? [0, 0, 0]))));
        g.applyMatrix4(mtx);
        m.geometry.dispose();
        out.push({ geometry: g, mat: m.mat });
      }
      break;
    }
    case 'book':
    case 'magazine':
    case 'notebook':
      return buildBook(w, h, d, ctx, kind);
    case 'brochure': {
      const pw = w / 3;
      const a = 0.42;
      const t = Math.max(d, 0.002);
      const dirs = [a, -a, a];
      let x = 0;
      let z = 0;
      const panels: { cx: number; cz: number; phi: number }[] = [];
      for (const ang of dirs) {
        const dx = Math.cos(ang) * pw;
        const dz = Math.sin(ang) * pw;
        panels.push({ cx: x + dx / 2, cz: z + dz / 2, phi: Math.atan2(-dz, dx) });
        x += dx;
        z += dz;
      }
      const ox = x / 2;
      const oz = (Math.sin(a) * pw) / 2;
      panels.forEach((p, i) => {
        const base: Vec3 = [p.cx - ox, h / 2, p.cz - oz];
        add(box(pw, h, t), 'paper', base, [0, p.phi, 0]);
        const nx = Math.sin(p.phi) * (t / 2 + EPS);
        const nz = Math.cos(p.phi) * (t / 2 + EPS);
        printedFace(out, pw, h, [base[0] + nx, h / 2, base[2] + nz], [0, p.phi, 0], false, 0, [i / 3, (i + 1) / 3, 0, 1]);
        printedFace(out, pw, h, [base[0] - nx, h / 2, base[2] - nz], [0, p.phi + Math.PI, 0], true, 0, [1 - (i + 1) / 3, 1 - i / 3, 0, 1]);
      });
      break;
    }
    case 'calendar':
      return buildTent(w, h, d, ctx, true);
    case 'sign':
      return buildTent(w, h, d, ctx, false);
    case 'poster': {
      const t = Math.max(d, 0.002);
      const sheetH = h;
      if (ctx.photo === false) {
        printedSheet(out, t, (u, v) => [(u - 0.5) * w, (v - 0.5) * sheetH, Math.sin(Math.PI * v) * (0.018 + 0.008 * Math.cos(u * Math.PI * 2)) * w], [0, sheetH / 2 + h * 0.01, 0], [0, 0, 0]);
      } else {
        add(box(w, sheetH, t), 'paper', [0, sheetH / 2 + h * 0.01, 0]);
        printedFace(out, w, sheetH, [0, sheetH / 2 + h * 0.01, t / 2 + EPS]);
      }
      for (const y of [h * 0.01, sheetH + h * 0.01]) {
        add(box(w * 1.04, h * 0.022, Math.max(h * 0.02, t * 3)), 'wood', [0, y, 0]);
      }
      const top = sheetH + h * 0.01;
      for (const s of [-1, 1]) {
        const len = Math.hypot(w * 0.3, h * 0.1);
        add(cyl(0.002, 0.002, len, 6), 'dark', [s * w * 0.15, top + h * 0.05, 0], [0, 0, s * Math.atan2(w * 0.3, h * 0.1)]);
      }
      break;
    }
    case 'paper':
    case 'envelope': {
      const t = Math.max(d, 0.0015);
      if (ctx.photo === false) {
        const amplitude = Math.min(w, h) * (kind === 'envelope' ? 0.013 : 0.045);
        printedSheet(out, t, (u, v) => [(u - 0.5) * w, (v - 0.5) * h,
          amplitude * (kind === 'envelope' ? Math.sin(Math.PI * u) * Math.sin(Math.PI * v) : 0.7 * Math.pow(u * v, 3) + Math.pow((1 - u) * (1 - v), 4))],
          [0, t / 2, 0], [-Math.PI / 2, 0, 0], 'artBack');
      } else {
        add(box(w, t, h), 'paper', [0, t / 2, 0]);
        printedFace(out, w, h, [0, t + EPS, 0], [-Math.PI / 2, 0, 0]);
        printedFace(out, w, h, [0, -EPS, 0], [Math.PI / 2, 0, Math.PI], true);
      }
      break;
    }
    case 'card': {
      const t = Math.max(d, 0.002);
      // A second card underneath shows the back.
      const back: Vec3 = [w * 0.16, t / 2, -h * 0.18];
      add(box(w, t, h), 'paper', back, [0, 0.35, 0]);
      printedFace(out, w, h, [back[0], t + EPS, back[2]], [-Math.PI / 2, 0, 0.35], true);
      const front: Vec3 = [-w * 0.1, t * 1.5 + t, h * 0.12];
      add(box(w, t, h), 'paper', front, [0, -0.12, 0]);
      printedFace(out, w, h, [front[0], front[1] + t / 2 + EPS, front[2]], [-Math.PI / 2, 0, -0.12]);
      break;
    }
    case 'folder': {
      const t = Math.max(d * 0.3, 0.003);
      add(box(w, h, t), 'body', [0, h / 2, -t]);
      add(box(w * 0.94, h * 0.96, t * 0.3), 'paper', [w * 0.02, h * 0.49, 0]);
      const g = box(w, h, t);
      const art = artPlane(w, h);
      const mtx = new THREE.Matrix4().makeTranslation(-w / 2, 0, t * 1.2).multiply(new THREE.Matrix4().makeRotationY(-0.35));
      g.applyMatrix4(new THREE.Matrix4().makeTranslation(w / 2, h / 2, 0).premultiply(mtx));
      art.applyMatrix4(new THREE.Matrix4().makeTranslation(w / 2, h / 2, t / 2 + EPS).premultiply(mtx));
      add(g, 'body');
      add(art, 'art');
      break;
    }
    case 'lanyard': {
      const t = Math.max(d, 0.002);
      add(slab(w, h, t, w * 0.06), 'white', [0, h / 2, 0]);
      printedFace(out, w * 0.98, h * 0.98, [0, h / 2, t / 2 + EPS], [0, 0, 0], false, w * 0.06);
      printedFace(out, w * 0.98, h * 0.98, [0, h / 2, -t / 2 - EPS], [0, Math.PI, 0], true, w * 0.06);
      add(box(w * 0.18, h * 0.08, t * 3), 'metal', [0, h * 1.04, 0]);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, h * 1.08, 0),
        new THREE.Vector3(w * 0.3, h * 1.6, -w * 0.04),
        new THREE.Vector3(w * 0.5, h * 2.3, -w * 0.15),
        new THREE.Vector3(0, h * 2.85, -w * 0.3),
        new THREE.Vector3(-w * 0.5, h * 2.3, -w * 0.15),
        new THREE.Vector3(-w * 0.3, h * 1.6, -w * 0.04),
        new THREE.Vector3(0, h * 1.08, 0),
      ]);
      const strap = new THREE.TubeGeometry(curve, 160, w * 0.075, 12, false);
      // Woven strap: wide and flat.
      strap.scale(1, 1, 0.35);
      add(strap, 'body');
      break;
    }
    case 'banner': {
      const baseH = h * 0.06;
      const depth = Math.max(d, w * 0.3);
      add(slab(w * 1.04, baseH, depth * 0.3, baseH * 0.4), 'metal', [0, baseH / 2, 0]);
      for (const s of [-1, 1]) add(box(w * 0.04, baseH * 0.2, depth), 'metal', [s * w * 0.42, baseH * 0.1, 0]);
      const panelH = h - baseH * 0.6;
      if (ctx.photo === false) {
        printedSheet(out, Math.max(w * 0.001, 0.0005), (u, v) => [(u - 0.5) * w, (v - 0.5) * panelH,
          w * 0.022 * Math.sin(Math.PI * v) * (0.55 + 0.45 * Math.cos(u * Math.PI * 2))],
          [0, baseH * 0.6 + panelH / 2, depth * 0.05], [0, 0, 0]);
      } else {
        add(box(w, panelH, 0.002), 'paper', [0, baseH * 0.6 + panelH / 2, depth * 0.05]);
        printedFace(out, w, panelH, [0, baseH * 0.6 + panelH / 2, depth * 0.05 + 0.001 + EPS]);
      }
      add(cyl(w * 0.008, w * 0.008, w * 1.02, 12), 'metal', [0, h, depth * 0.05], [0, 0, Math.PI / 2]);
      add(cyl(w * 0.006, w * 0.006, h, 8), 'metal', [0, h / 2, -depth * 0.05]);
      break;
    }
    case 'flag': {
      const poleH = h * 2.6;
      const poleX = -w / 2 - w * 0.02;
      add(cyl(w * 0.012, w * 0.015, poleH, 16), 'metal', [poleX, poleH / 2, 0]);
      add(new THREE.SphereGeometry(w * 0.025, 16, 12), 'gold', [poleX, poleH + w * 0.02, 0]);
      if (ctx.photo === false) {
        printedSheet(out, Math.max(d, w * 0.001), (u, v) => [(u - 0.5) * w,
          (v - 0.5) * h - 0.035 * h * u * u,
          Math.sin(u * Math.PI * 2.8 + (v - 0.5) * 1.2) * w * 0.055 * u],
          [poleX + w / 2 + w * 0.012, poleH - h / 2 - h * 0.04, 0], [0, 0, 0], ctx.backAspect === null ? 'art' : 'artBack', 48, 16);
        break;
      }
      const g = new THREE.PlaneGeometry(w, h, 40, 1);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const u = pos.getX(i) / w + 0.5;
        pos.setZ(i, Math.sin(u * Math.PI * 2.2) * w * 0.05 * u);
      }
      g.computeVertexNormals();
      add(g, 'art', [poleX + w / 2 + w * 0.012, poleH - h / 2 - h * 0.04, 0]);
      break;
    }
    case 'frame': {
      const f = Math.min(w, h) * 0.07;
      const depth = Math.max(d, 0.01);
      const outer = roundedRectShape(w, h, 0);
      outer.holes.push(roundedRectPath(new THREE.Path(), w - 2 * f, h - 2 * f, 0));
      const fg = new THREE.ExtrudeGeometry(outer, { depth, bevelEnabled: true, bevelSize: f * 0.08, bevelThickness: f * 0.08, bevelSegments: 2 });
      fg.translate(0, h / 2, -depth / 2);
      add(fg, 'body', [0, 0, 0]);
      add(new THREE.PlaneGeometry(w - 2 * f, h - 2 * f), 'paper', [0, h / 2, -depth * 0.1]);
      const m = Math.min(w, h) * 0.06;
      printedFace(out, w - 2 * f - 2 * m, h - 2 * f - 2 * m, [0, h / 2, -depth * 0.1 + EPS]);
      add(new THREE.PlaneGeometry(w - 2 * f, h - 2 * f), 'clear', [0, h / 2, depth * 0.3], undefined, 2);
      break;
    }
    case 'billboard': {
      const panelBottom = h * 0.85;
      const t = Math.max(d, w * 0.03);
      add(box(w * 1.04, h * 1.06, t), 'dark', [0, panelBottom + h / 2, 0]);
      printedFace(out, w, h, [0, panelBottom + h / 2, t / 2 + EPS]);
      add(box(w * 0.06, panelBottom, w * 0.06), 'metal', [0, panelBottom / 2, -t * 0.2]);
      add(box(w * 1.02, h * 0.03, t * 3), 'metal', [0, panelBottom - h * 0.04, t]);
      for (const x of [-0.3, 0, 0.3]) {
        add(box(w * 0.01, w * 0.01, t * 2.5), 'metal', [x * w, panelBottom + h * 1.06, t * 1.2]);
        add(box(w * 0.05, w * 0.02, w * 0.03), 'dark', [x * w, panelBottom + h * 1.05, t * 2.4]);
      }
      break;
    }
    case 'label-roll':
      return buildLabelRoll(w, h, d);
    case 'peel-sticker':
      return buildPeelSticker(w, h);
    case 'insert': {
      const shape = roundedRectShape(w, d, w * 0.02);
      const n = 3;
      const holeR = Math.min(w / (n * 2.6), d * 0.3);
      for (let i = 0; i < n; i++) {
        const hole = new THREE.Path();
        hole.absarc(-w / 2 + (w * (i + 0.5)) / n, 0, holeR, 0, Math.PI * 2, true);
        shape.holes.push(hole);
      }
      add(upright(shape, h), 'body');
      // Foam wells in shade, so their depth reads against pale foam.
      for (let i = 0; i < n; i++) {
        const x = -w / 2 + (w * (i + 0.5)) / n;
        add(cyl(holeR * 0.985, holeR * 0.985, h * 0.98, 64, true), 'well', [x, h * 0.49, 0]);
        add(new THREE.CircleGeometry(holeR, 48), 'well', [x, h * 0.04, 0], [-Math.PI / 2, 0, 0]);
      }
      const top = shapeArt(shape, w, d);
      add(top, 'art', [0, h + EPS, 0], [-Math.PI / 2, 0, 0]);
      break;
    }
  }
  return out;
}

export function buildObject(kind: ObjectKind, w: number, h: number, d: number, ctx: BuildContext): MeshDesc[] {
  if (isLathe(kind)) return buildLathe(kind, w, h, ctx);
  if (isGarment(kind)) return buildGarment(kind, w, h, d, ctx);
  return buildComposite(kind, w, h, d, ctx);
}

/* ------------------------------------------------------------------ */
/* Materials                                                          */
/* ------------------------------------------------------------------ */

type Materials = Record<MatName, THREE.MeshPhysicalMaterial>;

function makeMaterials(): Materials {
  const std = (p: THREE.MeshPhysicalMaterialParameters) => new THREE.MeshPhysicalMaterial(p);
  return {
    body: std({ side: THREE.DoubleSide }),
    trim: std({ side: THREE.DoubleSide }),
    art: std({ side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    artBack: std({ side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    band: std({ side: THREE.DoubleSide }),
    interior: std({ color: '#ece9e2', roughness: 0.9, side: THREE.DoubleSide }),
    glass: makeGlass('#f4f9fc', 0.07),
    glassGreen: makeGlass('#183c22', 0.8),
    glassAmber: makeGlass('#5a2a0c', 0.8),
    clear: makeGlass('#eef5fa', 0.08, 0.35, 0.08),
    liquid: makeGlass('#ffffff', 0.55, 0.3, 0.1),
    cap: std({ color: '#1f2329', roughness: 0.35 }),
    white: std({ color: '#f8fafc', roughness: 0.4 }),
    metal: std({ color: '#d4d7dc', roughness: 0.24, metalness: 1 }),
    gold: std({ color: '#d2ab62', roughness: 0.24, metalness: 1 }),
    cork: std({ color: '#b08654', roughness: 0.9 }),
    wax: std({ roughness: 0.7 }),
    paper: std({ color: '#fbfaf7', roughness: 0.85 }),
    dark: std({ color: '#111827', roughness: 0.5 }),
    screen: std({ color: '#05070b', roughness: 0.15, metalness: 0.2 }),
    wood: std({ color: '#9a6b3f', roughness: 0.7 }),
    shade: std({ color: '#c9c4ba', roughness: 0.95, side: THREE.DoubleSide }),
    well: std({ color: '#8d8a84', roughness: 1, side: THREE.DoubleSide }),
    ribbon: std({ color: '#c39a4e', roughness: 0.38, sheen: 1, sheenRoughness: 0.4, sheenColor: new THREE.Color('#ffe9bd'), side: THREE.DoubleSide }),
    lens: std({ color: '#1b2a55', roughness: 0.05, clearcoat: 1 }),
    key: std({ color: '#2a2d33', roughness: 0.6 }),
    trackpad: std({ color: '#bcc1c9', roughness: 0.35, metalness: 0.5 }),
  };
}

function setSurface(m: THREE.MeshPhysicalMaterial, map: THREE.Texture | null, baseColor: string, finish: FinishId, fabric: boolean) {
  const f = FINISHES[finish];
  const before = `${!!m.map}|${!!m.bumpMap}|${m.transparent}`;
  m.map = map;
  m.transparent = !!map?.userData.alpha;
  m.bumpMap = fabric ? getFabricTexture() : null;
  m.bumpScale = fabric ? 0.35 : 1.2;
  m.color.set(map ? '#ffffff' : (f.baseColor ?? baseColor));
  m.roughness = fabric ? Math.max(f.roughness, 0.85) : f.roughness;
  m.metalness = fabric ? 0 : f.metalness;
  applyCoat(m, fabric ? 'kraft' : finish);
  if (before !== `${!!m.map}|${!!m.bumpMap}|${m.transparent}`) m.needsUpdate = true;
}

/** Objects whose front artwork is a separate sticker or print sized to the design itself. */
const FRONT_OVERLAY: ReadonlySet<ObjectKind> = new Set<ObjectKind>(['clear-box', 'food-container', 'perfume-bottle', 'jerry-can']);
const BACK_OVERLAY: ReadonlySet<ObjectKind> = new Set<ObjectKind>(['laptop', 'gift-box', 'lid-box']);
/** Boxes that lead with their top: it repeats the front design until it gets its own. */
export const TOP_REPEATS_FRONT: ReadonlySet<ObjectKind> = new Set<ObjectKind>(['lid-box', 'sleeve-box']);

/** Screens, badges and framed prints are white behind the design, whatever color the product has. */
const WHITE_GROUND: ReadonlySet<ObjectKind> = new Set<ObjectKind>(['phone', 'tablet', 'laptop', 'watch', 'frame', 'lanyard']);

/** Where a logo can sit without being covered, cut or turned away from the viewer. */
function safeArea(kind: ObjectKind, w: number, h: number, d: number): SafeArea | undefined {
  if (isLathe(kind)) return LATHE_SPECS[kind].label?.wrap === 'full' ? [0.33, 0.67, 0.06, 0.94] : undefined;
  switch (kind) {
    case 'window-box':
      return [0.06, 0.94, 0.03, 0.33];
    case 'takeout-box':
      return [0.17, 0.83, 0.06, 0.82];
    case 'phone-case':
      return [0.08, 0.92, 0.06, 0.94 - (w * 0.46) / h];
    case 'insert':
      return [0.05, 0.95, 0.04, 0.47 - Math.min(w / 7.8, d * 0.3) / d];
    case 'pouch':
      return [0.1, 0.9, 0.12, 0.84];
    case 'chip-bag':
      return [0.1, 0.9, 0.1, 0.9];
    default:
      return undefined;
  }
}

/** The printed surfaces of an object at this size, for placing artwork on them. */
export function objectSurfaces(kind: ObjectKind, size: [number, number, number], textures: TextureMap): Surfaces {
  if (garmentModel(kind)) return {};
  const [w, h, d] = size;
  const meshes = buildObject(kind, w, h, d, { frontAspect: textureAspect(textures.front), backAspect: textureAspect(textures.back) });
  const aspect = (mat: MatName) => uvAspect(meshes.filter((m) => m.mat === mat));
  const front = aspect('art');
  const back = aspect('artBack');
  meshes.forEach((m) => m.geometry.dispose());
  const safe = safeArea(kind, w, h, d);
  const background = WHITE_GROUND.has(kind) ? '#ffffff' : undefined;
  const sticker = isLathe(kind) && !LATHE_SPECS[kind].label?.always;
  return {
    ...(front !== null && { front: { aspect: front, safe, background, overlay: sticker || FRONT_OVERLAY.has(kind) } }),
    ...(back !== null && { back: { aspect: back, safe, background, overlay: BACK_OVERLAY.has(kind) } }),
  };
}

/** Width and height of the front print, in the units of `size`. Null for clothes, which take a print of any shape. */
export function frontPrintSize(kind: ObjectKind, [w, h, d]: [number, number, number]): { width: number; height: number } | null {
  if (garmentModel(kind)) return null;
  const measure = (frontAspect: number | null) => {
    const meshes = buildObject(kind, w, h, d, { frontAspect, backAspect: null });
    const size = uvSize(meshes.filter((m) => m.mat === 'art'));
    meshes.forEach((m) => m.geometry.dispose());
    return size;
  };
  // Some products only get a label or a lit screen once there is a design; those are measured with a square one.
  return measure(null) ?? measure(1);
}

interface ObjectMeshProps {
  kind: ObjectKind;
  size: [number, number, number];
  textures: TextureMap;
  baseColor: string;
  finish: FinishId;
  /** Shared opening target (0..1), read every frame. */
  openRef: MutableRefObject<number>;
  /** Size and position of the print on garments; other surfaces get artwork that is already placed. */
  placement: Placement;
}

export function ObjectMesh(props: ObjectMeshProps) {
  const spec = garmentModel(props.kind);
  if (!spec) return <BuiltObject {...props} />;
  const { size, textures, baseColor, finish, placement } = props;
  return (
    <ModelBoundary key={spec.url} fallback={<BuiltObject {...props} />}>
      <Suspense fallback={null}>
        <GarmentModel spec={spec} size={size} baseColor={baseColor} finish={finish} front={textures.front} back={textures.back} placement={placement} />
      </Suspense>
    </ModelBoundary>
  );
}

/** Objects built from code: everything without a model file, and the fallback when a file can't load. */
function BuiltObject({
  kind,
  size,
  textures,
  baseColor,
  finish,
  openRef,
}: ObjectMeshProps) {
  const [w, h, d] = size;
  const front = textures.front;
  const back = textures.back;
  const frontAspect = textureAspect(front);
  const backAspect = textureAspect(back);
  const photo = useContext(PhotoMode);
  const fabric = isGarment(kind) || kind === 'hat' || kind === 'tote-bag';

  const meshes = useMemo(
    () => buildObject(kind, w, h, d, { frontAspect, backAspect, photo }),
    [kind, w, h, d, frontAspect, backAspect, photo],
  );
  useEffect(() => () => meshes.forEach((m) => m.geometry.dispose()), [meshes]);

  const materials = useMemo(makeMaterials, []);
  // Next to vials with a cap color of their own, the caps match.
  const look = useContext(VialLook);
  if (look) (materials.cap as THREE.MeshPhysicalMaterial).color.set(look.cap);
  useEffect(() => () => Object.values(materials).forEach((m) => m.dispose()), [materials]);

  useEffect(() => {
    setSurface(materials.body, null, baseColor, finish, fabric);
    setSurface(materials.trim, null, new THREE.Color(baseColor).multiplyScalar(0.8).getStyle(), finish, fabric);
    setSurface(materials.art, front ?? null, baseColor, finish, fabric);
    setSurface(materials.artBack, back ?? null, baseColor, finish, fabric);
    setSurface(materials.band, null, baseColor, finish, fabric);
    if (kind === 'pouch' || kind === 'chip-bag') {
      // Laminated film: always some sheen, so folds and the full belly catch the softboxes.
      for (const m of [materials.art, materials.artBack]) {
        m.clearcoat = Math.max(m.clearcoat, 0.7);
        m.clearcoatRoughness = Math.min(m.clearcoatRoughness, 0.26);
      }
    }
    materials.liquid.color.set(baseColor);
    materials.wax.color.set(baseColor);
  }, [materials, kind, front, back, baseColor, finish, fabric]);

  // Lids and drawers ease towards the shared open value.
  const meshRefs = useRef<(THREE.Mesh | null)[]>([]);
  const shown = useRef(openRef.current);
  useFrame((_, delta) => {
    const target = openRef.current;
    shown.current += (target - shown.current) * Math.min(1, delta * 8);
    if (Math.abs(target - shown.current) < 1e-4) shown.current = target;
    meshes.forEach((m, i) => {
      const mesh = meshRefs.current[i];
      if (!m.open || !mesh) return;
      const [x, y, z] = m.position ?? [0, 0, 0];
      mesh.position.set(x + m.open[0] * shown.current, y + m.open[1] * shown.current, z + m.open[2] * shown.current);
    });
  });

  // The scene sizes objects by their bounds; wide-bodied lathe shapes are scaled to depth.
  const zScale = isLathe(kind) && w > 0 ? d / w : 1;

  return (
    // A phone case is about its back, so it faces the camera back-first.
    <group scale={[1, 1, zScale]} rotation={[0, kind === 'phone-case' ? Math.PI : 0, 0]}>
      {meshes.map((m, i) => (
        <mesh
          key={i}
          ref={(mesh) => {
            meshRefs.current[i] = mesh;
          }}
          geometry={m.geometry}
          material={m.mats ? m.mats.map((name) => materials[name]) : materials[m.mat]}
          // Always explicit: a reused mesh would otherwise keep the previous part's transform.
          position={m.position ?? [0, 0, 0]}
          rotation={m.rotation ?? [0, 0, 0]}
          scale={m.scale ?? [1, 1, 1]}
          renderOrder={m.renderOrder ?? 0}
        />
      ))}
    </group>
  );
}
