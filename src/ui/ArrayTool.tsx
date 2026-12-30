// Arrays: a left-toolbar button whose flyout makes copies of the selection
// in a grid, round a circle, or along a path, with a live preview.
import { usePersistentState } from "../lib/persist";
import { workArea } from "../lib/workArea";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getState, setState, useStore } from "../lib/store";
import { unionBox } from "../lib/geom";
import { alongPathCopies, circularCopies, clearNestPreview, commitCopies, improveNest, stopImproving, type NestFit, type NestGain, defaultRingCentre, gridCopies, nestSelection, nestSettings, pathGuide, previewNest, saveNestSettings, type NestSettings } from "../lib/actions";
import { fmtLenU, fmtSizeU } from "../lib/units";
import { upX, upY } from "../lib/coords";
import { Num, Select, Toggle, useLengthUnit } from "./fields";
import { MenuIcon } from "./MenuIcon";
import { t } from "../lib/i18n";

type Kind = "grid" | "circular" | "path" | "nest";
const ARRAY_NAMES: Record<Kind, string> = { grid: t("Grid array"), circular: t("Circular array"), path: t("Copies along a path"), nest: t("Nest parts") };
const ARRAY_ICONS: Record<Kind, ReactNode> = {
  grid: <MenuIcon id="tools.array" size={20} />,
  circular: <MenuIcon id="array.circular" size={20} />,
  path: <MenuIcon id="array.path" size={20} />,
  nest: <MenuIcon id="arrange.nest" size={20} />,
};

