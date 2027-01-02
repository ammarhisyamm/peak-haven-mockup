import { useContext, useEffect, useMemo, useRef, useState, type DependencyList, type MutableRefObject, type ReactNode } from 'react';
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
  giftLayout,
  heroLayout,
  kitLayout,
  mixLayout,
  presetBoundsMm,
  rowFaces,
  windowLayout,
  type ArtworkMap,
  type BottlePreset,
  type BoxFace,
  type FaceKey,
  type FinishId,
  type PackagingPreset,
  type SetPreset,
} from '../constants/presets';
import { buildDieline, sliceDielineTexture } from '../lib/dieline';
import { applyCoat, depthTexture, makeAluminium, makeGlass, ribbedTexture, shadeEdges } from '../lib/materials';
import { BOTTLES, printSize } from '../lib/photo';
import { PhotoMode, VialLook } from '../lib/photoMode';
import { nasalGeometries, vialGeometries } from '../lib/vialGeometry';
import { WALL_SLOTS, flapGeometry, lidGeometry, roundedRect, trayGeometry, wallsGeometry } from '../lib/boxGeometry';
import { getFluteTexture, getGrainTextures } from '../lib/paperTexture';
import { sheetShell } from '../lib/sheetGeometry';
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
    if (preset.kind === 'vial-gift') faces.push('inside');
    return Object.fromEntries(faces.map((face) => [face, dielineTexture]));
  }, [dielineTexture, dieline, asDieline, preset]);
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
    const isVialLabel = face === 'label' || (preset.category === 'bottle' && (preset.kind === 'vial' || preset.kind === 'nasal'));
    const texture = textures[face];
    if (preset.category !== 'bottle' && !isVialLabel) {
      // Below the window, where a logo has room.
      const below = face === 'front' && preset.category === 'set' && preset.kind === 'vial-window';
      out[face] = { aspect: w / h, ...(below && { safe: [0.12, 0.88, 0.05, (windowLayout(preset.dimensions.vial).window.bottom / h) * 0.94] }) };
      continue;
    }
    if (!texture) continue;
    // Vials always carry a paper label, so see-through logos get one all round. Other labels take the design's shape.
    if (isVialLabel && hasAlpha(texture)) out[face] = { aspect: w / h, safe: [0.33, 0.67, 0, 1] };
    else out[face] = { aspect: textureAspect(texture) ?? 1, overlay: true };
  }
  if (preset.kind === 'vial-gift') {
    const { width, depth } = preset.dimensions.box;
    out.inside = { aspect: (width - 2 * GIFT_INSET) / (depth - 2 * GIFT_INSET), safe: [0.2, 0.8, 0.14, 0.86] };
  }
  const row = rowFaces(preset);
  if (preset.category === 'bottle' && preset.mix) {
    preset.mix.bottles.forEach(({ kind }, i) => {
      const face = row[i] ?? 'front';
      const texture = textures[face];
      if (!texture) return;
      const { w, h } = printSize(kind);
      out[face] = kind === 'carton' ? { aspect: w / h } : hasAlpha(texture) ? { aspect: w / h, safe: [0.33, 0.67, 0, 1] } : { aspect: textureAspect(texture) ?? 1, overlay: true };
    });
  } else if (row.length) {
    // Every label of a line-up has the size of the first.
    const { w, h } = buildDieline(preset).panels.find((p) => p.face === row[0])!;
    for (const face of row.slice(1)) {
      const texture = textures[face];
      if (texture) out[face] = hasAlpha(texture) ? { aspect: w / h, safe: [0.33, 0.67, 0, 1] } : { aspect: textureAspect(texture) ?? 1, overlay: true };
    }
  }
  return out;
}

/** How far the lining stays from the edges of a gift box lid, in mm. */
const GIFT_INSET = 3;

