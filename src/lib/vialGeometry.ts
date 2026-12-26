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

/** A straight stretch with extra points at its ends, so the shading of nearby curves doesn't run into it. */
function straight(a: Point, b: Point): Point[] {
  return [0, 0.03, 0.5, 0.97, 1].map((t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
}

/** Darkens a shape by height, where a wider part above or below keeps the light out. */
function shaded<T extends THREE.BufferGeometry>(g: T, light: (y: number) => number = () => 1): T {
  const pos = g.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) colors.fill(light(pos.getY(i)), i * 3, i * 3 + 3);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

const smooth = THREE.MathUtils.smoothstep;

export function vialGeometries({ r, height, bodyHeight, neckRadius, shoulder }: VialShape) {
  const wall = r * 0.075;
  const foot = r * 0.16;
  const top = height - bodyHeight;
  // From the shoulder up: open neck, aluminium skirt, and the thick plastic flip-off cap.
  const crimpY = bodyHeight + top * 0.25;
  const crimpTop = bodyHeight + top * 0.64;
  const crimpR = r * 0.83;
  const capR = r * 0.925;
  const shoulderY = bodyHeight - shoulder;
  const lipR = crimpR * 0.94;

  const outer: Point[] = [
    [0, r * 0.09],
    [r * 0.4, r * 0.075],
    [r * 0.68, r * 0.03],
    [r - foot, 0],
    ...bend([r - foot, 0], [r, foot], 'horizontal'),
    ...bend([r, shoulderY], [neckRadius + shoulder * 0.26, bodyHeight - shoulder * 0.14], 'vertical', 20),
    ...bend([neckRadius + shoulder * 0.24, bodyHeight - shoulder * 0.12], [neckRadius, bodyHeight + top * 0.05], 'horizontal', 8),
    [neckRadius, crimpY - top * 0.05],
    ...bend([neckRadius, crimpY - top * 0.05], [lipR, crimpY + top * 0.01], 'vertical', 5),
    [lipR, crimpTop - top * 0.06],
  ];
  const innerR = r - wall;
  const innerNeck = neckRadius - wall * 1.4;
  const inner: Point[] = [
    [innerNeck, crimpTop - top * 0.06],
    [innerNeck, bodyHeight + top * 0.03],
    ...bend([innerNeck, bodyHeight - shoulder * 0.18], [innerR, shoulderY - shoulder * 0.05], 'horizontal', 16),
    ...bend([innerR, wall + foot * 1.6], [innerR - foot * 1.6, wall * 1.7], 'vertical', 8),
    [0, wall * 2.4],
  ];

  const liquidR = innerR * 0.985;
  const level = shoulderY - r * 0.12;
  const liquid: Point[] = [
    [0, wall * 2.5],
    ...bend([innerR - foot * 1.6, wall * 1.8], [liquidR, wall + foot * 1.6], 'horizontal', 8),
    [liquidR, level],
    // The surface climbs the glass a little.
    [liquidR * 0.97, level - r * 0.022],
    [liquidR * 0.9, level - r * 0.034],
    [0, level - r * 0.036],
  ];

  const edge = top * 0.03;
  const crimp: Point[] = [
    [neckRadius * 1.03, crimpY + edge],
    [crimpR - edge * 2.2, crimpY - edge * 0.2],
    // The skirt is rolled under the lip of the glass.
    ...bend([crimpR - edge * 2.2, crimpY - edge * 0.2], [crimpR, crimpY + edge * 1.6], 'horizontal', 8),
    [crimpR * 1.004, crimpY + edge * 2.4],
    ...bend([crimpR * 1.004, crimpY + edge * 2.4], [crimpR * 0.985, crimpY + edge * 3.4], 'vertical', 4),
    ...straight([crimpR * 0.985, crimpY + edge * 3.5], [crimpR * 0.985, crimpTop - top * 0.07]),
    [crimpR * 0.985, crimpTop],
    [0, crimpTop],
  ];
  const capY = crimpTop - top * 0.012;
  const round = top * 0.045;
  const disc: Point[] = [
    [0, capY],
    [capR - round * 0.7, capY],
    ...bend([capR - round * 0.7, capY], [capR, capY + round * 0.7], 'horizontal', 6),
    ...straight([capR, capY + round * 0.75], [capR * 1.004, height - round * 1.55]),
    ...bend([capR * 1.004, height - round * 1.5], [capR - round * 1.4, height - round * 0.12], 'vertical', 10),
    // A barely hollow top, as moulded caps have.
    [capR * 0.8, height],
    [capR * 0.74, height - round * 0.1],
    [0, height - round * 0.22],
  ];
  const stopper: Point[] = [
    [0, bodyHeight + top * 0.09],
    [innerNeck * 0.86, bodyHeight + top * 0.09],
    [innerNeck * 0.98, bodyHeight + top * 0.13],
    [innerNeck * 0.98, crimpTop - top * 0.04],
  ];

  return { glass: lathe([...outer, ...inner]), liquid: lathe(liquid), crimp: shaded(lathe(crimp), (y) => 0.5 + 0.5 * smooth(crimpTop - y, 0, top * 0.075)), disc: shaded(lathe(disc)), stopper: lathe(stopper) };
}

/** A nasal spray: soft plastic bottle, stacked collars with a finger rest, a nozzle, and a clear cap over it. */
export function nasalGeometries({ r, height: H, bodyHeight, neckRadius, shoulder }: VialShape) {
  const y = (f: number) => bodyHeight + (H - bodyHeight) * f;
  const e = r * 0.05;
  const foot = r * 0.2;
  /** A ring with rounded edges, closed towards the axis. */
  const ring = (rad: number, y0: number, y1: number, round = e): Point[] => [
    [0, y0],
    [rad - round, y0],
    ...bend([rad - round, y0], [rad, y0 + round], 'horizontal', 6),
    ...straight([rad, y0 + round * 1.05], [rad, y1 - round * 1.05]),
    ...bend([rad, y1 - round], [rad - round, y1], 'vertical', 6),
    [0, y1],
  ];
  const body: Point[] = [
    [0, r * 0.05],
    [r - foot * 1.4, r * 0.03],
    [r - foot, 0],
    ...bend([r - foot, 0], [r, foot], 'horizontal', 10),
    ...bend([r, bodyHeight - shoulder], [neckRadius, bodyHeight], 'vertical', 22),
    [0, bodyHeight],
  ];
  const flange = r * 0.86;
  const nozzle: Point[] = [
    [r * 0.41, y(0.47)],
    ...bend([r * 0.4, y(0.5)], [r * 0.36, y(0.54)], 'horizontal', 5),
    [r * 0.28, y(0.75)],
    ...bend([r * 0.28, y(0.75)], [r * 0.17, y(0.785)], 'vertical', 8),
    [r * 0.165, y(0.9)],
    ...bend([r * 0.165, y(0.9)], [r * 0.1, y(0.922)], 'vertical', 6),
    [r * 0.04, y(0.922)],
    [r * 0.035, y(0.91)],
    [0, y(0.91)],
  ];
  const collars = [
    ring(r * 0.67, y(-0.02), y(0.155)),
    ring(r * 0.5, y(0.14), y(0.27), e * 0.3),
    ring(r * 0.66, y(0.235), y(0.39), e * 0.8),
    [
      [0, y(0.37)],
      [r * 0.62, y(0.375)],
      ...bend([r * 0.62, y(0.375)], [flange, y(0.425)], 'horizontal', 10),
      ...bend([flange, y(0.47)], [flange - e * 1.6, y(0.492)], 'vertical', 8),
      [r * 0.62, y(0.484)],
      [0, y(0.484)],
    ] as Point[],
    nozzle,
  ];
  const thin = r * 0.03;
  const cover: Point[] = [
    [r * 0.575, y(0.488)],
    [r * 0.475, y(0.965)],
    ...bend([r * 0.475, y(0.965)], [r * 0.4, H], 'vertical', 8),
    [0, H],
    [0, H - thin],
    ...bend([r * 0.4, H - thin], [r * 0.475 - thin, y(0.96)], 'horizontal', 8),
    [r * 0.575 - thin, y(0.488)],
    [r * 0.575, y(0.488)],
  ];
  // Each part is darker right under the wider one above it.
  const under = (at: number, reach: number, dark: number) => (v: number) => dark + (1 - dark) * smooth(y(at) - v, 0, r * reach);
  const light = [under(0.02, 0.12, 0.8), under(0.27, 0.2, 0.68), under(0.42, 0.34, 0.66), undefined, undefined];
  return {
    body: shaded(lathe(body), under(-0.02, 0.24, 0.8)),
    collars: collars.map((c, i) => shaded(lathe(c), i ? light[i] : undefined)),
    cover: lathe(cover),
  };
}
