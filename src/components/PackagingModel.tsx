import { useEffect, useMemo, useRef, useState, type DependencyList, type MutableRefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import {
  BOX_FACE_ORDER,
  FINISHES,
  MM_PER_UNIT,
  boardThickness,
  ROW_BEND,
  ROW_STEP,
  facesOf,
  kitLayout,
  presetBoundsMm,
  rowFaces,
  type ArtworkMap,
  type BottlePreset,
  type BoxFace,
  type FaceKey,
  type FinishId,
  type PackagingPreset,
  type SetPreset,
} from '../constants/presets';
import { buildDieline, sliceDielineTexture } from '../lib/dieline';
import { applyCoat, makeGlass } from '../lib/materials';
import { vialGeometries } from '../lib/vialGeometry';
import { WALL_SLOTS, flapGeometry, lidGeometry, wallsGeometry } from '../lib/boxGeometry';
import { getFluteTexture, getGrainTextures } from '../lib/paperTexture';
import { FULL_WRAP, bottleParts, labelBand, labelFit } from '../lib/shapes';
import { hasAlpha, isDielineShaped, textureAspect, usePlacedTextures, type Placement, type Surfaces } from '../lib/artPlacement';
import { ObjectMesh, TOP_REPEATS_FRONT, objectSurfaces } from './ObjectModels';

/* ------------------------------------------------------------------ */
/* Layout / scaling                                                   */
/* ------------------------------------------------------------------ */

/** Largest model dimension (world units) is kept inside this range so tiny labels and big mailers both frame well. */
const MIN_FIT_SIZE = 1.6;
const MAX_FIT_SIZE = 3.0;

/** Gap between the carton and the vial in a set, as a fraction of the vial diameter. */
const SET_GAP_RATIO = 0.35;

/** Lid angle when fully open. */
const LID_OPEN_ANGLE = Math.PI * 0.62;

export interface ModelLayout {
  /** World units per millimeter (1 unit = 50 mm, adjusted by the fit factor). */
  unitsPerMm: number;
  /** World-space bounding size [width, height, depth]; x/z centered, y from 0. */
  size: [number, number, number];
}

export function getModelLayout(preset: PackagingPreset): ModelLayout {
  const sizeMm = presetBoundsMm(preset);
  const baseUnitsPerMm = 1 / MM_PER_UNIT;
  const maxDim = Math.max(...sizeMm) * baseUnitsPerMm;
  const fit = THREE.MathUtils.clamp(maxDim, MIN_FIT_SIZE, MAX_FIT_SIZE) / maxDim;
  const unitsPerMm = baseUnitsPerMm * fit;
  return {
    unitsPerMm,
    size: [sizeMm[0] * unitsPerMm, sizeMm[1] * unitsPerMm, sizeMm[2] * unitsPerMm],
  };
}

/* ------------------------------------------------------------------ */
/* Resource helpers (explicit disposal to avoid WebGL leaks)          */
/* ------------------------------------------------------------------ */

/** Memoizes a disposable Three.js resource and disposes it when deps change or on unmount. */
function useDisposable<T extends { dispose: () => void }>(factory: () => T, deps: DependencyList): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = useMemo(factory, deps);
  useEffect(() => () => value.dispose(), [value]);
  return value;
}

/** Creates `count` physical materials (standard PBR plus clearcoat) that live as long as the component. */
function useMaterials(count: number): THREE.MeshPhysicalMaterial[] {
  const materials = useMemo(
    () => Array.from({ length: count }, () => new THREE.MeshPhysicalMaterial()),
    [count],
  );
  useEffect(() => () => materials.forEach((m) => m.dispose()), [materials]);
  return materials;
}

interface SurfaceOptions {
  map: THREE.Texture | null;
  baseColor: string;
  finish: FinishId;
}

/**
 * Applies finish, color, artwork and paper grain to a material. The shader is recompiled
 * only when a map is added or removed.
 */
function applySurface(material: THREE.MeshPhysicalMaterial, { map, baseColor, finish }: SurfaceOptions) {
  const preset = FINISHES[finish];
  const grain = preset.grain ? getGrainTextures(preset.grain) : null;
  const before = `${!!material.map}|${!!material.bumpMap}|${material.clearcoat > 0}|${material.transparent}`;
  material.transparent = !!map?.userData.alpha;
  // Artwork shows its true colors; plain surfaces use the finish tone or the picked base color.
  material.map = map ?? grain?.color ?? null;
  material.bumpMap = grain?.bump ?? null;
  material.bumpScale = 0.6;
  material.color.set(map ? '#ffffff' : (preset.baseColor ?? baseColor));
  material.roughness = preset.roughness;
  material.metalness = preset.metalness;
  applyCoat(material, finish);
  if (before !== `${!!material.map}|${!!material.bumpMap}|${material.clearcoat > 0}|${material.transparent}`) material.needsUpdate = true;
}

