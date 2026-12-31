// Inner Engraving: a piece of crystal with dots inside it (crates/core/src/crystal.rs). On the design it's an image as big
// as the crystal's base, which shows the dots from above and has them in its file. It's a job of its own, so its page holds
// nothing else that's engraved (the user, 2026-12-31).
import type { Doc, ImageItem, Item, Layer } from "./types";

/** What a crystal is, on its image: the dots themselves are in the image's file */
export interface Crystal {
  shape: "block" | "cylinder" | "sphere";
  /** mm */
  width: number;
  depth: number;
  height: number;
  /** how much the glass bends light */
  index: number;
  dots: number;
  layers: number;
  /** shown dark inside, so the dots of a photo look white in a light theme too */
  dark?: boolean;
}
export type CrystalItem = ImageItem & { crystal: Crystal };

export const isCrystal = (it: Item | undefined | null): it is CrystalItem => it?.kind === "image" && !!it.crystal;
export const crystalOn = (doc: Pick<Doc, "items">): CrystalItem | undefined => doc.items.find(isCrystal);

/** A crystal goes on an Inner Engraving layer, an image on an image layer, and everything else on the others */
export const suits = (it: Item, mode: Layer["mode"]): boolean => (isCrystal(it) ? mode === "inner" : it.kind === "image" ? mode === "image" : mode !== "image" && mode !== "inner");
/** Whether shapes and text can go on it */
export const takesShapes = (l: Pick<Layer, "mode">) => l.mode !== "image" && l.mode !== "inner";

/** What would change where the dots are, or what the image shows, without the dots following */
const FIXED = ["imageId", "skew", "mask", "brightness", "contrast", "gamma", "invert", "blackPoint", "whitePoint", "sharpen"] as const;

/** What a change means for the crystal on the page: the design to have, or why it can't be. The crystal keeps its size, and
 *  nothing joins it but what's on Tool layers. */
export function keepCrystal(before: Doc, doc: Doc): Doc | "alone" | "fixed" {
  if (before.items === doc.items && before.layers === doc.layers) return doc;
  if (!doc.items.some(isCrystal)) return doc;
  const tools = new Set(doc.layers.filter((l) => l.mode === "tool").map((l) => l.id)), had = new Set(before.items.filter((i) => !before.layers.some((l) => l.id === i.layerId && l.mode === "tool")).map((i) => i.id));
  // what was there already (a file made elsewhere) can stay, and be taken off
  const beside = doc.items.filter((i) => !tools.has(i.layerId));
  if (beside.length > 1 && beside.some((i) => !had.has(i.id))) return "alone";
  const was = new Map(before.items.map((i) => [i.id, i]));
  let changed = false;
  const items: Item[] = [];
  for (const it of doc.items) {
    const old = was.get(it.id);
    if (!isCrystal(it) || it === old) { items.push(it); continue; }
    if (isCrystal(old) && old.crystal === it.crystal && FIXED.some((k) => JSON.stringify(old[k]) !== JSON.stringify(it[k]))) return "fixed";
    const { width: w, depth: h } = it.crystal;
    if (Math.abs(it.w - w) < 1e-6 && Math.abs(it.h - h) < 1e-6) { items.push(it); continue; }
    changed = true;
    items.push({ ...it, x: it.x + (it.w - w) / 2, y: it.y + (it.h - h) / 2, w, h });
  }
  return changed ? { ...doc, items } : doc;
}

/** How a new Inner Engraving layer starts (the user's values, 2026-12-31). Its speed is how fast it goes from dot to dot */
export const INNER = { mode: "inner", powerMax: 35, speed: 1200, frequencyKhz: 100, pulseNs: 180, dotTime: 200, passes: 1, airAssist: false } as const satisfies Partial<Layer>;

/** The jobs with a crystal that no laser gets yet (crates/core/src/crystal.rs, NOT_YET) */
export const innerJob = (doc: Pick<Doc, "layers" | "items">) => doc.layers.some((l) => l.enabled && l.mode === "inner" && doc.items.some((i) => i.layerId === l.id));
