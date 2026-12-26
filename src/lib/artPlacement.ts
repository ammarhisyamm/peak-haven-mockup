import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { FaceKey } from '../constants/presets';

/**
 * Puts artwork on a printed surface without changing its proportions. Uploads rarely have the exact
 * shape of the surface, so the image is drawn onto a canvas of the surface's own shape: whole or
 * filling, with the rest of the surface continuing the artwork's edges or showing the base color.
 */

export interface Placement {
  /**
   * whole = the entire design is visible, fill = the design covers the surface and may be cropped,
   * auto = photos fill, everything else stays whole.
   */
  fit: 'auto' | 'whole' | 'fill';
  /** Size relative to the automatic size. */
  size: number;
  /** Shift as a fraction of the surface: right and up are positive. */
  x: number;
  y: number;
  /** Boxes: cut the upload up as a full dieline (true) or show all of it on every side (false). Decided by its shape when unset. */
  dieline?: boolean;
}

export const DEFAULT_PLACEMENT: Placement = { fit: 'auto', size: 1, x: 0, y: 0 };

export function isDefaultPlacement(p: Placement): boolean {
  return p.fit === 'auto' && p.size === 1 && p.x === 0 && p.y === 0;
}

/** An upload within this ratio of the dieline's shape is taken as a full dieline. */
const DIELINE_TOLERANCE = 1.02;

export function isDielineShaped(imageAspect: number, dielineAspect: number): boolean {
  return Math.max(imageAspect / dielineAspect, dielineAspect / imageAspect) < DIELINE_TOLERANCE;
}

/** Left, right, bottom, top in 0..1 of the surface. */
export type SafeArea = [number, number, number, number];

export interface Surface {
  /** Real width / height of the surface. */
  aspect: number;
  /** Part of the surface that is flat, uncovered and seen from the front; logos are centred here. */
  safe?: SafeArea;
  /** The surface lies on top of the product, so see-through artwork stays see-through. */
  overlay?: boolean;
  /** Color behind see-through artwork when it isn't the product's own, e.g. a screen or framed paper. */
  background?: string;
}

export type Surfaces = Partial<Record<FaceKey, Surface>>;
type Textures = Partial<Record<FaceKey, THREE.Texture>>;

/** A design this close to the surface's shape is treated as made for it, and trimmed slightly to fill it. */
const NEAR_FIT = 1.08;
/** Beyond this difference in shape the design is a logo or image rather than a full print. */
const LOOSE_FIT = 1.25;
/** Space kept around see-through logos. */
const LOGO_MARGIN = 0.12;

interface Pixels {
  image: CanvasImageSource;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The part of the image a texture shows (dieline slices show one panel). */
function sourcePixels(texture: THREE.Texture): Pixels | null {
  const image = texture.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!image?.width || !image?.height) return null;
  const { repeat, offset } = texture;
  return {
    image,
    x: offset.x * image.width,
    y: (1 - offset.y - repeat.y) * image.height,
    w: repeat.x * image.width,
    h: repeat.y * image.height,
  };
}

interface ImageTraits {
  alpha: boolean;
  /** Edges are calm enough to continue outwards without visible streaks. */
  calmEdges: boolean;
  /** Average color along the edges. */
  edgeColor: string;
}

const traitsCache = new WeakMap<THREE.Texture, ImageTraits>();

function imageTraits(texture: THREE.Texture, src: Pixels): ImageTraits {
  const known = traitsCache.get(texture);
  if (known) return known;
  const n = 96;
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = n;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src.image, src.x, src.y, src.w, src.h, 0, 0, n, n);
  const px = ctx.getImageData(0, 0, n, n).data;
  let clear = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 245) clear++;

  let steps = 0;
  let change = 0;
  const sum = [0, 0, 0];
  const line = (at: (i: number) => number) => {
    for (let i = 0; i < n; i++) {
      const p = at(i) * 4;
      for (let c = 0; c < 3; c++) {
        sum[c] += px[p + c];
        if (i) change += Math.min(Math.abs(px[p + c] - px[at(i - 1) * 4 + c]), 40);
      }
      if (i) steps += 3;
    }
  };
  line((i) => i);
  line((i) => (n - 1) * n + i);
  line((i) => i * n);
  line((i) => i * n + n - 1);
  const mean = sum.map((s) => Math.round(s / (4 * n)));
  const traits: ImageTraits = {
    alpha: clear > n * n * 0.004,
    calmEdges: change / steps < 3,
    edgeColor: `rgb(${mean.join(',')})`,
  };
  traitsCache.set(texture, traits);
  return traits;
}

