import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { adjustPixels, isNeutral, type ColorAdjust } from './colorAdjust';

/** Largest side used for adjusted artwork; bigger uploads are scaled down first. */
const MAX_SIDE = 2048;

type Textures<K extends string> = Partial<Record<K, THREE.Texture>>;

/** Draws a texture's image through the color adjustment and returns a new texture with the same mapping. */
function adjustTexture(source: THREE.Texture, adjust: ColorAdjust): THREE.Texture | null {
  const image = source.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!image?.width || !image?.height) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  adjustPixels(pixels.data, adjust);
  ctx.putImageData(pixels, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = source.colorSpace;
  texture.wrapS = source.wrapS;
  texture.wrapT = source.wrapT;
  texture.repeat.copy(source.repeat);
  texture.offset.copy(source.offset);
  texture.center.copy(source.center);
  texture.rotation = source.rotation;
  texture.anisotropy = source.anisotropy;
  texture.flipY = source.flipY;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Returns the textures with the color adjustment applied. With no adjustment the input is returned
 * unchanged. Adjusted copies are disposed when the inputs or the adjustment change.
 */
export function useAdjustedTextures<K extends string>(textures: Textures<K>, adjust: ColorAdjust): Textures<K> {
  const neutral = isNeutral(adjust);
  const adjustKey = JSON.stringify(adjust);

  const adjusted = useMemo<Textures<K>>(() => {
    if (neutral) return textures;
    const out: Textures<K> = {};
    for (const key of Object.keys(textures) as K[]) {
      const source = textures[key];
      if (!source) continue;
      const next = adjustTexture(source, adjust);
      if (next) out[key] = next;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- adjustKey stands in for adjust
  }, [textures, adjustKey, neutral]);

  useEffect(
    () => () => {
      if (adjusted === textures) return;
      Object.values(adjusted).forEach((t) => (t as THREE.Texture | undefined)?.dispose());
    },
    [adjusted, textures],
  );

  return adjusted;
}
