import type { FaceKey } from '../constants/presets';

/**
 * Studio photos: pictures rendered with Blender (tools/photos) that can still take any label and color.
 *
 * A photo is put together from an empty room, very wide so there is always enough to crop, and any number of products
 * that were each photographed alone in it. Inside its outline a product replaces the room; around it the room keeps the
 * share of light that was left there (`glow`), so every product brings its own shadow and reflection.
 *
 * Light adds up, so each picture is stored as the share every surface has in it: `table`, `wall`, `print` (label and
 * carton) and `cap` in white, `shine` for all reflections, and `depth`, how far the view goes through the liquid.
 * A color or a design times its share, all added together, gives the photo as if it had been taken that way,
 * including the glow of the wall in the glass and of the label on the table.
 */
export const PLATE_LAYERS = ['shine', 'table', 'wall'] as const;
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

/* ------------------------------------------------------------------ */
/* Rooms                                                              */
/* ------------------------------------------------------------------ */

export type RoomId = 'sweep' | 'studio' | 'gloss' | 'ledge';

export interface PhotoRoom {
  name: string;
  /** Distance and height of the camera, as in tools/photos/shot.py; one unit is the radius of the 10 ml vial (12 mm). */
  dist: number;
  camZ: number;
  /** How far the nearest and the farthest product of a group stand from the middle of the table; behind is positive. */
  near: number;
  far: number;
  colors: PhotoColors;
}

const CAP = '#e8e9ec';

export const ROOMS: Record<RoomId, PhotoRoom> = {
  sweep: { name: 'Seamless', dist: 30, camZ: 2.5, near: -2, far: 5, colors: { wall: '#e9e9ea', table: '#e9e9ea', cap: CAP, liquid: null } },
  studio: { name: 'Matte table', dist: 30, camZ: 2.5, near: -2.4, far: 1.8, colors: { wall: '#bcc0d2', table: '#cf88a2', cap: CAP, liquid: null } },
  gloss: { name: 'Glossy table', dist: 24, camZ: 2.7, near: -2, far: 4, colors: { wall: '#a6b3e6', table: '#1746ae', cap: CAP, liquid: null } },
  ledge: { name: 'Ledge', dist: 19, camZ: 5.4, near: -0.6, far: 3.2, colors: { wall: '#eceff4', table: '#5a9be0', cap: '#f4f4f2', liquid: null } },
};
export const ROOM_IDS = Object.keys(ROOMS) as RoomId[];

/** The part of a room in its picture: left, bottom, right, top. */
export const PLATE = [-16, -6, 16, 16] as const;

/* ------------------------------------------------------------------ */
/* Products                                                           */
/* ------------------------------------------------------------------ */

type SpriteId = 'metal' | 'flip' | 'dropper' | 'nasal' | 'pills' | 'carton';

interface Sprite {
  radius: number;
  height: number;
  /** A label around the body, or the front of a box: left, bottom, width, height and how far in front it stands. */
  label?: { radius: number; bottom: number; top: number };
  box?: [number, number, number, number, number];
}

const [BOX_W, BOX_H, BOX_D] = [32 / 12, 80 / 12, 32 / 12];
const VIAL_LABEL = { radius: 1.004, bottom: 6.1 / 12, top: 36.65 / 12 };

export const SPRITES: Record<SpriteId, Sprite> = {
  metal: { radius: 1, height: 58.6 / 12, label: VIAL_LABEL },
  flip: { radius: 1, height: 59.8 / 12, label: VIAL_LABEL },
  dropper: { radius: 1.2, height: 7.3, label: { radius: 1.2 * 1.004, bottom: 0.42, top: 3.62 } },
  nasal: { radius: 1.15, height: 7.6, label: { radius: 1.15 * 1.004, bottom: 0.42, top: 3.86 } },
  pills: { radius: 1.85, height: 6.8, label: { radius: 1.85 * 1.004, bottom: 0.45, top: 4.38 } },
  carton: { radius: BOX_W / 2, height: BOX_H, box: [-BOX_W / 2, 0, BOX_W, BOX_H, -BOX_D / 2 + 0.1] },
};

/** The part of the room in the picture of a product; same as FRAME in tools/photos/shot.py. */
export function spriteFrame(room: RoomId, sprite: SpriteId): [number, number, number, number] {
  const { radius: r, height: h } = SPRITES[sprite];
  return room === 'ledge' ? [-r - 1.6, -3, r + h * 1.1 + 0.8, h + 0.9] : [-r - 2.6, -2.8, r + 2.6, h + 0.9];
}

export type BottleId = 'metal' | 'flip' | 'small' | 'medium' | 'large' | 'dropper' | 'nasal' | 'pills' | 'carton';

export interface BottleSpec {
  name: string;
  sprite: SpriteId;
  /** Size compared with the picture: the smaller and larger vials are the same glass. */
  scale: number;
  /** Clear glass, so the color of the liquid shows. */
  clear: boolean;
}

