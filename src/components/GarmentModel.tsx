import { Component, useEffect, useMemo, type ReactNode } from 'react';
import * as THREE from 'three';
import { useGLTF } from '@react-three/drei';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { FINISHES, type FinishId } from '../constants/presets';
import type { Placement } from '../lib/artPlacement';
import type { ObjectKind } from '../lib/objectSpecs';

interface GarmentModelSpec {
  /** CC0 model with a neutral light-grey colour map, so any garment colour can be multiplied in. */
  url: string;
  /** Print area on the front: centre and size as fractions of the model's width and height. */
  front: { x: number; y: number; w: number; h: number };
  back: { x: number; y: number; w: number; h: number };
  /** Drawstrings hang over the print area: they stay unprinted. */
  drawstrings?: boolean;
}

/** Real garment models from mint.gg, all CC0 1.0. See public/models/README.md. */
const GARMENT_MODELS: Partial<Record<ObjectKind, GarmentModelSpec>> = {
  't-shirt': {
    url: '/models/tee.glb',
    front: { x: 0, y: 0.62, w: 0.4, h: 0.36 },
    back: { x: 0, y: 0.62, w: 0.4, h: 0.36 },
  },
  hoodie: {
    url: '/models/hoodie.glb',
    front: { x: 0, y: 0.6, w: 0.4, h: 0.26 },
    back: { x: 0, y: 0.54, w: 0.42, h: 0.34 },
    drawstrings: true,
  },
  polo: {
    url: '/models/polo.glb',
    front: { x: 0.15, y: 0.68, w: 0.14, h: 0.12 },
    back: { x: 0, y: 0.62, w: 0.4, h: 0.34 },
  },
  'tank-top': {
    url: '/models/tank-top.glb',
    front: { x: 0, y: 0.53, w: 0.5, h: 0.3 },
    back: { x: 0, y: 0.5, w: 0.5, h: 0.32 },
  },
  sweatpants: {
    url: '/models/sweatpants.glb',
    front: { x: 0.24, y: 0.72, w: 0.24, h: 0.1 },
    back: { x: 0.24, y: 0.78, w: 0.24, h: 0.1 },
  },
  shorts: {
    url: '/models/shorts.glb',
    front: { x: 0.26, y: 0.28, w: 0.22, h: 0.2 },
    back: { x: 0.26, y: 0.4, w: 0.22, h: 0.2 },
  },
  apron: {
    url: '/models/apron.glb',
    front: { x: 0, y: 0.66, w: 0.3, h: 0.16 },
    back: { x: 0, y: 0.4, w: 0.4, h: 0.24 },
  },
  hat: {
    url: '/models/cap.glb',
    front: { x: 0, y: 0.62, w: 0.46, h: 0.36 },
    back: { x: 0, y: 0.6, w: 0.36, h: 0.24 },
  },
  'tote-bag': {
    url: '/models/tote-bag.glb',
    front: { x: 0, y: 0.3, w: 0.66, h: 0.4 },
    back: { x: 0, y: 0.3, w: 0.66, h: 0.4 },
  },
};

export function garmentModel(kind: ObjectKind): GarmentModelSpec | undefined {
  return GARMENT_MODELS[kind];
}

/** Shows the fallback when a model file can't be loaded. */
export class ModelBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn('Garment model unavailable, using the built-in shape.', error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Drops decal triangles on the inside of the fabric, which would otherwise shimmer through the thin shell. */
function keepFacing(geo: THREE.BufferGeometry, dir: 1 | -1) {
  const normal = geo.getAttribute('normal');
  const keep: number[] = [];
  for (let i = 0; i < normal.count; i += 3) {
    if ((normal.getZ(i) + normal.getZ(i + 1) + normal.getZ(i + 2)) * dir > 0) keep.push(i, i + 1, i + 2);
  }
  geo.setIndex(keep);
}

/**
 * Drops decal triangles on ridges such as drawstrings, which are fused to the fabric in the model.
 * A triangle is on a ridge when it stands proud of the fabric a little to its left and right.
 */
function dropRidges(geo: THREE.BufferGeometry, reach: number, height: number) {
  const index = geo.getIndex();
  if (!index) return;
  const position = geo.getAttribute('position');
  // The print itself is a copy of the fabric under it, and far smaller than the whole garment.
  const print = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const ray = new THREE.Raycaster();
  const inward = new THREE.Vector3(0, 0, -1);
  const fabricZ = (x: number, y: number, z: number) => {
    ray.set(new THREE.Vector3(x, y, z + 1), inward);
    return ray.intersectObject(print)[0]?.point.z ?? z;
  };
  const keep: number[] = [];
  const centre = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i < index.count; i += 3) {
    const tri = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    centre.set(0, 0, 0);
    for (const k of tri) centre.add(v.fromBufferAttribute(position, k));
    centre.divideScalar(3);
    const { x, y, z } = centre;
    const around = (fabricZ(x - reach, y, z) + fabricZ(x + reach, y, z)) / 2;
    if (z - around < height) keep.push(...tri);
  }
  print.material.dispose();
  geo.setIndex(keep);
}

