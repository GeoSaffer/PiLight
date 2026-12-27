import { bidi, t } from "../lib/i18n";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { DEFAULT_BOX, fingerCount, layoutPanels, makeBox, oddFingerCount, type BoxParams, type Panel } from "../lib/boxMaker";
import { DEFAULT_HEX, makeHexBox, type HexParams } from "../lib/hexBox";
import { DEFAULT_CURVED, makeCurvedBox, type CurvedParams, type CutShape } from "../lib/curvedBox";
import { commit, cutLayerFor, getState, makeLayer, newId, setState, toast, useStore } from "../lib/store";
import type { Item, Path, TextSpec } from "../lib/types";
import { freeLayerColor } from "../lib/layerColors";
import { modePatch } from "../lib/layerMode";
import { Num, PopSelect, Segmented, Toggle, useLengthUnit } from "./fields";
import { fmtDimsU, fmtSizeU } from "../lib/units";
import { CompartmentRow, TopView } from "./Compartments";
import { boxLabels, type BoxModel } from "../lib/boxLabels";
import { textToPaths } from "../lib/actions/text";
import { getPrefs } from "../lib/prefs";
import { itemBox, rotateAbout, translate } from "../lib/geom";
import { PluginBoxForm, usePluginBox } from "./PluginBox";
import { movePath } from "../lib/plugins/boxes";

const Box3D = lazy(() => import("./Box3D"));

type BoxMode = "box" | "hex" | "curved" | "plugin";

const WHOLE = { x: 0, y: 0, zoom: 1 };

let remembered: BoxParams = DEFAULT_BOX;
let rememberedHex: HexParams = DEFAULT_HEX;
let rememberedCurved: CurvedParams = DEFAULT_CURVED;
/** "box", "hex", "curved", or a plugin's type of box ("plugin:<its id>:<box>") */
let rememberedMode = "box";
let rememberedNames = true;

const textBox = (paths: Path[]) => itemBox({ kind: "vector", id: "", layerId: "", name: "", paths });

