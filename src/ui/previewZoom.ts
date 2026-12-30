// Looking closer at a plugin window's picture: the wheel zooms where the pointer is, dragging moves it about, and a
// double-click shows all of it again. It's only a way of looking: the plugin hears nothing of it.
import { useEffect, useRef, useState } from "react";

/** The part of the picture that's there without zooming */
export interface Region { x: number; y: number; w: number; h: number }
const MOST = 40;
const within = (v: number, from: number, long: number) => Math.min(from + long, Math.max(from, v));

/** `paints`: the left button is a brush's, so the right or the middle one moves the picture. `on`: whether there's something to zoom */
export function useZoom({ x, y, w, h }: Region, paints: boolean, on: boolean) {
  const whole = { zoom: 1, cx: x + w / 2, cy: y + h / 2 };
  const box = useRef<HTMLDivElement>(null), drag = useRef<{ x: number; y: number; cx: number; cy: number; per: number } | null>(null);
  const [cam, setCam] = useState(whole), [of, setOf] = useState([x, y, w, h]);
  const region = useRef({ x, y, w, h });
  region.current = { x, y, w, h };
  // another size of picture starts whole again
  const same = of[0] === x && of[1] === y && of[2] === w && of[3] === h, now = same ? cam : whole;
  if (!same) { setOf([x, y, w, h]); setCam(whole); }
  const matrix = () => box.current?.querySelector("svg")?.getScreenCTM() ?? null;
  useEffect(() => {
    const el = box.current;
    if (!el || !on) return;
    const wheel = (e: WheelEvent) => {
      const m = matrix();
      if (!m) return;
      e.preventDefault();
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()), r = region.current;
      const by = Math.exp(-Math.min(100, Math.max(-100, e.deltaMode ? e.deltaY * 16 : e.deltaY)) * (e.ctrlKey ? 0.01 : 0.003));
      setCam((c) => {
        const zoom = Math.min(MOST, Math.max(1, c.zoom * by)), k = c.zoom / zoom;
        return zoom === 1 ? { zoom, cx: r.x + r.w / 2, cy: r.y + r.h / 2 } : { zoom, cx: within(p.x + (c.cx - p.x) * k, r.x, r.w), cy: within(p.y + (c.cy - p.y) * k, r.y, r.h) };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [on]);
  const end = () => { drag.current = null; };
  return {
    box, cam: now, reset: () => setCam(whole),
    viewBox: `${now.cx - w / 2 / now.zoom} ${now.cy - h / 2 / now.zoom} ${w / now.zoom} ${h / now.zoom}`,
    hands: {
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
        const m = matrix();
        if (!m || (paints ? e.button !== 1 && e.button !== 2 : e.button !== 0) || (e.target as Element).closest("button")) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, cx: now.cx, cy: now.cy, per: 1 / m.a };
      },
      onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
        const d = drag.current;
        if (d) setCam((c) => (c.zoom === 1 ? c : { ...c, cx: within(d.cx - (e.clientX - d.x) * d.per, x, w), cy: within(d.cy - (e.clientY - d.y) * d.per, y, h) }));
      },
      onPointerUp: end, onPointerCancel: end,
      onContextMenu: (e: React.MouseEvent) => { if (paints) e.preventDefault(); },
      onDoubleClick: paints ? undefined : () => setCam(whole),
    },
  };
}
