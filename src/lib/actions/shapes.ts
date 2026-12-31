// Shape clean-up: break apart, combine, convert to path or to a picture, image masks, join / dedupe, nesting.
import { takesShapes } from "../crystal";
import { heldBack } from "../settle";
import { cameFrom, setByParam } from "../sketch";
import { t } from "../i18n";
import { workArea } from "../workArea";
import { parkParts, placeBox, sheetPlaces } from "../parkParts";
import { zoomBus } from "./menu";
import { fmtLen } from "../units";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type NestOptions, type NestPlacement } from "../api";
import { canBeMask, closedOf, croppedBy, isMask, type Mask, masksOn, neededPart, notMask, shadeOf, shapesOf, toPixels, unmasked, wholeOf, withShapes } from "../mask";
import { breakApartGroups, imageCorners, itemBox, rotateAbout, shapePaths, translate, unionBox } from "../geom";
import { commit, commitWithPages, finishEdit, getState, inBurnOrder, layerFor, makeLayer, newId, nextPageNames, type NestSheets, pickable, selectedItems, setState, toast, updateItems } from "../store";
import { freeLayerColor } from "../layerColors";
import { getPrefs } from "../prefs";
import { cacheImage, imageCache } from "./importing";
import { flattenNodes, nodesOf } from "../bezier";
import type { BBox, CurveNode, Doc, ImageItem, Item, Layer, Path, ShapeSpec, VectorItem } from "../types";
import { autoGroupId, isIn, openAutoGroup, pathTo, pushGroup, putIn, takeOut, unitOf } from "../groups";
import { ungroupSelection, withGroups } from "./arrange";
import { removeOverlappingInDoc } from "../removeOverlaps";

// ---------------------------------------------------------------- break apart / combine / convert

/** A vector item as plain paths: text, barcode, shape and plugin settings dropped. */
export const plain = (it: VectorItem): VectorItem => {
  const { shape: _s, text: _t, barcode: _b, made: _m, geo: _g, ...rest } = it;
  return rest;
};

/** An object of several outlines that isn't text, a barcode, an editable shape or a plugin's: artwork Ungroup can take apart. */
export const isCompound = (it: Item): it is VectorItem => it.kind === "vector" && it.paths.length > 1 && !it.text && !it.barcode && !it.shape && !it.made;

/**
 * Split each selected object into one object per shape (holes stay with the shape they're in). When that splits nothing,
 * the holes come off too, so artwork drawn as one shape full of holes can be taken apart as well (issue 85).
 */
export function breakApart() {
  const st = getState();
  const sel = new Set(st.selection);
  const chosen = st.doc.items.filter((i): i is VectorItem => sel.has(i.id) && i.kind === "vector");
  let pieces = new Map(chosen.map((it) => [it.id, breakApartGroups(it.paths)] as const));
  if (![...pieces.values()].some((g) => g.length > 1)) pieces = new Map(chosen.map((it) => [it.id, it.text ? [it.paths] : it.paths.map((p) => [p])] as const));
  const made: VectorItem[] = [];
  let split = 0;
  const items = st.doc.items.flatMap((it) => {
    const groups = pieces.get(it.id);
    if (!groups || groups.length < 2 || it.kind !== "vector") return [it];
    split++;
    const parts = groups.map((paths, k) => cameFrom({ ...plain(it), id: newId(), name: `${it.name} ${k + 1}`, paths, groupId: undefined, innerGroups: undefined }, [it.id]));
    made.push(...parts);
    return parts;
  });
  if (!split) return toast(t("Nothing to break apart — each selected object is a single outline."));
  if (!commit({ ...st.doc, items }, { selection: made.map((m) => m.id) })) return;
  toast(t("Broke {split} object{s} into {length} pieces.", { split: String(split), s: String(split === 1 ? "" : "s"), length: String(made.length) }));
}

/** Split one path into its individual segments between consecutive nodes (preserving Bézier curve handles). */
export function explodePathToSegments(path: Path): Path[] {
  const ns = nodesOf(path);
  if (ns.length < 2) return [];
  const count = path.closed ? ns.length : ns.length - 1;
  const out: Path[] = [];
  for (let i = 0; i < count; i++) {
    const a = ns[i];
    const b = ns[(i + 1) % ns.length];
    if (!a.out && !b.in) {
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
      out.push({ pts: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }], closed: false });
    } else {
      const pair: CurveNode[] = [
        { x: a.x, y: a.y, ...(a.out ? { out: { x: a.out.x, y: a.out.y } } : {}) },
        { x: b.x, y: b.y, ...(b.in ? { in: { x: b.in.x, y: b.in.y } } : {}) },
      ];
      const pts = flattenNodes(pair, false);
      if (pts.length >= 2) out.push({ pts, nodes: pair, closed: false });
    }
  }
  return out;
}

/** Break every selected vector shape completely into individual line/curve segments between nodes. */
export function breakIntoSegments() {
  const st = getState();
  const sel = new Set(st.selection);
  const chosen = st.doc.items.filter((i): i is VectorItem => sel.has(i.id) && i.kind === "vector");
  if (!chosen.length) return toast(t("Select vector shapes to break into segments."));
  const exploded = new Map<string, Path[]>();
  for (const it of chosen) {
    const segs = it.paths.flatMap(explodePathToSegments);
    const alreadySingle = it.paths.length === 1 && !it.paths[0].closed && segs.length <= 1;
    if (!alreadySingle && segs.length >= 1) exploded.set(it.id, segs);
  }
  if (!exploded.size) return toast(t("The selection is already single line segments."));
  const made: VectorItem[] = [];
  const items = st.doc.items.flatMap((it) => {
    const segs = exploded.get(it.id);
    if (!segs || it.kind !== "vector") return [it];
    const parts: VectorItem[] = segs.map((seg, k) => cameFrom({ ...plain(it), id: newId(), name: `${it.name} ${k + 1}`, paths: [seg], groupId: undefined, innerGroups: undefined }, [it.id]));
    made.push(...parts);
    return parts;
  });
  if (!commit({ ...st.doc, items }, { selection: made.map((m) => m.id) })) return;
  toast(t("Broke into {n} line segments.", { n: String(made.length) }));
}

