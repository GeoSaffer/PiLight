// The picture beside a plugin window's fields: its pixels, its shapes over them, and the brush the user paints with
// (a "brush" field). What's see-through shows as a checkerboard.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { withStroke, zoomed, type Picture, type Pixels, type Preview, type Stroke, type View, type Words } from "../lib/plugins/form";
import { t } from "../lib/i18n";
import { Pic, Said } from "./PluginFields";
import { useZoom } from "./previewZoom";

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

/** How far it's zoomed in, and back to all of it */
const Reset = ({ zoom, reset, paints }: { zoom: number; reset: () => void; paints: boolean }) => (zoom > 1.01
  ? <button type="button" className="btn plugin-zoom" onClick={reset} title={paints ? t("Reset zoom") : t("Reset zoom (or double-click)")}>{Math.round(zoom * 100)}% ↺</button> : null);

/** A picture of shapes only, to look at closely */
function Shapes({ p, texts }: { p: Picture; texts: Words[] }) {
  const m = Math.max(p.width, p.height) * 0.02, z = useZoom({ x: -m, y: -m, w: p.width + 2 * m, h: p.height + 2 * m }, false, true);
  return (
    <div className="plugin-form-shapes moves" ref={z.box} {...z.hands}>
      <Pic p={p} texts={texts} viewBox={z.viewBox} />
      <Reset zoom={z.cam.zoom} reset={z.reset} paints={false} />
    </div>
  );
}

/** `zooms`: in a window, where the user can look closer. A plugin with a "view" field does that itself */
export function PluginPicture({ p, painting, viewing, zooms = false }: { p: Preview | null; painting: Painting | null; viewing: Viewing | null; zooms?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), svg = useRef<SVGSVGElement>(null);
  const [at, setAt] = useState<[number, number] | null>(null);
  const [stroke, setStroke] = useState<number[] | null>(null);
  const down = useRef<number[] | null>(null), image = p?.image;
  useEffect(() => {
    if (image && canvas.current) paint(canvas.current, image);
    setStroke((s) => (s && !down.current ? null : s)); // the plugin has drawn it now
  }, [image]);
  // moving it about: the picture there is follows the mouse until the plugin has drawn the new part
  const close = zooms && !viewing, z = useZoom({ x: 0, y: 0, w: image?.width ?? 1, h: image?.height ?? 1 }, !!painting, close && !!image), { box, cam } = z;
  const drag = useRef<{ x: number; y: number; from: View } | null>(null), look = useRef(viewing);
  look.current = viewing;
  const [per, setPer] = useState([1, 1]); // the picture's size on the screen
  const sized = () => { const m = svg.current?.getScreenCTM(); return m && image ? [(m.a * image.width) / cam.zoom, (m.d * image.height) / cam.zoom] : null; };
  useLayoutEffect(() => { const s = (viewing || close) && sized(); if (s && (Math.abs(s[0] - per[0]) > 0.01 || Math.abs(s[1] - per[1]) > 0.01)) setPer(s); });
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
  if (!image) return p.picture && (close ? <Shapes p={p.picture} texts={p.texts} /> : <Pic p={p.picture} texts={p.texts} />);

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
  const nearer = close && cam.zoom > 1 ? { transform: `translate(${(0.5 - cam.cx / width) * per[0] * cam.zoom}px, ${(0.5 - cam.cy / height) * per[1] * cam.zoom}px) scale(${cam.zoom})` } : undefined;
  return (
    <div className={`plugin-form-image ${viewing || close ? "moves" : ""}`} ref={box} {...(close ? z.hands : {
      onPointerDown: viewing ? (e: React.PointerEvent<HTMLDivElement>) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, from: viewing.now }; } : undefined,
      onPointerMove: viewing ? (e: React.PointerEvent) => {
        const d = drag.current;
        if (d) viewing.change({ ...d.from, x: d.from.x - ((e.clientX - d.x) / per[0]) * d.from.size, y: d.from.y - ((e.clientY - d.y) / per[1]) * d.from.size });
      } : undefined,
      onPointerUp: () => { drag.current = null; }, onPointerCancel: () => { drag.current = null; },
    })}>
      <canvas style={moved ?? nearer} ref={canvas} width={width} height={height} />
      <svg ref={svg} viewBox={close ? z.viewBox : `0 0 ${width} ${height}`} className={brush ? "paint" : undefined} aria-hidden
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
      {close && <Reset zoom={cam.zoom} reset={z.reset} paints={!!painting} />}
    </div>
  );
}
