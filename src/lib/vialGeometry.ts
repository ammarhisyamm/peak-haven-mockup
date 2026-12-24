import * as THREE from 'three';

/** Shapes of an injection vial: moulded glass with a lip, a rubber stopper, and a crimped flip-off cap. */
export interface VialShape {
  r: number;
  height: number;
  bodyHeight: number;
  neckRadius: number;
  shoulder: number;
}

type Point = [number, number];

/** Quarter-ellipse from a to b, leaving `a` along the vertical or the horizontal. */
function bend(a: Point, b: Point, start: 'vertical' | 'horizontal', steps = 10): Point[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = ((i / steps) * Math.PI) / 2;
    const s = Math.sin(t);
    const c = 1 - Math.cos(t);
    const [u, v] = start === 'vertical' ? [c, s] : [s, c];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * v];
  });
}

function lathe(points: Point[]): THREE.LatheGeometry {
  // Starting at the back keeps the seam away from the label.
  return new THREE.LatheGeometry(points.map(([x, y]) => new THREE.Vector2(Math.max(x, 0), y)), 96, Math.PI, Math.PI * 2);
}

export function vialGeometries({ r, height, bodyHeight, neckRadius, shoulder }: VialShape) {
  const wall = r * 0.075;
  const foot = r * 0.14;
  const capR = r * 0.8;
  const top = height - bodyHeight;
  const crimpY = bodyHeight + top * 0.36;
  const discH = top * 0.13;
  const crimpTop = height - discH;
  const shoulderY = bodyHeight - shoulder;
  const lipR = capR * 0.93;

  const outer: Point[] = [
    [0, r * 0.05],
    [r * 0.7, r * 0.035],
    [r - foot, 0],
    ...bend([r - foot, 0], [r, foot], 'horizontal'),
    ...bend([r, shoulderY], [neckRadius + shoulder * 0.3, bodyHeight - shoulder * 0.12], 'vertical', 16),
    ...bend([neckRadius + shoulder * 0.28, bodyHeight - shoulder * 0.11], [neckRadius, bodyHeight + top * 0.08], 'horizontal', 8),
    [neckRadius, crimpY - top * 0.03],
    ...bend([neckRadius, crimpY - top * 0.03], [lipR, crimpY + top * 0.03], 'vertical', 5),
    [lipR, crimpTop - top * 0.12],
  ];
  const innerR = r - wall;
  const innerNeck = neckRadius - wall;
  const inner: Point[] = [
    [innerNeck, crimpTop - top * 0.12],
    [innerNeck, bodyHeight + top * 0.05],
    ...bend([innerNeck, bodyHeight - shoulder * 0.15], [innerR, shoulderY - shoulder * 0.05], 'horizontal', 14),
    ...bend([innerR, wall + foot], [innerR - foot, wall], 'vertical', 8),
    [0, wall * 1.2],
  ];

  const liquidR = innerR * 0.985;
  const level = shoulderY - r * 0.02;
  const liquid: Point[] = [
    [0, wall * 1.3],
    ...bend([innerR - foot, wall * 1.1], [liquidR, wall + foot], 'horizontal', 8),
    [liquidR, level],
    // The surface climbs the glass a little.
    [liquidR * 0.97, level - r * 0.022],
    [liquidR * 0.9, level - r * 0.034],
    [0, level - r * 0.036],
  ];

  const edge = top * 0.045;
  const crimp: Point[] = [
    [neckRadius * 1.03, crimpY + edge * 0.6],
    [capR - edge * 1.6, crimpY],
    ...bend([capR - edge * 1.6, crimpY], [capR, crimpY + edge * 1.6], 'horizontal', 6),
    // A shallow groove where the crimping tool pressed the skirt.
    [capR, crimpY + edge * 2.6],
    [capR * 0.988, crimpY + edge * 3.1],
    [capR * 0.988, crimpY + edge * 3.5],
    [capR, crimpY + edge * 4],
    ...bend([capR, crimpTop - edge], [capR - edge, crimpTop], 'vertical', 6),
    [0, crimpTop],
  ];
  const discR = capR * 1.02;
  const disc: Point[] = [
    [0, crimpTop + discH * 0.05],
    [discR - discH * 0.3, crimpTop + discH * 0.05],
    ...bend([discR - discH * 0.3, crimpTop + discH * 0.05], [discR, crimpTop + discH * 0.35], 'horizontal', 5),
    ...bend([discR, height - discH * 0.4], [discR - discH * 0.4, height], 'vertical', 6),
    ...bend([capR * 0.62, height], [capR * 0.6, height - discH * 0.12], 'horizontal', 3),
    [0, height - discH * 0.12],
  ];
  const stopper: Point[] = [
    [0, bodyHeight + top * 0.04],
    [innerNeck * 0.9, bodyHeight + top * 0.04],
    [innerNeck * 0.99, bodyHeight + top * 0.09],
    [innerNeck * 0.99, crimpTop - top * 0.1],
  ];

  return { glass: lathe([...outer, ...inner]), liquid: lathe(liquid), crimp: lathe(crimp), disc: lathe(disc), stopper: lathe(stopper) };
}
