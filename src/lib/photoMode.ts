import { createContext } from 'react';

/**
 * True for a model drawn in a studio photo. The light of the photo was measured on bare white products, so parts that
 * depend on the design, such as a label on glass, then always have the paper they had in front of the camera.
 */
export const PhotoMode = createContext(false);

/** Cap and liquid of a studio photo, so its vials look the same in 3D. `metal`: cap and rim are one piece of metal. */
export const VialLook = createContext<{ cap: string; liquid: string | null; metal: boolean } | null>(null);
