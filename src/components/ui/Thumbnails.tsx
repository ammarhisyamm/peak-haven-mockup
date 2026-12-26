import { useMemo } from 'react';
import { photoUrl } from '../../lib/photo';
import * as THREE from 'three';
import { placeInstances, type LayoutDef } from '../../constants/layouts';
import { ROW_STEP, giftLayout, heroLayout, kitLayout, windowLayout, presetBoundsMm, type ObjectPreset, type PackagingPreset } from '../../constants/presets';
import { GARMENT_PRINT, GARMENT_SHAPES, LATHE_SPECS, isGarment, isLathe, type MatName } from '../../lib/objectSpecs';

/**
 * Lightweight SVG previews for the model library and layout picker. Boxes are projected
 * with a real camera transform and painter-sorted faces, so layouts preview exactly as solved.
 */

type Vec3 = [number, number, number];

const FACE_DEFS: { normal: Vec3; corners: number[]; front?: boolean }[] = [
  { normal: [1, 0, 0], corners: [1, 3, 7, 5] },
  { normal: [-1, 0, 0], corners: [0, 4, 6, 2] },
  { normal: [0, 1, 0], corners: [2, 6, 7, 3] },
  { normal: [0, -1, 0], corners: [0, 1, 5, 4] },
  { normal: [0, 0, 1], corners: [4, 5, 7, 6], front: true },
  { normal: [0, 0, -1], corners: [0, 2, 3, 1] },
];

interface Poly {
  points: string;
  depth: number;
  fill: string;
}

function shade(base: THREE.Color, n: THREE.Vector3): string {
  const light = new THREE.Vector3(0.4, 0.9, 0.6).normalize();
  const k = 0.55 + 0.45 * Math.max(0, n.dot(light));
  return `#${base.clone().multiplyScalar(k).getHexString()}`;
}

/** Projects boxes (local x/z centered, y from 0) seen from `direction` into SVG polygons. */
function projectBoxes(
  boxes: { size: Vec3; position: Vec3; rotation: Vec3 }[],
  direction: Vec3,
  colors: { body: string; front: string },
  viewSize = 100,
): Poly[] {
  const camera = new THREE.OrthographicCamera();
  const dir = new THREE.Vector3(...direction).normalize();
  const all = new THREE.Box3();
  const faces: { pts: THREE.Vector3[]; normal: THREE.Vector3; front: boolean }[] = [];

  for (const b of boxes) {
    const [w, h, d] = b.size;
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...b.position),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...b.rotation, 'YXZ')),
      new THREE.Vector3(1, 1, 1),
    );
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
      new THREE.Vector3(i & 1 ? w / 2 : -w / 2, i & 2 ? h : 0, i & 4 ? d / 2 : -d / 2).applyMatrix4(m),
    );
    corners.forEach((c) => all.expandByPoint(c));
    for (const f of FACE_DEFS) {
      const normal = new THREE.Vector3(...f.normal).transformDirection(m);
      if (normal.dot(dir) <= 0) continue;
      faces.push({ pts: f.corners.map((i) => corners[i]), normal, front: !!f.front });
    }
  }

  const center = all.getCenter(new THREE.Vector3());
  camera.position.copy(center).addScaledVector(dir, 50);
  camera.lookAt(center);
  camera.updateMatrixWorld();
  const view = camera.matrixWorldInverse;

  const projected = faces.map((f) => f.pts.map((p) => p.clone().applyMatrix4(view)));
  const bounds = new THREE.Box2();
  projected.flat().forEach((p) => bounds.expandByPoint(new THREE.Vector2(p.x, p.y)));
  const size = bounds.getSize(new THREE.Vector2());
  const scale = (viewSize * 0.8) / Math.max(size.x, size.y, 1e-6);
  const mid = bounds.getCenter(new THREE.Vector2());
  const body = new THREE.Color(colors.body);
  const front = new THREE.Color(colors.front);

  return projected
    .map((pts, i) => ({
      points: pts
        .map((p) => `${(viewSize / 2 + (p.x - mid.x) * scale).toFixed(1)},${(viewSize / 2 - (p.y - mid.y) * scale).toFixed(1)}`)
        .join(' '),
      depth: pts.reduce((s, p) => s + p.z, 0) / pts.length,
      fill: shade(faces[i].front ? front : body, faces[i].normal),
    }))
    .sort((a, b) => a.depth - b.depth);
}

