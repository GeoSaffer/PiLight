// The picture beside a plugin window's fields: its pixels, its shapes over them, and the brush the user paints with
// (a "brush" field). What's see-through shows as a checkerboard.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { withStroke, zoomed, type Pixels, type Preview, type Stroke, type View } from "../lib/plugins/form";
import { t } from "../lib/i18n";
import { Pic, Said } from "./PluginFields";

export interface Brush { kind: string; size: number }
interface Painting { brush: Brush; kinds: string[]; strokes: Stroke[]; change: (s: Stroke[]) => void }

/** What the user looks at, what the picture shows until there's a new one, and how far they can go in and out */
interface Viewing { now: View; shown: View; limits: { min: number; max: number }; change: (v: View) => void }

const line = (p: number[]) => (p.length === 2 ? `M${p[0]} ${p[1]}h0.01` : p.reduce((d, v, i) => d + (i % 2 ? ` ${v}` : `${i ? "L" : "M"}${v}`), ""));

/** The pixels, on a checkerboard: a fixed pair of grays, as it has to show beside dark and light pictures in any theme */
function paint(c: HTMLCanvasElement, { width, height, pixels }: Pixels) {
  const over = document.createElement("canvas"), tile = document.createElement("canvas"), n = Math.max(2, Math.round(Math.max(width, height) / 50)), g = c.getContext("2d")!, k = tile.getContext("2d")!;
  over.width = width; over.height = height; tile.width = tile.height = 2 * n;
  over.getContext("2d")!.putImageData(new ImageData(pixels, width, height), 0, 0);
  k.fillStyle = "#f2f2f2"; k.fillRect(0, 0, 2 * n, 2 * n);
  k.fillStyle = "#d4d4d4"; k.fillRect(0, 0, n, n); k.fillRect(n, n, n, n);
  g.fillStyle = g.createPattern(tile, "repeat")!;
  g.fillRect(0, 0, width, height);
  g.drawImage(over, 0, 0);
}

export function PluginPicture({ p, painting, viewing }: { p: Preview | null; painting: Painting | null; viewing: Viewing | null }) {
  const canvas = useRef<HTMLCanvasElement>(null), svg = useRef<SVGSVGElement>(null);
  const [at, setAt] = useState<[number, number] | null>(null);
  const [stroke, setStroke] = useState<number[] | null>(null);
  const down = useRef<number[] | null>(null), image = p?.image;
  useEffect(() => {
    if (image && canvas.current) paint(canvas.current, image);
    setStroke((s) => (s && !down.current ? null : s)); // the plugin has drawn it now
  }, [image]);
  // moving it about: the picture there is follows the mouse until the plugin has drawn the new part
  const box = useRef<HTMLDivElement>(null), drag = useRef<{ x: number; y: number; from: View } | null>(null), look = useRef(viewing);
  look.current = viewing;
  const [per, setPer] = useState([1, 1]); // the picture's size on the screen
  const sized = () => { const m = svg.current?.getScreenCTM(); return m && image ? [m.a * image.width, m.d * image.height] : null; };
  useLayoutEffect(() => { const s = viewing && sized(); if (s && (s[0] !== per[0] || s[1] !== per[1])) setPer(s); });
  useEffect(() => {
    const el = box.current;
    if (!el || !viewing) return;
    const wheel = (e: WheelEvent) => {
      const l = look.current, r = el.getBoundingClientRect(), s = sized();
      if (!l || !s) return;
      e.preventDefault();
      const at = (v: number, from: number, long: number, side: number) => Math.min(0.5, Math.max(-0.5, (v - from - long / 2) / side));
      l.change(zoomed(l.now, Math.exp(Math.min(100, Math.max(-100, e.deltaMode ? e.deltaY * 16 : e.deltaY)) * (e.ctrlKey ? 0.01 : 0.003)), l.limits, at(e.clientX, r.left, r.width, s[0]), at(e.clientY, r.top, r.height, s[1])));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [!!viewing && !!image]);
  if (!p) return <div className="plugin-form-wait muted-text"><span className="spinner" /> {t("Working…")}</div>;
  if (!image) return p.picture && <Pic p={p.picture} texts={p.texts} />;

  const { width, height } = image, { brush, kinds, strokes, change } = painting ?? {};
  const where = (e: React.PointerEvent): [number, number] => {
    const m = svg.current!.getScreenCTM()!.inverse(), q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return [+q.x.toFixed(1), +q.y.toFixed(1)];
  };
  const end = () => {
    const points = down.current;
    down.current = null;
    if (points && brush) change!(withStroke(strokes!, { ...brush, points }));
  };
  // the kinds of stroke take turns: one that keeps, one that takes away
  const kind = kinds && kinds.indexOf(brush!.kind) % 2 ? "take" : "keep";
  const { now, shown } = viewing ?? {}, moved = now && shown && (now.x !== shown.x || now.y !== shown.y || now.size !== shown.size)
    ? { transform: `translate(${((shown.x - now.x) / now.size) * per[0]}px, ${((shown.y - now.y) / now.size) * per[1]}px) scale(${shown.size / now.size})` } : undefined;
  return (
    <div className={`plugin-form-image ${viewing ? "moves" : ""}`} ref={box}
      onPointerDown={viewing ? (e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, from: viewing.now }; } : undefined}
      onPointerMove={viewing ? (e) => {
        const d = drag.current;
        if (d) viewing.change({ ...d.from, x: d.from.x - ((e.clientX - d.x) / per[0]) * d.from.size, y: d.from.y - ((e.clientY - d.y) / per[1]) * d.from.size });
      } : undefined}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <canvas style={moved} ref={canvas} width={width} height={height} />
      <svg ref={svg} viewBox={`0 0 ${width} ${height}`} className={brush ? "paint" : undefined} aria-hidden
        onPointerDown={brush && ((e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); setStroke((down.current = [...where(e)])); })}
        onPointerMove={brush && ((e) => {
          const q = where(e), d = down.current;
          setAt(q);
          // a point each time the mouse has gone a little way, whatever the brush
          if (d && Math.hypot(q[0] - d[d.length - 2], q[1] - d[d.length - 1]) > Math.max(1, brush.size / 12)) setStroke((down.current = [...d, ...q]));
        })}
        onPointerUp={end} onPointerCancel={end} onPointerLeave={() => setAt(null)}>
        {!moved && p.picture?.shapes.map((s, i) => <path key={i} d={s.d} className={s.look} />)}
        {!moved && <Said texts={p.texts} />}
        {stroke && brush && <path d={line(stroke)} className={`stroke ${kind}`} style={{ strokeWidth: brush.size }} />}
        {at && brush && <circle cx={at[0]} cy={at[1]} r={brush.size / 2} className={kind} />}
      </svg>
    </div>
  );
}