/** Inside of an opened box: plain board in the finish's interior tone. */
function applyInterior(material: THREE.MeshPhysicalMaterial, finish: FinishId) {
  const preset = FINISHES[finish];
  const grain = preset.grain ? getGrainTextures(preset.grain) : null;
  const before = `${!!material.map}|${!!material.bumpMap}|${material.clearcoat > 0}`;
  material.map = grain?.color ?? null;
  material.bumpMap = grain?.bump ?? null;
  material.bumpScale = 0.6;
  material.color.set(preset.interiorColor);
  material.roughness = 0.9;
  material.metalness = 0;
  material.clearcoat = 0;
  if (before !== `${!!material.map}|${!!material.bumpMap}|${material.clearcoat > 0}`) material.needsUpdate = true;
}

export type TextureMap = Partial<Record<FaceKey, THREE.Texture>>;

/**
 * Loads artwork object URLs into textures with THREE.TextureLoader.
 * Textures are cached by URL, and any texture that is no longer referenced is disposed
 * only after React has committed the new maps, so the renderer never draws a disposed texture.
 */
function useArtworkTextures(artwork: ArtworkMap, faces: FaceKey[]): TextureMap {
  const gl = useThree((s) => s.gl);
  const loader = useMemo(() => new THREE.TextureLoader(), []);
  const cacheRef = useRef(new Map<string, THREE.Texture>());
  const pendingDisposeRef = useRef<THREE.Texture[]>([]);
  const [textures, setTextures] = useState<TextureMap>({});
  const shownRef = useRef<TextureMap>({});

  const facesKey = faces.join(',');

  useEffect(() => {
    let cancelled = false;
    const cache = cacheRef.current;
    const wanted = new Set<string>();
    for (const face of faces) {
      const url = artwork[face];
      if (url) wanted.add(url);
    }

    const commit = () => {
      if (cancelled) return;
      const next: TextureMap = {};
      for (const face of faces) {
        const url = artwork[face];
        // Replaced artwork stays up until the new one has loaded, so the product never goes blank.
        const tex = url ? (cache.get(url) ?? shownRef.current[face]) : undefined;
        if (tex) next[face] = tex;
      }
      shownRef.current = next;
      // Retire textures whose artwork was removed or replaced.
      const inUse = new Set(Object.values(next));
      for (const [url, tex] of cache) {
        if (!wanted.has(url) && !inUse.has(tex)) {
          pendingDisposeRef.current.push(tex);
          cache.delete(url);
        }
      }
      setTextures(next);
    };

    commit();

    const maxAnisotropy = gl.capabilities.getMaxAnisotropy();
    for (const url of wanted) {
      if (cache.has(url)) continue;
      loader.load(
        url,
        (tex) => {
          if (cancelled) {
            tex.dispose();
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = maxAnisotropy;
          tex.needsUpdate = true;
          cache.set(url, tex);
          commit();
        },
        undefined,
        (err) => console.error('Failed to load artwork texture', err),
      );
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artwork, facesKey, gl, loader]);

  // Dispose retired textures once the materials referencing them have been updated.
  useEffect(() => {
    const retired = pendingDisposeRef.current;
    pendingDisposeRef.current = [];
    retired.forEach((t) => t.dispose());
  }, [textures]);

  // Dispose everything on unmount.
  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      cache.forEach((t) => t.dispose());
      cache.clear();
      pendingDisposeRef.current.forEach((t) => t.dispose());
      pendingDisposeRef.current = [];
    };
  }, []);

  return textures;
}

/**
 * Per-face textures for a preset: a full-dieline upload is sliced into every face, and any
 * per-face upload takes precedence over its slice. Call once per scene and share the result
 * between layout instances.
 */
