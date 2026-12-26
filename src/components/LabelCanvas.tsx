import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useLabelFonts } from '../lib/label/fonts';
import { bounds, layout, outsideSafe, type Drawn } from '../lib/label/layout';
import { duplicateItem, patchItem, removeItem, round, safeMargin, textOf, type LabelDesign, type LabelItem } from '../lib/label/model';

/** Space around the label, in screen pixels, so handles at the edge can be grabbed. */
const GUTTER = 28;
const SNAP_PX = 6;
/** Size of a corner handle, and of the area around it that takes a finger. */
const HANDLE_PX = 11;
const TOUCH_PX = 30;

type Corner = [-1 | 1, -1 | 1];
const CORNERS: Corner[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

type Drag =
  | { kind: 'move'; start: Drawn; from: [number, number]; moved: boolean }
  | { kind: 'size'; start: Drawn; corner: Corner };

interface Guides {
  x: number | null;
  y: number | null;
}

/** The flat label, where everything on it can be picked up, moved and resized. */
export default function LabelCanvas({
  design,
  onChange,
  selected,
  onSelect,
  onEditText,
}: {
  design: LabelDesign;
  /** `key` merges the steps of one drag into a single undo. */
  onChange: (design: LabelDesign, key?: string) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Double-click on a text. */
  onEditText: () => void;
}) {
  const { version, failed } = useLabelFonts(design);
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const drag = useRef<Drag | null>(null);
  const dragCount = useRef(0);
  const [guides, setGuides] = useState<Guides>({ x: null, y: null });

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const watch = new ResizeObserver(([entry]) => setRoom({ w: entry.contentRect.width, h: entry.contentRect.height }));
    watch.observe(box);
    return () => watch.disconnect();
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new version means more fonts can be drawn
  const drawn = useMemo(() => layout(design), [design, version]);
  const { width: W, height: H, bleed } = design;
  const scale = Math.max(0, Math.min((room.w - 2 * GUTTER) / (W + 2 * bleed), (room.h - 2 * GUTTER) / (H + 2 * bleed)));
  const px = scale ? 1 / scale : 0;
  const margin = bleed + GUTTER * px;
  const safe = safeMargin(design);
  const active = drawn.find((d) => d.id === selected) ?? null;
  const tooClose = useMemo(() => drawn.filter((d) => outsideSafe(design, d)), [drawn, design]);

  const point = (e: PointerEvent): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) * px - margin, (e.clientY - r.top) * px - margin];
  };
  /** From the top left corner to the edge the item is lined up on. */
  const anchor = (item: LabelItem, w: number) => (item.type === 'text' ? (item.align === 'left' ? 0 : item.align === 'right' ? w : w / 2) : 0);

  const grab = (e: PointerEvent, next: Drag) => {
    if (e.button) return;
    e.stopPropagation();
    // Keeps typing in the side panel from taking the arrow keys meant for the canvas.
    boxRef.current?.focus({ preventScroll: true });
    svgRef.current!.setPointerCapture(e.pointerId);
    drag.current = next;
    dragCount.current++;
  };

  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const key = `label-drag-${dragCount.current}`;
    const [mx, my] = point(e);
    if (d.kind === 'move') {
      let dx = mx - d.from[0];
      let dy = my - d.from[1];
      if (!d.moved && Math.hypot(dx, dy) < 3 * px) return;
      d.moved = true;
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const lines: Guides = { x: null, y: null };
      if (!e.altKey) {
        const b = bounds(d.start);
        const others = drawn.filter((o) => o.id !== d.start.id && !o.item.locked).map(bounds);
        const snap = (own: number[], targets: number[]) => {
          let best: { by: number; at: number } | null = null;
          for (const o of own)
            for (const t of targets) {
              const by = t - o;
              if (Math.abs(by) < SNAP_PX * px && (!best || Math.abs(by) < Math.abs(best.by) - 1e-6)) best = { by, at: t };
            }
          return best;
        };
        const sx = snap(
          [b.cx + dx, b.left + dx, b.right + dx],
          [W / 2, safe, W - safe, 0, W, ...others.flatMap((o) => [o.left, o.cx, o.right])],
        );
        const sy = snap(
          [b.cy + dy, b.top + dy, b.bottom + dy],
          [H / 2, safe, H - safe, 0, H, ...others.flatMap((o) => [o.top, o.cy, o.bottom])],
        );
        if (sx) {
          dx += sx.by;
          lines.x = sx.at;
        }
        if (sy) {
          dy += sy.by;
          lines.y = sy.at;
        }
      }
      setGuides(lines);
      onChange(patchItem(design, d.start.id, { x: round(d.start.item.x + dx), y: round(d.start.item.y + dy) }), key);
      return;
    }

    // Resizing: the opposite corner stays where it is, also when the item is turned.
    const { start, corner } = d;
    const a = (start.rotation * Math.PI) / 180;
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const turn = (x: number, y: number): [number, number] => [x * cos - y * sin, x * sin + y * cos];
    const [ox, oy] = turn((-corner[0] * start.w) / 2, (-corner[1] * start.h) / 2);
    const fixed = [start.x + start.w / 2 + ox, start.y + start.h / 2 + oy];
    const vx = mx - fixed[0];
    const vy = my - fixed[1];
    const least = 6 * px;
    let w = Math.max(least, (vx * cos + vy * sin) * corner[0]);
    let h = Math.max(least, (-vx * sin + vy * cos) * corner[1]);
    const { item } = start;
    let factor = 1;
    if (item.type !== 'shape' || e.shiftKey) {
      factor = (w * start.w + h * start.h) / (start.w ** 2 + start.h ** 2);
      w = start.w * factor;
      h = start.h * factor;
    }
    const [hx, hy] = turn((corner[0] * w) / 2, (corner[1] * h) / 2);
    const x = round(fixed[0] + hx - w / 2 + anchor(item, w), 0.001);
    const y = round(fixed[1] + hy - h / 2, 0.001);
    onChange(
      patchItem(
        design,
        item.id,
        item.type === 'text'
          ? { x, y, size: Math.max(1, round((start.size ?? item.size) * factor, 0.1)), padding: round(item.padding * factor), radius: round(item.radius * factor) }
          : { x, y, w: round(w, 0.001), h: round(h, 0.001) },
      ),
      key,
    );
  };

  const drop = () => {
    drag.current = null;
    setGuides({ x: null, y: null });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const item = design.items.find((i) => i.id === selected);
    if (!item) return;
    const step = e.shiftKey ? 2 : 0.25;
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (by) onChange(patchItem(design, item.id, { x: round(item.x + by[0]), y: round(item.y + by[1]) }), `label-nudge-${item.id}`);
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      onChange(removeItem(design, item.id));
      onSelect(null);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
      const copy = duplicateItem(design, item.id);
      if (copy) {
        onChange(copy.design);
        onSelect(copy.id);
      }
    } else if (e.key === 'Escape') onSelect(null);
    else return;
    e.preventDefault();
  };

  const place = (d: Drawn) => `translate(${d.x} ${d.y}) rotate(${d.rotation} ${d.w / 2} ${d.h / 2})`;

  return (
    <div
      ref={boxRef}
      tabIndex={0}
      role="application"
      aria-label="Label canvas"
      onKeyDown={onKeyDown}
      className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-muted outline-none"
    >
      {scale > 0 && (
        <svg
          ref={svgRef}
          width={(W + 2 * margin) * scale}
          height={(H + 2 * margin) * scale}
          viewBox={`${-margin} ${-margin} ${W + 2 * margin} ${H + 2 * margin}`}
          className="absolute touch-none select-none"
          onPointerDown={(e) => {
            if (!e.button) onSelect(null);
          }}
          onPointerMove={move}
          onPointerUp={drop}
          onPointerCancel={drop}
        >
          <defs>
            <pattern id="label-clear" width={12 * px} height={12 * px} patternUnits="userSpaceOnUse">
              <rect width={12 * px} height={12 * px} fill="#ffffff" />
              <path d={`M0 0h${6 * px}v${6 * px}H0zM${6 * px} ${6 * px}h${6 * px}v${6 * px}h${-6 * px}z`} fill="#e4e2da" />
            </pattern>
            <clipPath id="label-page">
              <rect x={-bleed} y={-bleed} width={W + 2 * bleed} height={H + 2 * bleed} />
            </clipPath>
          </defs>
          <rect x={-bleed} y={-bleed} width={W + 2 * bleed} height={H + 2 * bleed} fill={design.background ?? 'url(#label-clear)'} />
          <g clipPath="url(#label-page)">
            {drawn.map((d) => (
              <g
                key={d.id}
                data-item={d.item.type === 'text' ? textOf(design, d.item) : d.item.type}
                transform={place(d)}
                opacity={d.opacity}
                className={d.item.locked ? 'pointer-events-none' : 'cursor-move'}
                onPointerDown={(e) => {
                  if (e.button) return;
                  onSelect(d.id);
                  grab(e, { kind: 'move', start: d, from: point(e), moved: false });
                }}
                onDoubleClick={() => d.item.type === 'text' && onEditText()}
              >
                {/* Thin letters are hard to hit, so the whole box can be picked up. */}
                {d.item.type !== 'shape' && <rect width={d.w} height={d.h} fill="transparent" />}
                {d.image && <image href={d.image} width={d.w} height={d.h} preserveAspectRatio="none" />}
                {d.marks.map((m, i) => (
                  <path key={i} d={m.path} fill={m.fill ?? 'none'} stroke={m.stroke} strokeWidth={m.strokeWidth} />
                ))}
              </g>
            ))}
          </g>
          <g className="pointer-events-none" fill="none" strokeWidth={px}>
            {bleed > 0 && (
              <>
                <path
                  d={`M${-bleed} ${-bleed}h${W + 2 * bleed}v${H + 2 * bleed}h${-W - 2 * bleed}zM0 0v${H}h${W}v${-H}z`}
                  fill="#ff7868"
                  fillOpacity={0.22}
                  fillRule="evenodd"
                />
                <rect width={W} height={H} stroke="#ff7868" />
              </>
            )}
            <rect
              x={safe}
              y={safe}
              width={W - 2 * safe}
              height={H - 2 * safe}
              stroke={tooClose.length ? '#ff7868' : '#7657ff'}
              strokeOpacity={0.75}
              strokeDasharray={`${4 * px} ${4 * px}`}
            />
            {guides.x !== null && <path d={`M${guides.x} ${-margin}V${H + margin}`} stroke="#7657ff" strokeWidth={1.5 * px} />}
            {guides.y !== null && <path d={`M${-margin} ${guides.y}H${W + margin}`} stroke="#7657ff" strokeWidth={1.5 * px} />}
          </g>
          {active && (
            <g transform={place(active)}>
              <rect width={active.w} height={active.h} fill="none" stroke="#7657ff" strokeWidth={1.5 * px} className="pointer-events-none" />
              {!active.item.locked &&
                CORNERS.map((corner) => {
                  const cx = corner[0] < 0 ? 0 : active.w;
                  const cy = corner[1] < 0 ? 0 : active.h;
                  // Handles of tiny items move outwards, or they would cover the item itself.
                  const out = Math.min(active.w, active.h) * scale < TOUCH_PX * 1.6 ? TOUCH_PX / 2 - 3 : 0;
                  return (
                    <g
                      key={corner.join()}
                      data-corner={corner.join()}
                      className={corner[0] === corner[1] ? 'cursor-nwse-resize' : 'cursor-nesw-resize'}
                      onPointerDown={(e) => grab(e, { kind: 'size', start: active, corner })}
                    >
                      <rect
                        x={cx + corner[0] * out * px - (TOUCH_PX / 2) * px}
                        y={cy + corner[1] * out * px - (TOUCH_PX / 2) * px}
                        width={TOUCH_PX * px}
                        height={TOUCH_PX * px}
                        fill="transparent"
                      />
                      <rect
                        x={cx - (HANDLE_PX / 2) * px}
                        y={cy - (HANDLE_PX / 2) * px}
                        width={HANDLE_PX * px}
                        height={HANDLE_PX * px}
                        rx={3 * px}
                        fill="#ffffff"
                        stroke="#7657ff"
                        strokeWidth={1.5 * px}
                      />
                    </g>
                  );
                })}
            </g>
          )}
        </svg>
      )}
      <p className="pointer-events-none absolute inset-x-3 bottom-1.5 truncate text-center text-xs text-muted-foreground" aria-live="polite">
        {failed
          ? 'A font could not be loaded. Check your connection.'
          : tooClose.length
            ? 'Some text is close to the cut line and could be trimmed.'
            : `${W} × ${H} mm${bleed ? `, plus ${bleed} mm bleed in red` : ''}`}
      </p>
    </div>
  );
}
