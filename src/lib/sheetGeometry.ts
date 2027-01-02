import * as THREE from 'three';

type Point = [number, number, number];
type Surface = (u: number, v: number) => Point;

/** Thin, bendable solid with artwork UVs on both sides and a sealed perimeter. */
export function sheetShell(surface: Surface, thickness: number, nx = 32, ny = 12) {
  const point = (u: number, v: number, side: number): Point => {
    const e = 0.0001;
    const du = new THREE.Vector3(...surface(Math.min(1, u + e), v)).sub(new THREE.Vector3(...surface(Math.max(0, u - e), v)));
    const dv = new THREE.Vector3(...surface(u, Math.min(1, v + e))).sub(new THREE.Vector3(...surface(u, Math.max(0, v - e))));
    const p = new THREE.Vector3(...surface(u, v)).addScaledVector(du.cross(dv).normalize(), side * thickness / 2);
    return [p.x, p.y, p.z];
  };
  const face = (side: number) => {
    const g = new THREE.PlaneGeometry(1, 1, nx, ny);
    const { position, uv } = g.attributes;
    for (let i = 0; i < position.count; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      position.setXYZ(i, ...point(u, v, side));
      if (side < 0) uv.setX(i, 1 - u);
    }
    if (side < 0) {
      const index = g.index!;
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i);
        index.setX(i, index.getX(i + 1));
        index.setX(i + 1, a);
      }
    }
    g.computeVertexNormals();
    return g;
  };
  const perimeter: [number, number][] = [];
  for (let i = 0; i < nx; i++) perimeter.push([i / nx, 0]);
  for (let i = 0; i < ny; i++) perimeter.push([1, i / ny]);
  for (let i = nx; i > 0; i--) perimeter.push([i / nx, 1]);
  for (let i = ny; i > 0; i--) perimeter.push([0, i / ny]);
  const positions: number[] = [], uv: number[] = [];
  for (let i = 0; i < perimeter.length; i++) {
    const a = perimeter[i], b = perimeter[(i + 1) % perimeter.length];
    const af = point(...a, 1), ab = point(...a, -1), bf = point(...b, 1), bb = point(...b, -1);
    positions.push(...af, ...ab, ...bb, ...af, ...bb, ...bf);
    uv.push(0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1);
  }
  const edge = new THREE.BufferGeometry();
  edge.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  edge.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  edge.computeVertexNormals();
  const front = face(1), back = face(-1);
  return { front, back, edge, dispose: () => { front.dispose(); back.dispose(); edge.dispose(); } };
}