export function useSceneTextures(artwork: ArtworkMap, preset: PackagingPreset, asDieline?: boolean): TextureMap {
  const faces = useMemo<FaceKey[]>(() => [...facesOf(preset), 'dieline'], [preset]);
  const loaded = useArtworkTextures(artwork, faces);
  const dieline = useMemo(() => buildDieline(preset), [preset]);
  const dielineTexture = loaded.dieline ?? null;
  const slices = useMemo<TextureMap>(() => {
    if (!dielineTexture) return {};
    if (asDieline ?? isDielineShaped(textureAspect(dielineTexture) ?? 1, dieline.width / dieline.height)) return sliceDielineTexture(dielineTexture, dieline);
    // Not a dieline: show the whole design on each face instead of cutting it up across the box.
    const faces = LOGO_FACES.filter((face) => dieline.panels.some((p) => p.face === face));
    return Object.fromEntries(faces.map((face) => [face, dielineTexture]));
  }, [dielineTexture, dieline, asDieline]);
  useEffect(
    () => () =>
      Object.values(slices).forEach((t) => {
        if (t !== dielineTexture) t?.dispose();
      }),
    [slices, dielineTexture],
  );

  return useMemo(() => {
    const merged: TextureMap = { ...slices };
    for (const face of faces) {
      if (face !== 'dieline' && loaded[face]) merged[face] = loaded[face];
    }
    return merged;
  }, [slices, loaded, faces]);
}

/** Faces that show an upload which is a logo or picture rather than a filled-in dieline. */
const LOGO_FACES: FaceKey[] = ['front', 'back', 'left', 'right', 'top', 'label'];
/** The printed surfaces of a preset, for placing artwork on them without stretching it. */
function printSurfaces(preset: PackagingPreset, textures: TextureMap): Surfaces {
  if (preset.category === 'object') {
    // The object's own size: its bounds also include poles, handles and the like.
    const { width, height, depth } = preset.dimensions;
    const k = getModelLayout(preset).unitsPerMm;
    return objectSurfaces(preset.kind, [width * k, height * k, depth * k], textures);
  }
  const out: Surfaces = {};
  for (const { face, w, h } of buildDieline(preset).panels) {
    const isVialLabel = face === 'label' || (preset.category === 'bottle' && preset.kind === 'vial');
    const texture = textures[face];
    if (preset.category !== 'bottle' && !isVialLabel) {
      out[face] = { aspect: w / h };
      continue;
    }
    if (!texture) continue;
    // Vials always carry a paper label, so see-through logos get one all round. Other labels take the design's shape.
    if (isVialLabel && hasAlpha(texture)) out[face] = { aspect: w / h, safe: [0.33, 0.67, 0, 1] };
    else out[face] = { aspect: textureAspect(texture) ?? 1, overlay: true };
  }
  if (preset.category === 'bottle') {
    // Every label of a line-up has the size of the first.
    const { w, h } = buildDieline(preset).panels[0];
    for (const face of rowFaces(preset).slice(1)) {
      const texture = textures[face];
      if (texture) out[face] = hasAlpha(texture) ? { aspect: w / h, safe: [0.33, 0.67, 0, 1] } : { aspect: textureAspect(texture) ?? 1, overlay: true };
    }
  }
  return out;
}

/** Final face textures: artwork placed on each surface in its own proportions. */
export function usePrintTextures(loaded: TextureMap, preset: PackagingPreset, placement: Placement, baseColor: string, finish: FinishId): TextureMap {
  const textures = useMemo<TextureMap>(() => {
    const repeats = preset.category === 'object' && TOP_REPEATS_FRONT.has(preset.kind);
    if (repeats && loaded.front && !loaded.back) return { ...loaded, back: loaded.front };
    // Vials without their own label repeat the first one.
    const bare = rowFaces(preset).filter((face) => !loaded[face]);
    return bare.length && loaded.front ? { ...loaded, ...Object.fromEntries(bare.map((face) => [face, loaded.front])) } : loaded;
  }, [loaded, preset]);
  const surfaces = useMemo(() => printSurfaces(preset, textures), [preset, textures]);
  return usePlacedTextures(textures, surfaces, placement, FINISHES[finish].baseColor ?? baseColor);
}

/* ------------------------------------------------------------------ */
/* Model components                                                   */
/* ------------------------------------------------------------------ */

interface SurfaceProps {
  textures: TextureMap;
  baseColor: string;
  finish: FinishId;
}

/** Eases a displayed value towards the shared open target each frame. */
function useEasedOpen(openRef: MutableRefObject<number>, apply: (open: number) => void) {
  const current = useRef(openRef.current);
  useFrame((_, delta) => {
    const target = openRef.current;
    current.current += (target - current.current) * Math.min(1, delta * 8);
    if (Math.abs(target - current.current) < 1e-4) current.current = target;
    apply(current.current);
  });
}

/**
 * Angle of the tuck flap from hanging straight down (positive is outwards). While its end is still below
 * the top of the front wall it slides up along the inside of that wall; once clear it springs outwards.
 */
function tuckAngle(lid: number, spring: number, lidDepth: number, flapLength: number): number {
  const sliding = Math.asin(Math.min((lidDepth * (1 - Math.cos(lid))) / flapLength, 1));
  const clearance = lidDepth * Math.sin(lid) - flapLength * Math.cos(sliding);
  const free = lid >= Math.PI / 2 ? 1 : THREE.MathUtils.smoothstep(clearance / flapLength, 0, 0.5);
  return THREE.MathUtils.lerp(Math.min(sliding, lid + spring), lid + spring, free);
}