export function BoxMaker() {
  const open = useStore((s) => s.boxMakerOpen);
  const machine = useStore((s) => s.machine);
  const units = useLengthUnit("box.size");
  const [picked, setModeState] = useState(rememberedMode);
  const plug = usePluginBox(picked, open);
  // a plugin that's gone, or isn't for this laser: the plain box
  const mode: BoxMode = plug.type ? "plugin" : picked === "hex" || picked === "curved" ? picked : "box";
  const setMode = (m: string) => { rememberedMode = m; setModeState(m); setView(WHOLE); };
  const [p, setP] = useState<BoxParams>(remembered);
  const up = (patch: Partial<BoxParams>) => setP((o) => (remembered = { ...o, ...patch }));
  const [hp, setHp] = useState<HexParams>(rememberedHex);
  const uhp = (patch: Partial<HexParams>) => setHp((o) => (rememberedHex = { ...o, ...patch }));
  const [cp, setCp] = useState<CurvedParams>(rememberedCurved);
  const ucp = (patch: Partial<CurvedParams>) => setCp((o) => (rememberedCurved = { ...o, ...patch }));
  const [in3D, setIn3D] = useState(false);
  const [lidOn, setLidOn] = useState(true);
  const [names, setNames] = useState(rememberedNames);
  const adding = useRef(false);
  // the drawing of the parts: moved (pixels) and zoomed
  const [view, setView] = useState(WHOLE);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const box = useMemo(() => makeBox(p), [p]);
  const hex = useMemo(() => makeHexBox(hp), [hp]);
  const curved = useMemo(() => makeCurvedBox(cp), [cp]);
  const own = plug.box;
  const panels: Panel[] = { box, hex, curved, plugin: own }[mode].panels;
  const warnings = mode === "plugin" ? [] : { box, hex, curved }[mode].warnings;
  const { kerf, spacing, thickness } = { box: p, hex: hp, curved: cp, plugin: plug.sheet }[mode];
  const hasLid = mode === "plugin" ? own.panels.some((x) => x.place?.lid) : mode === "box" ? p.closedTop || !!p.slidingLid : mode === "hex" ? hp.closedTop : cp.closedTop;
  const model = useMemo(() => ({ kind: mode, box: { box, hex, curved, plugin: own }[mode] }) as BoxModel, [mode, box, hex, curved, own]);
  const has3D = mode !== "plugin" || own.panels.some((x) => x.place);
  const bedW = machine?.bedW ?? 400, bedH = machine?.bedH ?? 400;
  const origins = useMemo(() => layoutPanels(panels, bedW - 20, spacing), [panels, bedW, spacing]);
  const boxManual = p.fingerCountW != null || p.fingerCountD != null || p.fingerCountH != null;
  const hexManual = hp.fingerCountSide != null || hp.fingerCountH != null;
  if (!open) return null;

  const extentW = Math.max(0, ...panels.map((pn, i) => origins[i].x + pn.w));
  const extentH = Math.max(0, ...panels.map((pn, i) => origins[i].y + pn.h));
  const fits = extentW <= bedW - 10 && extentH <= bedH - 10;

  /** The parts' names, and at each edge the part that joins it there, as text on a Tool layer of their own */
  const namesFor = async (parts: Item[], box: string): Promise<Item[]> => {
    const { textFont: font } = getPrefs(), items: Item[] = [];
    // the same words are only drawn once
    const drawn = new Map<string, { spec: TextSpec; paths: Path[] }>();
    for (const [i, labels] of boxLabels(model, thickness).entries()) {
      const own = newId("g"), o = origins[i];
      for (const l of labels) {
        const key = `${l.size}|${l.room}|${l.text}`;
        let d = drawn.get(key);
        if (!d) {
          const write = async (size: number) => { const spec: TextSpec = { content: l.text, font, size, bold: false, italic: false }; return { spec, paths: await textToPaths(spec, 0, 0) }; };
          d = await write(l.size);
          const b = textBox(d.paths), wide = b.maxX - b.minX;
          if (wide > l.room) d = await write((l.size * l.room) / wide);
          drawn.set(key, d);
        }
        if (!d.paths.length) continue; // a font with no letters for it
        const it: Item = { kind: "vector", id: newId(), layerId: "", name: `Text “${l.text}”`, paths: d.paths, text: d.spec, groupId: box, innerGroups: [own] };
        const b = textBox(d.paths), x = l.x + o.x + 10, y = l.y + o.y + 10;
        items.push(rotateAbout(translate(it, x - (b.minX + b.maxX) / 2, y - (b.minY + b.maxY) / 2), x, y, l.turn));
      }
      // a part and its names stay together when the box is taken apart
      if (labels.length) parts[i] = { ...parts[i], innerGroups: [own] };
    }
    return items;
  };
  const create = async () => {
    if (adding.current) return;
    adding.current = true;
    try {
      // drawn at their real size: the layer's Kerf offset (half the kerf) makes the fit
      const gid = newId("g");
      const items: Item[] = [];
      for (let i = 0; i < panels.length; i++) {
        const pn = panels[i];
        const o = origins[i];
        const paths: Path[] = pn.paths.map((path) => movePath(path, o.x + 10, o.y + 10));
        items.push({ kind: "vector", id: newId(), layerId: "", name: `Box – ${pn.name}`, paths, groupId: gid });
      }
      const words = names ? await namesFor(items, gid) : [];
      // only now: the design can have changed while the words were drawn
      const doc = getState().doc, { id: layerId, layers } = cutLayerFor(kerf / 2, "Box"), nameLayer = t("Part names");
      // its output off: with it on, Frame would trace every word
      const wordLayer = layers.find((l) => l.mode === "tool" && l.name === nameLayer) ?? makeLayer(layers.length, { ...modePatch("tool"), name: nameLayer, enabled: false, color: freeLayerColor(layers) });
      const added = [...items.map((i) => ({ ...i, layerId })), ...words.map((i) => ({ ...i, layerId: wordLayer.id }))];
      commit({ ...doc, layers: words.length && !layers.includes(wordLayer) ? [...layers, wordLayer] : layers, items: [...doc.items, ...added] }, { activeLayerId: layerId, selection: added.map((i) => i.id), boxMakerOpen: false, tool: "select", view: "design" });
      const dims = mode === "box"
        ? fmtDimsU([box.outer.w, box.outer.d, box.outer.h], units)
        : mode === "hex" ? fmtDimsU([hex.outer.across, hex.outer.height], units)
        : mode === "curved" ? fmtDimsU([curved.outer.w, curved.outer.d, curved.outer.h], units)
        : own.outside ? fmtDimsU(own.outside, units) : null;
      if (dims === null) toast(t("Added {n} box parts.", { n: items.length }));
      else toast(t("Added {length} box panels ({v} outside).{v2}", { length: String(items.length), v: dims, v2: String(fits ? "" : (" " + t("They extend past the work area — move or nest them before cutting."))) }));
    } catch (e) {
      toast(String(e), "error");
    } finally {
      adding.current = false;
    }
  };

  // preview scale
  const PW = 460, PH = 300;
  const k = Math.min(PW / Math.max(extentW, 1), PH / Math.max(extentH, 1)) * 0.95;

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setState({ boxMakerOpen: false })}>
      <div className="modal box-maker">
        <header>
          <h2>{t("Box Maker")}</h2>
          <span className="muted-text">
            {mode === "box"
              ? t("Finger-jointed box · tab-and-slot dividers · kerf compensated")
              : mode === "hex" ? t("Hexagonal box · finger joints · kerf compensated")
              : mode === "curved" ? t("Curved box · one bent wall · finger joints · kerf compensated")
              : t("{name} plugin", { name: plug.type!.plugin })}
          </span>
          <button className="icon-btn" onClick={() => setState({ boxMakerOpen: false })}>✕</button>
        </header>
        <div className="box-body">
          <div className="box-form">
            {/* a pulldown, as more types are coming (the user, 2026-12-27) */}
            <PopSelect
              label={t("Type")}
              value={plug.type?.key ?? mode}
              hint={plug.type?.hint || undefined}
              options={[
                { value: "box", label: t("Rectangular") }, { value: "hex", label: t("Hexagonal") }, { value: "curved", label: t("Curved") },
                ...plug.types.map((x) => ({ value: x.key, label: x.title, group: x.plugin })),
              ]}
              onChange={setMode}
            />
            {mode === "plugin" ? <PluginBoxForm b={plug} units={units} sheetSize={[extentW, extentH]} /> : mode === "box" ? (
              <>
                <Segmented<"outside" | "inside">
                  value={p.inside ? "inside" : "outside"}
                  options={[["outside", t("Outside size")], ["inside", t("Inside size")]]}
                  onChange={(v) => up({ inside: v === "inside" })}
                />
                <div className="grid3">
                  <Num label={t("Length")} unit="mm" pick="box.size" value={p.width} min={10} step={1} onChange={(width) => up({ width })} />
                  <Num label={t("Width")} unit="mm" pick="box.size" value={p.depth} min={10} step={1} onChange={(depth) => up({ depth })} />
                  <Num label={t("Height")} unit="mm" pick="box.size" value={p.height} min={10} step={1} onChange={(height) => up({ height })} />
                </div>
                <div className="grid3">
                  <Num label={t("Thickness")} unit="mm" pick="box.thickness" value={p.thickness} min={0.5} step={0.5} onChange={(thickness) => up({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
                  <Num label={t("Finger width")} unit="mm" pick="box.finger" value={p.finger} min={2} step={1} onChange={(finger) => up({ finger })} disabled={boxManual} hint={t("Target width; adjusted so every edge has an odd number of fingers")} />
                  <Num label={t("Kerf")} unit="mm" pick="box.kerf" value={p.kerf} min={0} step={0.01} onChange={(kerf) => up({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer, so tabs are cut bigger and slots smaller, for a snug press fit")} />
                </div>
                <div className="lid-pick">
                  <span className="field-label">{t("Finger count")}</span>
                  <Segmented<"auto" | "manual">
                    value={boxManual ? "manual" : "auto"}
                    options={[["auto", t("By finger width")], ["manual", t("Set finger count")]]}
                    onChange={(v) => v === "manual"
                      ? up({
                          fingerCountW: fingerCount(box.outer.w, p.finger, p.thickness),
                          fingerCountD: fingerCount(box.outer.d, p.finger, p.thickness),
                          fingerCountH: fingerCount(box.outer.h, p.finger, p.thickness),
                        })
                      : up({ fingerCountW: undefined, fingerCountD: undefined, fingerCountH: undefined })}
                  />
                </div>
                {boxManual && (
                  <div className="grid3">
                    <Num label={t("Fingers along length")} value={p.fingerCountW ?? 3} min={3} max={99} step={2} onChange={(v) => up({ fingerCountW: oddFingerCount(v) })} hint={t("Odd counts, evenly spaced along the edge. Even counts round up.")} />
                    <Num label={t("Fingers along width")} value={p.fingerCountD ?? 3} min={3} max={99} step={2} onChange={(v) => up({ fingerCountD: oddFingerCount(v) })} />
                    <Num label={t("Fingers along height")} value={p.fingerCountH ?? 3} min={3} max={99} step={2} onChange={(v) => up({ fingerCountH: oddFingerCount(v) })} />
                  </div>
                )}
                <div className="grid3">
                  <Num label={t("Dividers front→back")} value={p.dividersX} min={0} max={12} step={1} onChange={(v) => up({ dividersX: Math.round(v), colWidths: undefined })} hint={t("Walls running front to back — they split the length into columns. Tabs go into the floor and the front/back walls")} />
                  <Num label={t("Dividers left→right")} value={p.dividersY} min={0} max={12} step={1} onChange={(v) => up({ dividersY: Math.round(v), rowDepths: undefined })} hint={t("Walls running side to side — they split the width into rows. Tabs go into the floor and the side walls. Where the two sets cross they slot together egg-crate style")} />
                  <div className="cells-fact"><em>{t("Compartments")}</em><b>{(p.dividersX + 1) * (p.dividersY + 1)}</b></div>
                </div>
                {(p.dividersX > 0 || p.dividersY > 0) && (
                  <>
                    <TopView box={box} t={p.thickness} onCols={(colWidths) => up({ colWidths })} onRows={(rowDepths) => up({ rowDepths })} />
                    {p.dividersX > 0 && (
                      <CompartmentRow label={t("Column widths, left → right ({units}, blank = auto)", { units: String(units) })} sizes={box.cols} wanted={p.colWidths} onChange={(colWidths) => up({ colWidths })} />
                    )}
                    {p.dividersY > 0 && (
                      <CompartmentRow label={t("Row depths, front → back ({units}, blank = auto)", { units: String(units) })} sizes={box.rows} wanted={p.rowDepths} onChange={(rowDepths) => up({ rowDepths })} />
                    )}
                  </>
                )}
                <div className="grid3">
                  <Num label={t("Part spacing")} unit="mm" pick="box.spacing" value={p.spacing} min={0} step={1} onChange={(spacing) => up({ spacing })} />
                  <div className="lid-pick">
                    <span className="field-label">{t("Lid")}</span>
                    <Segmented<"none" | "fitted" | "sliding">
                      value={p.slidingLid ? "sliding" : p.closedTop ? "fitted" : "none"}
                      options={[["none", t("None||lid")], ["fitted", t("Fitted")], ["sliding", t("Sliding")]]}
                      onChange={(v) => up({ closedTop: v === "fitted", slidingLid: v === "sliding" })}
                    />
                  </div>
                  <Num label={t("Lid hole Ø")} unit="mm" pick="box.hole" value={p.lidHole} min={0} max={300} step={1} disabled={!p.closedTop && !p.slidingLid} onChange={(lidHole) => up({ lidHole })} hint={t("Central hole in the lid for a screw or handle, mm (0 = none)")} />
                </div>
                <div className="box-facts">
                  <div><em>{t("Outside")}</em>{bidi(fmtDimsU([box.outer.w, box.outer.d, box.outer.h], units))}</div>
                  <div><em>{t("Inside")}</em>{bidi(fmtDimsU([box.outer.w - 2 * p.thickness, box.outer.d - 2 * p.thickness, box.outer.h - p.thickness - (p.slidingLid ? Math.max(p.thickness, 4) + p.thickness + 0.4 : p.closedTop ? p.thickness : 0)], units))}{p.slidingLid ? (" " + t("under the lid")) : ""}</div>
                  <div><em>{t("Parts")}</em>{box.panels.length}{" "}{t("panels · sheet")}{" "}{bidi(fmtSizeU(extentW, extentH, units))}</div>
                </div>
              </>
            ) : mode === "hex" ? (
              <>
                <Segmented<"outside" | "inside">
                  value={hp.inside ? "inside" : "outside"}
                  options={[["outside", t("Outside size")], ["inside", t("Inside size")]]}
                  onChange={(v) => uhp({ inside: v === "inside" })}
                />
                <div className="grid3">
                  <Num label={t("Across flats")} unit="mm" pick="box.size" value={hp.across} min={10} step={1} onChange={(across) => uhp({ across })} hint={t("Distance between opposite walls — the hexagon's width across the flats")} />
                  <Num label={t("Height")} unit="mm" pick="box.size" value={hp.height} min={10} step={1} onChange={(height) => uhp({ height })} />
                </div>
                <div className="grid3">
                  <Num label={t("Thickness")} unit="mm" pick="box.thickness" value={hp.thickness} min={0.5} step={0.5} onChange={(thickness) => uhp({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
                  <Num label={t("Finger width")} unit="mm" pick="box.finger" value={hp.finger} min={2} step={1} onChange={(finger) => uhp({ finger })} disabled={hexManual} hint={t("Target width; adjusted so every edge has an odd number of fingers")} />
                  <Num label={t("Kerf")} unit="mm" pick="box.kerf" value={hp.kerf} min={0} step={0.01} onChange={(kerf) => uhp({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer, so tabs are cut bigger and slots smaller, for a snug press fit")} />
                </div>
                <div className="lid-pick">
                  <span className="field-label">{t("Finger count")}</span>
                  <Segmented<"auto" | "manual">
                    value={hexManual ? "manual" : "auto"}
                    options={[["auto", t("By finger width")], ["manual", t("Set finger count")]]}
                    onChange={(v) => v === "manual"
                      ? uhp({
                          fingerCountSide: fingerCount(hex.outer.corners / 2, hp.finger, hp.thickness),
                          fingerCountH: fingerCount(hex.outer.height, hp.finger, hp.thickness),
                        })
                      : uhp({ fingerCountSide: undefined, fingerCountH: undefined })}
                  />
                </div>
                {hexManual && (
                  <div className="grid3">
                    <Num label={t("Fingers along side")} value={hp.fingerCountSide ?? 3} min={3} max={99} step={2} onChange={(v) => uhp({ fingerCountSide: oddFingerCount(v) })} hint={t("Odd counts, evenly spaced along the edge. Even counts round up.")} />
                    <Num label={t("Fingers along height")} value={hp.fingerCountH ?? 3} min={3} max={99} step={2} onChange={(v) => uhp({ fingerCountH: oddFingerCount(v) })} />
                  </div>
                )}
                <div className="grid3">
                  <Num label={t("Part spacing")} unit="mm" pick="box.spacing" value={hp.spacing} min={0} step={1} onChange={(spacing) => uhp({ spacing })} />
                  <div className="lid-pick">
                    <span className="field-label">{t("Lid")}</span>
                    <Segmented<"none" | "fitted">
                      value={hp.closedTop ? "fitted" : "none"}
                      options={[["none", t("None||lid")], ["fitted", t("Fitted")]]}
                      onChange={(v) => uhp({ closedTop: v === "fitted" })}
                    />
                  </div>
                  <Num label={t("Lid hole Ø")} unit="mm" pick="box.hole" value={hp.lidHole} min={0} max={300} step={1} disabled={!hp.closedTop} onChange={(lidHole) => uhp({ lidHole })} hint={t("Central hole in the lid for a screw or handle, mm (0 = none)")} />
                </div>
                <div className="box-facts">
                  <div><em>{t("Outside")}</em>{bidi(fmtDimsU([hex.outer.across, hex.outer.height], units))}</div>
                  <div><em>{t("Inside")}</em>{bidi(fmtDimsU([hex.inner.across, hex.inner.height], units))}</div>
                  <div><em>{t("Parts")}</em>{panels.length}{" "}{t("panels · sheet")}{" "}{bidi(fmtSizeU(extentW, extentH, units))}</div>
                </div>
              </>
            ) : (
              <>
                <Segmented<"outside" | "inside">
                  value={cp.inside ? "inside" : "outside"}
                  options={[["outside", t("Outside size")], ["inside", t("Inside size")]]}
                  onChange={(v) => ucp({ inside: v === "inside" })}
                />
                <div className="grid3">
                  <Num label={t("Length")} unit="mm" pick="box.size" value={cp.width} min={10} step={1} onChange={(width) => ucp({ width })} />
                  <Num label={t("Width")} unit="mm" pick="box.size" value={cp.depth} min={10} step={1} onChange={(depth) => ucp({ depth })} />
                  <Num label={t("Height")} unit="mm" pick="box.size" value={cp.height} min={10} step={1} onChange={(height) => ucp({ height })} />
                </div>
                <div className="grid3">
                  <Num label={t("Thickness")} unit="mm" pick="box.thickness" value={cp.thickness} min={0.5} step={0.5} onChange={(thickness) => ucp({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
                  <Num label={t("Finger width")} unit="mm" pick="box.finger" value={cp.finger} min={2} step={1} onChange={(finger) => ucp({ finger })} hint={t("Target width; adjusted so every edge has an odd number of fingers")} />
                  <Num label={t("Kerf")} unit="mm" pick="box.kerf" value={cp.kerf} min={0} step={0.01} onChange={(kerf) => ucp({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer, so tabs are cut bigger and slots smaller, for a snug press fit")} />
                </div>
                <div className="grid3">
                  <Num label={t("Bend radius")} unit="mm" pick="box.size" value={cp.radius} min={1} step={1} onChange={(radius) => ucp({ radius })} hint={t("Radius of the large corners, measured on the outside")} />
                  <div className="lid-pick">
                    <span className="field-label" title={t("The other corners are bent tighter")}>{t("Large corners")}</span>
                    <Segmented<"1" | "2" | "4">
                      value={String(cp.bends) as "1" | "2" | "4"}
                      options={[["1", "1"], ["2", "2"], ["4", "4"]]}
                      onChange={(v) => ucp({ bends: Number(v) as 1 | 2 | 4 })}
                    />
                  </div>
                </div>
                <div className="grid3">
                  <PopSelect label={t("Bend cuts")} value={cp.cutShape} onChange={(v) => ucp({ cutShape: v as CutShape })} options={[
                    { value: "line", label: t("Straight lines") }, { value: "rectangle", label: t("Rectangles") }, { value: "arc", label: t("Arcs") },
                  ]} />
                  <Num label={t("Cut spacing")} unit="mm" pick="box.thickness" value={cp.cutPitch} min={0.5} step={0.1} onChange={(cutPitch) => ucp({ cutPitch })} hint={t("Between the columns of bend cuts. Closer together bends more easily.")} />
                  <Num label={t("Gap between cuts")} unit="mm" pick="box.thickness" value={cp.cutGap} min={0.5} step={0.5} onChange={(cutGap) => ucp({ cutGap })} hint={t("Material left between two cuts of a column. Smaller bends more easily, larger is stronger.")} />
                </div>
                <div className="grid3">
                  <Num label={t("Cuts per column")} value={cp.cutRows} min={1} max={20} step={1} onChange={(v) => ucp({ cutRows: Math.round(v) })} hint={t("Fewer, longer cuts bend more easily")} />
                  {cp.cutShape === "rectangle" && <Num label={t("Cut width")} unit="mm" pick="box.thickness" value={cp.cutWidth} min={0.1} step={0.1} onChange={(cutWidth) => ucp({ cutWidth })} />}
                </div>
                <div className="grid3">
                  <Num label={t("Part spacing")} unit="mm" pick="box.spacing" value={cp.spacing} min={0} step={1} onChange={(spacing) => ucp({ spacing })} />
                  <div className="lid-pick">
                    <span className="field-label">{t("Lid")}</span>
                    <Segmented<"none" | "fitted">
                      value={cp.closedTop ? "fitted" : "none"}
                      options={[["none", t("None||lid")], ["fitted", t("Fitted")]]}
                      onChange={(v) => ucp({ closedTop: v === "fitted" })}
                    />
                  </div>
                  <Num label={t("Lid hole Ø")} unit="mm" pick="box.hole" value={cp.lidHole} min={0} max={300} step={1} disabled={!cp.closedTop} onChange={(lidHole) => ucp({ lidHole })} hint={t("Central hole in the lid for a screw or handle, mm (0 = none)")} />
                </div>
                <div className="box-facts">
                  <div><em>{t("Outside")}</em>{bidi(fmtDimsU([curved.outer.w, curved.outer.d, curved.outer.h], units))}</div>
                  <div><em>{t("Inside")}</em>{bidi(fmtDimsU([curved.inner.w, curved.inner.d, curved.inner.h], units))}</div>
                  <div><em>{t("Parts")}</em>{panels.length}{" "}{t("panels · sheet")}{" "}{bidi(fmtSizeU(extentW, extentH, units))}</div>
                  <div className="muted-text">{t("The ends of the wall meet in the middle of the back: glue them there. Try the bend on a scrap piece first.")}</div>
                </div>
              </>
            )}
            <Toggle label={t("Add the parts' names")} value={names} onChange={(v) => setNames((rememberedNames = v))} hint={t("On a Tool layer, so they're never engraved: each part's name, and along its edges the parts that join it there")} />
            {warnings.map((w) => <div key={w} className="warning">⚠ {w}</div>)}
            {!fits && <div className="warning">{t("⚠ The parts don't fit this machine's")}{" "}{bidi(fmtSizeU(bedW, bedH, units))}{" "}{t("work area in one go.")}</div>}
          </div>
          <div className="box-preview">
            <div className="box-preview-bar">
              {has3D && <Segmented<"parts" | "3d">
                value={in3D ? "3d" : "parts"}
                options={[["parts", t("Parts")], ["3d", t("3D")]]}
                onChange={(v) => setIn3D(v === "3d")}
              />}
              {in3D && has3D && hasLid && <Toggle label={t("Show the lid")} value={lidOn} onChange={setLidOn} />}
            </div>
            {in3D && has3D ? (
              <Suspense fallback={<div className="box-3d" />}>
                <Box3D model={model} thickness={thickness} lid={lidOn} />
              </Suspense>
            ) : (
              <svg width={PW} height={PH} viewBox={`0 0 ${PW} ${PH}`} className="box-parts"
                onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX - view.x, y: e.clientY - view.y }; }}
                onPointerMove={(e) => { const d = drag.current; if (d) setView((v) => ({ ...v, x: e.clientX - d.x, y: e.clientY - d.y })); }}
                onLostPointerCapture={() => { drag.current = null; }}
                onDoubleClick={() => setView(WHOLE)}
                onWheel={(e) => {
                  const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, by = Math.exp(-e.deltaY * 0.0015);
                  setView((v) => {
                    const zoom = Math.max(1, Math.min(20, v.zoom * by));
                    return zoom === 1 ? WHOLE : { zoom, x: x - ((x - v.x) * zoom) / v.zoom, y: y - ((y - v.y) * zoom) / v.zoom };
                  });
                }}>
                <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
                  {panels.map((pn, i) => {
                    const o = origins[i];
                    const d = (closed: boolean) => pn.paths.filter((path) => path.closed === closed)
                      .map((path) => path.pts.map((q, j) => `${j ? "L" : "M"}${((q.x + o.x) * k + 4).toFixed(2)} ${((q.y + o.y) * k + 4).toFixed(2)}`).join("") + (closed ? "Z" : ""))
                      .join("");
                    const labelSize = Math.min(11, Math.max(6, ((pn.w * k) - 6) / (Math.max(pn.name.length, 1) * 0.58)));
                    return (
                      <g key={i}>
                        <path d={d(true)} style={{ fill: "color-mix(in srgb, var(--accent) 16%, transparent)", stroke: "var(--accent)" }} strokeWidth={1} vectorEffect="non-scaling-stroke" fillRule="evenodd" />
                        <path d={d(false)} style={{ fill: "none", stroke: "var(--accent)" }} strokeWidth={0.6} vectorEffect="non-scaling-stroke" />
                        <text x={(o.x + pn.w / 2) * k + 4} y={(o.y + pn.h / 2) * k + 8} textAnchor="middle" fontSize={labelSize} style={{ fill: "var(--muted)" }}>{pn.name}</text>
                      </g>
                    );
                  })}
                </g>
              </svg>
            )}
          </div>
        </div>
        <footer>
          <button className="btn" onClick={() => {
            if (mode === "plugin") plug.reset();
            else if (mode === "box") { setP(DEFAULT_BOX); remembered = DEFAULT_BOX; }
            else if (mode === "hex") { setHp(DEFAULT_HEX); rememberedHex = DEFAULT_HEX; }
            else { setCp(DEFAULT_CURVED); rememberedCurved = DEFAULT_CURVED; }
          }}>{t("Reset")}</button>
          <span className="spacer" />
          <button className="btn" onClick={() => setState({ boxMakerOpen: false })}>{t("Cancel")}</button>
          <button className="btn primary" disabled={mode === "plugin" && (!plug.ready || !!own.problem || !panels.length)} onClick={create}>{t("Add {n} panels to the design", { n: panels.length })}</button>
        </footer>
      </div>
    </div>
  );
}