/** Continues the border pixels of the drawn image out to the canvas edges. */
function extendEdges(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const { canvas } = ctx;
  const x0 = Math.max(0, Math.ceil(x) + 1);
  const x1 = Math.min(canvas.width, Math.floor(x + w) - 1);
  const y0 = Math.max(0, Math.ceil(y) + 1);
  const y1 = Math.min(canvas.height, Math.floor(y + h) - 1);
  if (x1 <= x0 || y1 <= y0) return;
  // Smoothing would blend the stretched pixels with what lies next to them.
  ctx.imageSmoothingEnabled = false;
  if (x0 > 1) ctx.drawImage(canvas, x0, y0, 1, y1 - y0, 0, y0, x0, y1 - y0);
  if (x1 < canvas.width - 1) ctx.drawImage(canvas, x1 - 1, y0, 1, y1 - y0, x1, y0, canvas.width - x1, y1 - y0);
  if (y0 > 1) ctx.drawImage(canvas, 0, y0, canvas.width, 1, 0, 0, canvas.width, y0);
  if (y1 < canvas.height - 1) ctx.drawImage(canvas, 0, y1 - 1, canvas.width, 1, 0, y1, canvas.width, canvas.height - y1);
}

/** Draws one face. Returns null when the texture already fits as it is. */
function placeTexture(source: THREE.Texture, surface: Surface, place: Placement, baseColor: string, maxSide: number): THREE.Texture | null {
  const src = sourcePixels(source);
  if (!src) return null;
  const { alpha, calmEdges, edgeColor } = imageTraits(source, src);
  const imageAspect = src.w / src.h;
  const { aspect } = surface;
  const mismatch = Math.max(imageAspect / aspect, aspect / imageAspect);
  if (mismatch < 1.005 && !alpha && isDefaultPlacement(place)) return null;

  const canvas = document.createElement('canvas');
  const side = Math.min(maxSide, Math.max(512, src.w, src.h) * Math.min(mismatch, 2));
  canvas.width = Math.max(2, Math.round(aspect >= 1 ? side : side * aspect));
  canvas.height = Math.max(2, Math.round(aspect >= 1 ? side / aspect : side));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  const keepClear = alpha && !!surface.overlay;
  if (!keepClear) {
    ctx.fillStyle = alpha ? (surface.background ?? baseColor) : edgeColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // Area the design is fitted into, in canvas pixels.
  const photo = !alpha && !calmEdges;
  const filling = place.fit === 'fill' || (place.fit === 'auto' && (photo || (!alpha && mismatch < NEAR_FIT)));
  const madeForSurface = !alpha && mismatch < LOOSE_FIT;
  const [l, r, b, t] = filling || madeForSurface ? [0, 1, 0, 1] : (surface.safe ?? [0, 1, 0, 1]);
  const margin = alpha && !filling && !surface.overlay ? LOGO_MARGIN : 0;
  const areaW = (r - l) * canvas.width * (1 - 2 * margin);
  const areaH = (t - b) * canvas.height * (1 - 2 * margin);
  const scale = (filling ? Math.max(areaW / src.w, areaH / src.h) : Math.min(areaW / src.w, areaH / src.h)) * place.size;
  const w = src.w * scale;
  const h = src.h * scale;
  const x = ((l + r) / 2 + place.x) * canvas.width - w / 2;
  const y = (1 - (b + t) / 2 - place.y) * canvas.height - h / 2;
  ctx.drawImage(src.image, src.x, src.y, src.w, src.h, x, y, w, h);
  if (!alpha && calmEdges) extendEdges(ctx, x, y, w, h);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = source.colorSpace;
  texture.anisotropy = source.anisotropy;
  texture.userData.alpha = keepClear;
  return texture;
}

/** Places every face's artwork on its surface. Faces without a known surface are passed through. */
export function usePlacedTextures(textures: Textures, surfaces: Surfaces, place: Placement, baseColor: string): Textures {
  const surfacesKey = JSON.stringify(surfaces);
  const placeKey = JSON.stringify(place);
  const placed = useMemo(() => {
    const out: Textures = { ...textures };
    const faces = Object.keys(textures) as FaceKey[];
    const maxSide = faces.length > 2 ? 1280 : 2048;
    for (const face of faces) {
      const source = textures[face];
      const surface = surfaces[face];
      const next = source && surface ? placeTexture(source, surface, place, baseColor, maxSide) : null;
      if (next) out[face] = next;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the keys stand in for the objects
  }, [textures, surfacesKey, placeKey, baseColor]);

  useEffect(
    () => () => {
      for (const face of Object.keys(placed) as FaceKey[]) if (placed[face] !== textures[face]) placed[face]?.dispose();
    },
    [placed, textures],
  );
  return placed;
}

/** Width / height of the part of the image a texture shows, or null without an image. */
export function textureAspect(texture: THREE.Texture | null | undefined): number | null {
  const image = texture?.image as { width?: number; height?: number } | undefined;
  if (!texture || !image?.width || !image?.height) return null;
  return (image.width * texture.repeat.x) / (image.height * texture.repeat.y);
}

/** True when the artwork has see-through areas. */
export function hasAlpha(texture: THREE.Texture | null | undefined): boolean {
  if (!texture) return false;
  if (texture.userData.alpha) return true;
  const src = sourcePixels(texture);
  return !!src && imageTraits(texture, src).alpha;
}

/** Real width / height of the UV square on printed geometry. */
export function uvAspect(parts: { geometry: THREE.BufferGeometry }[]): number | null {
  const size = uvSize(parts);
  return size && size.width / size.height;
}

/**
 * Real width and height of the UV square on printed geometry, from how far a step in u and v moves on
 * the surface. Takes the triangle in the middle when they are sorted by shape and weighted by area.
 */
export function uvSize(parts: { geometry: THREE.BufferGeometry }[]): { width: number; height: number } | null {
  const samples: { ratio: number; area: number; width: number; height: number }[] = [];
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const du = new THREE.Vector3();
  const dv = new THREE.Vector3();
  for (const { geometry } of parts) {
    const pos = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    const index = geometry.index;
    const count = index ? index.count : pos.count;
    for (let i = 0; i < count; i += 3) {
      const id = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
      id.forEach((v, k) => p[k].fromBufferAttribute(pos, v));
      const [u0, u1, u2] = id.map((v) => uv.getX(v));
      const [v0, v1, v2] = id.map((v) => uv.getY(v));
      const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
      if (Math.abs(det) < 1e-10) continue;
      e1.subVectors(p[1], p[0]);
      e2.subVectors(p[2], p[0]);
      du.copy(e1).multiplyScalar((v2 - v0) / det).addScaledVector(e2, -(v1 - v0) / det);
      dv.copy(e2).multiplyScalar((u1 - u0) / det).addScaledVector(e1, -(u2 - u0) / det);
      const width = du.length();
      const height = Math.max(dv.length(), 1e-9);
      samples.push({ ratio: width / height, area: e1.cross(e2).length(), width, height });
    }
  }
  if (!samples.length) return null;
  samples.sort((a, b) => a.ratio - b.ratio);
  const half = samples.reduce((s, x) => s + x.area, 0) / 2;
  let run = 0;
  for (const s of samples) if ((run += s.area) >= half) return s;
  return samples[samples.length - 1];
}