/**
 * Openable carton: four walls folded as one tube, a bottom, and a lid hinged at the back edge with a tuck
 * flap at its front. Cartons also have dust flaps under the lid; corrugated mailers have side ears on it.
 * Outer faces carry the artwork; insides and cut edges use the finish's plain board.
 */
function PanelBox({
  size,
  thickness,
  corrugated = false,
  rigid = false,
  textures,
  baseColor,
  finish,
  openRef,
}: SurfaceProps & {
  size: [number, number, number];
  thickness: number;
  corrugated?: boolean;
  /** Stiff board, as in gift and kit boxes: a lid with a closing flap and nothing at the sides. */
  rigid?: boolean;
  openRef: MutableRefObject<number>;
}) {
  const [w, h, d] = size;
  const t = thickness;
  const flapH = corrugated ? h - 2.5 * t : Math.min(d * 0.35, h * 0.4);
  // The ears swing up with the lid, so they reach no further forward than fits behind the front wall.
  const earFront = Math.min(d * 0.9, Math.sqrt(Math.max((d - 2 * t) ** 2 - flapH ** 2, (d * 0.3) ** 2)));
  const dustL = Math.min(w * 0.46, d * 0.6, h * 0.8);

  const geometries = useDisposable(() => {
    const fold = Math.max(t * 1.3, Math.min(w, d) * 0.006);
    const g = {
      walls: wallsGeometry(w, h - t, d, t, fold),
      bottom: new THREE.BoxGeometry(w - 2 * t, t, d - 2 * t),
      lid: lidGeometry(w, d, t),
      flap: flapGeometry(w - 2.6 * t, flapH, t, corrugated ? t * 2 : flapH * 0.35, corrugated ? t : 0),
      dust: flapGeometry(d - 2.6 * t, dustL, t, dustL * 0.25, d * 0.04),
      ear: flapGeometry(earFront - d * 0.1, flapH, t, flapH * 0.6, t),
    };
    return { ...g, dispose: () => Object.values(g).forEach((x) => x.dispose()) };
  }, [w, h, d, t, flapH, dustL, earFront, corrugated]);

  const faceMaterials = useMaterials(BOX_FACE_ORDER.length);
  const [interior, edge] = useMaterials(2);

  const slots = useMemo(() => {
    const face = (f: BoxFace) => faceMaterials[BOX_FACE_ORDER.indexOf(f)];
    const walls: THREE.Material[] = [];
    walls[WALL_SLOTS.front] = face('front');
    walls[WALL_SLOTS.right] = face('right');
    walls[WALL_SLOTS.back] = face('back');
    walls[WALL_SLOTS.left] = face('left');
    walls[WALL_SLOTS.inside] = interior;
    walls[WALL_SLOTS.edge] = edge;
    return {
      walls,
      bottom: [interior, interior, interior, face('bottom'), interior, interior],
      lid: [face('top'), interior, edge],
    };
  }, [faceMaterials, interior, edge]);

  useEffect(() => {
    BOX_FACE_ORDER.forEach((f, i) => {
      applySurface(faceMaterials[i], { map: textures[f] ?? null, baseColor, finish });
    });
    applyInterior(interior, finish);
    applyInterior(edge, finish);
    if (corrugated) {
      edge.map = getFluteTexture();
      edge.bumpMap = null;
      edge.needsUpdate = true;
    }
  }, [faceMaterials, interior, edge, textures, baseColor, finish, corrugated]);

  const lidRef = useRef<THREE.Group>(null);
  const flapRef = useRef<THREE.Group>(null);
  const dustRefs = [useRef<THREE.Group>(null), useRef<THREE.Group>(null)];
  useEasedOpen(openRef, (open) => {
    // The lid leads and the dust flaps follow, as when a carton is opened by hand.
    const lid = open * LID_OPEN_ANGLE;
    if (lidRef.current) lidRef.current.rotation.x = -lid;
    if (flapRef.current) flapRef.current.rotation.x = lid - tuckAngle(lid, open * Math.PI * (corrugated ? 0.16 : 0.3), d - 1.15 * t, flapH);
    // They lie under the lid, so they can only spring up once it stands clear of them.
    const dust = THREE.MathUtils.smoothstep(open, 0.76, 1);
    dustRefs.forEach((ref, i) => {
      if (ref.current) ref.current.rotation.z = (i ? 1 : -1) * (Math.PI / 2 + dust * Math.PI * 0.68);
    });
  });

  return (
    <group>
      <mesh geometry={geometries.bottom} material={slots.bottom} position={[0, t / 2, 0]} />
      <mesh geometry={geometries.walls} material={slots.walls} />
      {/* Dust flaps hinge on the side walls and lie under the closed lid. */}
      {!corrugated &&
        !rigid &&
        [1, -1].map((side, i) => (
          <group key={side} ref={dustRefs[i]} position={[side * (w / 2 - 1.3 * t), h - 1.6 * t, 0]}>
            <mesh geometry={geometries.dust} material={interior} rotation={[0, (side * Math.PI) / 2, 0]} />
          </group>
        ))}
      {/* Lid hinged on the back top edge. */}
      <group ref={lidRef} position={[0, h - t, -d / 2]}>
        <mesh geometry={geometries.lid} material={slots.lid} />
        {/* Tuck flap: hangs inside the front wall when closed, swings forward as the lid opens. */}
        <group ref={flapRef} position={[0, 0, d - 1.15 * t]}>
          <mesh geometry={geometries.flap} material={interior} />
        </group>
        {corrugated &&
          [1, -1].map((side) => (
            <mesh
              key={side}
              geometry={geometries.ear}
              material={interior}
              position={[side * (w / 2 - 1.15 * t), 0, (earFront + d * 0.1) / 2]}
              rotation={[0, (side * Math.PI) / 2, 0]}
            />
          ))}
      </group>
    </group>
  );
}