function Polys({ polys }: { polys: Poly[] }) {
  return (
    <>
      {polys.map((p, i) => (
        <polygon key={i} points={p.points} fill={p.fill} stroke="#ffffff" strokeOpacity={0.35} strokeWidth={0.4} />
      ))}
    </>
  );
}

const PALETTE = { body: '#b9b9d6', front: '#7657ff' };

export function LayoutThumb({ layout }: { layout: LayoutDef }) {
  const polys = useMemo(() => {
    const size: Vec3 = [1, 1.5, 0.7];
    const { instances } = placeInstances(layout, size);
    return projectBoxes(
      instances.map((i) => ({ size, position: i.position, rotation: i.rotation })),
      layout.view ?? [0.75, 0.5, 1.6],
      PALETTE,
    );
  }, [layout]);
  return (
    <svg viewBox="0 0 100 100" className="h-full w-full">
      <Polys polys={polys} />
    </svg>
  );
}

const ROW_COLORS = ['#caff5c', '#a78bfa', '#7dd3fc', '#fda4af', '#fdba74'];

function BottleShape({ kind, x, w, h, label = '#caff5c' }: { kind: string; x: number; w: number; h: number; label?: string }) {
  // Proportional silhouette: body, shoulder, cap; plus a label band.
  const bodyH = kind === 'jar' ? h * 0.68 : kind === 'dropper' ? h * 0.62 : kind === 'vial' ? h * 0.72 : h * 0.76;
  const capW = kind === 'jar' ? w * 1.03 : kind === 'vial' ? w * 0.78 : kind === 'dropper' ? w * 0.5 : w * 0.58;
  const top = 92 - h;
  const capColor = kind === 'vial' ? '#cbd5e1' : '#1f2937';
  if (kind === 'nasal') {
    const at = (f: number) => 92 - h * f;
    const bar = (r: number, from: number, to: number, fill = '#ffffff') => (
      <rect x={x - w * r} y={at(to)} width={w * 2 * r} height={h * (to - from)} rx={Math.min(w * 0.06, 1.5)} fill={fill} stroke="#cbd5e1" strokeWidth={0.6} />
    );
    return (
      <g>
        {bar(0.29, 0.72, 1, '#e0f2fe')}
        {bar(0.16, 0.72, 0.88)}
        {bar(0.09, 0.86, 0.95)}
        {bar(0.25, 0.6, 0.71)}
        {bar(0.43, 0.69, 0.75)}
        {bar(0.34, 0.47, 0.6)}
        <rect x={x - w / 2} y={at(0.5)} width={w} height={h * 0.5} rx={Math.min(w * 0.2, 6)} fill="#ffffff" stroke="#cbd5e1" strokeWidth={0.8} />
        <rect x={x - w / 2 + 0.4} y={at(0.4)} width={w - 0.8} height={h * 0.34} fill={label} opacity={0.9} />
      </g>
    );
  }
  return (
    <g>
      <rect x={x - w / 2} y={92 - bodyH} width={w} height={bodyH} rx={Math.min(w * 0.18, 6)} fill={kind === 'vial' ? '#e0f2fe' : '#f1f5f9'} stroke="#cbd5e1" strokeWidth={0.8} />
      <rect x={x - w / 2 + 0.5} y={92 - bodyH * 0.78} width={w - 1} height={bodyH * 0.5} fill={label} opacity={0.9} />
      {kind === 'dropper' ? (
        <>
          <rect x={x - capW / 2} y={92 - bodyH - (h - bodyH) * 0.4} width={capW} height={(h - bodyH) * 0.4} fill="#c8a96a" />
          <rect x={x - capW * 0.38} y={top} width={capW * 0.76} height={(h - bodyH) * 0.62} rx={capW * 0.38} fill={capColor} />
        </>
      ) : (
        <rect x={x - capW / 2} y={top} width={capW} height={h - bodyH} rx={1.5} fill={capColor} />
      )}
    </g>
  );
}

