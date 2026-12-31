// One material for the whole design (asked for on Discord; the user, 2026-12-30): picked above the layer list, it puts the
// material library's settings on every layer by its type: a Cut layer gets the material's Cut setting, a Fill layer its Fill.
// It's kept with the design (`Doc.material`), so new layers get it too. A layer can still have settings of its own.
import { isFavorite, differences, entryLabel, libraryType, settingsToApply, suitsLaser, type LibraryType, type MaterialEntry } from "./library";
import { isCutter } from "./blade";
import { modeChoice, modePatch } from "./layerMode";
import { canClean } from "./subLayers";
import type { Layer, Machine } from "./types";

export interface JobMaterial {
  name: string;
  /** mm; null = not said */
  thickness: number | null;
}

type Laser = Machine | null | undefined;
const norm = (s: string) => s.trim().toLowerCase();
/** 0 is what saving an engraving fills in: no thickness either */
const thick = (e: Pick<MaterialEntry, "thickness">) => e.thickness || null;
const same = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-6);
export const sameMaterial = (a: JobMaterial, b: JobMaterial) => norm(a.name) === norm(b.name) && same(a.thickness, b.thickness);
export const materialOf = (e: Pick<MaterialEntry, "material" | "thickness">): JobMaterial => ({ name: e.material.trim(), thickness: thick(e) });