/** Stickers: a thin BoxGeometry with artwork on the front face. */
function LabelMesh({ size, textures, baseColor, finish }: SurfaceProps & { size: [number, number, number] }) {
  const [w, h, d] = size;
  const geometry = useDisposable(() => new THREE.BoxGeometry(w, h, d), [w, h, d]);
  const materials = useMaterials(BOX_FACE_ORDER.length);

  useEffect(() => {
    BOX_FACE_ORDER.forEach((face, i) => {
      applySurface(materials[i], { map: face === 'front' ? (textures.front ?? null) : null, baseColor, finish });
    });
  }, [materials, textures, baseColor, finish]);

  return <mesh geometry={geometry} material={materials} position={[0, h / 2, 0]} />;
}

/** Revolved body profile with a rounded base and an optional shoulder narrowing to the neck. */
function createBodyGeometry(radius: number, height: number, neckRadius: number, shoulder: number) {
  const pts: THREE.Vector2[] = [new THREE.Vector2(0, 0)];
  const fillet = Math.min(radius * 0.12, height * 0.1);
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI / 2 + (i / steps) * (Math.PI / 2);
    pts.push(new THREE.Vector2(radius - fillet + Math.cos(a) * fillet, fillet + Math.sin(a) * fillet));
  }
  const shoulderStart = height - shoulder;
  for (let i = 0; i <= steps * 2; i++) {
    const a = (i / (steps * 2)) * (Math.PI / 2);
    pts.push(
      new THREE.Vector2(
        neckRadius + Math.cos(a) * (radius - neckRadius),
        shoulderStart + Math.sin(a) * shoulder,
      ),
    );
  }
  pts.push(new THREE.Vector2(0, height));
  // phiStart = PI puts the lathe seam at the back, away from the label.
  return new THREE.LatheGeometry(pts, 96, Math.PI, Math.PI * 2);
}

type CapAccent = 'cap' | 'collar' | 'glass' | 'liquid' | 'metal' | 'plastic' | 'rubber';

/**
 * Bottles, jars and vials: lathe body + cap, with artwork wrapped around the front of the body.
 * Vials are clear glass with liquid inside, and always show a label band (base color until artwork is added).
 */