/** Projects a print straight along z onto the front (1) or back (-1), so it follows the folds of the fabric. */
function buildPrint(
  mesh: THREE.Mesh,
  box: THREE.Box3,
  area: { x: number; y: number; w: number; h: number },
  dir: 1 | -1,
  aspect: number,
  drawstrings = false,
): THREE.BufferGeometry | null {
  const sz = box.getSize(new THREE.Vector3());
  const x = (box.min.x + box.max.x) / 2 + area.x * sz.x * dir;
  const y = box.min.y + sz.y * area.y;
  const origin = new THREE.Vector3(x, y, dir > 0 ? box.max.z + 1 : box.min.z - 1);
  const hit = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, -dir)).intersectObject(mesh)[0];
  if (!hit) return null;
  const pw = Math.min(area.w * sz.x, area.h * sz.y * aspect);
  const geo = new DecalGeometry(
    mesh,
    hit.point,
    new THREE.Euler(0, dir > 0 ? 0 : Math.PI, 0),
    new THREE.Vector3(pw, pw / aspect, sz.z * 0.5),
  );
  keepFacing(geo, dir);
  if (drawstrings && dir > 0) dropRidges(geo, sz.x * 0.03, sz.x * 0.003);
  return geo;
}

/** Print area after the user's own size and position. */
function moved(area: GarmentModelSpec['front'], { size, x, y }: Placement): GarmentModelSpec['front'] {
  return { x: area.x + x * 0.5, y: area.y + y * 0.5, w: area.w * size, h: area.h * size };
}

function aspectOf(tex: THREE.Texture | null | undefined): number {
  const img = tex?.image as { width?: number; height?: number } | undefined;
  return img?.width && img?.height ? img.width / img.height : 1;
}

/** A real garment model fitted to the preset's size, standing on the ground plane. */
export function GarmentModel({
  spec,
  size,
  baseColor,
  finish,
  front,
  back,
  placement,
}: {
  spec: GarmentModelSpec;
  size: [number, number, number];
  baseColor: string;
  finish: FinishId;
  front: THREE.Texture | null | undefined;
  back: THREE.Texture | null | undefined;
  placement: Placement;
}) {
  const { scene } = useGLTF(spec.url);
  const [w, h, d] = size;

  const { mesh, box, source } = useMemo(() => {
    scene.updateMatrixWorld(true);
    let found: THREE.Mesh | undefined;
    scene.traverse((o) => {
      if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh;
    });
    if (!found) throw new Error(`No mesh in ${spec.url}`);
    return {
      mesh: found,
      box: new THREE.Box3().setFromObject(found),
      source: found.material as THREE.MeshStandardMaterial,
    };
  }, [scene, spec.url]);

  const fabric = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        map: source.map,
        normalMap: source.normalMap,
        normalScale: new THREE.Vector2(1.2, 1.2),
        roughnessMap: source.roughnessMap,
        side: THREE.DoubleSide,
        metalness: 0,
      }),
    [source],
  );
  useEffect(() => () => fabric.dispose(), [fabric]);
  useEffect(() => {
    fabric.color.set(baseColor);
    fabric.roughness = Math.max(FINISHES[finish].roughness, 0.85);
  }, [fabric, baseColor, finish]);

  const sz = box.getSize(new THREE.Vector3());
  const scale: [number, number, number] = [w / sz.x, h / sz.y, d / sz.z];
  // Prints are built in model space, so undo any uneven scaling to keep the artwork's own proportions.
  const stretch = scale[0] / scale[1];
  const frontAspect = front ? aspectOf(front) / stretch : null;
  const backAspect = back ? aspectOf(back) / stretch : null;

  const frontPrint = useMemo(
    () => (frontAspect === null ? null : buildPrint(mesh, box, moved(spec.front, placement), 1, frontAspect, spec.drawstrings)),
    [mesh, box, spec, frontAspect, placement],
  );
  const backPrint = useMemo(
    () => (backAspect === null ? null : buildPrint(mesh, box, moved(spec.back, placement), -1, backAspect)),
    [mesh, box, spec, backAspect, placement],
  );
  useEffect(() => () => frontPrint?.dispose(), [frontPrint]);
  useEffect(() => () => backPrint?.dispose(), [backPrint]);

  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  return (
    <group scale={scale} position={[-cx * scale[0], -box.min.y * scale[1], -cz * scale[2]]}>
      <mesh geometry={mesh.geometry} material={fabric} matrixAutoUpdate={false} matrix={mesh.matrixWorld} dispose={null} />
      {front && frontPrint && <Print geometry={frontPrint} texture={front} />}
      {back && backPrint && <Print geometry={backPrint} texture={back} />}
    </group>
  );
}

function Print({ geometry, texture }: { geometry: THREE.BufferGeometry; texture: THREE.Texture }) {
  return (
    <mesh geometry={geometry} renderOrder={1}>
      <meshStandardMaterial
        key={texture.uuid}
        map={texture}
        transparent
        depthWrite={false}
        roughness={0.9}
        polygonOffset
        polygonOffsetFactor={-2}
        polygonOffsetUnits={-2}
      />
    </mesh>
  );
}
