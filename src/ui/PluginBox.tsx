// A plugin's type of box in the Box Maker: its fields, PiLight's own ones for the sheet, and the parts it works out for
// them (lib/plugins/boxes.ts).
import { useEffect, useRef, useState } from "react";
import { DEFAULT_BOX } from "../lib/boxMaker";
import { bidi, t } from "../lib/i18n";
import type { PluginBox } from "../lib/plugins/boxes";
import { valuesOf, type Values } from "../lib/plugins/form";
import { boxesFrom, boxParts, usePlugins, type BoxType } from "../lib/plugins/host";
import { fmtDimsU, fmtSizeU, type Units } from "../lib/units";
import { Num } from "./fields";
import { PluginFields } from "./PluginFields";

const SHEET = { thickness: DEFAULT_BOX.thickness, kerf: DEFAULT_BOX.kerf, spacing: DEFAULT_BOX.spacing };
const NONE: PluginBox = { panels: [], outside: null, inside: null, notes: [], problem: "" };
// remembered until PiLight quits, as the Box Maker's own values are
let remembered: Record<string, Values> = {};
let rememberedSheet = SHEET;

export interface PluginBoxState {
  /** all the types plugins add, and the one picked */
  types: BoxType[];
  type: BoxType | null;
  values: Values;
  sheet: typeof SHEET;
  box: PluginBox;
  /** the parts are those of the values as they are now */
  ready: boolean;
  set(v: Values): void;
  setSheet(s: Partial<typeof SHEET>): void;
  reset(): void;
}

export function usePluginBox(picked: string, open: boolean): PluginBoxState {
  const types = boxesFrom(usePlugins()), type = types.find((x) => x.key === picked) ?? null;
  const [all, setAll] = useState(remembered), [sheet, setSheetState] = useState(rememberedSheet);
  const [made, setMade] = useState<{ key: string; of: string; box: PluginBox } | null>(null);
  const line = useRef({ busy: false, next: null as (() => Promise<void>) | null, key: "", last: "" });
  const values = type ? valuesOf(type.fields, all[type.key]) : {}, key = open && type ? type.key : "", of = JSON.stringify([type?.stamp, sheet.thickness, values]);
  line.current.key = key;
  useEffect(() => {
    const q = line.current;
    if (!key) { q.last = ""; return; }
    // picked just now: a plugin PiLight had to end gets another try, but not at every change
    const again = q.last !== key;
    q.last = key;
    const ask = async () => {
      q.busy = true;
      q.next = null;
      const box = await boxParts(key, sheet.thickness, values, again).catch((e) => ({ ...NONE, problem: e instanceof Error ? e.message : String(e) }));
      if (q.key === key) setMade({ key, of, box });
      q.busy = false;
      const next = q.next as (() => Promise<void>) | null;
      void next?.();
    };
    // one at a time, and then the latest values
    if (q.busy) q.next = ask; else void ask();
  }, [key, of]);
  const keep = (v: Record<string, Values>) => setAll((remembered = v));
  return {
    types, type, values, sheet, box: made && made.key === key ? made.box : NONE, ready: !!made && made.key === key && made.of === of,
    set: (v) => keep({ ...remembered, [type!.key]: v }),
    setSheet: (s) => setSheetState((rememberedSheet = { ...rememberedSheet, ...s })),
    reset: () => { const { [type!.key]: _, ...rest } = remembered; keep(rest); setSheetState((rememberedSheet = SHEET)); },
  };
}

export function PluginBoxForm({ b, units, sheetSize }: { b: PluginBoxState; units: Units; /** what the parts take up together */ sheetSize: [number, number] }) {
  const { box, sheet, setSheet } = b;
  return (
    <>
      <PluginFields fields={b.type!.fields} values={b.values} set={(id, v) => b.set({ ...b.values, [id]: v })} />
      <div className="grid3">
        <Num label={t("Thickness")} unit="mm" pick="box.thickness" value={sheet.thickness} min={0.5} step={0.5} onChange={(thickness) => setSheet({ thickness })} hint={t("Measure your sheet with calipers — it is rarely the nominal size")} />
        <Num label={t("Kerf")} unit="mm" pick="box.kerf" value={sheet.kerf} min={0} step={0.01} onChange={(kerf) => setSheet({ kerf })} hint={t("Width of material the beam removes. Half of it is set as the Kerf offset of the box's Cut layer, so tabs are cut bigger and slots smaller, for a snug press fit")} />
        <Num label={t("Part spacing")} unit="mm" pick="box.spacing" value={sheet.spacing} min={0} step={1} onChange={(spacing) => setSheet({ spacing })} />
      </div>
      <div className="box-facts">
        {box.outside && <div><em>{t("Outside")}</em>{bidi(fmtDimsU(box.outside, units))}</div>}
        {box.inside && <div><em>{t("Inside")}</em>{bidi(fmtDimsU(box.inside, units))}</div>}
        {!!box.panels.length && <div><em>{t("Parts")}</em>{box.panels.length}{" "}{t("panels · sheet")}{" "}{bidi(fmtSizeU(...sheetSize, units))}</div>}
        {box.notes.map((n) => <div key={n} className="muted-text">{n}</div>)}
      </div>
      {box.problem && <div className="warning">⚠ {box.problem}</div>}
    </>
  );
}