const ACCENT = '#caff5c';

function matFill(mat: MatName, color: string): string {
  switch (mat) {
    case 'glass':
    case 'clear':
      return '#e0f2fe';
    case 'glassGreen':
      return '#2f6b44';
    case 'glassAmber':
      return '#92501d';
    case 'cap':
    case 'dark':
    case 'screen':
      return '#1f2937';
    case 'white':
    case 'paper':
      return '#f8fafc';
    case 'metal':
      return '#cbd5e1';
    case 'gold':
      return '#c8a96a';
    case 'cork':
    case 'wood':
      return '#b08654';
    default:
      return color;
  }
}

/** Library preview for generic objects, drawn from the same shape data as the 3D model. */
function ObjectThumb({ preset }: { preset: ObjectPreset }) {
  const color = preset.defaultColor ?? '#cbd5e1';
  const { kind } = preset;
  const { width, height } = preset.dimensions;
  const stroke = { stroke: '#94a3b8', strokeWidth: 0.6 };

  if (isLathe(kind)) {
    const spec = LATHE_SPECS[kind];
    const extraW = spec.extras?.includes('mug-handle') ? 1.45 : 1;
    const s = 76 / Math.max(height, width * extraW);
    const r = (width / 2) * s;
    const H = height * s;
    const cx = 50 - (extraW - 1) * r * 0.5;
    const base = 50 + H / 2;
    const poly = (pts: [number, number][]) =>
      [...pts.map(([x, y]) => `${cx + x * r},${base - y * H}`), ...[...pts].reverse().map(([x, y]) => `${cx - x * r},${base - y * H}`)].join(' ');
    return (
      <>
        {spec.extras?.includes('mug-handle') && (
          <path d={`M ${cx + r} ${base - H * 0.78} a ${H * 0.27} ${H * 0.27} 0 0 1 0 ${H * 0.54}`} fill="none" stroke={color} strokeWidth={H * 0.09} />
        )}
        {spec.parts.map((p, i) => (
          <polygon key={i} points={poly(p.pts)} fill={p.mat === 'liquid' || p.mat === 'wax' ? color : matFill(p.mat, color)} opacity={p.mat === 'glass' || p.mat === 'clear' ? 0.7 : 1} {...stroke} />
        ))}
        {spec.label && (
          <polygon
            points={`${cx - spec.label.r0 * r},${base - spec.label.y0 * H} ${cx + spec.label.r0 * r},${base - spec.label.y0 * H} ${cx + spec.label.r1 * r},${base - spec.label.y1 * H} ${cx - spec.label.r1 * r},${base - spec.label.y1 * H}`}
            fill={ACCENT}
            opacity={0.9}
          />
        )}
      </>
    );
  }

  if (isGarment(kind)) {
    const s = 80 / Math.max(width, height);
    const w = width * s;
    const h = height * s;
    const pts = GARMENT_SHAPES[kind].map(([x, y]) => `${50 + x * w},${50 + h / 2 - y * h}`).join(' ');
    const pr = GARMENT_PRINT[kind];
    return (
      <>
        <polygon points={pts} fill={color} {...stroke} strokeLinejoin="round" />
        <rect x={50 + pr.x * w - (pr.w * w) / 2} y={50 + h / 2 - pr.y * h - (pr.h * h) / 2} width={pr.w * w} height={pr.h * h} rx={1} fill={ACCENT} />
      </>
    );
  }

  switch (kind) {
    case 'phone':
    case 'phone-case':
    case 'tablet':
    case 'watch': {
      const s = 70 / Math.max(width, height);
      const w = width * s;
      const h = height * s;
      return (
        <>
          {kind === 'watch' && <rect x={50 - w * 0.4} y={50 - h * 1.1} width={w * 0.8} height={h * 2.2} rx={w * 0.1} fill={color} />}
          <rect x={50 - w / 2} y={50 - h / 2} width={w} height={h} rx={w * 0.16} fill={kind === 'phone-case' ? color : '#1f2937'} />
          <rect x={50 - w / 2 + w * 0.06} y={50 - h / 2 + w * 0.06} width={w * 0.88} height={h - w * 0.12} rx={w * 0.12} fill={ACCENT} />
        </>
      );
    }
    case 'hat':
      return (
        <>
          <path d="M 18 66 Q 20 26 52 24 Q 82 26 84 62 Z" fill={color} />
          <path d="M 14 64 Q 6 76 40 74 L 86 64 Z" fill={color} opacity={0.85} />
          <rect x={40} y={38} width={20} height={12} rx={2} fill={ACCENT} />
        </>
      );
    case 'flag':
      return (
        <>
          <rect x={20} y={10} width={2.5} height={82} fill="#94a3b8" />
          <path d="M 22 14 Q 45 8 58 16 T 88 16 L 88 50 Q 72 44 58 52 T 22 48 Z" fill={ACCENT} />
        </>
      );
    case 'pouch':
    case 'chip-bag':
      return (
        <>
          <path d="M 26 14 L 74 14 L 74 20 Q 80 50 76 86 L 24 86 Q 20 50 26 20 Z" fill={color === '#cbd5e1' ? '#e2e8f0' : color} {...stroke} />
          <rect x={34} y={36} width={32} height={30} rx={3} fill={ACCENT} />
        </>
      );
    case 'lanyard':
      return (
        <>
          <path d="M 50 50 L 34 10 M 50 50 L 66 10" stroke={color} strokeWidth={4} fill="none" />
          <rect x={38} y={50} width={24} height={38} rx={3} fill="#f8fafc" {...stroke} />
          <rect x={41} y={56} width={18} height={18} rx={2} fill={ACCENT} />
        </>
      );
    case 'frame':
    case 'poster':
    case 'banner':
    case 'billboard': {
      const s = 72 / Math.max(width, height * (kind === 'billboard' ? 1.9 : 1));
      const w = width * s;
      const h = height * s;
      const top = kind === 'billboard' ? 12 : 50 - h / 2;
      return (
        <>
          {kind === 'billboard' && <rect x={48} y={top + h} width={4} height={86 - top - h} fill="#94a3b8" />}
          {kind === 'banner' && <rect x={50 - w * 0.55} y={top + h - 2} width={w * 1.1} height={4} rx={1} fill="#94a3b8" />}
          <rect x={50 - w / 2} y={top} width={w} height={h} fill={kind === 'frame' ? color : '#1f2937'} />
          <rect x={50 - w / 2 + w * 0.08} y={top + w * 0.08} width={w * 0.84} height={h - w * 0.16} fill={ACCENT} />
        </>
      );
    }
    case 'label-roll':
      return (
        <>
          <path d="M 34 22 L 66 22 L 66 50 L 82 82 L 44 82 L 34 60 Z" fill="#e8e2d3" {...stroke} />
          <ellipse cx={34} cy={42} rx={15} ry={20} fill="#efe9db" {...stroke} />
          <ellipse cx={34} cy={42} rx={6} ry={8} fill="#b08654" />
          <path d="M 50 27 L 64 27 L 64 45 L 51 45 Z M 52 50 L 65 50 L 72 64 L 57 64 Z M 59 68 L 74 68 L 79 79 L 63 79 Z" fill={ACCENT} />
        </>
      );
    case 'peel-sticker':
      return (
        <>
          <rect x={12} y={22} width={76} height={58} rx={3} fill="#e8e2d3" {...stroke} />
          <path d="M 18 28 L 82 28 L 82 52 L 58 74 L 18 74 Z" fill={ACCENT} />
          <path d="M 82 52 L 58 74 Q 56 56 62 50 Q 70 48 82 52 Z" fill="#f8fafc" {...stroke} />
        </>
      );
    default: {
      const [bx, by, bz] = presetBoundsMm(preset);
      const flat = by < Math.min(bx, bz) * 0.2;
      const polys = projectBoxes(
        [{ size: [bx, Math.max(by, 0.02 * Math.max(bx, bz)), bz], position: [0, 0, 0], rotation: [0, 0, 0] }],
        flat ? [0.4, 1.4, 1] : [0.75, 0.6, 1.6],
        { body: color, front: ACCENT },
      );
      return <Polys polys={polys} />;
    }
  }
}

