import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useGLTF } from '@react-three/drei';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { FINISHES, type FinishId } from '../constants/presets';

/** CC0 T-shirt model (mint.gg, "White crew-neck t-shirt"). Watertight shell with open neck, sleeves and hem. */
export const TEE_MODEL_URL = '/models/tee.glb';

/** Front artwork is placed on the chest, sized like the print area of a shirt. */
const PRINT = { x: 0, y: 0.62, w: 0.4, h: 0.36 };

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
 * A real T-shirt model, fitted to the garment box. The colour tints the knit; the artwork is a
 * flat print laid on the surface where the front (or back) of the shirt is, found by ray casting.
 */
export function TeeModel({
  size,
  baseColor,
  finish,
  front,
  back,
}: {
  size: [number, number, number];
  baseColor: string;
  finish: FinishId;
  front: THREE.Texture | null | undefined;
  back: THREE.Texture | null | undefined;
}) {
  const { scene } = useGLTF(TEE_MODEL_URL);
  const [w, h, d] = size;
  const preset = FINISHES[finish];

  // Build a fitted copy once per model and size. Materials are cloned so the shared asset stays untouched.
  const { group, cleanup } = useMemo(() => {
    const root = scene.clone(true);
    const box = new THREE.Box3().setFromObject(root);
    const c = box.getCenter(new THREE.Vector3());
    const sz = box.getSize(new THREE.Vector3());
    // Keep the model's real proportions: depth scales with the width, so the shirt is not squashed to the preset depth.
    const sx = w / sz.x, sy = h / sz.y, sz2 = sx * (d > 0 ? 1 : 0);

    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const src = o as THREE.Mesh;
      const src0 = src.material as THREE.MeshStandardMaterial;
      const m = new THREE.MeshStandardMaterial({
        map: src0.map ?? null,
        normalMap: src0.normalMap ?? null,
        normalScale: new THREE.Vector2(1.2, 1.2),
        roughnessMap: src0.roughnessMap ?? null,
        metalnessMap: src0.metalnessMap ?? null,
        side: THREE.DoubleSide,
        roughness: Math.max(preset.roughness, 0.85),
        metalness: 0,
      });
      m.color.set(baseColor);
      src.material = m;
      meshes.push(src);
    });

    // Artwork on the surface: ray cast through the model to find the front and back faces at the chest.
    const raycaster = new THREE.Raycaster();
    const surfaceAt = (dir: 1 | -1) => {
      const y = box.min.y + sz.y * PRINT.y;
      const origin = new THREE.Vector3(c.x, y, dir > 0 ? box.max.z + 1 : box.min.z - 1);
      raycaster.set(origin, new THREE.Vector3(0, 0, -dir));
      const hit = raycaster.intersectObject(root, true)[0];
      return hit ? hit : null;
    };

    const grp = new THREE.Group();
    grp.add(root);
    // Fit: scale to the garment box and centre it on the origin.
    grp.scale.set(sx, sy, sz2);
    // The hem sits on the ground plane (y = 0), like the other garments; x and z are centred.
    grp.position.set(-c.x * sx, -box.min.y * sy, -c.z * sz2);

    const made: THREE.Object3D[] = [];
    const artSpec: Array<[THREE.Texture | null | undefined, 1 | -1]> = [[front, 1], [back, -1]];
    for (const [tex, dir] of artSpec) {
      if (!tex) continue;
      const hit = surfaceAt(dir);
      if (!hit || !hit.face) continue;
      // The print keeps the artwork's own proportions inside the print box.
      const img = tex.image as { width?: number; height?: number } | undefined;
      const aspect = img?.width && img?.height ? img.width / img.height : 1;
      const maxW = PRINT.w * sz.x, maxH = PRINT.h * sz.y;
      const pw = Math.min(maxW, maxH * aspect), ph = pw / aspect;
      // A decal is projected onto the shirt surface, so the print follows its curve instead of floating.
      // Project straight along z: following the face normal tilts the print and lifts its edges off the fabric.
      const orient = new THREE.Euler(0, dir > 0 ? 0 : Math.PI, 0);
      const decalGeo = new DecalGeometry(hit.object as THREE.Mesh, hit.point, orient, new THREE.Vector3(pw, ph, sz.z * 0.5));
      keepFacing(decalGeo, dir);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        roughness: 0.9,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const mesh = new THREE.Mesh(decalGeo, mat);
      grp.add(mesh);
      made.push(mesh);
    }

    const cleanupFn = () => {
      made.forEach((o) => (o as THREE.Mesh).geometry.dispose());
      meshes.forEach((m) => (m.material as THREE.Material).dispose());
    };
    return { group: grp, cleanup: cleanupFn };
  }, [scene, w, h, d, front, back, baseColor, finish, preset.roughness]);

  useEffect(() => cleanup, [cleanup]);
  return <primitive object={group} />;
}

useGLTF.preload(TEE_MODEL_URL);
