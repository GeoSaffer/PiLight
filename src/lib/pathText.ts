// A text on a path keeps the path: the shape it was put on leaves the design and goes along inside the text
// (`onPath.shape`), hidden, so nobody has to delete it (the user, 2026-12-19). Edit Path puts it back in the design as
// an ordinary object, to node-edit, move or resize while the text follows (`onPath.shown`: its id there). It's in the
// design only while it's selected by itself: select anything else and it goes back into the text. It never runs.
import { isMask } from "./mask";
import { nodesOf, symmetricNodes, withNodes } from "./bezier";
import { groupPath, noGroups, putIn } from "./groups";
import { layoutOnPath, type Glyph, type OnPath } from "./textPath";
import type { Doc, Item, Path, Pt, TextSpec, VectorItem } from "./types";

export type PathText = VectorItem & { text: TextSpec & { onPath: OnPath } };
export const isPathText = (it: Item | undefined): it is PathText => it?.kind === "vector" && !!it.text?.onPath;

const pathLength = (p: Path) => p.pts.reduce((t, q, i) => (i ? t + Math.hypot(q.x - p.pts[i - 1].x, q.y - p.pts[i - 1].y) : 0), 0);
const guideIndex = (it: VectorItem) => it.paths.reduce((k, p, i) => (pathLength(p) > pathLength(it.paths[k]) ? i : k), 0);
/** The line a text follows on a shape: its longest outline. */
export const guideOf = (it: VectorItem): Path => {
  const { closed, pts } = it.paths[guideIndex(it)];
  return { closed, pts };
};

/** A text's path as an object for the design, in the text's group. Texts put on a path before 2026-12-19 have only its line. */
export function pathItem(text: PathText, id: string, doc: Doc): VectorItem {
  const { guide, shape } = text.text.onPath;
  const it: VectorItem = shape ?? { kind: "vector", id, layerId: text.layerId, name: "Path", paths: [guide] };
  const layer = doc.layers.find((l) => l.id === it.layerId);
  return { ...putIn(it, groupPath(text)), id, layerId: layer && !layer.hidden && !layer.locked ? layer.id : text.layerId };
}

/** A shape as a text keeps it, out of any groups. */
export const keptShape = (it: VectorItem): VectorItem => noGroups(it);

/** A text's path with symmetric nodes, so all of it can be shaped by its handles at once (the user, 2026-12-27). One whose
 *  outline that doesn't change is still the circle it was. `changing` off: only if it doesn't change. */
export function easyPath(it: VectorItem, changing = true): VectorItem {
  if (it.text) return it;
  const longest = guideIndex(it), old = it.paths[longest], had = nodesOf(old), nodes = symmetricNodes(had, old.closed);
  const same = (a?: Pt, b?: Pt) => (!a && !b) || (!!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < 1e-6);
  const kept = had.every((n, i) => same(n.in, nodes[i].in) && same(n.out, nodes[i].out));
  if (!kept && !changing) return it;
  const paths = it.paths.map((p, i) => (i !== longest ? p : kept ? { ...p, nodes } : withNodes(nodes, p.closed)));
  if (kept) return { ...it, paths };
  const { shape: _s, made: _m, ...rest } = it;
  return { ...rest, paths };
}

/** Texts' paths that are in the design now, to be edited: they're not part of the job. */
export function shownPaths(doc: Pick<Doc, "items">): Set<string> {
  return new Set(doc.items.flatMap((i) => (isPathText(i) && i.text.onPath.shown ? [i.text.onPath.shown] : [])));
}
export function withoutShownPaths(doc: Doc): Doc {
  const shown = shownPaths(doc);
  return shown.size || doc.items.some(isMask) ? { ...doc, items: doc.items.filter((i) => !shown.has(i.id) && !isMask(i)) } : doc;
}

/**
 * The design with each text on the path being edited laid along it as it is now, and paths no longer being edited back in
 * their texts. `letters` gives a text's letters, or null while they're being made. The same design if nothing changes.
 */
export function followPaths(doc: Doc, selection: string[], letters: (text: PathText) => Glyph[] | null): Doc {
  const gone = new Set<string>();
  let changed = false;
  const items = doc.items.map((t) => {
    if (!isPathText(t) || !t.text.onPath.shown) return t;
    const o = t.text.onPath;
    const path = doc.items.find((i): i is VectorItem => i.id === o.shown && i.kind === "vector" && !!i.paths.length);
    const editing = !!path && selection.length === 1 && selection[0] === path.id;
    let next: OnPath = o;
    let paths = t.paths;
    if (path && path.paths !== o.shape?.paths) {
      const glyphs = letters(t);
      if (!glyphs) return t;
      next = { ...o, guide: guideOf(path), shape: path };
      const laid = layoutOnPath(glyphs, next);
      if (laid.length) paths = laid;
      else next = o; // squashed to nothing: the text stays where it was
    }
    if (!editing) {
      const { shown: _s, ...rest } = next;
      next = rest.shape ? { ...rest, shape: keptShape(rest.shape) } : rest;
      if (path) gone.add(path.id);
    }
    if (next === o) return t;
    changed = true;
    return { ...t, paths, text: { ...t.text, onPath: next } };
  });
  return changed ? { ...doc, items: items.filter((i) => !gone.has(i.id)) } : doc;
}
