import { useEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import FloorShadow, { type FloorShadowHandle } from './FloorShadow';
import { getBackdrop, renderBackdrop, type Backdrop } from '../lib/backdrops';
import { buildSet, loadSet, type BuiltSet, type SetAssets } from '../lib/setBuilder';
import type { StudioSet } from '../lib/studioSets';

function useBackgroundTexture(backdrop: Backdrop | null) {
  const scene = useThree((s) => s.scene);
  const size = useThree((s) => s.size);
  // Redraw at the viewport's aspect (rounded so small resizes don't redraw).
  const aspect = Math.round((size.width / Math.max(size.height, 1)) * 20) / 20;
  const texture = useMemo(() => {
    if (!backdrop) return null;
    const h = 1400;
    const t = new THREE.CanvasTexture(renderBackdrop(backdrop, h * aspect, h));
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, [backdrop, aspect]);

  useEffect(() => {
    if (!texture) return;
    scene.background = texture;
    return () => {
      if (scene.background === texture) scene.background = null;
      texture.dispose();
    };
  }, [scene, texture]);
}

export type PropMoves = Record<number, [number, number]>;

interface SetProps {
  /** Space the closed product takes. */
  bounds: THREE.Box3;
  productRef: RefObject<THREE.Group | null>;
  /** 0 hides the shadows of podium and props. */
  shadowStrength: number;
  brightness: number;
  /** With the hand tool on, dragging moves the view, never a prop. */
  panMode: boolean;
  moves: PropMoves;
  onMove: (index: number, shift: [number, number]) => void;
  onShadow: (handle: FloorShadowHandle) => () => void;
  /** Receives the set once it stands, null when it goes. */
  onSet: (built: BuiltSet | null) => void;
  /** The light turns with the set, so the shadows always match the room. */
  lightTurn: MutableRefObject<number>;
}

interface LoadedSet {
  id: string;
  set: StudioSet;
  assets: SetAssets;
}

/** The latest set that finished loading; the one before stays up until then. */
function useLoadedSet(backdrop: Backdrop | null): LoadedSet | null {
  const [loaded, setLoaded] = useState<LoadedSet | null>(null);
  useEffect(() => {
    const set = backdrop?.set;
    if (!set) {
      setLoaded(null);
      return;
    }
    let current = true;
    loadSet(set)
      .then((assets) => current && setLoaded({ id: backdrop.id, set, assets }))
      .catch((error) => console.warn('The scene could not be loaded.', error));
    return () => {
      current = false;
    };
  }, [backdrop]);
  return backdrop?.set ? loaded : null;
}

/** The camera can swing this far to either side before the set turns along with it. */
const FREE_TURN = THREE.MathUtils.degToRad(18);
/** A table stays almost square to the view, so its edges run level. */
const TABLE_TURN = THREE.MathUtils.degToRad(5);
const POP_MS = 520;

/** A 3D studio set around the product. Props can be dragged over the floor. */
function StudioSetView({
  loaded: { id, set, assets },
  bounds,
  productRef,
  shadowStrength,
  brightness,
  panMode,
  moves,
  onMove,
  onShadow,
  onSet,
  lightTurn,
}: SetProps & { loaded: LoadedSet }) {
  const built = useMemo(() => buildSet(set, bounds, assets), [set, bounds, assets]);
  useEffect(() => {
    onSet(built);
    return () => onSet(null);
  }, [built, onSet]);
  useEffect(() => () => built.dispose(), [built]);
  useEffect(
    () => () => {
      lightTurn.current = 0;
    },
    [lightTurn],
  );
  built.setBrightness(brightness);

  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; enabled: boolean } | null;
  const rootRef = useRef<THREE.Group>(null);
  const dragging = useRef<number | null>(null);

  useEffect(() => {
    built.pieces.forEach((_, i) => i !== dragging.current && built.movePiece(i, ...(moves[i] ?? [0, 0])));
  }, [built, moves]);

  // The wall stays behind the product from every side, but small turns still show depth.
  const turn = useRef<number | null>(null);
  const appeared = useRef({ id: '', at: 0 });
  useFrame(() => {
    const target = controls?.target;
    const yaw = Math.atan2(camera.position.x - (target?.x ?? 0), camera.position.z - (target?.z ?? 0));
    const free = set.room === 'table' ? TABLE_TURN : FREE_TURN;
    if (turn.current === null) turn.current = yaw - (set.room === 'table' ? 0 : THREE.MathUtils.clamp(yaw * 0.35, -free, free));
    const away = Math.atan2(Math.sin(yaw - turn.current), Math.cos(yaw - turn.current));
    if (Math.abs(away) > free) turn.current += away - Math.sign(away) * free;
    built.group.rotation.y = turn.current;
    built.updateTurn();
    lightTurn.current = turn.current;

    // Props of a new scene rise into place one after the other.
    if (appeared.current.id !== id) {
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      appeared.current = { id, at: calm ? -Infinity : performance.now() };
    }
    const age = performance.now() - appeared.current.at;
    built.pieces.forEach((mesh, i) => {
      const t = Math.min(Math.max((age - i * 60) / POP_MS, 0.001), 1);
      mesh.scale.setScalar(built.unit * (1 - Math.pow(1 - t, 3)));
    });
  });

  // Dragging listens before the orbit controls do, so a grabbed prop doesn't also turn the view.
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  useEffect(() => {
    if (!controls || panMode) return;
    const el = gl.domElement;
    const ray = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const spot = new THREE.Vector3();
    const aim = (e: PointerEvent) => {
      const box = el.getBoundingClientRect();
      pointer.set(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
      ray.setFromCamera(pointer, camera);
    };
    /** The prop under the pointer, unless the product or podium is in front of it. */
    const pick = (e: PointerEvent) => {
      aim(e);
      const hit = ray.intersectObjects(built.pieces, false)[0];
      if (!hit) return null;
      const blockers = [productRef.current, built.podium].filter((o) => o !== null);
      const blocked = ray.intersectObjects(blockers, true)[0];
      return blocked && blocked.distance < hit.distance ? null : hit;
    };

    let drag: { index: number; pointerId: number; grab: THREE.Vector3; shift: [number, number] } | null = null;
    /** Where the pointer meets the plane the prop was grabbed at, in the turned set. */
    const onPlane = (): THREE.Vector3 | null => {
      const hit = ray.ray.intersectPlane(floor, spot);
      return hit && built.group.worldToLocal(hit.clone());
    };

    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const hit = pick(e);
      if (!hit) return;
      const mesh = hit.object as THREE.Mesh;
      floor.constant = -hit.point.y;
      const grab = onPlane();
      if (!grab) return;
      const home = mesh.userData.home as THREE.Vector3;
      const shift: [number, number] = [(mesh.position.x - home.x) / built.unit, (mesh.position.z - home.z) / built.unit];
      grab.x -= mesh.position.x;
      grab.z -= mesh.position.z;
      drag = { index: mesh.userData.index as number, pointerId: e.pointerId, grab, shift };
      dragging.current = drag.index;
      controls.enabled = false;
      el.style.cursor = 'grabbing';
    };
    let hover = 0;
    const move = (e: PointerEvent) => {
      if (drag) {
        if (e.pointerId !== drag.pointerId) return;
        aim(e);
        const at = onPlane();
        if (!at) return;
        const home = built.pieces[drag.index].userData.home as THREE.Vector3;
        drag.shift = built.movePiece(drag.index, (at.x - drag.grab.x - home.x) / built.unit, (at.z - drag.grab.z - home.z) / built.unit);
        return;
      }
      if (e.buttons || e.pointerType === 'touch' || e.target !== el) return;
      cancelAnimationFrame(hover);
      hover = requestAnimationFrame(() => {
        el.style.cursor = pick(e) ? 'grab' : '';
      });
    };
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const { index, shift } = drag;
      drag = null;
      dragging.current = null;
      controls.enabled = true;
      el.style.cursor = 'grab';
      onMoveRef.current(index, shift);
    };

    el.addEventListener('pointerdown', down, { capture: true });
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      cancelAnimationFrame(hover);
      el.removeEventListener('pointerdown', down, { capture: true });
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      el.style.cursor = '';
      if (drag) {
        dragging.current = null;
        controls.enabled = true;
      }
    };
  }, [built, camera, controls, gl, panMode, productRef]);

  return (
    <>
      {shadowStrength > 0 && (
        <FloorShadow target={rootRef} also={built.podium ? productRef : undefined} bounds={built.bounds} floorY={built.floorY - built.unit * 0.001} strength={shadowStrength} tint={built.floorColor} light={built.light} room={built.roomLight} lightTurn={lightTurn} onReady={onShadow} />
      )}
      <group ref={rootRef}>
        <primitive object={built.group} />
        {built.podium && <primitive object={built.podium} />}
      </group>
    </>
  );
}

export default function SceneBackdrop({ backdropId, ...props }: SetProps & { backdropId: string | null }) {
  const backdrop = getBackdrop(backdropId);
  useBackgroundTexture(backdrop);
  const loaded = useLoadedSet(backdrop);
  return loaded && <StudioSetView loaded={loaded} {...props} />;
}