export const BOTTLES: Record<BottleId, BottleSpec> = {
  metal: { name: 'Vial, metal cap', sprite: 'metal', scale: 1, clear: true },
  flip: { name: 'Vial, flip cap', sprite: 'flip', scale: 1, clear: true },
  small: { name: 'Small vial, 3 ml', sprite: 'flip', scale: 0.69, clear: true },
  medium: { name: 'Vial, 5 ml', sprite: 'flip', scale: 0.86, clear: true },
  large: { name: 'Large vial, 20 ml', sprite: 'flip', scale: 1.3, clear: true },
  dropper: { name: 'Dropper bottle', sprite: 'dropper', scale: 1, clear: false },
  nasal: { name: 'Nasal spray', sprite: 'nasal', scale: 1, clear: false },
  pills: { name: 'Capsule bottle', sprite: 'pills', scale: 1, clear: false },
  carton: { name: 'Carton', sprite: 'carton', scale: 1, clear: false },
};
export const BOTTLE_IDS = Object.keys(BOTTLES) as BottleId[];
export const MAX_BOTTLES = 7;

/** Width and height of a product in mm. */
export function bottleSize(kind: BottleId) {
  const { sprite, scale } = BOTTLES[kind];
  return { diameter: SPRITES[sprite].radius * 24 * scale, height: SPRITES[sprite].height * 12 * scale };
}

/** Width and height of its print in mm: the label laid flat, or the front of the carton. */
export function printSize(kind: BottleId) {
  const { sprite, scale } = BOTTLES[kind];
  const { label, box } = SPRITES[sprite];
  if (box) return { w: box[2] * 12 * scale, h: box[3] * 12 * scale };
  return { w: Math.PI * 2 * label!.radius * 12 * scale, h: (label!.top - label!.bottom) * 12 * scale };
}

export interface Bottle {
  kind: BottleId;
  /** Its own liquid; that of all vials when unset. */
  liquid?: string | null;
}

/** One line, or the middle one in front of the others. */
export type Arrange = 'row' | 'group';

export interface PhotoSet {
  room: RoomId;
  arrange: Arrange;
  bottles: Bottle[];
  /** Colors it starts with; those of the room when unset. */
  colors?: PhotoColors;
}

/** Room between the products of a line: a pair has air around it, a long line closes up. */
const GAPS = [0.6, 0.6, 0.45, 0.4, 0.3, 0.25, 0.2];

/** How far back each product of a group stands: 0 for the front, 1 for the back. */
function depths(count: number): number[] {
  if (count < 3) return count === 2 ? [0, 1] : [0];
  const middle = (count - 1) / 2;
  const first = middle % 1;
  return Array.from({ length: count }, (_, i) => ((Math.abs(i - middle) - first) / (middle - first)) ** 0.8);
}

export interface Place {
  index: number;
  x: number;
  /** Where it touches the table in the picture, and how much smaller the distance makes it. */
  foot: number;
  scale: number;
  depth: number;
}

/** Where the products of a photo stand, farthest first, and how much of the picture they take. */
export function placeBottles({ room, arrange, bottles }: PhotoSet): { places: Place[]; width: number; low: number; high: number } {
  const { dist, camZ, near, far } = ROOMS[room];
  const back = arrange === 'group' ? depths(bottles.length) : null;
  const gap = GAPS[Math.min(bottles.length, GAPS.length) - 1];
  const places: Place[] = [];
  let [edge, low, high] = [0, 1e9, -1e9];
  bottles.forEach(({ kind }, index) => {
    const spec = BOTTLES[kind];
    const depth = back ? near + (far - near) * back[index] : 0;
    const lens = dist / (dist + depth);
    const r = SPRITES[spec.sprite].radius * spec.scale * lens;
    const foot = camZ * (1 - lens);
    const last = places[index - 1];
    // In a group the front ones cover a little of those behind.
    const x = last ? edge + (back ? (depth === last.depth ? 0.15 : -0.12) : gap) + r : 0;
    places.push({ index, x, foot, scale: lens * spec.scale, depth });
    edge = x + r;
    low = Math.min(low, foot);
    high = Math.max(high, foot + SPRITES[spec.sprite].height * spec.scale * lens);
  });
  const left = bottles.length ? -SPRITES[BOTTLES[bottles[0].kind].sprite].radius * places[0].scale : 0;
  const middle = (left + edge) / 2;
  places.forEach((p) => (p.x -= middle));
  return { places: places.sort((a, b) => b.depth - a.depth || a.index - b.index), width: edge - left, low, high };
}

/** The part of the room to show in a picture of this shape: middle and height. */
export function framePhoto(set: PhotoSet, aspect: number): { x: number; z: number; height: number } {
  const { width, low, high } = placeBottles(set);
  const tall = high - low;
  // The sun of the ledge draws long shadows to the right.
  const side = set.room === 'ledge' ? 2.4 : 0;
  const height = Math.max(tall * 1.5, ((width + side) * 1.14 + 0.6) / aspect, 6.4);
  return { x: side / 2, z: low - (height - tall) * 0.46 + height / 2, height };
}