/** Ungroup: one level at a time. Artwork that came in as one object, with no group to undo, is broken apart instead, as
 *  an imported drawing looks like a group to whoever opened it (issue 85). */
export function ungroupOrBreakApart() {
  const items = selectedItems();
  if (items.length && !items.some((i) => unitOf(i)) && items.some(isCompound)) return breakApart();
  ungroupSelection();
}

/** Merge the selected vector objects into one (on the first one's layer), so inner shapes act as holes. */
export function combineSelection() {
  const st = getState();
  const chosen = st.doc.items.filter((i): i is VectorItem => st.selection.includes(i.id) && i.kind === "vector");
  if (chosen.length < 2) return toast(t("Select two or more vector objects to combine."));
  const first = chosen[0];
  const combined: VectorItem = cameFrom({ ...plain(first), id: newId(), name: `${first.name} + ${chosen.length - 1}`, paths: chosen.flatMap((c) => c.paths), groupId: undefined, innerGroups: undefined }, chosen.map((c) => c.id));
  const ids = new Set(chosen.map((c) => c.id));
  // the combined object takes the first one's place in the stacking order
  const items = st.doc.items.flatMap((it) => (it.id === first.id ? [combined] : ids.has(it.id) ? [] : [it]));
  if (!commit({ ...st.doc, items }, { selection: [combined.id] })) return;
  toast(t("Combined {length} objects.", { length: String(chosen.length) }));
}

/** Text, barcodes and editable shapes become plain outlines (node-editable). */
export function convertToPath() {
  const st = getState();
  const sel = new Set(st.selection);
  let n = 0;
  const items = st.doc.items.map((it) => {
    if (!sel.has(it.id) || it.kind !== "vector" || !(it.shape || it.text || it.barcode || it.made || it.geo)) return it;
    n++;
    return plain(it);
  });
  if (!n) return toast(t("The selection is already plain paths."));
  commit({ ...st.doc, items });
  toast(t("Converted {n} object{s} to paths — they can be node-edited now, but no longer edited as text / shapes.", { n: String(n), s: String(n === 1 ? "" : "s") }));
}

/**
 * Convert to Bitmap: the selected shapes and text become one picture, in the same place, on an Image
 * layer, drawn at the Preferences picture resolution. Shapes on line layers come out as outlines (one
 * beam wide), everything else filled.
 */
