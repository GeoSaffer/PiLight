// Interactive Before / After comparison viewer for the built-in Node Optimizer plugin.
// Reconstructs the original selected vector paths in the same coordinate frame as the
// plugin's optimized preview so Overlay and Side-by-Side modes align pixel-for-pixel.
import { useEffect, useMemo, useRef, useState } from "react";
import { nodesOf } from "../lib/bezier";
import { itemBox } from "../lib/geom";
import { t } from "../lib/i18n";
import type { Preview } from "../lib/plugins/form";
import { madeOf } from "../lib/plugins/made";
import { useStore } from "../lib/store";
import type { Doc, VectorItem } from "../lib/types";
import { Said } from "./PluginFields";

export interface BeforePreview {
  width: number;
  height: number;
  pathD: string;
  dotsD: string;
  nodeCount: number;
  pathCount: number;
}

type CompareMode = "overlay" | "split" | "before" | "after";

interface Camera {
  cx: number;
  cy: number;
  zoom: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const fmt = (v: number) => String(Math.round(v * 100) / 100);
const MAX_DOTS = 6000;
const MAX_ZOOM = 40;

/**
 * Build an SVG path + node-dot representation of the exact items that
 * `com.pilight.node-optimizer` optimizes, shifted to the same local `(0, 0)`
 * origin (`r2(minX), r2(minY)`) that the plugin passes to its WASM optimizer.
 */
export function buildBeforePreview(doc: Doc, selection: string[], includeTexts: boolean): BeforePreview | null {
  if (!selection.length) return null;
  const sel = new Set(selection);
  const layerMap = new Map(doc.layers.map((l) => [l.id, l]));

  const picked: VectorItem[] = [];
  for (const it of doc.items) {
    if (!sel.has(it.id) || it.kind !== "vector") continue;
    const layer = layerMap.get(it.layerId);
    if (layer && (layer.locked || layer.hidden)) continue;
    picked.push(it);
  }
  if (!picked.length) return null;

  const plain: VectorItem[] = [];
  const texts: VectorItem[] = [];
  for (const it of picked) {
    const editable = !!madeOf(it);
    if (it.text || editable) texts.push(it);
    else if (!it.barcode && !it.shape) plain.push(it);
  }
  const target = includeTexts ? [...plain, ...texts] : plain;
  if (!target.length) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const it of target) {
    const b = itemBox(it);
    const bx = r2(b.minX), by = r2(b.minY);
    const bw = r2(b.maxX - b.minX), bh = r2(b.maxY - b.minY);
    if (bx < minX) minX = bx;
    if (by < minY) minY = by;
    if (bx + bw > maxX) maxX = bx + bw;
    if (by + bh > maxY) maxY = by + bh;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

  const width = Math.max(0.1, maxX - minX);
  const height = Math.max(0.1, maxY - minY);
  const dotR = Math.max(width, height) / 90;
  const dotRStr = fmt(dotR);
  const dotD2Str = fmt(dotR * 2);

  let nodeCount = 0;
  let pathCount = 0;
  const pathParts: string[] = [];

  for (const it of target) {
    for (const p of it.paths) {
      const nodes = nodesOf(p);
      if (nodes.length < 2) continue;
      pathCount++;
      nodeCount += nodes.length;
      const n0 = nodes[0];
      let d = `M${fmt(n0.x - minX)} ${fmt(n0.y - minY)}`;
      const segs = p.closed ? nodes.length : nodes.length - 1;
      for (let i = 0; i < segs; i++) {
        const a = nodes[i];
        const b = nodes[(i + 1) % nodes.length];
        if (a.out || b.in) {
          const c1 = a.out ?? a;
          const c2 = b.in ?? b;
          d += `C${fmt(c1.x - minX)} ${fmt(c1.y - minY)} ${fmt(c2.x - minX)} ${fmt(c2.y - minY)} ${fmt(b.x - minX)} ${fmt(b.y - minY)}`;
        } else {
          d += `L${fmt(b.x - minX)} ${fmt(b.y - minY)}`;
        }
      }
      if (p.closed) d += "Z";
      pathParts.push(d);
    }
  }
  if (!pathParts.length) return null;

  let dotsD = "";
  if (nodeCount <= MAX_DOTS) {
    const dotParts: string[] = [];
    for (const it of target) {
      for (const p of it.paths) {
        const nodes = nodesOf(p);
        if (nodes.length < 2) continue;
        for (const n of nodes) {
          const nx = n.x - minX;
          const ny = n.y - minY;
          dotParts.push(`M${fmt(nx - dotR)} ${fmt(ny)}a${dotRStr} ${dotRStr} 0 1 0 ${dotD2Str} 0a${dotRStr} ${dotRStr} 0 1 0 ${fmt(-dotR * 2)} 0`);
        }
      }
    }
    dotsD = dotParts.join("");
  }

  return { width, height, pathD: pathParts.join(""), dotsD, nodeCount, pathCount };
}

function viewBoxFor(w: number, h: number, cam: Camera): string {
  const pad = Math.max(w, h) * 0.04;
  const fullW = w + 2 * pad;
  const fullH = h + 2 * pad;
  const vw = fullW / cam.zoom;
  const vh = fullH / cam.zoom;
  const vx = cam.cx - vw / 2;
  const vy = cam.cy - vh / 2;
  return `${vx} ${vy} ${vw} ${vh}`;
}

export function NodeOptimizeCompare({
  preview,
  includeTexts,
  working,
}: {
  preview: Preview | null;
  includeTexts: boolean;
  working: boolean;
}) {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const before = useMemo(() => buildBeforePreview(doc, selection, includeTexts), [doc, selection, includeTexts]);

  const width = preview?.picture?.width ?? before?.width ?? 100;
  const height = preview?.picture?.height ?? before?.height ?? 100;

  const [mode, setMode] = useState<CompareMode>("overlay");
  const [showBeforeNodes, setShowBeforeNodes] = useState(false);
  const [cam, setCam] = useState<Camera>(() => ({ cx: width / 2, cy: height / 2, zoom: 1 }));

  // Reset camera when the overall bounding dimensions change (e.g. toggling includeTexts)
  useEffect(() => {
    setCam({ cx: width / 2, cy: height / 2, zoom: 1 });
  }, [width, height]);

  const dragRef = useRef<{ x: number; y: number; cx: number; cy: number; scale: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dimsRef = useRef({ width, height });
  dimsRef.current = { width, height };

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const svg = (e.target as Element | null)?.closest("svg") as SVGSVGElement | null;
      if (!svg) return;
      e.preventDefault();
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
      const delta = Math.min(120, Math.max(-120, e.deltaMode ? e.deltaY * 16 : e.deltaY));
      const factor = Math.exp(-delta * 0.0025);
      const { width: w, height: h } = dimsRef.current;
      setCam((prev) => {
        const nextZoom = Math.min(MAX_ZOOM, Math.max(1, prev.zoom * factor));
        if (nextZoom === 1) return { cx: w / 2, cy: h / 2, zoom: 1 };
        const ratio = prev.zoom / nextZoom;
        return {
          zoom: nextZoom,
          cx: pt.x + (prev.cx - pt.x) * ratio,
          cy: pt.y + (prev.cy - pt.y) * ratio,
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const ctm = e.currentTarget.getScreenCTM();
    if (!ctm) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, cx: cam.cx, cy: cam.cy, scale: 1 / ctm.a };
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) return;
    setCam((prev) => ({
      ...prev,
      cx: d.cx - (e.clientX - d.x) * d.scale,
      cy: d.cy - (e.clientY - d.y) * d.scale,
    }));
  };
  const endDrag = () => { dragRef.current = null; };
  const resetZoom = () => setCam({ cx: width / 2, cy: height / 2, zoom: 1 });

  const vb = viewBoxFor(width, height, cam);
  const afterShapes = preview?.picture?.shapes ?? [];

  if (!preview && !before) {
    return (
      <div className="plugin-form-picture">
        <div className="plugin-form-wait muted-text"><span className="spinner" /> {t("Working…")}</div>
      </div>
    );
  }

  const renderSvg = (which: "overlay" | "before" | "after") => (
    <svg
      viewBox={vb}
      className="node-opt-svg"
      aria-hidden
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={resetZoom}
    >
      {which === "overlay" && before && (
        <>
          <path d={before.pathD} className="node-opt-before" />
          {showBeforeNodes && before.dotsD && <path d={before.dotsD} className="node-opt-before-dots" />}
        </>
      )}
      {which === "before" && before && (
        <>
          <path d={before.pathD} className="node-opt-before-solid" />
          {before.dotsD && <path d={before.dotsD} className="node-opt-before-dots" />}
        </>
      )}
      {(which === "overlay" || which === "after") && afterShapes.map((s, i) => (
        <path key={i} d={s.d} className={s.look} />
      ))}
      {(which === "overlay" || which === "after") && preview?.texts && <Said texts={preview.texts} />}
    </svg>
  );

  return (
    <div className="node-opt-compare">
      <div className="node-opt-bar">
        <div className="node-opt-modes" role="tablist" aria-label={t("Preview mode")}>
          {([
            ["overlay", t("Overlay")],
            ["split", t("Side by side")],
            ["before", t("Before")],
            ["after", t("After")],
          ] as [CompareMode, string][]).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              className={`btn node-opt-tab ${mode === id ? "active" : ""}`}
              onClick={() => setMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="node-opt-actions">
          {mode === "overlay" && before?.dotsD && (
            <label className="node-opt-check" title={t("Show original nodes in overlay")}>
              <input type="checkbox" checked={showBeforeNodes} onChange={(e) => setShowBeforeNodes(e.target.checked)} />
              <span>{t("Original nodes")}</span>
            </label>
          )}
          {cam.zoom > 1.01 && (
            <button type="button" className="btn node-opt-reset" onClick={resetZoom} title={t("Reset zoom (or double-click)")}>
              {Math.round(cam.zoom * 100)}% ↺
            </button>
          )}
        </div>
      </div>

      <div className="plugin-form-picture node-opt-stage" ref={stageRef}>
        {mode === "split" ? (
          <div className="node-opt-split">
            <div className="node-opt-pane">
              <span className="node-opt-badge">{t("Before")}{before ? ` (${before.nodeCount})` : ""}</span>
              {renderSvg("before")}
            </div>
            <div className="node-opt-pane">
              <span className="node-opt-badge">{t("After")}</span>
              {preview ? renderSvg("after") : <div className="plugin-form-wait muted-text"><span className="spinner" /></div>}
            </div>
          </div>
        ) : (
          <>
            {mode === "before" && before && <span className="node-opt-badge">{t("Before")} ({before.nodeCount})</span>}
            {mode === "after" && <span className="node-opt-badge">{t("After")}</span>}
            {renderSvg(mode)}
          </>
        )}
        {working && preview && <span className="spinner plugin-form-busy" role="status" aria-label={t("Working…")} />}
      </div>

      <div className="node-opt-legend muted-text">
        {mode === "overlay" && (
          <>
            <span className="node-opt-swatch"><i className="before" />{t("Before")}</span>
            <span className="node-opt-swatch"><i className="after" />{t("After")}</span>
            <span className="node-opt-swatch"><i className="nodes" />{t("Nodes")}</span>
            <span className="node-opt-sep">·</span>
          </>
        )}
        <span>{t("Scroll to zoom · Drag to pan · Double-click to reset")}</span>
      </div>
    </div>
  );
}