function BottleMesh({
  preset,
  unitsPerMm,
  textures,
  baseColor,
  finish,
  labelFace = 'front',
  labelShift = 0,
}: SurfaceProps & { preset: BottlePreset; unitsPerMm: number; labelFace?: FaceKey; labelShift?: number }) {
  const r = (preset.dimensions.diameter / 2) * unitsPerMm;
  const H = preset.dimensions.height * unitsPerMm;
  const { kind } = preset;
  const { bodyHeight, neckRadius, shoulder } = bottleParts(kind, r, H);
  const capHeight = H - bodyHeight;

  const bodyGeometry = useDisposable(
    () => createBodyGeometry(r, bodyHeight, neckRadius, shoulder),
    [r, bodyHeight, neckRadius, shoulder],
  );

  const isVial = kind === 'vial';
  const labelTexture = textures[labelFace] ?? null;
  const showLabel = isVial || labelTexture !== null;

  // Label band on the straight part of the body, centered on +Z (theta 0). Its arc follows the
  // artwork's aspect ratio so images aren't stretched; wide artwork wraps further round the bottle.
  const band = labelBand(kind, r, H);
  const fullWrap = Math.PI * 2 * FULL_WRAP;
  const labelAspect = textureAspect(labelTexture);
  const label = labelAspect === null ? { arc: fullWrap, height: band.height } : labelFit(labelAspect, r, band.height, fullWrap);
  const labelGeometry = useDisposable(
    () => new THREE.CylinderGeometry(r * 1.004, r * 1.004, label.height, 128, 1, true, -label.arc / 2, label.arc),
    [r, label.height, label.arc],
  );

  // Cap pieces.
  const capGeometries = useDisposable(() => {
    const parts: { geometry: THREE.BufferGeometry; y: number; accent: CapAccent }[] = [];
    if (kind === 'dropper') {
      const collarH = capHeight * 0.4;
      const bulbR = r * 0.4;
      const bulbLen = Math.max(capHeight - collarH - bulbR, 0.001);
      parts.push({
        geometry: new THREE.CylinderGeometry(neckRadius * 1.08, neckRadius * 1.08, collarH, 96),
        y: bodyHeight + collarH / 2,
        accent: 'collar',
      });
      parts.push({
        geometry: new THREE.CapsuleGeometry(bulbR, bulbLen, 20, 72),
        y: bodyHeight + collarH + bulbLen / 2,
        accent: 'cap',
      });
    } else if (kind === 'serum') {
      const neckH = capHeight * 0.15;
      const capR = r * 0.58;
      parts.push({
        geometry: new THREE.CylinderGeometry(neckRadius, neckRadius, neckH, 96),
        y: bodyHeight + neckH / 2,
        accent: 'collar',
      });
      parts.push({
        geometry: new THREE.CylinderGeometry(capR, capR, capHeight - neckH, 64),
        y: bodyHeight + neckH + (capHeight - neckH) / 2,
        accent: 'cap',
      });
    } else if (kind === 'vial') {
      const vial = vialGeometries({ r, height: H, bodyHeight, neckRadius, shoulder });
      parts.push({ geometry: vial.liquid, y: 0, accent: 'liquid' });
      parts.push({ geometry: vial.glass, y: 0, accent: 'glass' });
      parts.push({ geometry: vial.stopper, y: 0, accent: 'rubber' });
      parts.push({ geometry: vial.crimp, y: 0, accent: 'metal' });
      parts.push({ geometry: vial.disc, y: 0, accent: 'plastic' });
    } else {
      const lidR = r * 1.03;
      parts.push({
        geometry: new THREE.CylinderGeometry(lidR, lidR, capHeight, 96),
        y: bodyHeight + capHeight / 2,
        accent: 'cap',
      });
    }
    return {
      parts,
      dispose: () => parts.forEach((p) => p.geometry.dispose()),
    };
  }, [kind, r, H, capHeight, bodyHeight, neckRadius, shoulder]);

  const [bodyMaterial] = useMaterials(1);
  const labelMaterial = useDisposable(
    () =>
      new THREE.MeshPhysicalMaterial({
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    [],
  );
  const capMaterial = useDisposable(
    () => new THREE.MeshPhysicalMaterial({ color: '#1f2937', roughness: 0.35, metalness: 0.1 }),
    [],
  );
  const collarMaterial = useDisposable(
    () => new THREE.MeshPhysicalMaterial({ color: '#c8a96a', roughness: 0.25, metalness: 0.85 }),
    [],
  );
  const aluminiumMaterial = useDisposable(
    () => new THREE.MeshPhysicalMaterial({ color: '#d5d9de', roughness: 0.3, metalness: 0.65 }),
    [],
  );
  const glassMaterial = useDisposable(() => makeGlass('#f4f9fc', 0.07), []);
  const liquidMaterial = useDisposable(() => makeGlass('#b4d3e6', 0.26, 0.35), []);
  const plasticMaterial = useDisposable(() => new THREE.MeshPhysicalMaterial({ color: '#e6e8eb', roughness: 0.42 }), []);
  const rubberMaterial = useDisposable(() => new THREE.MeshPhysicalMaterial({ color: '#8d9299', roughness: 0.75 }), []);
  const accentMaterials: Record<CapAccent, THREE.Material> = {
    cap: capMaterial,
    collar: collarMaterial,
    glass: glassMaterial,
    liquid: liquidMaterial,
    metal: aluminiumMaterial,
    plastic: plasticMaterial,
    rubber: rubberMaterial,
  };

  useEffect(() => {
    applySurface(bodyMaterial, { map: null, baseColor, finish });
  }, [bodyMaterial, baseColor, finish]);

  useEffect(() => {
    applySurface(labelMaterial, { map: labelTexture, baseColor, finish });
  }, [labelMaterial, labelTexture, baseColor, finish]);

  return (
    <group>
      {!isVial && <mesh geometry={bodyGeometry} material={bodyMaterial} />}
      {showLabel && (
        <mesh
          geometry={labelGeometry}
          material={labelMaterial}
          position={[0, band.centerY, 0]}
          rotation={[0, THREE.MathUtils.degToRad(labelShift), 0]}
        />
      )}
      {capGeometries.parts.map((part, i) => (
        <mesh
          key={i}
          geometry={part.geometry}
          material={accentMaterials[part.accent]}
          position={[0, part.y, 0]}
          renderOrder={part.accent === 'glass' ? 2 : part.accent === 'liquid' ? 1 : 0}
        />
      ))}
    </group>
  );
}

/** Vial + box set: the carton on the left and its vial on the right, both facing +Z. */
function VialSetMesh({
  preset,
  unitsPerMm,
  textures,
  baseColor,
  finish,
  openRef,
  labelShift,
}: SurfaceProps & { preset: SetPreset; unitsPerMm: number; openRef: MutableRefObject<number>; labelShift: number }) {
  const { box, vial } = preset.dimensions;
  const totalWidth = box.width + vial.diameter * SET_GAP_RATIO + vial.diameter;
  const boxX = (-totalWidth / 2 + box.width / 2) * unitsPerMm;
  const vialX = (totalWidth / 2 - vial.diameter / 2) * unitsPerMm;

  const vialPreset = useMemo<BottlePreset>(
    () => ({
      id: `${preset.id}-vial`,
      name: preset.name,
      description: preset.description,
      group: preset.group,
      type: preset.type,
      category: 'bottle',
      kind: 'vial',
      dimensions: vial,
    }),
    [preset, vial],
  );

  return (
    <group>
      <group position={[boxX, 0, 0]}>
        <PanelBox
          size={[box.width * unitsPerMm, box.height * unitsPerMm, box.depth * unitsPerMm]}
          thickness={boardThickness(preset) * unitsPerMm}
          textures={textures}
          baseColor={baseColor}
          finish={finish}
          openRef={openRef}
        />
      </group>
      <group position={[vialX, 0, 0]}>
        <BottleMesh
          preset={vialPreset}
          unitsPerMm={unitsPerMm}
          textures={textures}
          baseColor={baseColor}
          finish={finish}
          labelFace="label"
          labelShift={labelShift}
        />
      </group>
    </group>
  );
}

/** Products side by side on a shallow arc, the middle one nearest the viewer, each with its own label. */
function BottleRow({ preset, unitsPerMm, labelShift, ...surface }: SurfaceProps & { preset: BottlePreset; unitsPerMm: number; labelShift: number }) {
  const d = preset.dimensions.diameter * unitsPerMm;
  const faces = rowFaces(preset);
  return (
    <group>
      {faces.map((face, i) => {
        const side = faces.length > 1 ? (i / (faces.length - 1)) * 2 - 1 : 0;
        return (
          // Each one turns a little towards the viewer, so the outer labels read as well as the middle one.
          <group
            key={face}
            position={[((side * (faces.length - 1)) / 2) * d * ROW_STEP, 0, (0.5 - side * side) * d * ROW_BEND]}
            rotation={[0, 0.1 - side * 0.05 * (faces.length - 1), 0]}
          >
            <BottleMesh preset={preset} unitsPerMm={unitsPerMm} labelFace={face} labelShift={labelShift} {...surface} />
          </group>
        );
      })}
    </group>
  );
}

/** Hinged kit box with its vials lying in foam, labels up. */
function VialKitMesh({
  preset,
  unitsPerMm: k,
  openRef,
  labelShift,
  ...surface
}: SurfaceProps & { preset: SetPreset; unitsPerMm: number; openRef: MutableRefObject<number>; labelShift: number }) {
  const { box, vial } = preset.dimensions;
  const count = preset.count ?? 5;
  const at = useMemo(() => kitLayout(vial, count), [vial, count]);
  const board = boardThickness(preset);
  const vialPreset = useMemo<BottlePreset>(
    () => ({ ...preset, id: `${preset.id}-vial`, category: 'bottle', kind: 'vial', dimensions: vial, count: undefined }),
    [preset, vial],
  );
  const spots = useMemo(
    () =>
      Array.from({ length: count }, (_, i): [number, number] => [
        ((i % at.columns) - (at.columns - 1) / 2) * at.stepX * k,
        (Math.floor(i / at.columns) - (at.rows - 1) / 2) * at.stepZ * k,
      ]),
    [at, count, k],
  );

  const foam = useDisposable(() => {
    const w = (box.width - 2 * board - 0.6) * k;
    const d = (box.depth - 2 * board - 0.6) * k;
    const shape = new THREE.Shape();
    shape.moveTo(-w / 2, -d / 2).lineTo(w / 2, -d / 2).lineTo(w / 2, d / 2).lineTo(-w / 2, d / 2).closePath();
    // A snug bed for each vial, with rounded corners as foam is cut.
    const [hw, hh, r] = [vial.diameter * 0.52 * k, (vial.height / 2 + 1) * k, vial.diameter * 0.12 * k];
    for (const [x, z] of spots) {
      const y = -z;
      const hole = new THREE.Path();
      hole.moveTo(x - hw + r, y - hh);
      hole.lineTo(x + hw - r, y - hh).quadraticCurveTo(x + hw, y - hh, x + hw, y - hh + r);
      hole.lineTo(x + hw, y + hh - r).quadraticCurveTo(x + hw, y + hh, x + hw - r, y + hh);
      hole.lineTo(x - hw + r, y + hh).quadraticCurveTo(x - hw, y + hh, x - hw, y + hh - r);
      hole.lineTo(x - hw, y - hh + r).quadraticCurveTo(x - hw, y - hh, x - hw + r, y - hh);
      shape.holes.push(hole);
    }
    const g = new THREE.ExtrudeGeometry(shape, { depth: (at.foam - board) * k, bevelEnabled: false, curveSegments: 6 });
    g.rotateX(-Math.PI / 2);
    return g;
  }, [box, board, at, vial, spots, k]);
  const foamMaterial = useDisposable(() => new THREE.MeshPhysicalMaterial({ color: '#e9e9e7', roughness: 1 }), []);

  return (
    <group>
      <PanelBox size={[box.width * k, box.height * k, box.depth * k]} thickness={board * k} rigid openRef={openRef} {...surface} />
      <mesh geometry={foam} material={foamMaterial} position={[0, board * k, 0]} />
      {spots.map(([x, z], i) => (
        // On its back, neck away from the viewer.
        <group key={i} position={[x, at.axis * k, z + (vial.height / 2) * k]} rotation={[-Math.PI / 2, 0, 0]}>
          <BottleMesh preset={vialPreset} unitsPerMm={k} labelFace="label" labelShift={labelShift} {...surface} />
        </group>
      ))}
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* Public component                                                   */
/* ------------------------------------------------------------------ */

export interface PackagingModelProps {
  preset: PackagingPreset;
  textures: TextureMap;
  finish: FinishId;
  baseColor: string;
  /** Shared lid opening target (0..1), read every frame so animations don't re-render React. */
  openRef: MutableRefObject<number>;
  /** Bottle label rotation around the body, in degrees. */
  labelShift?: number;
  /** The user's size and position for the artwork. */
  placement: Placement;
}

/** One packaging model for the active preset, resting on the floor (y = 0) and centered on the origin. */
export default function PackagingModel({ preset, textures, finish, baseColor, openRef, labelShift = 0, placement }: PackagingModelProps) {
  const layout = useMemo(() => getModelLayout(preset), [preset]);
  const surface = { textures, baseColor, finish };

  // `key` remounts on preset change so all per-shape resources are released together.
  switch (preset.category) {
    case 'bottle':
      if (preset.count) return <BottleRow key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} labelShift={labelShift} {...surface} />;
      return <BottleMesh key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} labelShift={labelShift} {...surface} />;
    case 'set':
      if (preset.kind === 'vial-kit') {
        return <VialKitMesh key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} openRef={openRef} labelShift={labelShift} {...surface} />;
      }
      return (
        <VialSetMesh
          key={preset.id}
          preset={preset}
          unitsPerMm={layout.unitsPerMm}
          openRef={openRef}
          labelShift={labelShift}
          {...surface}
        />
      );
    case 'label':
      return <LabelMesh key={preset.id} size={layout.size} {...surface} />;
    case 'object': {
      const { width, height, depth } = preset.dimensions;
      const k = layout.unitsPerMm;
      return <ObjectMesh key={preset.id} kind={preset.kind} size={[width * k, height * k, depth * k]} openRef={openRef} placement={placement} {...surface} />;
    }
    case 'box':
      return (
        <PanelBox
          key={preset.id}
          size={layout.size}
          corrugated={preset.kind === 'mailer'}
          thickness={Math.max(boardThickness(preset) * layout.unitsPerMm, 0.004)}
          openRef={openRef}
          {...surface}
        />
      );
  }
}