export async function convertToBitmap() {
  const st = getState();
  if (heldBack(st.selection)) return;
  const vecs = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!vecs.length) return toast(t("Select shapes or text to turn into an image."), "error");
  const b = unionBox(vecs);
  if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return;
  const pad = 0.5; // mm of white round the edge, so outlines aren't cut off
  let pxPerMm = getPrefs().imageDpi / 25.4;
  const wMm = b.maxX - b.minX + 2 * pad, hMm = b.maxY - b.minY + 2 * pad;
  pxPerMm = Math.min(pxPerMm, 8000 / wMm, 8000 / hMm); // keep the picture a sensible size
  const W = Math.max(1, Math.round(wMm * pxPerMm)), H = Math.max(1, Math.round(hMm * pxPerMm));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  if (!g) return;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, W, H);
  g.fillStyle = g.strokeStyle = "#000";
  g.lineJoin = g.lineCap = "round";
  g.lineWidth = Math.max(1, (st.machine?.spot ?? 0.1) * pxPerMm);
  const px = (x: number, y: number): [number, number] => [(x - b.minX + pad) * pxPerMm, (y - b.minY + pad) * pxPerMm];
  for (const it of vecs) {
    const outline = st.doc.layers.find((l) => l.id === it.layerId)?.mode === "line";
    const shapes = new Path2D();
    for (const p of it.paths) {
      if (p.pts.length < 2) continue;
      const one = new Path2D();
      p.pts.forEach((q, i) => (i ? one.lineTo(...px(q.x, q.y)) : one.moveTo(...px(q.x, q.y))));
      if (p.closed) one.closePath();
      if (p.closed && !outline) shapes.addPath(one);
      else g.stroke(one);
    }
    g.fill(shapes, "evenodd");
  }
  const dataUrl = c.toDataURL("image/png");
  try {
    const info = await api.importImage(dataUrl.slice(dataUrl.indexOf(",") + 1));
    await cacheImage(info.id, dataUrl);
    finishEdit(st, vecs, () => {
      const img: ImageItem = {
        kind: "image", id: newId(), layerId: layerFor("image"), name: vecs.length === 1 ? `${vecs[0].name} (picture)` : "Picture",
        imageId: info.id, x: b.minX - pad, y: b.minY - pad, w: W / pxPerMm, h: H / pxPerMm,
        brightness: 0, contrast: 0, gamma: 1, invert: false,
      };
      const gone = new Set(vecs.map((v) => v.id));
      const doc = getState().doc;
      const at = doc.items.findIndex((i) => gone.has(i.id));
      const items = doc.items.filter((i) => !gone.has(i.id));
      items.splice(Math.max(0, Math.min(at, items.length)), 0, img);
      commit({ ...doc, items }, { selection: [img.id] });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

// ---------------------------------------------------------------- image masks

/** The selected shapes become masks, to be put on a picture (the user, 2026-12-30). */
export function makeMask() {
  const ids = selectedItems().filter(canBeMask).map((i) => i.id);
  if (!ids.length) return toast(t("Select a closed shape first."), "error");
  updateItems(ids, (it) => ({ ...it, maskShade: 0 }) as Item);
  setState({ selection: ids });
}

const onScreen = (doc: Doc) => { const hidden = new Set(doc.layers.filter((l) => l.hidden).map((l) => l.id)); return inBurnOrder(doc).filter((i) => !hidden.has(i.layerId)); };
/** The pictures with masks on them, each with its masks, that the selection is about: the picture or one of the masks. */
export function masksToApply(): { pic: ImageItem; masks: Mask[] }[] {
  const { doc, selection } = getState();
  if (!selection.length) return [];
  const sel = new Set(selection), by = new Map(doc.items.map((i) => [i.id, i]));
  return [...masksOn(onScreen(doc))].map(([id, masks]) => ({ pic: by.get(id) as ImageItem, masks })).filter(({ pic, masks }) => sel.has(pic.id) || masks.some((m) => sel.has(m.id)));
}
export const canApplyMask = () => toApply().length > 0 || masksToApply().length > 0;

/** Cut the pictures to the masks on them, faded where a mask is gray: what's left is a picture that fits in the mask. The
 *  masks leave the design; Edit Mask and Remove Mask bring them back with the whole picture (the user, 2026-12-30). */
export async function applyMask() {
  if (toApply().length) return keepCrop();
  const on = masksToApply();
  if (!on.length) return toast(selectedItems().some(isMask) ? t("Drag the mask onto an image first.") : t("Turn a shape into a mask with Make Mask, and put it on the image."), "error");
  const masks = on.flatMap((o) => o.masks);
  await cropPictures(on.map((o) => o.pic), on.map((o) => ({ ...o.pic, mask: o.masks.flatMap((m) => closedOf(m.paths)), maskBy: o.masks.map((m) => m.id) })), masks);
}

/** What Apply Mask works on in designs from PiLight 1.4: the pictures whose crop follows a shape, or else selected ones with a crop of their own that
 *  still have the rest of the picture round it (applied by 1.4, or the shape was deleted). */
export function toApply(): ImageItem[] {
  const { doc, selection } = getState(), follow = croppedBy(doc.items, selection);
  return follow.length ? follow : selectedItems().filter((i): i is ImageItem => i.kind === "image" && !!i.mask?.length && !!partOf(i));
}
const partOf = (it: ImageItem) => {
  const el = imageCache.get(it.imageId)?.el;
  return el?.complete && el.naturalWidth ? neededPart(it, el.naturalWidth, el.naturalHeight) : null;
};

export async function keepCrop() {
  const pics = toApply(), by = new Set(pics.flatMap((p) => p.maskBy ?? []));
  if (pics.length) await cropPictures(pics, pics, getState().doc.items.filter((i): i is VectorItem => i.kind === "vector" && by.has(i.id)));
}

/** The pictures `was` become `pics`, the same ones with a crop: they're cut down to it, so nothing of the old edges is left
 *  (PiLight#229), and the whole one is kept for Remove Mask. The outline stays with the picture, for a clean edge that isn't
 *  a rectangle. The shapes they're cropped to are kept with them. */
async function cropPictures(was: ImageItem[], pics: ImageItem[], shapes: VectorItem[]): Promise<boolean> {
  const st = getState();
  const cut = new Map<string, Partial<ImageItem>>();
  try {
    for (const it of pics) {
      const { dataUrl, el } = imageCache.get(it.imageId) ?? {};
      const loaded = dataUrl && el?.complete && el.naturalWidth;
      if (!loaded && !shapes.some(isMask)) continue; // a crop from 1.4 stays as it is without its picture
      if (!loaded) throw new Error(t("The image is still loading. Try again in a moment."));
      const W = el.naturalWidth, H = el.naturalHeight, gray = shapes.filter(isMask).filter((m) => it.maskBy?.includes(m.id) && shadeOf(m) > 0);
      const part = neededPart(it, W, H) ?? (gray.length ? { x: 0, y: 0, w: W, h: H, place: { x: it.x, y: it.y, w: it.w, h: it.h } } : null);
      if (!part) continue;
      const c = document.createElement("canvas"), x = c.getContext("2d")!, at = toPixels(it, W, H);
      c.width = part.w; c.height = part.h;
      x.drawImage(el, part.x, part.y, part.w, part.h, 0, 0, part.w, part.h);
      // a gray mask fades the picture to what isn't engraved; what's see-through stays that
      x.globalCompositeOperation = "source-atop";
      x.fillStyle = it.invert ? "#000" : "#fff";
      for (const m of gray) {
        x.globalAlpha = shadeOf(m);
        x.beginPath();
        for (const p of closedOf(m.paths)) {
          p.pts.map(at).forEach((q, i) => (i ? x.lineTo(q.x - part.x, q.y - part.y) : x.moveTo(q.x - part.x, q.y - part.y)));
          x.closePath();
        }
        x.fill("evenodd");
      }
      // photos stay JPEG (smaller projects); anything that may be transparent stays PNG
      const url = /^data:image\/jpe?g/i.test(dataUrl) ? c.toDataURL("image/jpeg", 0.95) : c.toDataURL("image/png");
      if (!url.startsWith("data:image/")) continue;
      const info = await api.importImage(url.slice(url.indexOf(",") + 1));
      await cacheImage(info.id, url);
      cut.set(it.id, { imageId: info.id, ...part.place, whole: wholeOf(it, part, W, H) });
    }
  } catch (e) {
    toast(String(e), "error");
    return false;
  }
  const gone = new Set(shapes.map((s) => s.id));
  // of several pictures, each keeps its own shapes
  const by = new Map(pics.map((p) => [p.id, withShapes(cropTo(p, cut.get(p.id)), shapes.filter((s) => !p.maskBy || p.maskBy.includes(s.id)))]));
  const put = () => {
    const { doc } = getState();
    commit({ ...doc, items: doc.items.flatMap((it) => (gone.has(it.id) ? [] : [by.get(it.id) ?? it])) }, { selection: [...by.keys()] });
  };
  if (cut.size) return finishEdit(st, [...was, ...shapes], put);
  put();
  return true;
}
/** A plugin's record of the picture it changed is for the whole one, so it goes with the rest of the picture. */
const cropTo = (it: ImageItem, to?: Partial<ImageItem>): ImageItem => {
  const { made, ...rest } = uncropped(it);
  return to ? { ...rest, ...to } : made ? { ...rest, made } : rest;
};
const uncropped = ({ maskBy: _b, ...rest }: ImageItem): ImageItem => rest;

/** The whole pictures again, with the masks that cut them; `then` says what becomes of those. */
function uncut(ids: string[], then: (shape: VectorItem) => VectorItem) {
  const { doc } = getState(), of = new Set(ids), used = new Set(doc.items.map((i) => i.id)), layers = new Set(doc.layers.map((l) => l.id));
  // a layer that's gone: the first one shapes can go on
  const other = (doc.layers.find(takesShapes) ?? doc.layers[0])?.id, back: string[] = [];
  const items = doc.items.flatMap((it): Item[] => {
    if (!of.has(it.id)) return [it];
    if (it.kind !== "image") return [isMask(it) ? notMask(it) : it];
    const shapes = shapesOf(it).map((s) => {
      const id = used.has(s.id) ? newId() : s.id; // a copy of the picture brings masks of its own
      used.add(id); back.push(id);
      return then({ ...s, id, layerId: layers.has(s.layerId) ? s.layerId : other });
    });
    return [unmasked(it, (id) => imageCache.has(id)), ...shapes];
  });
  return { doc: { ...doc, items }, back };
}

/** Pictures are whole again, and masks are ordinary shapes again. */
export const removeMask = (ids: string[]) => void commit(uncut(ids, notMask).doc);

/** What Remove Mask works on: the selected masks and masked pictures. */
export const masksToRemove = (): string[] => {
  const { doc, selection } = getState(), old = croppedBy(doc.items, selection).map((p) => p.id);
  return old.length ? old : selectedItems().filter((i) => isMask(i) || (i.kind === "image" && !!i.mask?.length)).map((i) => i.id);
};

/** Back to before Apply Mask, with the masks selected, to change them and apply them again. */
export const canEditMask = (it: Item | undefined): it is ImageItem => it?.kind === "image" && !it.maskBy?.length && shapesOf(it).length > 0;
export function editMask(id: string) {
  const { doc, back } = uncut([id], (s) => ({ ...s, maskShade: s.maskShade ?? 0 }));
  if (back.length) commit(doc, { selection: back });
}

// ---------------------------------------------------------------- clean-up

/**
 * Auto-join / delete duplicates on the selected vector shapes (everything, if
 * nothing is selected, except on locked and hidden layers). Shapes are combined per layer, so lines from
 * different objects can be joined or de-duplicated against each other.
 */
export async function cleanUp(op: "join" | "dedupe", tolerance = op === "join" ? 0.1 : 0.05) {
  const st = getState();
  const ids = st.selection.length ? withGroups(st.selection, st.doc.items) : st.doc.items.filter((i) => pickable(i, st.doc) && (!st.inGroup || isIn(i, st.inGroup))).map((i) => i.id);
  // shapes a parameter holds stay as they are, unless they're chosen: then only what it sets has to stay
  const held = st.selection.length ? new Set<string>() : setByParam(st.doc.items);
  const vectors = st.doc.items.filter((i): i is VectorItem => ids.includes(i.id) && i.kind === "vector" && !i.barcode && !held.has(i.id));
  if (!vectors.length) return toast(t("Select the vector shapes to clean up."), "error");
  const byLayer = new Map<string, VectorItem[]>();
  for (const v of vectors) byLayer.set(v.layerId, [...(byLayer.get(v.layerId) ?? []), v]);
  let before = 0, after = 0, openBefore = 0, openAfter = 0, dups = 0, overlap = 0;
  const replace = new Map<string, VectorItem | null>();
  try {
    for (const [layerId, items] of byLayer) {
      const [paths, r] = await api.cleanPaths(items.flatMap((i) => i.paths), op, tolerance);
      before += r.pathsBefore; after += r.pathsAfter; openBefore += r.openBefore; openAfter += r.openAfter;
      dups += r.duplicatesRemoved; overlap += r.overlapMm;
      const unchanged = op === "dedupe" && r.duplicatesRemoved === 0 && r.overlapMm === 0;
      if (unchanged || (op === "join" && r.pathsAfter === r.pathsBefore && r.openAfter === r.openBefore)) continue;
      // one shape per layer from here on (editable text / shape settings no longer apply)
      const first = items[0];
      const { shape: _s, text: _t, made: _m, ...rest } = first;
      replace.set(first.id, cameFrom({ ...rest, layerId, paths, name: items.length > 1 ? `${first.name} (cleaned)` : first.name }, items.map((i) => i.id)));
      for (const it of items.slice(1)) replace.set(it.id, null);
    }
  } catch (e) {
    return toast(t("Clean-up failed: {e}", { e: String(e) }), "error");
  }
  if (replace.size) {
    let kept = true;
    const done = finishEdit(st, vectors.filter((v) => replace.has(v.id)), () => {
      const doc = getState().doc;
      const items = doc.items.flatMap((it) => (replace.has(it.id) ? (replace.get(it.id) ? [replace.get(it.id)!] : []) : [it]));
      kept = commit({ ...doc, items }, { selection: [...replace.entries()].filter(([, v]) => v).map(([k]) => k) });
    });
    if (!done || !kept) return;
  }
  if (op === "join") {
    toast(replace.size ? t("Joined {before} paths into {after} · open ends {openBefore} → {openAfter}{v}.", { before: String(before), after: String(after), openBefore: String(openBefore), openAfter: String(openAfter), v: String(openAfter ? (" " + t("(some don't meet within") + " ") + fmtLen(tolerance, getState().units) + ")" : "") }) : (t("Nothing to join — the ends don't meet within") + " ") + fmtLen(tolerance, getState().units) + ".");
  } else {
    toast(replace.size ? t("Removed {dups} duplicate path{s} and {overlap} of overlapping line.", { dups: String(dups), s: String(dups === 1 ? "" : "s"), overlap: String(fmtLen(overlap, getState().units)) }) : t("No duplicates or overlapping lines found."));
  }
}

let lastOverlapTol = 0.05;
/**
 * Remove Overlapping Lines (common-line cutting): trims full and partial collinear overlaps
 * on Cut/Line layers while preserving each piece as its own object and leaving Fill layers closed.
 */
export function removeOverlaps(tolerance = lastOverlapTol) {
  lastOverlapTol = tolerance;
  const st = getState();
  const ids = st.selection.length ? withGroups(st.selection, st.doc.items) : [];
  const res = removeOverlappingInDoc(st.doc, ids, tolerance, st.inGroup, setByParam(st.doc.items));
  if ("error" in res) return toast(res.error, "error");
  const { report } = res;
  if (!report.segmentsRemoved) {
    return toast(t("No overlapping lines found within {tol}.", { tol: fmtLen(tolerance, st.units) }));
  }
  if (!commit(res.doc, { selection: res.selection })) return;
  toast(t("Removed {n} overlapping segment{s} (saved {len} of cutting).", {
    n: String(report.segmentsRemoved),
    s: report.segmentsRemoved === 1 ? "" : "s",
    len: fmtLen(report.overlapMm, st.units),
  }));
}

// ---------------------------------------------------------------- nesting

/** Only these (the user, 2026-12-14: choices of sheet, margin and turning were "too complex"). */
export interface NestSettings {
  /** how parts may turn to make the smallest rectangle: any angle, 90° steps, or not at all */
  style: "any" | "right" | "keep";
  /** gap between parts, mm */
  margin: number;
  /** from the parts to the edges of the work area or the piece of material, mm (the user, 2026-12-18: a margin of its
   *  own; left out, the part margin) */
  pageMargin?: number;
  /** put the nested parts in one group */
  group: boolean;
  /** pack into the whole work area, or a piece of material this size (the user, 2026-12-15) */
  into: "area" | "piece";
  /** the piece of material, mm */
  pieceW: number;
  pieceH: number;
  /** parts that don't fit go onto new pages, as many as it takes (the user, 2026-12-18); off: beside the work area */
  pages?: boolean;
}

const NEST_KEY = "pilight.nesting";
export function nestSettings(): NestSettings {
  const d: NestSettings = { style: "any", margin: 2, group: true, into: "area", pieceW: 300, pieceH: 300, pages: false };
  try {
    const s: NestSettings = { ...d, ...JSON.parse(localStorage.getItem(NEST_KEY) ?? "{}") };
    return { ...s, pageMargin: s.pageMargin ?? s.margin };
  } catch {
    return { ...d, pageMargin: d.margin };
  }
}
export function saveNestSettings(s: NestSettings) {
  try {
    localStorage.setItem(NEST_KEY, JSON.stringify(s));
  } catch {
    /* settings just won't be remembered */
  }
}

/** Find or create a visible, unlocked Tool layer named "Material" for custom-size nesting boundaries. */
function ensureMaterialLayer(layers: Layer[]): { layers: Layer[]; layerId: string } {
  const name = t("Material");
  const existing = layers.find((l) => l.mode === "tool" && l.name === name && !l.hidden && !l.locked);
  if (existing) return { layers, layerId: existing.id };
  const nl = makeLayer(layers.length, { name, mode: "tool", color: freeLayerColor(layers) });
  return { layers: [...layers, nl], layerId: nl.id };
}

/** The rectangles nesting drew round pieces of material whose parts are all among `ids`: nesting those again draws new
 *  ones. A piece with other parts on it stays. */
function emptiedSheets(doc: Doc, ids: Set<string>): VectorItem[] {
  const holds = (b: BBox, it: Item) => {
    const c = itemBox(it), x = (c.minX + c.maxX) / 2, y = (c.minY + c.maxY) / 2;
    return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
  };
  const rest = doc.items.filter((i) => !isMaterialRect(i, doc.layers));
  return doc.items.filter((i): i is VectorItem => {
    if (!isMaterialRect(i, doc.layers)) return false;
    const on = rest.filter((it) => holds(itemBox(i), it));
    return on.length > 0 && on.every((it) => ids.has(it.id));
  });
}
/** A piece of material's outline, not a part to nest. */
const isMaterialRect = (it: Item, layers: Layer[]) =>
  it.kind === "vector" && it.shape?.type === "rect" && it.name === t("Material") && layers.some((l) => l.id === it.layerId && l.mode === "tool" && l.name === it.name);

/** Editable rectangle matching a nested custom-size material sheet. */
function materialRect(box: BBox, layerId: string): VectorItem {
  const shape: ShapeSpec = {
    type: "rect",
    x: box.minX,
    y: box.minY,
    w: box.maxX - box.minX,
    h: box.maxY - box.minY,
    radius: 0,
    sides: 4,
    inner: 0.5,
  };
  return {
    kind: "vector",
    id: newId(),
    layerId,
    name: t("Material"),
    paths: shapePaths(shape),
    shape,
  };
}

/**
 * Pack the selected parts (everything, if nothing is selected, except on locked and hidden layers) into the smallest rectangle, which stays about
 * where they were, inside the work area.
 * A group nests as one part, but a group an array or nesting made is opened first. Parts that don't fit are lined up beside the
 * work area, where they aren't burned (the user, 2026-12-14), or with `pages` nested on new pages after this one; when
 * nothing fits at all, nothing moves.
 */
export async function nestSelection(s: NestSettings = nestSettings()) {
  // what the panel is showing already
  const ready = shownPack && packKey(s) === shownPack.key && getState().doc === shownPack.start.doc && getState().selection === shownPack.start.selection ? shownPack : null;
  shownPack = null;
  const done = ready ? null : packingShown();
  try {
    const r = ready ?? (await packOnce(s, true));
    if (!r) return toast(t("Nothing to nest — add some parts first."), "error");
    const { moved } = r;
    const on = new Map([...r.pages].flatMap((pg) => [...pg.items]));
    if (s.group) for (const ids of r.groups) {
      if (ids.length < 2) continue;
      const gid = autoGroupId();
      for (const id of ids.flat()) {
        const m = moved.has(id) ? moved : on;
        m.set(id, pushGroup(m.get(id)!, gid));
      }
    }
    // nested inside a group being edited: what stays on this page stays in that group
    const path = pathTo(r.start.doc.items, r.start.inGroup);
    for (const [id, it] of moved) moved.set(id, putIn(it, path));
    const put = () => {
      const st = getState(), doc = st.doc;
      let layers = doc.layers;
      let matLayerId: string | null = null;
      if (s.into === "piece" && r.placed > 0 && r.piece) {
        const mat = ensureMaterialLayer(layers);
        layers = mat.layers;
        matLayerId = mat.layerId;
      }
      const old = new Set(r.placed ? emptiedSheets(doc, new Set(r.used.map((i) => i.id))).map((i) => i.id) : []);
      const selection = st.selection.filter((id) => !on.has(id) && !old.has(id));
      const movedItems = doc.items.filter((it) => !on.has(it.id) && !old.has(it.id)).map((it) => moved.get(it.id) ?? it);
      const items = matLayerId && r.piece ? [materialRect(r.piece, matLayerId), ...movedItems] : movedItems;
      if (!r.pages.length) return commit({ ...doc, layers, items }, { selection });
      const names = nextPageNames(r.pages.length);
      // each new page has this one's layers and settings, and its objects in the order they had here
      const pages = r.pages.map((pg, i) => {
        const pgItems = doc.items.flatMap((it) => (pg.items.has(it.id) ? [on.get(it.id)!] : []));
        const withMat = matLayerId && pg.piece && pgItems.length ? [materialRect(pg.piece, matLayerId), ...pgItems] : pgItems;
        return { name: names[i], doc: { layers: structuredClone(layers), items: withMat } };
      });
      commitWithPages({ ...doc, layers, items }, pages, { selection });
    };
    if (moved.size && !finishEdit(r.start, r.used, put)) return;
    const placed = r.placed, missed = r.total - placed, pages = r.pages.length + 1;
    // leftovers out of sight would look lost: zoom out to them
    if (moved.size && missed && getState().tabId === r.start.tabId) zoomBus.forEach((f) => f("parked"));
    const theirs = { placed: String(placed), total: String(r.total), missed: String(missed), v: String(missed === 1 ? "it's" : "they're") };
    toast(!placed ? t("None of the parts fit, so nothing was moved.")
      : missed ? (pages > 1 ? t("Nested {placed} of {total} parts on {pages} pages. {missed} didn't fit: {v} to the right of the work area and won't be burned.", { ...theirs, pages }) : t("Nested {placed} of {total} parts. {missed} didn't fit: {v} to the right of the work area and won't be burned.", theirs))
        : pages > 2 ? t("Nested {placed} parts on {pages} pages: this one and {n} new ones after it.", { placed, pages, n: pages - 1 })
          : pages === 2 ? t("Nested {placed} parts on 2 pages: this one and a new one after it.", { placed })
            : t("Nested {placed} part{s}.", { placed: String(placed), s: String(placed === 1 ? "" : "s") }), missed ? "error" : "info");
  } catch (e) {
    toast(t("Nesting failed: {e}", { e: String(e) }), "error");
  } finally {
    done?.();
  }
}

/** One page's worth of a packing: the parts it was given (numbers in the list of parts) and the packer's answer. */
interface Sheet {
  which: number[];
  res: (NestPlacement | null)[];
}
/** The parts a sheet had no room for. */
const leftOver = (x: Sheet) => x.which.filter((_, i) => !x.res[i]);
/** More pages than this aren't added: what's left then goes beside the work area. */
const MAX_PAGES = 100;

/** A packing worked out, not yet in the design. */
interface Pack {
  start: ReturnType<typeof getState>;
  /** the objects it was worked out from, as they are in the design */
  used: Item[];
  /** where each goes on this page, by id (empty when nothing fits) */
  moved: Map<string, Item>;
  /** the pages to add: what goes on each, by id, and the piece of material there */
  pages: { items: Map<string, Item>; piece: BBox | null }[];
  /** the parts that fit on each page, this one first: their objects' ids */
  groups: string[][][];
  /** how many parts fit, and how many there are */
  placed: number;
  total: number;
  /** the piece of material they were packed into, where it lies on the work area */
  piece: BBox | null;
  /** the rectangle the parts on the last page take up, mm² */
  size: number;
  /** what the packer answered, page by page */
  sheets: Sheet[];
  /** what to ask the packer for these parts, to look for something better */
  ask: (which: number[]) => { parts: Path[][]; options: NestOptions };
  /** pack these parts onto as many further pages as they take (none, unless the settings say so) */
  fill: (which: number[], before: number) => Promise<Sheet[]>;
  /** the same for other answers from the packer */
  as: (sheets: Sheet[]) => Pack;
  /** before any improving */
  quick: { size: number; placed: number; pages: number };
}
/** What the panel shows now: OK puts in exactly that. */
let shownPack: (Pack & { key: string }) | null = null;
let packSeq = 0;
const packKey = (s: NestSettings) => JSON.stringify([s.style, s.margin, s.pageMargin ?? s.margin, workArea(getState().machine), s.into, s.pieceW, s.pieceH, !!s.pages]);

/** Where the parts are packed: the work area, or the piece of material (no bigger than the work area). */
function nestRegion(s: NestSettings, area: { w: number; h: number }) {
  return s.into === "piece" ? { w: Math.min(Math.max(0, s.pieceW), area.w), h: Math.min(Math.max(0, s.pieceH), area.h) } : area;
}

/** Show "Packing the parts…" on the canvas until the returned function is called (any number at once). */
const packings = new Set<object>();
function packingShown() {
  const one = {};
  packings.add(one);
  setState({ packing: true });
  return () => {
    if (packings.delete(one) && !packings.size) setState({ packing: false });
  };
}
/** The panel's, so closing it ends it. */
let previewing: (() => void) | null = null;

/** The packing being worked out: OK pressed meanwhile waits for it rather than starting over. `keep`: OK wants it, so it
 *  goes on when the panel closes; otherwise it ends at the next page once the panel asks for something else (`seq`). */
interface Running { key: string; doc: unknown; selection: unknown; seq: number; keep: boolean; r: Promise<Pack | null> }
let running: Running | null = null;
function packOnce(s: NestSettings, keep = false): Promise<Pack | null> {
  const { doc, selection } = getState(), key = packKey(s);
  if (running?.key === key && running.doc === doc && running.selection === selection) {
    running.seq = packSeq;
    running.keep ||= keep;
    return running.r;
  }
  const mine: Running = { key, doc, selection, seq: packSeq, keep, r: Promise.resolve(null) };
  let shown = Date.now();
  mine.r = pack(s, (p, page) => {
    if (!mine.keep && mine.seq !== packSeq) return false;
    if (getState().packing) setState({ packing: page });
    // slow ones show the pages filled so far (not the first alone in place of an older result: the view would jump)
    const st = getState();
    if (!mine.keep && st.doc === doc && st.selection === selection && Date.now() - shown > 250 && (page > 2 || !st.nestPreview)) {
      shown = Date.now();
      setState({ nestPreview: previewOf(p) });
    }
    return true;
  });
  running = mine;
  const over = () => { if (running === mine) running = null; };
  mine.r.then(over, over);
  return mine.r;
}

/** How many parts fit, on how many pages. */
export interface NestFit {
  placed: number;
  total: number;
  pages: number;
}

/** Show on the design how the parts would pack, while the nest panel is open. Returns how many fit, or null if a newer
 *  one was asked for meanwhile. */
export async function previewNest(s: NestSettings): Promise<NestFit | null> {
  stopImproving();
  const seq = ++packSeq;
  const key = packKey(s);
  previewing?.();
  const done = (previewing = packingShown());
  const r = await packOnce(s).catch(() => null);
  done();
  if (seq !== packSeq) return null;
  const st = getState();
  const now = r && st.doc === r.start.doc && st.selection === r.start.selection;
  showPack(now ? { ...r, key } : null);
  return now ? { placed: r.placed, total: r.total, pages: r.sheets.length } : { placed: 0, total: 0, pages: 1 };
}

function showPack(p: (Pack & { key: string }) | null) {
  shownPack = p;
  setState({ nestPreview: p && (p.moved.size || p.piece) ? previewOf(p) : null });
}

/** What the canvas draws: this page, and the pages to add beside it. */
function previewOf(p: Pack): NonNullable<ReturnType<typeof getState>["nestPreview"]> {
  const of = p.start.doc.items;
  const seen = new Set(p.groups.flat(2));
  const waiting = new Set(p.placed ? p.used.filter((i) => !seen.has(i.id) && !p.moved.has(i.id)).map((i) => i.id) : []);
  if (!p.pages.length) return { of, items: p.moved, piece: p.piece, waiting };
  const area = workArea(p.start.machine);
  const items = new Map(p.moved);
  const on = new Set(p.pages.flatMap((pg) => [...pg.items.keys()]));
  // clear of what lies beside the work area on this page
  const here = unionBox(of.filter((i) => !on.has(i.id)).map((i) => p.moved.get(i.id) ?? i));
  const places = sheetPlaces(p.pages.length, area, here?.maxX ?? 0);
  const names = nextPageNames(p.pages.length);
  const frames: NestSheets["frames"] = p.pages.map((pg, i) => {
    const at = places.at[i];
    for (const [id, it] of pg.items) items.set(id, translate(it, at.x, at.y));
    return { ...at, name: names[i], piece: pg.piece };
  });
  return { of, items, piece: p.piece, sheets: { frames, w: places.w, h: places.h }, waiting };
}

/** How an ongoing search for a tighter layout is doing, against the quick one. */
export interface NestGain extends NestFit {
  going: boolean;
  /** how much smaller the rectangle is (on the last page, if there are more), % */
  smaller: number;
  /** how many more parts fit */
  more: number;
  /** how many fewer pages it takes */
  fewer: number;
}
/** The search going on, and the number of its present run (one per page). */
let improving: { run: number } | null = null;
let lastRun = 0;
/** It ends by itself after this long without anything better, ms; with more pages, it goes on to the next one sooner. */
const NEST_PATIENCE = 60_000, PAGE_PATIENCE = 20_000;

/** With a page fuller than it was and those after it packed anew: better, unless it costs a part or a page. Full early
 *  pages count for more than a small last one: the user may stop after any of them (the user, 2026-12-18). */
const keepsUp = (a: Pack, b: Pack) => a.placed >= b.placed && a.sheets.length <= b.sheets.length;

/**
 * Look for a tighter layout than the one the panel shows, and show each better one, until stopped (PiLight#32). OK puts
 * in the one shown. With more pages, each is searched in turn; when more fits on one, those after it are packed anew.
 */
export async function improveNest(onGain: (g: NestGain) => void) {
  const first = shownPack;
  if (!first || improving) return;
  const me = (improving = { run: 0 });
  const { quick } = first;
  const gainOf = (p: Pack, going: boolean): NestGain => ({
    going, smaller: p.sheets.length === quick.pages ? Math.max(0, (1 - p.size / quick.size) * 100) : 0, more: p.placed - quick.placed, fewer: quick.pages - p.sheets.length,
    placed: p.placed, total: p.total, pages: p.sheets.length,
  });
  let best: Pack = first;
  onGain(gainOf(best, true));
  const current = () => {
    const st = getState();
    return improving === me && st.doc === first.start.doc && st.selection === first.start.selection;
  };
  const show = (p: Pack) => {
    best = { ...p, quick };
    showPack({ ...best, key: first.key });
    onGain(gainOf(best, true));
  };
  let timer = 0;
  try {
    for (let k = 0; k < best.sheets.length && improving === me; k++) {
      const run = (me.run = lastRun = Math.max(lastRun + 1, Date.now()));
      const wait = () => {
        clearTimeout(timer);
        timer = setTimeout(() => api.nestStop(run).catch(() => {}), best.sheets.length > 1 ? PAGE_PATIENCE : NEST_PATIENCE) as unknown as number;
      };
      wait();
      const sheet = best.sheets[k];
      const { parts, options } = best.ask(sheet.which);
      // more parts on this page: the pages after it are packed anew, for the newest such layout only
      let next: Sheet | null = null;
      let repacking: Promise<void> | null = null;
      const repack = async () => {
        while (next && current()) {
          const x: Sheet = next;
          next = null;
          const p = best.as([...best.sheets.slice(0, k), x, ...(await best.fill(leftOver(x), k + 1))]);
          if (current() && keepsUp(p, best)) { show(p); wait(); }
        }
        repacking = null;
      };
      await api.nestImprove(parts, options, sheet.res, run, (res) => {
        if (!current() || me.run !== run) return;
        const x: Sheet = { which: sheet.which, res };
        const last = k === best.sheets.length - 1;
        if (String(leftOver(x)) === String(leftOver(best.sheets[k])) || (last && !leftOver(x).length)) {
          show(best.as(best.sheets.map((o, i) => (i === k ? x : o))));
          if (last) wait();
        } else {
          next = x;
          repacking ??= repack();
        }
      });
      await repacking;
    }
  } catch (e) {
    toast(t("Nesting failed: {e}", { e: String(e) }), "error");
  } finally {
    clearTimeout(timer);
    if (improving === me) improving = null;
    onGain(gainOf(best, false));
  }
}

export function stopImproving() {
  if (improving) api.nestStop(improving.run).catch(() => {});
  improving = null;
}

export function clearNestPreview() {
  stopImproving();
  packSeq++;
  shownPack = null;
  previewing?.();
  if (getState().nestPreview) setState({ nestPreview: null });
}

/** `go`: told before each further page (its number) how it stands; false ends it. */
async function pack(s: NestSettings, go: (p: Pack, page: number) => boolean): Promise<Pack | null> {
  const st = getState();
  const m = st.machine;
  const all = st.selection.length === 0;
  const chosen = new Set(all ? st.doc.items.filter((i) => !st.inGroup || isIn(i, st.inGroup)).map((i) => i.id) : withGroups(st.selection, st.doc.items));
  const before = new Map(st.doc.items.map((i) => [i.id, i]));
  let items = st.doc.items.filter((i) => chosen.has(i.id)).map((i) => openAutoGroup(takeOut(i, st.inGroup)));
  if (all) {
    // what's locked or hidden stays put, and so does a group with such an object in it: it isn't pulled apart
    const fixed = new Set(items.filter((i) => !pickable(i, st.doc)).map((i) => i.groupId ?? `#${i.id}`));
    items = items.filter((i) => !fixed.has(i.groupId ?? `#${i.id}`));
  }
  items = items.filter((i) => !isMaterialRect(i, st.doc.layers));
  if (!items.length) return null;
  // one part per group, one per loose item
  const parts = new Map<string, Item[]>();
  for (const it of items) {
    const k = it.groupId ?? `#${it.id}`;
    parts.set(k, [...(parts.get(k) ?? []), it]);
  }
  const list = [...parts.values()];
  const outline = (it: Item): Path[] => (it.kind === "image" ? [{ closed: true, pts: imageCorners(it) }] : it.paths);
  const area = workArea(m);
  const region = nestRegion(s, area);
  // the page margin is kept from the edges (the work area's, or the piece's): the packer gets the area inside it
  const edge = Math.max(0, s.pageMargin ?? s.margin);
  const outlines = list.map((p) => p.flatMap(outline));
  const options: NestOptions = { areaW: region.w - 2 * edge, areaH: region.h - 2 * edge, margin: s.margin, style: s.style, fill: !!s.pages };
  const ask = (which: number[]) => ({ parts: which.map((i) => outlines[i]), options });
  const used = items.map((it) => before.get(it.id)!);
  // nested before into a piece of material: the new one lies where that one does
  const [sheet, another] = emptiedSheets(st.doc, new Set(items.map((i) => i.id)));
  const was = sheet && !another ? itemBox(sheet) : unionBox(items)!;
  // a piece of material lies where the parts were, on the work area (at the same place on every page); the parts go in
  // its top-left corner, so what's left of it stays in one piece
  let piece: BBox | null = null;
  if (s.into === "piece") {
    const at = placeBox({ minX: 0, minY: 0, maxX: region.w, maxY: region.h }, was, area);
    piece = { minX: at.dx, minY: at.dy, maxX: at.dx + region.w, maxY: at.dy + region.h };
  }
  /** One page's parts where they go on it, and the size of the rectangle they take. */
  const lay = (sheet: Sheet) => {
    const moved = new Map<string, Item>();
    const ids: string[][] = [];
    sheet.which.forEach((n, i) => {
      const pl = sheet.res[i];
      if (!pl) return;
      const part = list[n];
      ids.push(part.map((it) => it.id));
      const b = unionBox(part)!;
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
      for (const it of part) {
        const r = pl.rotation ? rotateAbout(it, cx, cy, pl.rotation) : it;
        moved.set(it.id, translate(r, pl.dx, pl.dy));
      }
    });
    let size = 0;
    if (moved.size) {
      const packed = unionBox([...moved.values()])!;
      size = (packed.maxX - packed.minX) * (packed.maxY - packed.minY);
      const to = piece ? { dx: piece.minX + edge - packed.minX, dy: piece.minY + edge - packed.minY } : placeBox(packed, was, area, edge);
      for (const [id, it] of moved) moved.set(id, translate(it, to.dx, to.dy));
    }
    return { moved, ids, size };
  };
  const build = (sheets: Sheet[], park: boolean): Pack => {
    const laid = sheets.map(lay);
    const { moved } = laid[0];
    const missed = leftOver(sheets[sheets.length - 1]).map((n) => list[n]);
    if (park && moved.size && missed.length) {
      const gone = new Set(list.flat().map((i) => i.id));
      // past what stays put, and past the nested parts
      const rest = [...st.doc.items.filter((i) => !gone.has(i.id)), ...moved.values()].map(itemBox);
      const to = parkParts(missed.map((p) => unionBox(p)!), area, rest, s.margin);
      missed.forEach((p, i) => p.forEach((it) => moved.set(it.id, translate(it, to[i].dx, to[i].dy))));
    }
    const { size } = laid[laid.length - 1];
    const placed = laid.reduce((n, l) => n + l.ids.length, 0);
    return {
      start: st, used, moved, pages: laid.slice(1).map((l) => ({ items: l.moved, piece })), groups: laid.map((l) => l.ids), placed, total: list.length, piece, size,
      sheets, ask, fill, as: (x) => build(x, true), quick: { size, placed, pages: sheets.length },
    };
  };
  const fill = async (which: number[], n: number, each?: (sheets: Sheet[]) => boolean): Promise<Sheet[]> => {
    const out: Sheet[] = [];
    while (s.pages && which.length && n + out.length < MAX_PAGES) {
      if (each && !each(out)) break;
      const a = ask(which);
      const sheet: Sheet = { which, res: await api.nestParts(a.parts, a.options) };
      if (!sheet.res.some(Boolean)) break; // what's left is too big for any page
      out.push(sheet);
      which = leftOver(sheet);
    }
    return out;
  };
  const every = list.map((_, i) => i);
  const one: Sheet = { which: every, res: await api.nestParts(outlines, options) };
  if (!one.res.some(Boolean)) return build([one], true);
  let wanted = true;
  const more = await fill(leftOver(one), 1, (x) => (wanted = go(build([one, ...x], false), x.length + 2)));
  return wanted ? build([one, ...more], true) : null;
}