/** Final face textures: artwork placed on each surface in its own proportions. */
export function usePrintTextures(loaded: TextureMap, preset: PackagingPreset, placement: Placement, baseColor: string, finish: FinishId): TextureMap {
  const textures = useMemo<TextureMap>(() => {
    const repeats = preset.category === 'object' && TOP_REPEATS_FRONT.has(preset.kind);
    if (repeats && loaded.front && !loaded.back) return { ...loaded, back: loaded.front };
    // Vials without their own label repeat the first one.
    const bare = rowFaces(preset).filter((face) => !loaded[face]);
    const first = loaded[rowFaces(preset)[0]];
    return bare.length && first ? { ...loaded, ...Object.fromEntries(bare.map((face) => [face, first])) } : loaded;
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
  lined = false,
  hole,
  textures,
  baseColor,
  finish,
  openRef,
  children,
}: SurfaceProps & {
  size: [number, number, number];
  thickness: number;
  /** Attached to the lid: x from the middle, z from the hinge, y = 0 on its underside. */
  children?: ReactNode;
  corrugated?: boolean;
  /** Stiff board, as in gift and kit boxes: a lid with a closing flap and nothing at the sides. */
  rigid?: boolean;
  /** Covered in the base color inside as well, instead of plain board. */
  lined?: boolean;
  /** A window in the front wall, measured from its left and bottom edge. */
  hole?: { left: number; right: number; bottom: number; top: number; radius: number };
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
  const [interior, edge, lining, liningFront] = useMaterials(4);

  const slots = useMemo(() => {
    const face = (f: BoxFace) => faceMaterials[BOX_FACE_ORDER.indexOf(f)];
    const walls: THREE.Material[] = [];
    walls[WALL_SLOTS.front] = face('front');
    walls[WALL_SLOTS.right] = face('right');
    walls[WALL_SLOTS.back] = face('back');
    walls[WALL_SLOTS.left] = face('left');
    walls[WALL_SLOTS.inside] = lined ? lining : interior;
    walls[WALL_SLOTS.insideFront] = hole ? liningFront : walls[WALL_SLOTS.inside];
    walls[WALL_SLOTS.edge] = edge;
    return {
      walls,
      bottom: [interior, interior, interior, face('bottom'), interior, interior],
      lid: [face('top'), interior, edge],
    };
  }, [faceMaterials, interior, edge, lining, liningFront, lined, hole]);

  useEffect(() => {
    BOX_FACE_ORDER.forEach((f, i) => {
      applySurface(faceMaterials[i], { map: textures[f] ?? null, baseColor, finish });
    });
    applyInterior(interior, finish);
    applyInterior(edge, finish);
    // Where board and print lie in one plane, the print is what shows.
    for (const m of [interior, edge]) {
      m.polygonOffset = true;
      m.polygonOffsetFactor = m.polygonOffsetUnits = 1;
    }
    if (corrugated) {
      edge.map = getFluteTexture();
      edge.bumpMap = null;
      edge.needsUpdate = true;
    }
    if (lined) {
      const color = FINISHES[finish].baseColor ?? baseColor;
      for (const m of [interior, lining, liningFront]) {
        applySurface(m, { map: null, baseColor, finish });
        m.color.set(color).multiplyScalar(0.9);
      }
      edge.color.set(color);
      for (const m of [lining, liningFront]) {
        m.map = depthTexture();
        m.needsUpdate = true;
      }
    }
  }, [faceMaterials, interior, edge, lining, liningFront, lined, textures, baseColor, finish, corrugated]);

  // The window is cut out of the front wall by a mask, so the artwork on it stays one piece.
  const mask = useDisposable(() => {
    const canvas = document.createElement('canvas');
    const texture = new THREE.CanvasTexture(canvas);
    if (!hole) return texture;
    const scale = 1024 / Math.max(w, h);
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round((h - t) * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.roundRect(hole.left * scale, canvas.height - hole.top * scale, (hole.right - hole.left) * scale, (hole.top - hole.bottom) * scale, hole.radius * scale);
    ctx.fill();
    return texture;
  }, [hole, w, h, t]);
  useEffect(() => {
    if (!hole) return;
    for (const m of [faceMaterials[BOX_FACE_ORDER.indexOf('front')], liningFront]) {
      m.alphaMap = mask;
      m.alphaTest = 0.5;
      m.needsUpdate = true;
    }
  }, [hole, mask, faceMaterials, liningFront]);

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
          {!(rigid && lined) && <mesh geometry={geometries.flap} material={interior} />}
        </group>
        {children}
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
function LabelMesh(props: SurfaceProps & { size: [number, number, number]; wrap: boolean }) {
  const photo = useContext(PhotoMode);
  return photo ? <FlatLabelMesh {...props} /> : <CurvedLabelMesh {...props} />;
}

function CurvedLabelMesh({ size, textures, baseColor, finish, wrap }: SurfaceProps & { size: [number, number, number]; wrap: boolean }) {
  const [w, h, d] = size;
  const shell = useDisposable(() => sheetShell((u, v) => {
    if (wrap) {
      const arc = Math.PI * 0.8;
      const r = w / arc;
      const angle = (u - 0.5) * arc;
      return [r * Math.sin(angle), (v - 0.5) * h, r * (Math.cos(angle) - Math.cos(arc / 2))];
    }
    // A gentle curl near one edge; print dimensions and UVs remain unchanged.
    return [(u - 0.5) * w, (v - 0.5) * h, Math.min(w, h) * 0.16 * Math.pow(u, 3) * (0.3 + 0.7 * v)];
  }, d, 48, 16), [w, h, d, wrap]);
  const [face, rear, edge] = useMaterials(3);
  useEffect(() => {
    applySurface(face, { map: textures.front ?? null, baseColor, finish });
    applySurface(rear, { map: null, baseColor: '#f1eee7', finish: 'matte' });
    applySurface(edge, { map: null, baseColor, finish });
  }, [face, rear, edge, textures.front, baseColor, finish]);
  return (
    <group position={[0, h / 2, 0]}>
      <mesh geometry={shell.front} material={face} />
      <mesh geometry={shell.back} material={rear} />
      <mesh geometry={shell.edge} material={edge} />
    </group>
  );
}

function FlatLabelMesh({ size, textures, baseColor, finish }: SurfaceProps & { size: [number, number, number] }) {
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
  capColor,
}: SurfaceProps & { preset: BottlePreset; unitsPerMm: number; labelFace?: FaceKey; labelShift?: number; capColor?: string }) {
  const r = (preset.dimensions.diameter / 2) * unitsPerMm;
  const H = preset.dimensions.height * unitsPerMm;
  const { kind } = preset;
  const { bodyHeight, neckRadius, shoulder } = bottleParts(kind, r, H);
  const capHeight = H - bodyHeight;

  const bodyGeometry = useDisposable(
    () => createBodyGeometry(r, bodyHeight, neckRadius, shoulder),
    [r, bodyHeight, neckRadius, shoulder],
  );

  // Vials and sprays have a body of their own and always carry a label, in the base color until there is artwork.
  const isVial = kind === 'vial' || kind === 'nasal';
  const labelTexture = textures[labelFace] ?? null;
  const showLabel = isVial || labelTexture !== null;

  // Label band on the straight part of the body, centered on +Z (theta 0). Its arc follows the
  // artwork's aspect ratio so images aren't stretched; wide artwork wraps further round the bottle.
  const band = labelBand(kind, r, H);
  const fullWrap = Math.PI * 2 * FULL_WRAP;
  const photo = useContext(PhotoMode);
  const blankGeometry = useDisposable(() => new THREE.CylinderGeometry(r * 1.002, r * 1.002, band.height, 128, 1, true, -fullWrap / 2, fullWrap), [r, band.height, fullWrap]);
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
    } else if (kind === 'nasal') {
      const spray = nasalGeometries({ r, height: H, bodyHeight, neckRadius, shoulder });
      for (const geometry of [spray.body, ...spray.collars]) parts.push({ geometry, y: 0, accent: 'plastic' });
      parts.push({ geometry: spray.cover, y: 0, accent: 'glass' });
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
      shadeEdges(
        new THREE.MeshPhysicalMaterial({
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
        0.42,
      ),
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
    makeAluminium,
    [],
  );
  const glassMaterial = useDisposable(() => makeGlass(kind === 'nasal' ? '#fbfcfd' : '#f1f4f6', kind === 'nasal' ? 0.08 : 0.14, 0.75, 0.05, 2), [kind]);
  const liquidMaterial = useDisposable(() => makeGlass('#d3dde3', 0.2, 0.25), []);
  const plasticMaterial = useDisposable(
    () => shadeEdges(new THREE.MeshPhysicalMaterial({ roughness: 0.42, clearcoat: 0.25, clearcoatRoughness: 0.45, vertexColors: true }), 0.4),
    [],
  );
  const look = useContext(VialLook);
  plasticMaterial.color.set(look?.cap ?? capColor ?? '#ecebe8');
  aluminiumMaterial.color.set(look?.metal ? look.cap : '#eceef0');
  liquidMaterial.color.set(look?.liquid ?? '#d3dde3');
  liquidMaterial.opacity = look?.liquid ? 0.8 : 0.2;
  const rubberMaterial = useDisposable(() => new THREE.MeshPhysicalMaterial({ color: '#4a4d52', roughness: 0.8 }), []);
  const accentMaterials: Record<CapAccent, THREE.Material> = {
    cap: capMaterial,
    collar: collarMaterial,
    glass: glassMaterial,
    liquid: liquidMaterial,
    metal: aluminiumMaterial,
    plastic: look?.metal ? aluminiumMaterial : plasticMaterial,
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
      {isVial && photo && <mesh geometry={blankGeometry} material={bodyMaterial} position={[0, band.centerY, 0]} />}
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

/** Products packed together for a banner: the largest in the middle and in front, smaller ones to the sides. */
function HeroRow({ preset, unitsPerMm: k, labelShift, ...surface }: SurfaceProps & { preset: BottlePreset; unitsPerMm: number; labelShift: number }) {
  const { dimensions, count = 5, hero } = preset;
  const items = useMemo(
    () =>
      heroLayout(dimensions, count, !!hero?.sprays).map(({ x, z, kind, diameter, height }): { x: number; z: number; preset: BottlePreset } => ({
        x,
        z,
        preset: { ...preset, kind, dimensions: { diameter, height }, count: undefined, hero: undefined },
      })),
    [preset, dimensions, count, hero],
  );
  const reach = Math.max(...items.map((p) => p.x), 1);
  return (
    <group>
      {items.map(({ x, z, preset: item }, i) => (
        <group key={i} position={[x * k, 0, z * k]} rotation={[0, (-x / reach) * 0.2, 0]}>
          <BottleMesh preset={item} unitsPerMm={k} labelFace={rowFaces(preset)[i]} labelShift={labelShift} {...surface} />
        </group>
      ))}
    </group>
  );
}

const CLOSED = { current: 0 };

/** The bottles of a studio photo, which can all be different, each with its own label. */
function MixRow({ preset, unitsPerMm: k, labelShift, placement, ...surface }: SurfaceProps & { preset: BottlePreset; unitsPerMm: number; labelShift: number; placement: Placement }) {
  const look = useContext(VialLook);
  const { mix } = preset;
  const items = useMemo(
    () =>
      mixLayout(mix!).map((at, i) => {
        const { kind, liquid } = mix!.bottles[i];
        const { sprite } = BOTTLES[kind];
        const model: BottlePreset = {
          ...preset,
          kind: sprite === 'nasal' ? 'nasal' : 'vial',
          dimensions: { diameter: at.diameter, height: at.height },
          count: undefined,
          mix: undefined,
        };
        return { ...at, sprite, liquid, model };
      }),
    [preset, mix],
  );
  const faces = rowFaces(preset);
  return (
    <group>
      {items.map(({ x, z, diameter, height, sprite, liquid, model }, i) => {
        const face = faces[i] ?? 'front';
        const own = { ...surface, textures: { front: surface.textures[face] } };
        return (
          <group key={i} position={[x * k, 0, z * k]}>
            {sprite === 'carton' ? (
              <PanelBox size={[diameter * k, height * k, diameter * k]} thickness={0.6 * k} openRef={CLOSED} {...own} />
            ) : sprite === 'pills' || sprite === 'dropper' ? (
              <ObjectMesh kind={sprite === 'pills' ? 'supplement-bottle' : 'amber-dropper'} size={[diameter * k, height * k, diameter * k]} openRef={CLOSED} placement={placement} {...own} />
            ) : (
              <VialLook.Provider value={look && { ...look, metal: sprite === 'metal', liquid: liquid === undefined ? look.liquid : liquid }}>
                <BottleMesh key={sprite} preset={model} unitsPerMm={k} labelShift={labelShift} {...own} />
              </VialLook.Provider>
            )}
          </group>
        );
      })}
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

/** The label color of vials in a colored box, until they get artwork. */
const PLAIN_LABEL = '#f5f5f4';

/** Moulded trays: a deeper shade of the box, smooth or with fine ribs (`ribsPerUnit` counts tens). */
function useTrayMaterial(baseColor: string, finish: FinishId, ribsPerUnit?: number) {
  const material = useDisposable(() => {
    if (!ribsPerUnit) return new THREE.MeshPhysicalMaterial({ roughness: 0.6, vertexColors: true, envMapIntensity: 0.8 });
    const map = ribbedTexture().clone();
    map.repeat.setScalar(ribsPerUnit);
    const m = new THREE.MeshPhysicalMaterial({ map, bumpMap: map, bumpScale: 1.2, roughness: 0.75, vertexColors: true, envMapIntensity: 0.8 });
    m.addEventListener('dispose', () => map.dispose());
    return m;
  }, [ribsPerUnit]);
  material.color.set(FINISHES[finish].baseColor ?? baseColor).multiplyScalar(0.8);
  return material;
}

/** Rigid box with a printed lid lining and five vials lying in a moulded tray, the middle one larger. */
function VialGiftMesh({ preset, unitsPerMm: k, openRef, labelShift, ...surface }: SurfaceProps & { preset: SetPreset; unitsPerMm: number; openRef: MutableRefObject<number>; labelShift: number }) {
  const { box, vial } = preset.dimensions;
  const { textures, baseColor, finish } = surface;
  const at = useMemo(() => giftLayout(vial), [vial]);
  const board = boardThickness(preset);
  const faces = rowFaces(preset);
  const vials = useMemo(
    () =>
      at.spots.map(({ x, scale }): { x: number; preset: BottlePreset } => ({
        x,
        preset: { ...preset, category: 'bottle', kind: 'vial', count: undefined, dimensions: { diameter: vial.diameter * scale, height: vial.height * scale } },
      })),
    [at, preset, vial],
  );
  const tray = useDisposable(() => {
    const pockets = vials.map(({ x, preset: { dimensions: v } }) => ({
      x: x * k,
      y: 0,
      hw: v.diameter * 0.63 * k,
      hh: (v.height / 2 + v.diameter * 0.12) * k,
      r: v.diameter * 0.3 * k,
    }));
    const inside = 2 * board + 0.4;
    return trayGeometry((box.width - inside) * k, (box.depth - inside) * k, (at.foam - board) * k, pockets, vial.diameter * 0.07 * k);
  }, [vials, box, at, board, vial, k]);
  const trayMaterial = useTrayMaterial(baseColor, finish, 1 / (18 * k));

  const lining = useDisposable(() => new THREE.BoxGeometry((box.width - 2 * GIFT_INSET) * k, 0.5 * k, (box.depth - 2 * GIFT_INSET) * k), [box, k]);
  // Where the magnets sit under the lining.
  const magnet = useDisposable(() => {
    const [hw, hh, soft] = [vial.diameter * 0.5 * k, vial.diameter * 0.13 * k, 0.5 * k];
    const g = new THREE.ExtrudeGeometry(roundedRect(new THREE.Shape(), 0, 0, hw, hh, hh * 0.6), { depth: 0.1 * k, bevelSize: soft, bevelThickness: soft, bevelSegments: 4, curveSegments: 6 });
    return g.rotateX(Math.PI / 2);
  }, [vial, k]);
  const [plain, print] = useMaterials(2);
  useEffect(() => {
    applySurface(plain, { map: null, baseColor, finish });
    applySurface(print, { map: textures.inside ?? null, baseColor, finish });
  }, [plain, print, textures.inside, baseColor, finish]);

  return (
    <group>
      <PanelBox size={[box.width * k, box.height * k, box.depth * k]} thickness={board * k} rigid lined openRef={openRef} {...surface}>
        <mesh geometry={lining} material={[plain, plain, plain, print, plain, plain]} position={[0, -0.2 * k, (box.depth / 2) * k]} />
        {[-1, 1].map((side) => (
          <mesh key={side} geometry={magnet} material={plain} position={[side * box.width * 0.3 * k, -0.2 * k, box.depth * 0.86 * k]} />
        ))}
      </PanelBox>
      <mesh geometry={tray} material={trayMaterial} position={[0, board * k, 0]} />
      {vials.map(({ x, preset: item }, i) => (
        // On its back, neck away from the viewer.
        <group key={i} position={[x * k, at.axis * k, (item.dimensions.height / 2) * k]} rotation={[-Math.PI / 2, 0, 0]}>
          <BottleMesh preset={item} unitsPerMm={k} labelFace={faces[i]} labelShift={labelShift} capColor={i === 2 ? (FINISHES[finish].baseColor ?? baseColor) : undefined} {...surface} baseColor={PLAIN_LABEL} finish="matte" />
        </group>
      ))}
    </group>
  );
}

/** Slanted reflections on a clear film. */
function filmTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 30, 256, 226);
  const stops: [number, number][] = [[0, 0.16], [0.24, 0.05], [0.42, 0], [0.5, 0.02], [0.52, 0.2], [0.57, 0.16], [0.59, 0.01], [0.64, 0.1], [0.66, 0], [1, 0.03]];
  stops.forEach(([at, a]) => g.addColorStop(at, `rgba(255,255,255,${a})`));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Carton with two vials standing in a moulded tray behind a window. */
function VialWindowMesh({ preset, unitsPerMm: k, openRef, labelShift, ...surface }: SurfaceProps & { preset: SetPreset; unitsPerMm: number; openRef: MutableRefObject<number>; labelShift: number }) {
  const { box, vial } = preset.dimensions;
  const { baseColor, finish } = surface;
  const at = useMemo(() => windowLayout(vial), [vial]);
  const board = boardThickness(preset);
  const faces = rowFaces(preset);
  const vialPreset = useMemo<BottlePreset>(() => ({ ...preset, category: 'bottle', kind: 'vial', dimensions: vial, count: undefined }), [preset, vial]);
  const hole = useMemo(() => {
    const { left, right, bottom, top, radius } = at.window;
    return { left: left * k, right: right * k, bottom: bottom * k, top: top * k, radius: radius * k };
  }, [at, k]);

  // The tray stands upright behind the window; its pockets hold the back half of the vials.
  const room = { w: box.width - 2 * board - 0.6, h: box.height - 2 * board - 1, d: box.depth * 0.5 };
  const tray = useDisposable(() => {
    const pockets = at.spots.map((x) => ({
      x: x * k,
      y: (at.raise + vial.height / 2 - board - room.h / 2) * k,
      hw: vial.diameter * 0.6 * k,
      hh: (vial.height / 2 + vial.diameter * 0.08) * k,
      r: vial.diameter * 0.2 * k,
    }));
    return trayGeometry(room.w * k, room.h * k, room.d * k, pockets, vial.diameter * 0.08 * k).rotateX(Math.PI / 2);
  }, [at, vial, board, room.w, room.h, room.d, k]);
  const trayMaterial = useTrayMaterial(baseColor, finish);

  const frame = useDisposable(() => {
    const [hw, hh] = [(hole.right - hole.left) / 2, (hole.top - hole.bottom) / 2];
    const lip = 0.45 * k;
    const shape = roundedRect(new THREE.Shape(), 0, 0, hw + lip, hh + lip, hole.radius + lip);
    shape.holes.push(roundedRect(new THREE.Path(), 0, 0, hw, hh, hole.radius));
    return new THREE.ExtrudeGeometry(shape, { depth: board * 0.9 * k, bevelSize: 0.12 * k, bevelThickness: 0.12 * k, bevelOffset: -0.12 * k, bevelSegments: 2, curveSegments: 14 });
  }, [hole, board, k]);
  const pane = useDisposable(() => {
    const [hw, hh] = [(hole.right - hole.left) / 2, (hole.top - hole.bottom) / 2];
    const g = new THREE.ShapeGeometry(roundedRect(new THREE.Shape(), 0, 0, hw, hh, hole.radius), 14);
    const [pos, uv] = [g.attributes.position, g.attributes.uv];
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / (2 * hw) + 0.5, pos.getY(i) / (2 * hh) + 0.5);
    return g;
  }, [hole]);
  const film = useDisposable(() => {
    const map = filmTexture();
    const m = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false });
    m.addEventListener('dispose', () => map.dispose());
    return m;
  }, []);
  const [lip] = useMaterials(1);
  useEffect(() => applySurface(lip, { map: null, baseColor, finish }), [lip, baseColor, finish]);
  const middle: [number, number, number] = [((hole.left + hole.right) / 2 - (box.width / 2) * k), (hole.top + hole.bottom) / 2, 0];

  return (
    <group>
      <PanelBox size={[box.width * k, box.height * k, box.depth * k]} thickness={board * k} lined hole={hole} openRef={openRef} {...surface} />
      <mesh geometry={frame} material={lip} position={[middle[0], middle[1], (box.depth / 2 - board * 0.95) * k]} />
      <mesh geometry={pane} material={film} position={[middle[0], middle[1], (box.depth / 2 - board) * k]} renderOrder={4} />
      <mesh geometry={tray} material={trayMaterial} position={[0, (board + room.h / 2) * k, (-box.depth / 2 + board + 0.2) * k]} />
      {at.spots.map((x, i) => (
        <group key={i} position={[x * k, at.raise * k, box.depth * 0.02 * k]}>
          <BottleMesh preset={vialPreset} unitsPerMm={k} labelFace={faces[i]} labelShift={labelShift} {...surface} baseColor={PLAIN_LABEL} finish="matte" />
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
      if (preset.mix) return <MixRow key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} labelShift={labelShift} placement={placement} {...surface} />;
      if (preset.hero) return <HeroRow key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} labelShift={labelShift} {...surface} />;
      if (preset.count) return <BottleRow key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} labelShift={labelShift} {...surface} />;
      return <BottleMesh key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} labelShift={labelShift} {...surface} />;
    case 'set':
      if (preset.kind === 'vial-gift') {
        return <VialGiftMesh key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} openRef={openRef} labelShift={labelShift} {...surface} />;
      }
      if (preset.kind === 'vial-window') {
        return <VialWindowMesh key={preset.id} preset={preset} unitsPerMm={layout.unitsPerMm} openRef={openRef} labelShift={labelShift} {...surface} />;
      }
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
      return <LabelMesh key={preset.id} size={layout.size} wrap={preset.id === 'L03'} {...surface} />;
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
