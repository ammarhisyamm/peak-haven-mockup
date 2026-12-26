import type { PackagingPreset } from '../constants/presets';

/**
 * Studio photos: pictures rendered with Blender (tools/photos) that can still take any label and color.
 *
 * Light adds up, so each photo is stored as the share every surface has in it: `table`, `wall`, `print` (label and
 * carton) and `cap` in white, `shine` for all reflections, and `depth`, how far the view goes through the liquid.
 * A color or a design times its share, all added together, gives the photo as if it had been taken that way,
 * including the glow of the wall in the glass and of the label on the table.
 */
export type PhotoId = 'solo' | 'ledge' | 'duo' | 'carton' | 'trio';

export const PHOTO_LAYERS = ['shine', 'table', 'wall', 'print', 'cap', 'depth'] as const;
export type PhotoLayer = (typeof PHOTO_LAYERS)[number];

/** The light that white stands for in each picture; same as in tools/photos/pack.py. */
export const LAYER_LIMITS: Record<PhotoLayer, number> = { shine: 2.5, table: 1.6, wall: 1.6, print: 1.6, cap: 4.5, depth: 6 };

export interface PhotoColors {
  wall: string;
  table: string;
  cap: string;
  /** null for a clear liquid. */
  liquid: string | null;
}

/** Camera and places as in tools/photos/shot.py, in units of the vial's radius (12 mm). */
export interface PhotoShot {
  aspect: number;
  /** Distance and height of the camera, and what the middle of the picture looks at. */
  dist: number;
  camZ: number;
  at: [number, number];
  /** Height of the picture where the products stand. */
  view: number;
  vials: number[];
  /** Left, bottom, width, height and front of the carton. */
  box?: [number, number, number, number, number];
  colors: PhotoColors;
}

const BLUE: PhotoColors = { wall: '#a6b3e6', table: '#1746ae', cap: '#e8e9ec', liquid: '#1238ff' };
const [BOX_W, BOX_H, BOX_D] = [32 / 12, 80 / 12, 32 / 12];

export const PHOTO_SHOTS: Record<PhotoId, PhotoShot> = {
  solo: { aspect: 1, dist: 24, camZ: 2.7, at: [0, 2.33], view: 6.3, vials: [0], colors: BLUE },
  duo: { aspect: 1.5, dist: 24, camZ: 2.7, at: [0, 2.42], view: 6.6, vials: [-1.32, 1.32], colors: { wall: '#aebbe8', table: '#b81a5c', cap: '#e8e9ec', liquid: null } },
  trio: { aspect: 1.5, dist: 24, camZ: 2.7, at: [0, 2.35], view: 6.3, vials: [-2.45, 0, 2.45], colors: { ...BLUE, liquid: null } },
  carton: {
    aspect: 1,
    dist: 26,
    camZ: 3.4,
    at: [0, 3.15],
    view: 8.3,
    vials: [1.52],
    box: [-1.5 - BOX_W / 2, 0, BOX_W, BOX_H, -BOX_D / 2 + 0.1],
    colors: { wall: '#bcc0ca', table: '#bcc0ca', cap: '#e8e9ec', liquid: null },
  },
  ledge: { aspect: 1.5, dist: 19, camZ: 5.4, at: [-1.75, 1.75], view: 7.3, vials: [0], colors: { wall: '#eceff4', table: '#5a9be0', cap: '#f4f4f2', liquid: null } },
};

/** Bottom and top of the label. It is as large as the label of the 10 ml vial, so designs fit both. */
export const PHOTO_LABEL = { radius: 1.004, bottom: 6.1 / 12, top: 36.65 / 12 };

/** Color pairs for wall and table that work well together. */
export const PHOTO_LOOKS: { name: string; wall: string; table: string }[] = [
  { name: 'Royal', wall: '#a6b3e6', table: '#1746ae' },
  { name: 'Berry', wall: '#aebbe8', table: '#b81a5c' },
  { name: 'Studio grey', wall: '#bcc0ca', table: '#bcc0ca' },
  { name: 'Sky', wall: '#eceff4', table: '#5a9be0' },
  { name: 'Lime', wall: '#dcdac2', table: '#c0c73c' },
  { name: 'Orange', wall: '#ecdccf', table: '#e8803a' },
  { name: 'Lilac', wall: '#e2def0', table: '#a48fdc' },
  { name: 'Mint', wall: '#dbeae4', table: '#5bb899' },
  { name: 'Sand', wall: '#eadfd0', table: '#c9a986' },
  { name: 'White', wall: '#f0f0f0', table: '#f4f4f4' },
  { name: 'Navy', wall: '#33456f', table: '#14213f' },
  { name: 'Night', wall: '#2b2b33', table: '#17171c' },
];

export const CAP_COLORS = ['#e8e9ec', '#d8b46a', '#c98a6b', '#2a2a2e', '#f4f4f2', '#1f4fc4', '#a3213f'];
export const LIQUID_COLORS = ['#1238ff', '#12b5d6', '#f0a51e', '#e0383a', '#c9e04a', '#8a4be0'];

export function photoShot(preset: PackagingPreset): PhotoShot | null {
  return preset.photo ? PHOTO_SHOTS[preset.photo] : null;
}

export const photoUrl = (photo: PhotoId, layer: PhotoLayer | 'thumb') => `${import.meta.env.BASE_URL}photos/${photo}-${layer}.webp`;
