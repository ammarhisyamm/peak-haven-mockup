import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { isNeutral, type ColorAdjust } from './colorAdjust';
import { applyCube, colorCube, loadTables, type InkTables } from './print/ink';

/** Largest side used for adjusted artwork; bigger uploads are scaled down first. */
const MAX_SIDE = 2048;
/** Side used while a slider moves, small enough to follow the hand. */
const DRAFT_SIDE = 512;
/** How long the settings must rest before the full-size version is made. */
const REST_MS = 180;
/** Work done per frame for the full-size version, so turning the product stays smooth. */
const SLICE_MS = 6;

type Textures<K extends string> = Partial<Record<K, THREE.Texture>>;

/** The untouched pixels of one texture at one size. */
interface Plate {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

function readPlate(source: THREE.Texture, side: number): Plate | null {
  const image = source.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  if (!image?.width || !image?.height) return null;
  const scale = Math.min(1, side / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

function toTexture(source: THREE.Texture, plate: Plate, pixels: Uint8ClampedArray): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = plate.width;
  canvas.height = plate.height;
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, plate.width, plate.height), 0, 0);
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

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Returns the textures with the color adjustment applied. With no adjustment the input is returned
 * unchanged. A small version follows the sliders at once; the full-size one replaces it, made a
 * little at a time, when they come to rest.
 */
export function useAdjustedTextures<K extends string>(textures: Textures<K>, adjust: ColorAdjust): Textures<K> {
  const neutral = isNeutral(adjust);
  const adjustKey = JSON.stringify(adjust);
  const [tables, setTables] = useState<InkTables | null>(null);
  const [shown, setShown] = useState<{ from: Textures<K>; to: Textures<K> } | null>(null);
  const plates = useRef(new WeakMap<THREE.Texture, Map<number, Plate | null>>());

  const wantsTables = adjust.cmykPreview;
  useEffect(() => {
    if (!wantsTables || tables) return;
    let live = true;
    loadTables('coated').then(
      (t) => live && setTables(t),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [wantsTables, tables]);

  useEffect(() => {
    if (neutral) {
      setShown(null);
      return;
    }
    let live = true;
    const cube = colorCube(adjust, wantsTables ? tables : null);
    const keys = (Object.keys(textures) as K[]).filter((key) => textures[key]);
    const plateOf = (source: THREE.Texture, side: number) => {
      let sizes = plates.current.get(source);
      if (!sizes) plates.current.set(source, (sizes = new Map()));
      if (!sizes.has(side)) sizes.set(side, readPlate(source, side));
      return sizes.get(side) ?? null;
    };

    const draft: Textures<K> = {};
    for (const key of keys) {
      const source = textures[key]!;
      const plate = plateOf(source, DRAFT_SIDE);
      if (!plate) continue;
      const out = new Uint8ClampedArray(plate.pixels.length);
      applyCube(plate.pixels, out, cube, 0, out.length);
      draft[key] = toTexture(source, plate, out);
    }
    setShown({ from: textures, to: draft });

    const refine = async () => {
      const full: Textures<K> = {};
      for (const key of keys) {
        const source = textures[key]!;
        await nextFrame();
        if (!live) return;
        const plate = plateOf(source, MAX_SIDE);
        if (!plate) continue;
        const out = new Uint8ClampedArray(plate.pixels.length);
        const step = plate.width * 4 * 16;
        let started = performance.now();
        for (let at = 0; at < out.length; at += step) {
          if (performance.now() - started > SLICE_MS) {
            await nextFrame();
            if (!live) return;
            started = performance.now();
          }
          applyCube(plate.pixels, out, cube, at, Math.min(out.length, at + step));
        }
        full[key] = toTexture(source, plate, out);
      }
      if (live) setShown({ from: textures, to: full });
    };
    const timer = setTimeout(() => void refine(), REST_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- adjustKey stands in for adjust
  }, [textures, adjustKey, neutral, tables, wantsTables]);

  useEffect(
    () => () => {
      if (shown) (Object.values(shown.to) as THREE.Texture[]).forEach((t) => t.dispose());
    },
    [shown],
  );

  return !neutral && shown && shown.from === textures ? shown.to : textures;
}
