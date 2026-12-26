import { useEffect, useRef, type MutableRefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

/** Sharpness steps, as a share of the full pixel ratio. */
const LEVELS = [1, 0.75, 0.55];
/** Frames slower than this feel like stutter (about 45 per second). */
const SLOW_MS = 22;
/** Slow frames in a row before the sharpness drops. */
const PATIENCE = 6;
/** Stillness before the picture returns to full sharpness. */
const REST_MS = 220;

/** Whether the camera moved enough to see; the glide after a drag ends in endless tiny steps. */
function travelled(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  const [p, q] = [a.elements, b.elements];
  const reach = Math.hypot(q[12], q[13], q[14]) * 3e-4;
  for (let i = 0; i < 12; i++) if (Math.abs(p[i] - q[i]) > 3e-4) return true;
  return Math.hypot(p[12] - q[12], p[13] - q[13], p[14] - q[14]) > reach;
}

/** The screen's own pixel density, up to 2. */
export const screenRatio = () => Math.min(Math.max(window.devicePixelRatio, 1), 2);

/**
 * Keeps turning and opening the product fluid on slower graphics chips: while something moves and
 * frames come late, the picture is drawn with fewer pixels, and it is sharp again as soon as it rests.
 */
export default function SmoothMotion({
  openRef,
  ratioRef,
  recording,
}: {
  openRef: MutableRefObject<number>;
  /** The pixel ratio in use, which the canvas has to be given back each time it is rendered. */
  ratioRef: MutableRefObject<number>;
  recording: () => boolean;
}) {
  const setDpr = useThree((s) => s.setDpr);
  const full = useRef(ratioRef.current);
  const level = useRef(0);
  const shown = useRef(0);
  const slow = useRef(0);
  const movedAt = useRef(0);
  const last = useRef({ camera: new THREE.Matrix4(), open: 0 });

  useEffect(() => {
    // The window can move to a screen with another pixel density.
    const update = () => {
      full.current = screenRatio();
      if (shown.current === 0) setDpr((ratioRef.current = full.current));
    };
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [setDpr, ratioRef]);

  const show = (next: number) => {
    if (shown.current === next) return;
    shown.current = next;
    ratioRef.current = full.current * LEVELS[next];
    setDpr(ratioRef.current);
  };

  useFrame(({ camera }, delta) => {
    if (recording()) return show(0);
    const now = performance.now();
    const before = last.current;
    const moved = travelled(before.camera, camera.matrixWorld) || Math.abs(before.open - openRef.current) > 1e-4;
    before.camera.copy(camera.matrixWorld);
    before.open = openRef.current;
    if (!moved) {
      slow.current = 0;
      if (now - movedAt.current > REST_MS) show(0);
      return;
    }
    movedAt.current = now;
    // One very long gap is loading or a switched tab, not a slow chip.
    const ms = delta * 1000;
    if (ms > SLOW_MS && ms < 400) slow.current++;
    else slow.current = Math.max(0, slow.current - 1);
    if (slow.current >= PATIENCE && level.current < LEVELS.length - 1) {
      level.current++;
      slow.current = 0;
    }
    show(level.current);
  }, -1);

  return null;
}