/* ------------------------------------------------------------------ */
/* Crops                                                              */
/* ------------------------------------------------------------------ */

/** Shape of the picture; null fills the whole stage. */
export const CROPS = [
  { id: 'full', label: 'Full width', aspect: null },
  { id: '3:2', label: '3:2', aspect: 3 / 2 },
  { id: '16:9', label: '16:9', aspect: 16 / 9 },
  { id: '1:1', label: '1:1', aspect: 1 },
  { id: '4:5', label: '4:5', aspect: 4 / 5 },
  { id: '9:16', label: '9:16', aspect: 9 / 16 },
] as const;
export type CropId = (typeof CROPS)[number]['id'];
export const cropAspect = (id: CropId | undefined) => CROPS.find((c) => c.id === id)?.aspect ?? null;
/** A full-width download is at least this wide, whatever the size of the window. */
export const FULL_ASPECT = 2;

/* ------------------------------------------------------------------ */
/* Starting points                                                    */
/* ------------------------------------------------------------------ */

export type PhotoId = 'solo' | 'front' | 'five' | 'mix' | 'ledge' | 'duo' | 'carton' | 'trio';

const line = (kind: BottleId, count: number): Bottle[] => Array.from({ length: count }, () => ({ kind }));

export const PHOTO_SETS: Record<PhotoId, PhotoSet> = {
  solo: { room: 'sweep', arrange: 'row', bottles: line('metal', 1) },
  front: { room: 'sweep', arrange: 'group', bottles: line('metal', 3) },
  five: { room: 'studio', arrange: 'row', bottles: line('metal', 5) },
  mix: {
    room: 'studio',
    arrange: 'row',
    bottles: [{ kind: 'small' }, { kind: 'metal' }, { kind: 'dropper' }, { kind: 'nasal' }, { kind: 'pills' }],
    colors: { ...ROOMS.studio.colors, wall: '#dfe6e2', table: '#7fae9b' },
  },
  ledge: { room: 'ledge', arrange: 'row', bottles: line('flip', 1) },
  duo: { room: 'gloss', arrange: 'row', bottles: line('metal', 2), colors: { wall: '#aebbe8', table: '#b81a5c', cap: CAP, liquid: null } },
  carton: { room: 'sweep', arrange: 'row', bottles: [{ kind: 'metal' }, { kind: 'carton' }], colors: { ...ROOMS.sweep.colors, wall: '#d3d6de', table: '#d3d6de' } },
  trio: { room: 'gloss', arrange: 'row', bottles: line('metal', 3), colors: { ...ROOMS.gloss.colors, liquid: '#1238ff' } },
};

/** A product on its place in the photo, and the design it carries. */
export interface PhotoItem extends Bottle {
  face: FaceKey;
}

/** Color pairs for wall and table that work well together. */
export const PHOTO_LOOKS: { name: string; wall: string; table: string }[] = [
  { name: 'White', wall: '#e9e9ea', table: '#e9e9ea' },
  { name: 'Rose', wall: '#bcc0d2', table: '#cf88a2' },
  { name: 'Royal', wall: '#a6b3e6', table: '#1746ae' },
  { name: 'Berry', wall: '#aebbe8', table: '#b81a5c' },
  { name: 'Studio grey', wall: '#bcc0ca', table: '#bcc0ca' },
  { name: 'Sky', wall: '#eceff4', table: '#5a9be0' },
  { name: 'Lime', wall: '#dcdac2', table: '#c0c73c' },
  { name: 'Orange', wall: '#ecdccf', table: '#e8803a' },
  { name: 'Lilac', wall: '#e2def0', table: '#a48fdc' },
  { name: 'Mint', wall: '#dbeae4', table: '#5bb899' },
  { name: 'Sand', wall: '#eadfd0', table: '#c9a986' },
  { name: 'Night', wall: '#2b2b33', table: '#17171c' },
];

export const CAP_COLORS = ['#e8e9ec', '#d8b46a', '#c98a6b', '#2a2a2e', '#f4f4f2', '#1f4fc4', '#a3213f'];
export const LIQUID_COLORS = ['#1238ff', '#12b5d6', '#f0a51e', '#e0383a', '#c9e04a', '#8a4be0'];

const url = (name: string) => `${import.meta.env.BASE_URL}photos/${name}.webp`;
export const thumbUrl = (photo: PhotoId) => url(`${photo}-thumb`);
export const bottleThumbUrl = (kind: BottleId) => url(`kind-${BOTTLES[kind].sprite}`);
export const roomThumbUrl = (room: RoomId) => url(`room-${room}`);
export const plateUrls = (room: RoomId) => PLATE_LAYERS.map((layer) => url(`${room}-plate-${layer}`));
export const spriteUrls = (room: RoomId, sprite: SpriteId) => [...PHOTO_LAYERS, 'mask', 'glow'].map((layer) => url(`${room}-${sprite}-${layer}`));
