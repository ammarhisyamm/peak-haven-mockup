import { rowFaces, type LibraryGroup, type PackagingPreset } from '../constants/presets';
import { PHOTO_LOOKS, PHOTO_SETS, type Bottle, type BottleId, type PhotoColors, type PhotoItem, type PhotoSet } from './photo';
import shots from './productShots.json';

/** Where the camera stood for the photo of a product; written by tools/photos/product.py. */
export interface ProductShot {
  aspect: number;
  /** Middle (x, y) and height of the picture, per unit of distance. */
  view: [number, number, number];
  eye: [number, number, number];
  /** How far the camera looks down, and how far the product is turned, in radians. */
  down: number;
  turn: number;
  scale: number;
  /** Height above the floor, for products on the wall. */
  lift: number;
  /** For products that lie down: how far they move up and back to rest in the middle of the table. */
  lay: [number, number] | null;
  scene: 'stand' | 'top' | 'hang';
}

export const PRODUCT_LAYERS = ['shine', 'table', 'wall', 'print'] as const;

const SHOTS = shots as unknown as Record<string, ProductShot | undefined>;

export const productPhotoUrl = (id: string, layer: (typeof PRODUCT_LAYERS)[number]) => `${import.meta.env.BASE_URL}photos/products/${id}-${layer}.webp`;

const flips = (...kinds: BottleId[]): Bottle[] => kinds.map((kind) => ({ kind }));

/** Vials that can be put together from the same pictures as the studio photos, with a changeable cap and liquid. */
const STUDIO_TWINS: Record<string, PhotoSet> = {
  V03: { room: 'sweep', arrange: 'row', bottles: flips('small') },
  V05: { room: 'sweep', arrange: 'row', bottles: flips('medium') },
  V10: { room: 'sweep', arrange: 'row', bottles: flips('flip') },
  NS15: { room: 'sweep', arrange: 'row', bottles: flips('nasal') },
  S03: { room: 'sweep', arrange: 'row', bottles: flips('small', 'carton') },
  S10: { room: 'sweep', arrange: 'row', bottles: flips('flip', 'carton') },
  VR3: { room: 'studio', arrange: 'row', bottles: flips('flip', 'flip', 'flip') },
  VR5: { room: 'studio', arrange: 'row', bottles: flips('flip', 'flip', 'flip', 'flip', 'flip') },
  VH5: { room: 'sweep', arrange: 'group', bottles: flips('flip', 'flip', 'flip', 'flip', 'flip') },
  VH7: { room: 'sweep', arrange: 'group', bottles: flips('nasal', 'flip', 'flip', 'flip', 'flip', 'flip', 'nasal') },
};

/** The studio photo of a product: one put together from bottles, or one of the whole library. */
export function photoOf(preset: PackagingPreset): { studio: PhotoSet } | { shot: ProductShot } | null {
  const studio = preset.photo ? PHOTO_SETS[preset.photo] : STUDIO_TWINS[preset.id];
  if (studio) return { studio };
  const shot = SHOTS[preset.id];
  return shot ? { shot } : null;
}

/** The bottles of a photo with the design each of them carries. */
export function photoItems(preset: PackagingPreset, { bottles }: PhotoSet): PhotoItem[] {
  if (preset.category === 'set') return bottles.map((bottle) => ({ ...bottle, face: bottle.kind === 'carton' ? 'front' : 'label' }));
  const faces = rowFaces(preset);
  return bottles.map((bottle, i) => ({ ...bottle, face: faces[i] ?? 'front' }));
}

/** Kits are photographed open, to show the vials; a carton with a window stays closed. */
export const opensInPhoto = (preset: PackagingPreset) => preset.kind === 'vial-kit' || preset.kind === 'vial-gift';

const LOOKS: Record<LibraryGroup, string> = {
  'Studio photos': 'Royal',
  Boxes: 'Sand',
  'Bottles & jars': 'Sky',
  Vials: 'Royal',
  'Food & drink': 'Orange',
  'Cups & containers': 'Lime',
  Clothing: 'Studio grey',
  Devices: 'Lilac',
  'Print & labels': 'Mint',
  'Signs & display': 'Royal',
};

/** Wall and table a product starts with. */
export function startColors(preset: PackagingPreset): PhotoColors {
  const { wall, table } = PHOTO_LOOKS.find((look) => look.name === LOOKS[preset.group])!;
  return { wall, table, cap: '#e8e9ec', liquid: null };
}