/** The materials this laser has settings for, each thickness on its own; `fav`: one of its settings is starred. */
export function jobMaterials(entries: MaterialEntry[], m: Laser): (JobMaterial & { fav: boolean })[] {
  const by = new Map<string, MaterialEntry[]>();
  for (const e of entries) if (suitsLaser(e, m) && e.material.trim()) by.set(norm(e.material), [...(by.get(norm(e.material)) ?? []), e]);
  const out: (JobMaterial & { fav: boolean })[] = [];
  for (const list of by.values()) {
    const sizes: (number | null)[] = [];
    for (const e of list) if (thick(e) !== null && !sizes.some((x) => same(x, thick(e)))) sizes.push(thick(e));
    if (!sizes.length) sizes.push(null);
    for (const thickness of sizes) out.push({ name: list[0].material.trim(), thickness, fav: list.some((e) => isFavorite(e, m?.id) && (thick(e) === null || same(thick(e), thickness))) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || (a.thickness ?? 0) - (b.thickness ?? 0));
}

/** The same material with its thickness, when only one can be meant: the one picked already, or the only one there is. */
export function withThickness(mat: JobMaterial, now: JobMaterial | undefined, entries: MaterialEntry[], m: Laser): { mat: JobMaterial; several: boolean } {
  if (mat.thickness !== null) return { mat, several: false };
  if (now && norm(now.name) === norm(mat.name)) return { mat: now, several: false };
  const all = jobMaterials(entries, m).filter((x) => norm(x.name) === norm(mat.name));
  return { mat: all.length === 1 ? { name: all[0].name, thickness: all[0].thickness } : mat, several: all.length > 1 };
}

/** This material's settings for this laser, of any type and thickness. */
export const entriesOf = (mat: JobMaterial, entries: MaterialEntry[], m: Laser) => entries.filter((e) => suitsLaser(e, m) && norm(e.material) === norm(mat.name));

type Asks = Pick<Layer, "mode" | "cut" | "laserSource" | "dither" | "material">;
/** A torch or a knife cuts a Line just as it cuts a Cut. */
const typeFor = (type: LibraryType, m: Laser): LibraryType => (type === "line" && isCutter(m) ? "cut" : type);

/** The settings a layer can take from this material, the best first. A Cut needs its thickness; an engraving saved for
 *  another thickness still fits, after the others. `first`: this one before all others, if it fits. */
export function choicesFor(l: Asks, mat: JobMaterial, entries: MaterialEntry[], m: Laser, first?: string): MaterialEntry[] {
  const choice = modeChoice(l);
  if (choice === "tool" || choice === "inner") return [];
  const type = typeFor(choice, m);
  const rank = (e: MaterialEntry) => [
    e.id === first ? 0 : 1,
    e.id === l.material?.entryId ? 0 : 1, // the one it has already
    type === "image" && (e.settings.dither === "slices") !== (l.dither === "slices") ? 1 : 0, // a 3D slice isn't a photo
    isFavorite(e, m?.id) ? 0 : 1,
    same(thick(e), mat.thickness) ? 0 : thick(e) === null ? 1 : 2,
    (e.settings.laserSource || "") === (l.laserSource || "") ? 0 : 1,
    m && e.machineId === m.id ? 0 : e.model ? 1 : 2,
  ];
  return entriesOf(mat, entries, m)
    .filter((e) => typeFor(libraryType(e), m) === type && (type !== "cut" || mat.thickness === null || thick(e) === null || same(thick(e), mat.thickness)))
    .map((e) => ({ e, r: rank(e) }))
    .sort((a, b) => a.r.reduce((d, x, i) => d || x - b.r[i], 0) || (b.e.updated || "").localeCompare(a.e.updated || ""))
    .map((x) => x.e);
}

/** The setting to put on a layer without asking. None when only the thickness can tell which Cut is right. */
export function bestFor(l: Asks, mat: JobMaterial, entries: MaterialEntry[], m: Laser, first?: string): MaterialEntry | undefined {
  const e = choicesFor(l, mat, entries, m, first)[0];
  if (e && e.id !== first && modeChoice(l) === "cut" && mat.thickness === null && thick(e) !== null) return undefined;
  return e;
}

/** What applying an entry changes on a layer, with the link to it. */
export const entryPatch = (e: MaterialEntry): Partial<Layer> => ({
  ...settingsToApply(e.settings),
  // a cut saved without a kerf offset sets 0: one measured on another material would be wrong here
  ...(libraryType(e) === "cut" ? { kerfOffset: e.settings.kerfOffset ?? 0 } : {}),
  ...modePatch(libraryType(e)),
  material: e.id.startsWith("starter-") ? undefined : { entryId: e.id, label: entryLabel(e) },
});

/** A layer with the material's setting for its type; the same layer when there is none. */
export function withMaterial(l: Layer, mat: JobMaterial | undefined, entries: MaterialEntry[], m: Laser): Layer {
  const e = mat && bestFor(l, mat, entries, m);
  return e ? { ...l, ...entryPatch(e) } : l;
}

/** Every layer and sub-layer with the material's setting for its type. `missing`: the names of those it has none for. A
 *  sub-layer that cleans between slices keeps its own: a cleaning pass isn't an engraving. */
export function materialOnAll(layers: Layer[], mat: JobMaterial, entries: MaterialEntry[], m: Laser, first?: string): { layers: Layer[]; set: number; missing: string[] } {
  let set = 0;
  const missing: string[] = [];
  const one = <T extends Asks & { name: string }>(l: T, name: string): T => {
    if (l.mode === "tool" || l.mode === "inner") return l;
    const e = bestFor(l, mat, entries, m, first);
    if (!e) { missing.push(name); return l; }
    set++;
    return { ...l, ...entryPatch(e) };
  };
  const out = layers.map((l) => {
    const next = one(l, l.name);
    return l.subs ? { ...next, subs: l.subs.map((s) => (s.cleanEvery && canClean(l, s) ? s : one(s, `${l.name} ▸ ${s.name}`))) } : next;
  });
  return { layers: out, set, missing };
}

/** How a layer stands to the design's material: its settings to pick from, the one it has, and whether that was changed since. */
export function materialState(l: Layer, mat: JobMaterial, entries: MaterialEntry[], m: Laser) {
  const choices = choicesFor(l, mat, entries, m);
  const has = choices.find((e) => e.id === l.material?.entryId);
  return { choices, has, changed: !!has && differences(l, has, m).length > 0 };
}

/** What picking another type changes: with a material picked and the layer still as the material had it (or it had nothing for
 *  the old type), the material's setting for the new type too. */
export function typePatch(l: Layer, type: Parameters<typeof modePatch>[0], mat: JobMaterial | undefined, entries: MaterialEntry[], m: Laser): Partial<Layer> {
  const patch = modePatch(type);
  if (!mat || type === "tool" || type === "inner" || l.mode === "tool") return patch;
  const { choices, has, changed } = materialState(l, mat, entries, m);
  if (choices.length && (!has || changed)) return patch;
  const e = bestFor({ ...l, ...patch }, mat, entries, m);
  return e ? { ...patch, ...entryPatch(e), ...patch } : patch;
}
