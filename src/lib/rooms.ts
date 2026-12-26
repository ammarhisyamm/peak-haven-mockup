import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Rooms and materials of the 3D scenes, made in Blender (tools/scenes). A room is plain geometry with the light
 * Cycles computed for it: sun through a window or leaves, soft corners, light bounced between walls. A surface is
 * a repeating picture of a real material. The app multiplies the two, so any room works in any material and color.
 */

export type RoomId = 'studio' | 'window' | 'leaves' | 'arches' | 'steps' | 'curtain' | 'slats' | 'plinths' | 'table';
export type SurfaceId =
  | 'plaster'
  | 'concrete'
  | 'travertine'
  | 'marble'
  | 'slate'
  | 'wood'
  | 'walnut'
  | 'terrazzo'
  | 'linen'
  | 'sand'
  | 'tiles';

/** The part of the floor covered by a room's light picture: x from, x to, z from, z to, in product radii. */
export const FLOOR_LIGHT = [-9, 9, -6, 8] as const;

/** Where the floor of a room ends towards the viewer, in product radii: the front edge of a table. */
export const FLOOR_EDGE: Partial<Record<RoomId, number>> = { table: 1.15 };

interface SurfaceInfo {
  /** Width of one repeat, in product radii. */
  tile: number;
  /** 0 is matte, 1 mirrors like polished stone. */
  gloss: number;
  /** Has a grain that should run upwards on walls. */
  grain?: boolean;
}

export const SURFACES: Record<SurfaceId, SurfaceInfo> = {
  plaster: { tile: 4.4, gloss: 0 },
  concrete: { tile: 5, gloss: 0.18 },
  travertine: { tile: 3.4, gloss: 0.12 },
  marble: { tile: 5, gloss: 0.85 },
  slate: { tile: 4.4, gloss: 0.5 },
  wood: { tile: 3.6, gloss: 0.3, grain: true },
  walnut: { tile: 3.6, gloss: 0.4, grain: true },
  terrazzo: { tile: 2.8, gloss: 0.65 },
  linen: { tile: 1.7, gloss: 0 },
  sand: { tile: 4.4, gloss: 0 },
  tiles: { tile: 3, gloss: 0.7 },
};

export interface RoomAssets {
  walls: THREE.BufferGeometry;
  floorLight: THREE.Texture;
  wallLight: THREE.Texture;
}

export interface SurfaceAssets extends SurfaceInfo {
  map: THREE.Texture;
  /** Average color, for painting the surface in another one. */
  mean: THREE.Color;
}

const BASE = `${import.meta.env.BASE_URL}scenes/`;
const textures = new THREE.TextureLoader();

async function loadTexture(name: string): Promise<THREE.Texture> {
  const t = await textures.loadAsync(`${BASE}${name}.webp`);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Loads once; a failed download is forgotten, so the next use tries again. */
function cached<K extends string, T>(load: (id: K) => Promise<T>): (id: K) => Promise<T> {
  const all = new Map<K, Promise<T>>();
  return (id) => {
    let p = all.get(id);
    if (!p) {
      p = load(id);
      all.set(id, p);
      p.catch(() => all.delete(id));
    }
    return p;
  };
}

export const loadRoom = cached(async (id: RoomId): Promise<RoomAssets> => {
  const [gltf, floorLight, wallLight] = await Promise.all([
    new GLTFLoader().loadAsync(`${BASE}${id}.glb`),
    loadTexture(`${id}-floor`),
    loadTexture(`${id}-walls`),
  ]);
  // glTF pictures start at the top left.
  wallLight.flipY = false;
  let walls: THREE.BufferGeometry | null = null;
  gltf.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) walls = (o as THREE.Mesh).geometry;
  });
  if (!walls) throw new Error(`Room ${id} has no walls.`);
  return { walls, floorLight, wallLight };
});

export const loadSurface = cached(async (id: SurfaceId): Promise<SurfaceAssets> => {
  const map = await loadTexture(id);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(map.image as CanvasImageSource, 0, 0, 16, 16);
  const px = ctx.getImageData(0, 0, 16, 16).data;
  const mean = new THREE.Color(0, 0, 0);
  const c = new THREE.Color();
  for (let i = 0; i < px.length; i += 4) mean.add(c.setRGB(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, THREE.SRGBColorSpace));
  return { ...SURFACES[id], map, mean: mean.multiplyScalar(4 / px.length) };
});
