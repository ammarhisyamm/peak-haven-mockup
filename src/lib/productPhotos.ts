import type { LibraryGroup, PackagingPreset } from '../constants/presets';
import { PHOTO_LOOKS, type PhotoColors, type PhotoId } from './photo';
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

/** Products of which there is a photo with a changeable cap and liquid. */
const STUDIO_TWINS: Record<string, PhotoId> = { V10: 'solo', S10: 'carton', VR3: 'trio' };

/** The studio photo of a product: one made of vials, or one of the whole library. */
export function photoOf(preset: PackagingPreset): { studio: PhotoId } | { shot: ProductShot } | null {
  const studio = preset.photo ?? STUDIO_TWINS[preset.id];
  if (studio) return { studio };
  const shot = SHOTS[preset.id];
  return shot ? { shot } : null;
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