export function ArrayButton() {
  const sel = useStore((s) => s.selection);
  const doc = useStore((s) => s.doc);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>("grid");
  // Tools ▸ Grid / Circular Array… and Arrange ▸ Nest Parts… open it too
  const ask = useStore((s) => s.arrayAsk);
  useEffect(() => {
    if (!ask) return;
    setKind((k) => (ask === "nest" ? "nest" : k === "nest" ? "grid" : k));
    setOpen(true);
    // answered: coming back to the design view later doesn't open it again
    setState({ arrayAsk: null });
  }, [ask]);
  const [pathCount, setPathCount] = useState(8);
  const [follow, setFollow] = usePersistentState("array.follow", true);
  const [slide, setSlide] = useState(0);
  const [cols, setCols] = useState(3);
  const [rows, setRows] = useState(2);
  const [gx, setGx] = useState(5);
  const [gy, setGy] = useState(5);
  const [dirX, setDirX] = usePersistentState<1 | -1>("array.dirX", 1);
  const [dirY, setDirY] = usePersistentState<1 | -1>("array.dirY", 1);
  const [mirrorX, setMirrorX] = usePersistentState("array.mirrorX", false);
  const [mirrorY, setMirrorY] = usePersistentState("array.mirrorY", false);
  const [shiftHalf, setShiftHalf] = usePersistentState<"none" | "row" | "col">("array.shiftHalf", "none");
  const [autoInc, setAutoInc] = usePersistentState("array.autoInc", false);
  const [incStep, setIncStep] = usePersistentState("array.incStep", 1);
  const [count, setCount] = useState(6);
  const [radius, setRadius] = useState(40);
  const [span, setSpan] = useState(360);
  const [clockwise, setClockwise] = usePersistentState("array.clockwise", true);
  const [spin, setSpin] = usePersistentState("array.spin", true);
  const [custom, setCustom] = usePersistentState("array.custom", false);
  const [center, setCentre] = useState({ cx: 0, cy: 0 });

  const [group, setGroup] = usePersistentState("array.group", true);

  const chosen = new Set(sel);
  const items = doc.items.filter((i) => chosen.has(i.id));
  const ringUnits = useLengthUnit("array.ring");
  const gapUnits = useLengthUnit("array.gap");
  const auto = items.length ? defaultRingCentre(items, radius) : { cx: 0, cy: 0 };
  const c = custom ? center : auto;
  const b = unionBox(items);
  // Exact O(1) total dimensions of the full grid (including shift-by-half, direction, and negative gaps)
  const gridSize = (() => {
    if (kind !== "grid" || !b) return null;
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    const stepX = (w + gx) * dirX, stepY = (h + gy) * dirY;
    const dxs = [0, (cols - 1) * stepX];
    if (shiftHalf === "row" && rows > 1) dxs.push(0.5 * stepX, (cols - 1) * stepX + 0.5 * stepX);
    const dys = [0, (rows - 1) * stepY];
    if (shiftHalf === "col" && cols > 1) dys.push(0.5 * stepY, (rows - 1) * stepY + 0.5 * stepY);
    return {
      w: Math.max(...dxs) - Math.min(...dxs) + w,
      h: Math.max(...dys) - Math.min(...dys) + h,
    };
  })();
  const effRadius = b ? Math.hypot((b.minX + b.maxX) / 2 - c.cx, (b.minY + b.maxY) / 2 - c.cy) : radius;
  const guided = kind === "path" ? pathGuide(items, sel) : null;
  const copies = !open || !items.length
    ? []
    : kind === "grid"
      ? gridCopies(items, cols, rows, gx, gy, { dirX, dirY, mirrorX, mirrorY, shiftHalf })
      : kind === "circular"
        ? circularCopies(items, { count, cx: c.cx, cy: c.cy, span, clockwise, rotateCopies: spin })
        : guided
          ? alongPathCopies(guided.objects, guided.guide, { count: pathCount, rotate: follow, offset: slide })
          : [];

  // live preview: ghost outlines on the canvas
  const sig = !open ? "" : JSON.stringify([open, kind, cols, rows, gx, gy, dirX, dirY, mirrorX, mirrorY, shiftHalf, count, radius, span, clockwise, spin, custom, center, sel, doc.items.length, pathCount, follow, slide]);
  useEffect(() => {
    setState({ ghosts: copies });
  }, [sig]);

  // OK adds the previewed copies and closes. Closing any other way (the
  // Arrays button again, Esc, another tool or flyout, leaving the design view) throws the
  // preview away. Clicks on the design leave it open, so you can pick objects
  // and a path while you watch.
  const ref = useRef<HTMLDivElement>(null);
  const live = useRef({ open, kind, copies, items, group, autoInc, incStep });
  live.current = { open, kind, copies, items, group, autoInc, incStep };
  const finish = (keep: boolean) => {
    const l = live.current;
    setOpen(false);
    setState({ ghosts: [] });
    if (keep && l.open && l.kind !== "nest" && l.copies.length) {
      const inc = l.kind === "grid" && l.autoInc ? { step: l.incStep, perCell: l.items.length } : undefined;
      commitCopies(l.copies, l.group ? (l.kind === "path" ? "copies" : "all") : undefined, l.items, inc);
    }
  };
  useEffect(() => () => finish(false), []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") finish(false); };
    // another button with a flyout, on the rail or a toolbar: only one is open at a time (the user, 2026-12-12)
    const other = (e: MouseEvent) => {
      const at = (e.target as Element).closest?.(".shapes-btn, .tb-popwrap");
      if (at && at !== ref.current) finish(false);
    };
    window.addEventListener("keydown", esc);
    window.addEventListener("mousedown", other);
    return () => { window.removeEventListener("keydown", esc); window.removeEventListener("mousedown", other); };
  }, [open]);
  const tool = useStore((s) => s.tool);
  const lastTool = useRef(tool);
  useEffect(() => {
    if (tool !== lastTool.current && live.current.open) finish(false);
    lastTool.current = tool;
  }, [tool]);
  const choose = (k: typeof kind) => { if (k === "circular" && !custom) setCentre(auto); setKind(k); };
  const icon = ARRAY_ICONS[kind];
  const n = kind === "grid" ? cols * rows - 1 : kind === "circular" ? count - 1 : copies.length;
  // no text at the bottom of the flyout (the user, 2026-12-12): what's missing, or what OK will add, is OK's tooltip
  const okTip = kind === "path" && !guided
    ? t("Select the object to copy, then Shift-click the path to follow (it must be picked last).")
    : !items.length
      ? t("Select what to copy on the design. The preview updates as you change the settings.")
      : [
          n === 1 ? t("{n} new copy", { n }) : t("{n} new copies", { n }),
          t("Add the copies shown in the preview (Esc cancels)"),
          ...(kind === "path" ? [t("The original stays where it is — delete it or the guide afterwards if you don't need them.")] : []),
        ].join("\n");
  return (
    <div className="shapes-btn" ref={ref}>
      <button className={open ? "on" : ""} title={t("Arrays & nesting: copies in a grid, round a circle or along a path, or nest parts ({kind})", { kind: ARRAY_NAMES[kind] })} onClick={() => (open ? finish(false) : setOpen(true))}>
        {icon}
        <span className="corner-tick" />
      </button>
      {open && (
    <div className="shapes-pop array-pop">
      <div className="array-kinds">
        {(["grid", "circular", "path", "nest"] as const).map((k) => (
          <button key={k} className={kind === k ? "on" : ""} title={k === "path" ? t("Copies along a path: select the object(s), then Shift-click the path last") : k === "nest" ? t("Nest parts: pack them into the smallest space") : ARRAY_NAMES[k]} onClick={() => choose(k)}>
            {ARRAY_ICONS[k]}
          </button>
        ))}
      </div>
      {kind === "nest" ? (
        <NestPanel onDone={() => finish(false)} />
      ) : (<>
      {kind === "path" ? (
          <>
            <div className="grid2">
              <Num label={t("Copies")} value={pathCount} min={1} max={1000} onChange={(v) => setPathCount(Math.max(1, Math.round(v)))} hint={t("Evenly spaced; an open path gets one at each end")} />
              <Num label={t("Slide")} unit="mm" pick="array.slide" value={slide} step={1} onChange={setSlide} hint={t("Move them all along the path")} />
            </div>
            <Toggle label={t("Turn to follow the path")} value={follow} onChange={setFollow} />
          </>
      ) : kind === "grid" ? (
        <>
          <div className="grid2">
            <Num label={t("Columns")} value={cols} min={1} max={100} onChange={(v) => setCols(Math.max(1, Math.round(v)))} />
            <Num label={t("Rows")} value={rows} min={1} max={100} onChange={(v) => setRows(Math.max(1, Math.round(v)))} />
            <Num label={t("Gap X")} unit="mm" pick="array.gap" value={gx} onChange={setGx} />
            <Num label={t("Gap Y")} unit="mm" pick="array.gap" value={gy} onChange={setGy} />
          </div>
          <div className="row" style={{ gap: 6, alignItems: "center", marginTop: 2 }}>
            <span className="muted-text" style={{ fontSize: 11 }}>{t("Direction")}</span>
            <button
              type="button"
              className={`btn small${dirX === -1 ? " on" : ""}`}
              style={{ minWidth: 28, padding: "2px 6px" }}
              title={t("Horizontal direction: copy to the left or right")}
              onClick={() => setDirX(dirX === 1 ? -1 : 1)}
            >
              {dirX === 1 ? "→" : "←"}
            </button>
            <button
              type="button"
              className={`btn small${dirY === -1 ? " on" : ""}`}
              style={{ minWidth: 28, padding: "2px 6px" }}
              title={t("Vertical direction: copy down or up")}
              onClick={() => setDirY(dirY === 1 ? -1 : 1)}
            >
              {dirY === 1 ? "↓" : "↑"}
            </button>
            <span className="spacer" />
            <span className="muted-text" style={{ fontSize: 11, fontFamily: "var(--mono)" }} title={t("Total cells in the grid (including the original)")}>
              {t("Total: {total}", { total: cols * rows })}
            </span>
          </div>
          {gridSize && (
            <div className="row" style={{ gap: 6, alignItems: "center", justifyContent: "space-between", fontSize: 11 }}>
              <span className="muted-text">{t("Grid size")}</span>
              <span className="muted-text" style={{ fontFamily: "var(--mono)" }} title={t("Total width × height of the resulting grid")}>
                {fmtSizeU(gridSize.w, gridSize.h, gapUnits)}
              </span>
            </div>
          )}
          <div className="toggles">
            <Toggle label={t("Mirror alternate columns (X)")} value={mirrorX} onChange={setMirrorX} hint={t("Flip every second column horizontally")} />
            <Toggle label={t("Mirror alternate rows (Y)")} value={mirrorY} onChange={setMirrorY} hint={t("Flip every second row vertically")} />
          </div>
          <Select<"none" | "row" | "col">
            label={t("Shift by half")}
            value={shiftHalf}
            onChange={setShiftHalf}
            options={[["none", t("None")], ["row", t("Shift alternate rows (X)")], ["col", t("Shift alternate columns (Y)")]]}
            hint={t("Offset every second row or column by half a step (ideal for staggering circles and coasters)")}
          />
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <Toggle
              label={t("Auto-increment variable text")}
              value={autoInc}
              onChange={setAutoInc}
              hint={t("Increment {n} / {csv:...} variable text tokens or numbered text/barcodes across each cell")}
            />
            {autoInc && (
              <div style={{ width: 72 }}>
                <Num label={t("Step")} value={incStep} step={1} onChange={(v) => setIncStep(Math.round(v))} />
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="grid2">
            <Num label={t("Copies")} value={count} min={2} max={360} onChange={(v) => setCount(Math.round(v))} hint={t("Copies (incl. original)")} />
            <Num label={t("Angle to fill")} unit="°" value={span} min={1} max={360} step={15} onChange={setSpan} hint={t("360 = evenly round the full circle; less = an arc that includes both ends")} />
            {custom ? (
              <>
                <Num label={t("Center X")} unit="mm" pick="array.ring" value={upX(center.cx)} onChange={(cx) => setCentre({ ...center, cx: upX(cx) })} />
                <Num label={t("Center Y")} unit="mm" pick="array.ring" value={upY(center.cy)} onChange={(cy) => setCentre({ ...center, cy: upY(cy) })} />
              </>
            ) : (
              <Num label={t("Radius")} unit="mm" pick="array.ring" value={radius} min={0.1} onChange={setRadius} hint={t("The ring's center is placed directly below the selection, so the original sits at 12 o'clock")} />
            )}
          </div>
          <div className="toggles">
            <Toggle label={t("Rotate copies")} value={spin} onChange={setSpin} hint={t("On: copies turn to face the center, like spokes. Off: they keep their orientation.")} />
            <Toggle label={t("Clockwise")} value={clockwise} onChange={setClockwise} />
            <Toggle label={t("Custom center")} value={custom} hint={custom && items.length ? t("Radius from the selection to this center: {radius}", { radius: fmtLenU(effRadius, ringUnits, ringUnits === "in" ? 3 : 1) }) : undefined} onChange={(v) => { if (v) setCentre(auto); setCustom(v); }} />
          </div>
        </>
      )}
      <Toggle label={t("Group")} value={group} onChange={setGroup} hint={kind === "path" ? t("Put the copies in one group, so they move together") : t("Put the original and its copies in one group, so they move together")} />
      <div className="row array-ok">
        <button className="btn small" title={t("Close without changing the design (Esc)")} onClick={() => finish(false)}>{t("Cancel")}</button>
        <button className="btn small primary" title={okTip} disabled={!copies.length} onClick={() => finish(true)}>{t("OK")}</button>
      </div>
      </>)}
    </div>
      )}
    </div>
  );
}

/** Pack the selection by true shape into the smallest rectangle. */
function NestPanel({ onDone }: { onDone: () => void }) {
  const sel = useStore((s) => s.selection);
  const [s, setS] = useState<NestSettings>(() => nestSettings());
  const up = (p: Partial<NestSettings>) => {
    const n = { ...s, ...p };
    setS(n);
    saveNestSettings(n);
  };
  const doc = useStore((st) => st.doc);
  const machine = useStore((st) => st.machine);
  const area = workArea(machine);
  const [fit, setFit] = useState<NestFit | null>(null);
  const [gain, setGain] = useState<NestGain | null>(null);
  const [nesting, setNesting] = useState(false);
  // a run or search that was cut short by new settings doesn't report on them
  const run = useRef(0);
  const search = useRef(0);
  useEffect(() => {
    run.current++;
    search.current++;
    setNesting(false);
    setGain(null);
    setFit(null);
    clearNestPreview();
  }, [doc, sel, s.style, s.margin, s.pageMargin, area.w, area.h, s.into, s.pieceW, s.pieceH, s.pages]);
  useEffect(() => clearNestPreview, []);
  const startNest = () => {
    const id = ++run.current;
    search.current++;
    setGain(null);
    setFit(null);
    setNesting(true);
    previewNest(s).then((r) => {
      if (id !== run.current) return;
      setNesting(false);
      if (r) setFit(r);
    });
  };
  const improve = () => {
    const n = ++search.current;
    improveNest((g) => { if (n === search.current) { setGain(g); setFit(g); } });
  };
  const better = !gain ? "" : gain.fewer > 0 ? (gain.fewer === 1 ? t("1 page fewer") : t("{n} pages fewer", { n: gain.fewer })) : gain.more > 0 ? t("{n} more parts fit", { n: gain.more }) : gain.smaller >= 0.1 ? (gain.pages > 1 ? t("last page {n}% smaller", { n: gain.smaller.toFixed(1) }) : t("{n}% smaller", { n: gain.smaller.toFixed(1) })) : "";
  // another page or tab, or a calibration's own page: this isn't about that one
  const page = useStore((st) => st.pageId);
  const opened = useRef(page);
  useEffect(() => { if (page !== opened.current) onDone(); }, [page]);
  const left = fit ? fit.total - fit.placed : 0;
  return (
    <>
      <div className="mini-title">{sel.length ? t("Nest the selection") : t("Nest everything")}</div>
      <Select<NestSettings["style"]>
        label={t("Packing style")}
        value={s.style}
        onChange={(style) => up({ style })}
        options={[["any", t("Any angle")], ["right", t("90 degree increments")], ["keep", t("Maintain orientation")]]}
        hint={t("How parts may turn to take up the smallest area")}
      />
      <div className="grid2">
        <Num label={t("Page margin")} unit="mm" pick="nest.margin" value={s.pageMargin ?? s.margin} min={0} step={0.5} onChange={(pageMargin) => up({ pageMargin })} hint={t("Space kept free along the edges of the work area or the piece of material")} />
        <Num label={t("Part margin")} unit="mm" pick="nest.margin" value={s.margin} min={0} step={0.5} onChange={(margin) => up({ margin })} hint={t("Gap between parts (allow for the kerf)")} />
      </div>
      <Select<NestSettings["into"]>
        label={t("Nest into")}
        value={s.into}
        onChange={(into) => up({ into })}
        options={[["area", t("Work area")], ["piece", t("Measured material")]]}
        hint={t("The whole work area, or a piece of material of the size you give")}
      />
      {s.into === "piece" && (
        <div className="grid2">
          <Num label={t("Width")} unit="mm" pick="nest.piece" value={s.pieceW} min={1} max={area.w} step={10} onChange={(pieceW) => up({ pieceW })} hint={t("The piece of material's width")} />
          <Num label={t("Height")} unit="mm" pick="nest.piece" value={s.pieceH} min={1} max={area.h} step={10} onChange={(pieceH) => up({ pieceH })} hint={t("The piece of material's height")} />
        </div>
      )}
      <Toggle label={t("Multipage")} value={!!s.pages} onChange={(pages) => up({ pages })} hint={t("Parts that don't fit go onto new pages after this one and are nested there, as many pages as it takes. Off: they go beside the work area")} />
      {!!fit && fit.pages > 1 && <div className="muted-text">{fit.pages === 2 ? t("Takes 2 pages: OK adds a page after this one.") : t("Takes {n} pages: OK adds {m} after this one.", { n: fit.pages, m: fit.pages - 1 })}</div>}
      {left > 0 && <div className="muted-text">{s.into === "piece" ? t("{n} of {total} parts don't fit the piece of material.", { n: left, total: fit!.total }) : t("{n} of {total} parts don't fit the work area.", { n: left, total: fit!.total })}</div>}
      <Toggle label={t("Group")} value={s.group} onChange={(group) => up({ group })} hint={t("Put the nested parts in one group, so they move together")} />
      <div className="row nest-improve">
        <button
          className={fit ? "btn small" : "btn small primary"}
          disabled={nesting}
          title={t("Pack the parts with these settings to preview the layout")}
          onClick={startNest}
        >{nesting ? t("Nesting…") : t("Nest")}</button>
        <button
          className="btn small"
          disabled={!fit || fit.total < 2 || nesting}
          title={t("Keep looking for a tighter layout until you stop it, click OK, or nothing better turns up for a minute")}
          onClick={() => (gain?.going ? stopImproving() : improve())}
        >{gain?.going ? t("Stop") : t("Keep Improving")}</button>
        {gain && <span className="muted-text">{gain.going ? (better ? `${better}…` : t("Looking…")) : better || t("Nothing tighter found")}</span>}
      </div>
      <div className="row array-ok">
        <button className="btn small" title={t("Close without changing the design (Esc)")} onClick={onDone}>{t("Cancel")}</button>
        <button
          className={fit ? "btn small primary" : "btn small"}
          disabled={!fit || nesting}
          title={!fit
            ? t("Click Nest first to pack the parts with these settings")
            : [t("Nest the parts with these settings (Esc cancels)"), t("Groups nest as one piece. Nothing is placed inside holes. Parts that don't fit go beside the work area and aren't burned.")].join("\n")}
          onClick={() => { nestSelection(s); onDone(); }}
        >{t("OK")}</button>
      </div>
    </>
  );
}
