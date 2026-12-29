// After a change to shapes with sizes and rules: the engine is asked where everything has to be, and that takes the place
// of what the change left, in the same undo step. While something is dragged, only what the engine says is shown.
import { api } from "./api";
import { t } from "./i18n";
import { answered, question, setByParam, type Moved, type Question, type SketchAnswer } from "./sketch";
import { getState, swapDoc, takeBack, toast } from "./store";
import type { Doc } from "./types";

// what the engine says (crates/core/src/sketch), listed here so it's translated
export const ENGINE_SAYS = [
  t("A bracket isn't closed."),
  t("An angle has to be between 0 and 180°."),
  t("Something is missing at the end."),
  t("That already follows from the other rules."),
  t("That divides by zero."),
  t("That doesn't go with the rules shown in red."),
  t("That has no square root."),
  t("That isn't a length."),
  t("That rule doesn't fit what's selected."),
  t("That should be a plain number."),
  t("That size has to be more than 0."),
  t("That's too long."),
  t("That's too round for these corners."),
  t("The rules can't all be met that way."),
  t("There are two parameters named “{it}”."),
  t("There's no parameter “{it}”."),
  t("Those two don't go together."),
  t("{it} needs brackets."),
  t("{it} takes an angle."),
  t("{it} takes one number."),
  t("{it} takes two, with a ; between them."),
  t("“{it}” can't be a parameter's name. Use letters, digits and _, starting with a letter."),
  t("“{it}” depends on itself."),
  t("“{it}” doesn't belong there."),
  t("“{it}” isn't a number."),
  t("“{it}” isn't a unit."),
];

/** An engine's message in the user's language: its own word comes after a tab. */
export function said(text: string): string {
  const [m, it] = text.split("\t");
  return it === undefined ? t(m) : t(m, { it });
}
export const keepsSizes = (name: string) => t("“{name}” keeps the sizes set for it with parameters, so its outline can't be changed. Move, turn and mirror it as you like, or choose Convert to Path first to remove its sizes.", { name });
/** The first of these shapes a parameter holds, said in a message: its outline can't be changed. */
export function heldBack(ids: Iterable<string>, doc: Doc = getState().doc): boolean {
  const held = setByParam(doc.items);
  if (!held.size) return false;
  for (const id of ids) if (held.has(id)) { toast(keepsSizes(doc.items.find((i) => i.id === id)?.name ?? ""), "error"); return true; }
  return false;
}

export async function solve(q: Question): Promise<SketchAnswer> {
  if (!q.ask.shapes.length) return { trouble: null, against: [], shapes: [], rules: [], params: q.ask.params, values: [] };
  return await api.sketch(q.ask);
}

let todo: { moved: Moved; before: Doc; page: string } | null = null;
let live: { from: Doc; doc: Doc; moved: Moved } | null = null;
let busy: Promise<void> | null = null;
/** Resolves once every rule is met. */
export const settled = () => busy ?? Promise.resolve();

const start = () => { busy ??= run().finally(() => { busy = null; if (todo || live) start(); }); };

/** The design was changed: bring what rules connect with these shapes along. */
export function settle(moved: Moved, before: Doc) {
  live = null;
  if (todo) { for (const id of moved.held) todo.moved.held.add(id); for (const [id, n] of moved.resized) todo.moved.resized.set(id, n); }
  else if (moved.held.size) todo = { moved, before, page: getState().pageId };
  if (todo) start();
}
/** While dragging: show it as the rules have it. */
export function settleLive(from: Doc, doc: Doc, moved: Moved) {
  live = { from, doc, moved };
  start();
}
export const stopLive = () => { live = null; };

async function run() {
  while (todo || live) {
    if (live) {
      const l = live, now = getState().doc;
      const q = question(l.doc, l.moved.held, l.moved);
      const a = await solve(q).catch(() => null);
      if (live === l) live = null;
      // something else happened to the design meanwhile: that counts
      if (a && !a.trouble && getState().doc === now) swapDoc(now, { ...l.doc, items: answered(l.doc.items, q, a) });
      continue;
    }
    const job = todo!, doc = getState().doc;
    if (getState().pageId !== job.page) { todo = null; continue; }
    const q = question(doc, job.moved.held, job.moved);
    const a = await solve(q).catch((e): SketchAnswer => ({ trouble: String(e), against: [], shapes: [], rules: [], params: [], values: [] }));
    if (getState().doc !== doc) continue;
    todo = null;
    if (a.trouble) { takeBack(job.before); toast(said(a.trouble), "error"); }
    else { const items = answered(doc.items, q, a); if (items !== doc.items) swapDoc(doc, { ...doc, items }); }
  }
}