export function ModelThumb({ preset }: { preset: PackagingPreset }) {
  if (preset.photo) return <img src={photoUrl(preset.photo, 'thumb')} alt="" loading="lazy" className="h-full w-full object-cover" />;
  return <DrawnThumb preset={preset} />;
}

function DrawnThumb({ preset }: { preset: PackagingPreset }) {
  const content = useMemo(() => {
    if (preset.category === 'object') return <ObjectThumb preset={preset} />;
    if (preset.category === 'box') {
      const { width, height, depth } = preset.dimensions;
      const polys = projectBoxes(
        [{ size: [width, height, depth], position: [0, 0, 0], rotation: [0, 0, 0] }],
        [0.75, 0.6, 1.6],
        preset.kind === 'mailer' ? { body: '#c9a273', front: '#d6b386' } : PALETTE,
      );
      return <Polys polys={polys} />;
    }
    if (preset.category === 'label') {
      const { width, height } = preset.dimensions;
      const s = 70 / Math.max(width, height);
      return (
        <g transform="rotate(-8 50 50)">
          <rect x={50 - (width * s) / 2} y={50 - (height * s) / 2} width={width * s} height={height * s} rx={2} fill="#caff5c" />
          <rect x={50 - (width * s) / 2 + 4} y={50 - 3} width={width * s * 0.5} height={3} rx={1} fill="#ffffff" opacity={0.8} />
        </g>
      );
    }
    if (preset.kind === 'vial-kit') {
      const { box, vial } = preset.dimensions;
      const at = kitLayout(vial, preset.count ?? 5);
      const s = 84 / Math.max(box.width, box.depth);
      const [w, h, d] = [vial.diameter * s, vial.height * s, box.depth * s];
      return (
        <>
          <rect x={50 - (box.width * s) / 2} y={50 - d / 2} width={box.width * s} height={d} rx={2} fill={PALETTE.front} />
          <rect x={52.5 - (box.width * s) / 2} y={52.5 - d / 2} width={box.width * s - 5} height={d - 5} rx={1} fill="#f1f5f9" />
          {Array.from({ length: preset.count ?? 5 }, (_, i) => {
            const x = 50 + ((i % at.columns) - (at.columns - 1) / 2) * at.stepX * s;
            const y = 50 + (Math.floor(i / at.columns) - (at.rows - 1) / 2) * at.stepZ * s;
            return (
              <g key={i}>
                <rect x={x - w * 0.36} y={y - h / 2} width={w * 0.72} height={h * 0.2} rx={0.8} fill="#94a3b8" />
                <rect x={x - w / 2} y={y - h * 0.27} width={w} height={h * 0.77} rx={1.6} fill="#bfdbfe" />
                <rect x={x - w / 2} y={y - h * 0.12} width={w} height={h * 0.48} fill="#caff5c" />
              </g>
            );
          })}
        </>
      );
    }
    if (preset.kind === 'vial-gift') {
      const { box, vial } = preset.dimensions;
      const s = 88 / box.width;
      const [w, d] = [88, box.depth * s];
      return (
        <>
          <polygon points={`${50 - w / 2},52 ${50 + w / 2},52 ${50 + w * 0.56},14 ${50 - w * 0.56},14`} fill={PALETTE.body} />
          <rect x={50 - w / 2} y={52} width={w} height={d} rx={1.5} fill={PALETTE.front} />
          <rect x={52 - w / 2} y={54} width={w - 4} height={d - 4} rx={1} fill="#1e293b" opacity={0.55} />
          {giftLayout(vial).spots.map(({ x, scale }, i) => {
            const [vw, vh] = [vial.diameter * scale * s, vial.height * scale * s];
            const y = 52 + d / 2;
            return (
              <g key={i}>
                <rect x={50 + x * s - vw * 0.42} y={y - vh / 2} width={vw * 0.84} height={vh * 0.24} rx={0.8} fill="#e2e8f0" />
                <rect x={50 + x * s - vw / 2} y={y - vh * 0.22} width={vw} height={vh * 0.72} rx={1.4} fill="#e0f2fe" />
                <rect x={50 + x * s - vw / 2} y={y - vh * 0.1} width={vw} height={vh * 0.48} fill={ROW_COLORS[i]} />
              </g>
            );
          })}
        </>
      );
    }
    if (preset.kind === 'vial-window') {
      const { box, vial } = preset.dimensions;
      const s = 84 / box.height;
      const { window: hole, spots } = windowLayout(vial);
      const left = 50 - (box.width * s) / 2;
      return (
        <>
          <rect x={left} y={92 - box.height * s} width={box.width * s} height={box.height * s} rx={1.5} fill={PALETTE.front} />
          <rect x={left + hole.left * s} y={92 - hole.top * s} width={(hole.right - hole.left) * s} height={(hole.top - hole.bottom) * s} rx={hole.radius * s} fill="#1e293b" opacity={0.6} />
          {spots.map((x, i) => {
            const [vw, bottom] = [vial.diameter * s, 92 - hole.bottom * s - 2.5];
            const vh = (hole.top - hole.bottom) * s - 5;
            return (
              <g key={i}>
                <rect x={50 + x * s - vw / 2} y={bottom - vh} width={vw} height={vh} rx={2} fill="#e0f2fe" />
                <rect x={50 + x * s - vw / 2} y={bottom - vh * 0.72} width={vw} height={vh * 0.6} fill={ROW_COLORS[i]} />
              </g>
            );
          })}
          <rect x={50 - box.width * s * 0.28} y={92 - box.height * s * 0.24} width={box.width * s * 0.56} height={3.5} rx={1.75} fill="#ffffff" opacity={0.9} />
        </>
      );
    }
    if (preset.category === 'set') {
      const { box, vial } = preset.dimensions;
      const s = 76 / Math.max(box.height, box.width + vial.diameter * 1.35);
      const polys = projectBoxes(
        [{ size: [box.width, box.height, box.depth], position: [0, 0, 0], rotation: [0, 0, 0] }],
        [0.3, 0.25, 1.6],
        PALETTE,
        100,
      );
      return (
        <>
          <g transform="translate(-14 4) scale(0.82)">
            <Polys polys={polys} />
          </g>
          <BottleShape kind="vial" x={74} w={vial.diameter * s} h={vial.height * s} />
        </>
      );
    }
    const { diameter, height } = preset.dimensions;
    if (preset.hero) {
      const items = heroLayout(preset.dimensions, preset.count ?? 5, preset.hero.sprays);
      const s = 92 / (2 * Math.max(...items.map((p) => Math.abs(p.x) + p.diameter / 2)));
      return (
        <g transform="translate(0 -24)">
          {items
            .map((p, i) => ({ ...p, color: ROW_COLORS[i % ROW_COLORS.length] }))
            .sort((a, b) => a.z - b.z)
            .map((p) => (
              <BottleShape key={p.x} kind={p.kind} x={50 + p.x * s} w={p.diameter * s} h={p.height * s} label={p.color} />
            ))}
        </g>
      );
    }
    if (preset.count) {
      const n = preset.count;
      const s = 88 / (diameter * (1 + (n - 1) * ROW_STEP));
      return (
        <g transform={`translate(0 ${(height * s) / 2 - 42})`}>
          {Array.from({ length: n }, (_, i) => (
            <BottleShape key={i} kind={preset.kind} x={50 + (i - (n - 1) / 2) * diameter * ROW_STEP * s} w={diameter * s} h={height * s} label={ROW_COLORS[i]} />
          ))}
        </g>
      );
    }
    const s = 78 / Math.max(height, diameter * 1.2);
    return <BottleShape kind={preset.kind} x={50} w={diameter * s} h={height * s} />;
  }, [preset]);

  return (
    <svg viewBox="0 0 100 100" className="h-full w-full">
      {content}
    </svg>
  );
}
