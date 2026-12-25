import * as THREE from 'three';

/** Where the key softbox stands, seen from the product: lights, shadows and light patterns all agree on it. */
export const KEY_LIGHT = new THREE.Vector3(0.7, 0.95, 0.45).normalize();

/** The light a product stands in, as its shadows see it. */
export interface LightSetup {
  /** Half-size of the key light, as the tangent of its angle: larger is softer. */
  size: number;
  /** Share of all light that comes from the key light, 0..1. The rest comes from the whole room. */
  share: number;
}

/** A large softbox in a bright studio: a soft grey pool, only dark right at the contact. */
export const STUDIO_LIGHT: LightSetup = { size: 0.5, share: 0.34 };
/** Sun through a window: a clear edge that softens with height. */
export const SUN_LIGHT: LightSetup = { size: 0.06, share: 0.56 };
