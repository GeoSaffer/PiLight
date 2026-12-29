// The Size tool and the parameters (the user, 2026-12-29): what's picked on the canvas, the size or rule it gets, and
// where sizes are drawn. The engine meets the rules (settle.ts); what they mean for a shape is in sketch.ts.
import { useSyncExternalStore } from "react";
import { api } from "./api";
import { itemBox } from "./geom";
import { t } from "./i18n";
import { circleAt, geoOf, isRuled, isSized, lineAt, newRuleId, pointsOf, question, rulesOf, spotAt, withGeo, answered, type Placed, type SketchAnswer } from "./sketch";
import { said, settled, solve } from "./settle";
import { commitRuled, getState, joinUndo, setState, takeBack, toast } from "./store";
import { withGroups } from "./actions/arrange";
import type { Doc, Geo, Item, Pt, SizeOn, SizeRule, VectorItem } from "./types";
import { fmtLen, type Units } from "./units";

type Kind = SizeRule["kind"];
export interface RuleId { host: string; id: string }
interface SizeState {
  picks: SizeOn[]; hover: SizeOn | null;
  /** a size or rule that's selected */
  chosen: RuleId | null;
  /** the chosen size is being typed again */
  edit: boolean;
  /** the size being typed is for this, instead of what the picks usually get */
  as: Kind | null;
  trouble: string; red: string[];
  /** a parameter being dragged from its panel, where the mouse is on the page, and the size it's over */
  drop: { name: string; x: number; y: number; onto: RuleId | null } | null;
  /** goes up when the field should take the keyboard again */
  ask: number;
}
const EMPTY: SizeState = { picks: [], hover: null, chosen: null, as: null, trouble: "", red: [], drop: null, edit: false, ask: 0 };
let state = EMPTY;
const subs = new Set<() => void>();
function put(p: Partial<SizeState>) { state = { ...state, ...p }; subs.forEach((f) => f()); }
export const sizeState = () => state;
export const useSizes = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);

const same = (a: SizeOn, b: SizeOn) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
export const nameOf = (r: RuleId) => `${r.host} ${r.id}`;

// ---------------------------------------------------------------- picking

const geos = new WeakMap<Item, { g: Geo | null }>();
/** A shape's points and lines, whether it has rules or not. */
export function geoFor(it: VectorItem): Geo | null {
  let g = geos.get(it);
  if (!g) geos.set(it, (g = { g: geoOf(it) }));
  return g.g;
}
export const itemOf = (items: Item[], id: string) => { const it = items.find((i) => i.id === id); return it?.kind === "vector" ? it : undefined; };

/** What a click at `p` picks: a point, a line, a circle, or a whole shape. */
export function sizeAt(p: Pt, tol: number, corners = true): SizeOn | null {
  const { doc } = getState(), hidden = new Set(doc.layers.filter((l) => l.hidden).map((l) => l.id));
  const on = spotAt(doc.items.filter((i) => !hidden.has(i.layerId)), p, tol, geoFor, corners);
  if (on?.[1] !== "s") return on;
  // a circle's inside is the circle
  const g = geoFor(itemOf(doc.items, on[0])!);
  return g && g.parts.length === 1 && g.parts[0].r !== undefined ? [on[0], "c", 0] : on;
}
export function hoverSize(p: Pt | null, tol: number) {
  const on = p && sizeAt(p, tol);
  if (on ? !state.hover || !same(on, state.hover) : state.hover) put({ hover: on });
}
/** A click picks one thing; with Shift (or Ctrl / ⌘) it's added, or let go when it was picked already. */
export function pickSize(p: Pt, tol: number, add: boolean) {
  const on = sizeAt(p, tol);
  if (!on) { if (!add) clearSizes(); return; }
  const had = state.picks.some((o) => same(o, on));
  put({ picks: !add ? [on] : had ? state.picks.filter((o) => !same(o, on)) : [...state.picks, on], chosen: null, as: null, trouble: "", red: [], ask: state.ask + 1 });
}
/** Where a place on the page is on the design, mm, and how near counts; null when it's not over the design. */
let place: (x: number, y: number) => { p: Pt; tol: number } | null = () => null;
export const setPlace = (f: typeof place) => { place = f; };
/** A parameter dragged over the page: sides and circles take it, and sizes there are already. */
export function dragParam(name: string, at: { x: number; y: number } | null) {
  const on = at && place(at.x, at.y);
  const label = on && document.elementsFromPoint(at.x, at.y).map((e) => e.closest<SVGElement>("[data-size]")).find(Boolean);
  const [host, id] = label?.dataset.size?.split(" ") ?? [];
  const hit = on && !label ? sizeAt(on.p, on.tol, false) : null;
  put({ drop: { name, x: at?.x ?? -999, y: at?.y ?? -999, onto: label ? { host, id } : null }, hover: hit && hit[1] !== "s" ? hit : null });
}
/** Let go: what's under it takes the parameter, with everything picked if it's one of those. */
export async function dropParam(take: boolean) {
  const { drop, hover, picks } = state;
  put({ drop: null, hover: null });
  if (!take || !drop || (!hover && !drop.onto)) return;
  const all = hover && picks.some((o) => same(o, hover)) ? picks : hover ? [hover] : [];
  put({ picks: all, chosen: drop.onto, as: hover ? state.as : null, trouble: "", red: [] });
  const done = await typeSize(drop.name);
  if (getState().tool === "size") return;
  const trouble = state.trouble;
  clearSizes();
  if (!done && trouble) toast(trouble, "error");
  // with its shape selected, the size shows
  if (done && getState().tool === "select") setState({ selection: withGroups([hover?.[0] ?? drop.onto!.host], getState().doc.items) });
}
/** False: there was nothing picked. */
export function clearSizes(): boolean {
  const any = state.picks.length > 0 || !!state.chosen || !!state.trouble;
  put({ ...EMPTY, ask: state.ask });
  return any;
}
/** A size clicked: it can be deleted. Double-clicked (`edit`): typed again. */
export function chooseRule(r: RuleId, edit = false) { put({ picks: [], chosen: r, edit, as: null, trouble: "", red: [], ask: state.ask + 1 }); }
export function sizeAs(kind: Kind) { put({ as: kind, trouble: "", ask: state.ask + 1 }); }

// ---------------------------------------------------------------- what the picks can get

const far = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const geoAt = (items: Item[], id: string) => { const it = itemOf(items, id); return it ? geoFor(it) : null; };
const pt = (items: Item[], o: SizeOn): Pt | null => { const g = geoAt(items, o[0]); return g ? pointsOf(g)[o[2]] ?? null : null; };
const line = (items: Item[], o: SizeOn) => { const g = geoAt(items, o[0]); return g && o[1] === "l" ? lineAt(g, o[2]) : null; };
/** whether two lines meet here, so the corner can be rounded */
function isCorner(items: Item[], o: SizeOn): boolean {
  const g = geoAt(items, o[0]);
  if (!g || g.curvy || o[1] !== "p") return false;
  let from = 0;
  for (const p of g.parts) { const i = o[2] - from; if (i < p.pts.length) return p.r === undefined && p.pts.length > 2 && (p.closed || (i > 0 && i < p.pts.length - 1)); from += p.pts.length; }
  return false;
}
/** The ends an angle is measured between: away from where the lines meet. */
function turnOf(a: [Pt, Pt], b: [Pt, Pt]): [boolean, boolean] {
  const u = { x: a[1].x - a[0].x, y: a[1].y - a[0].y }, v = { x: b[1].x - b[0].x, y: b[1].y - b[0].y }, k = u.x * v.y - u.y * v.x;
  if (Math.abs(k) < 1e-9) return [false, false];
  const s = ((b[0].x - a[0].x) * v.y - (b[0].y - a[0].y) * v.x) / k, m = { x: a[0].x + u.x * s, y: a[0].y + u.y * s };
  return [far(m, a[1]) < far(m, a[0]), far(m, b[1]) < far(m, b[0])];
}
type Wanted = Pick<SizeRule, "kind" | "on" | "turn">;

/** The sizes these picks get when one is typed: several sides (or circles) each get it. Empty: none fits. */
export function sizesFor(items: Item[], picks: SizeOn[], as: Kind | null): Wanted[] {
  if (!picks.length) return [];
  const kinds = picks.map((o) => o[1]).join(""), level = as === "wide" || as === "high" ? as : null;
  if (as === "round" || kinds === "p") {
    if (!picks.every((o) => isCorner(items, o))) return [];
    return [...new Set(picks.map((o) => o[0]))].map((id) => ({ kind: "round", on: picks.filter((o) => o[0] === id) }));
  }
  if (kinds === "ll" && as === "apart") {
    const a = line(items, picks[0]), b = line(items, picks[1]);
    if (!a || !b) return [];
    return [level2(a, b) ? { kind: "apart", on: picks } : { kind: "angle", on: picks, turn: turnOf(a, b) }];
  }
  if (/^l+$/.test(kinds)) return picks.map((o) => ({ kind: level ?? "length", on: [o] }));
  if (/^c+$/.test(kinds) && !(as && ["length", "wide", "high"].includes(as))) return picks.map((o) => ({ kind: as === "radius" ? "radius" : "diameter", on: [o] }));
  if (/^[pc]{2}$/.test(kinds)) return [{ kind: level ?? "length", on: picks }];
  if (/^[pc]l$/.test(kinds)) return [{ kind: "apart", on: picks }];
  if (/^l[pc]$/.test(kinds)) return [{ kind: "apart", on: [picks[1], picks[0]] }];
  return [];
}
const level2 = (a: [Pt, Pt], b: [Pt, Pt]) => { const ang = (l: [Pt, Pt]) => Math.atan2(l[1].y - l[0].y, l[1].x - l[0].x); return Math.abs(Math.sin(ang(a) - ang(b))) < 0.005; };
/** The other sizes these picks could have, for the switch beside the field. */
export function choicesFor(items: Item[], picks: SizeOn[]): { as: Kind | null; label: string }[] {
  const kinds = picks.map((o) => o[1]).join("");
  const l: { as: Kind | null; label: string }[] = [];
  if (kinds === "ll") { const a = line(items, picks[0]), b = line(items, picks[1]); l.push({ as: null, label: t("Length") }, { as: "apart", label: a && b && level2(a, b) ? t("Distance between") : t("Angle") }); }
  else if (/^c+$/.test(kinds)) { l.push({ as: null, label: t("Diameter") }, { as: "radius", label: t("Radius") }); if (kinds === "cc") l.push({ as: "length", label: t("Distance between") }); }
  else if (/^[pc]{2}$/.test(kinds)) l.push({ as: null, label: t("Straight") }, { as: "wide", label: t("Across") }, { as: "high", label: t("Up") });
  if (/^p{2,}$/.test(kinds) && picks.every((o) => isCorner(items, o))) l.push({ as: "round", label: t("Corner radius") });
  return l;
}
/** What a button makes of the picks: one rule, or one for each; null when it doesn't fit them. */
export function ruleFor(items: Item[], picks: SizeOn[], kind: Kind | "join"): Wanted[] | null {
  const n = picks.length, all = (k: string) => n > 0 && picks.every((o) => k.includes(o[1])), [a, b, c] = picks;
  const pairs = (k: Kind): Wanted[] => picks.slice(1).map((o) => ({ kind: k, on: [a, o] }));
  switch (kind) {
    case "equal": return n > 1 && (all("l") || all("c")) ? pairs(kind) : null;
    case "parallel": return n > 1 && all("l") ? pairs(kind) : null;
    case "perpendicular": return n === 2 && all("l") ? pairs(kind) : null;
    case "horizontal": case "vertical": return all("l") ? picks.map((o) => ({ kind, on: [o] })) : n === 2 && all("pc") ? [{ kind, on: picks }] : null;
    case "tangent": return n === 2 && all("cl") && picks.some((o) => o[1] === "c") ? [{ kind, on: picks }] : null;
    case "middle": {
      if (n === 2) return !all("l") && !(a[0] === b[0] && (a[1] === "s" || b[1] === "s")) ? [{ kind, on: picks }] : null;
      if (n !== 3) return null;
      // one thing between two lines or two points
      for (const [x, y, z] of [[a, b, c], [b, a, c], [c, a, b]]) if ((y[1] === "l" && z[1] === "l" && x[1] !== "l") || ("pc".includes(y[1]) && "pc".includes(z[1]) && !"pc".includes(x[1]))) return [{ kind, on: [x, y, z] }];
      return all("pc") ? [{ kind, on: [a, b, c] }] : null;
    }
    case "symmetric": { const l = picks.find((o) => o[1] === "l"), rest = picks.filter((o) => o !== l); return n === 3 && l && rest.every((o) => "pc".includes(o[1])) ? [{ kind, on: [...rest, l] }] : null; }
    case "join": {
      if (n !== 2) return null;
      if (all("p")) return [{ kind: "middle", on: picks }];
      const p = picks.find((o) => o[1] === "p") ?? (picks.some((o) => o[1] === "l") ? picks.find((o) => o[1] === "c") : undefined), o = picks.find((x) => x !== p);
      return p && o && "lc".includes(o[1]) ? [{ kind: "on", on: [p, o] }] : null;
    }
    default: return null;
  }
}

/** The size the picks have already. */
export function sizeSet(items: Item[], w: Wanted): Placed | undefined {
  const l = rulesOf(items.filter((i) => w.on.some((o) => o[0] === i.id)));
  if (w.kind === "round") return l.find((p) => p.rule.kind === "round" && w.on.every((o) => p.on.some((q) => same(o, q))) && p.on.length === w.on.length);
  return l.find((p) => p.rule.kind === w.kind && p.on.length === w.on.length && p.on.every((o) => w.on.some((q) => same(o, q))));
}
/** What it measures now, mm or degrees. */
export function measured(items: Item[], w: Wanted): number {
  const [a, b] = w.on, g = geoAt(items, a[0]);
  const ends = b ? [pt(items, a), pt(items, b)] : line(items, a);
  switch (w.kind) {
    case "round": return (g && isRuledGeo(g) && rulesOfGeo(g).find((r) => r.kind === "round" && r.on.some((o) => o[2] === a[2]))?.v) || 0;
    case "diameter": return 2 * (g && circleAt(g, a[2])?.r || 0);
    case "radius": return (g && circleAt(g, a[2])?.r) || 0;
    case "apart": { const p = a[1] === "l" ? line(items, a)?.[0] : pt(items, a), l = line(items, b); return p && l ? Math.abs((l[1].x - l[0].x) * (p.y - l[0].y) - (l[1].y - l[0].y) * (p.x - l[0].x)) / (far(l[0], l[1]) || 1) : 0; }
    case "angle": {
      const l = line(items, a), m = line(items, b);
      if (!l || !m) return 0;
      const go = ([p, q]: [Pt, Pt], back?: boolean) => (back ? { x: p.x - q.x, y: p.y - q.y } : { x: q.x - p.x, y: q.y - p.y }), u = go(l, w.turn?.[0]), v = go(m, w.turn?.[1]);
      return (Math.abs(Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y)) * 180) / Math.PI;
    }
    case "wide": return ends?.[0] && ends[1] ? Math.abs(ends[0].x - ends[1].x) : 0;
    case "high": return ends?.[0] && ends[1] ? Math.abs(ends[0].y - ends[1].y) : 0;
    default: return ends?.[0] && ends[1] ? far(ends[0], ends[1]) : 0;
  }
}
const isRuledGeo = (g: Geo) => g.rules.length > 0;
const rulesOfGeo = (g: Geo) => g.rules;

// ---------------------------------------------------------------- changing the design

/** The parameters are the same on every page; one that has none of its own yet gets them. */
export const paramsNow = (): NonNullable<Doc["params"]> => { const s = getState(); return s.doc.params ?? s.pages.find((p) => p.doc.params)?.doc.params ?? []; };
export function withParams(doc: Doc): Doc {
  const params = paramsNow(), unit = doc.sizesIn ?? getState().pages.find((p) => p.doc.sizesIn)?.doc.sizesIn;
  return (doc.params || !params.length) && doc.sizesIn === unit ? doc : { ...doc, ...(params.length ? { params: doc.params ?? params } : {}), ...(unit ? { sizesIn: unit } : {}) };
}
/** The unit plain numbers in sizes are in: fixed once the project has any. */
const unitNow = (doc: Doc): Units => doc.sizesIn ?? (getState().units === "in" ? "in" : "mm");
/** A plain number means the unit that's shown now, whatever unit the project's sizes began in. */
function typed(text: string, unit: Units, length: boolean): string {
  const s = text.trim(), now: Units = getState().units === "in" ? "in" : "mm";
  return length && now !== unit && /^[\d.,]+$/.test(s) ? `${s} ${now}` : s;
}

function failed(a: SketchAnswer | null, rules: Placed[]) {
  put({ trouble: a?.trouble ? said(a.trouble) : t("That can't be worked out."), red: (a?.against ?? []).map((n) => rules[n]).filter(Boolean).map((p) => nameOf({ host: p.host, id: p.rule.id })) });
}

const FOLLOWS = "That already follows from the other rules.";
/** Give a design these rules, or say why not. One undo step. "follows": it's so already, because of the other rules. */
async function change(ids: string[], f: (items: Item[]) => { items: Item[]; changed: string; isNew: boolean } | null): Promise<"done" | "follows" | null> {
  await settled();
  const st = getState(), had = st.doc, doc0 = withParams(had), doc = { ...doc0, sizesIn: unitNow(doc0) };
  const want = new Set(ids);
  const next = f(doc.items.map((it) => { if (!want.has(it.id) || it.kind !== "vector" || it.geo) return it; const g = geoFor(it); return g ? withGeo(it, g) : it; }));
  if (!next) return null;
  const to = { ...doc, items: next.items }, q = question(to, ids, null, { changed: next.changed, new: next.isNew });
  const a = await solve(q).catch(() => null);
  if (getState().doc !== had) return null;
  if (!a || a.trouble) { failed(a, q.rules); return a?.trouble === FOLLOWS ? "follows" : null; }
  commitRuled({ ...to, items: answered(to.items, q, a) });
  return "done";
}

const addTo = (items: Item[], w: Wanted, more: Partial<SizeRule>): { items: Item[]; changed: string; isNew: boolean } | null => {
  const host = w.on[0][0], id = newRuleId();
  if (!w.on.every((o) => isRuled(items.find((i) => i.id === o[0])))) { put({ trouble: t("This shape can't have sizes. Convert it to a path first."), red: [] }); return null; }
  const rule: SizeRule = { id, kind: w.kind, on: w.on.map((o): SizeOn => [o[0] === host ? "" : o[0], o[1], o[2]]), ...(w.turn ? { turn: w.turn } : {}), ...more };
  return { items: items.map((it) => (it.id === host && isRuled(it) ? { ...it, geo: { ...it.geo, rules: [...it.geo.rules, rule] } } : it)), changed: id, isNew: true };
};
const edit = (items: Item[], r: RuleId, f: (rule: SizeRule) => SizeRule | null): Item[] =>
  items.map((it) => (it.id === r.host && isRuled(it) ? withGeo(it, { ...it.geo, rules: it.geo.rules.flatMap((o) => (o.id === r.id ? f(o) ?? [] : [o])) }) : it));

/** Names that mean something in a size already. */
const TAKEN = /^(mm|cm|in|pi|sqrt|abs|round|floor|ceil|sin|cos|tan|min|max)$/;
const NAME = String.raw`[\p{L}_][\p{L}\p{N}_]*`;
/** "Length = 80", or a name there's no parameter for yet: a parameter to add (or change) first. */
export function newParam(text: string, params: { name: string }[]): { name: string; value?: string } | null {
  const m = new RegExp(`^\\s*(${NAME})\\s*(?:=\\s*(.+))?$`, "u").exec(text);
  if (!m || TAKEN.test(m[1])) return null;
  if (m[2]?.trim()) return { name: m[1], value: m[2].trim() };
  return params.some((p) => p.name === m[1]) || /=/.test(text) ? null : { name: m[1] };
}

/** Type a size for what's picked, or for the size that's selected: a number, a parameter's name, or a sum with them. */
export async function typeSize(text: string): Promise<boolean> {
  const { picks, as, chosen } = state, items = getState().doc.items;
  const own = chosen && rulesOf(items).find((p) => p.host === chosen.host && p.rule.id === chosen.id);
  const l: { w: Wanted; set?: Placed }[] = own ? [{ w: { kind: own.rule.kind, on: own.on, turn: own.rule.turn }, set: own }] : chosen ? [] : sizesFor(items, picks, as).map((w) => ({ w, set: sizeSet(items, w) }));
  if (!l.length || !text.trim()) return false;
  put({ trouble: "", red: [] });
  const first = getState().doc, angle = l[0].w.kind === "angle";
  let steps = 0;
  const p = newParam(text, paramsNow());
  if (p) {
    // a new name starts at what the side measures now
    const units: Units = getState().units === "in" ? "in" : "mm";
    const value = typed(p.value ?? plainNumber(measured(items, l[0].w), angle, units), unitNow(withParams(first)), !angle);
    const had = paramsNow(), trouble = await setParams(had.some((o) => o.name === p.name) ? had.map((o) => (o.name === p.name ? { ...o, value } : o)) : [...had, { name: p.name, value }]);
    if (trouble) { put({ trouble }); return false; }
    text = p.name;
    steps++;
  }
  const size = typed(text, unitNow(withParams(getState().doc)), !angle);
  let done = 0, follows = 0;
  for (const { w, set } of l) {
    // a corner has one radius: the one it had goes
    const freed = (its: Item[]) => (w.kind !== "round" ? its : its.map((it) => (it.id === w.on[0][0] && isRuled(it) ? { ...it, geo: { ...it.geo, rules: it.geo.rules.map((r) => (r.kind === "round" ? { ...r, on: r.on.filter((o) => !w.on.some((x) => x[2] === o[2])) } : r)).filter((r) => r.kind !== "round" || r.on.length) } } : it)));
    const r = await change(w.on.map((o) => o[0]), (its) => (set
      ? { items: edit(its, { host: set.host, id: set.rule.id }, (o) => ({ ...o, size })), changed: set.rule.id, isNew: false }
      : addTo(freed(its), w, { size })));
    if (r === "done") { done++; if (++steps > 1) joinUndo(first); }
    else if (r === "follows") follows++;
    else { if (steps) { const why = state; takeBack(first); put({ trouble: why.trouble, red: why.red }); } return false; }
  }
  // the opposite side of a rectangle follows by itself; nothing new at all is worth saying
  if (!done) { if (steps) takeBack(first); return false; }
  clearSizes();
  return true;
}
/** A rule for what's picked. */
export async function addRule(kind: Kind | "join") {
  const items = getState().doc.items, l = ruleFor(items, state.picks, kind);
  if (!l) return;
  put({ trouble: "", red: [] });
  const first = getState().doc;
  let done = 0;
  for (const w of l) {
    if (sizeSet(getState().doc.items, w)) continue;
    const r = await change(w.on.map((o) => o[0]), (its) => addTo(its, w, {}));
    if (r === "follows") continue;
    if (!r) { if (done) { const why = state; takeBack(first); put({ trouble: why.trouble, red: why.red }); } return; }
    if (done++) joinUndo(first);
  }
  if (done || !state.trouble) clearSizes();
}
export function removeRule(r: RuleId) {
  const doc = getState().doc;
  commitRuled({ ...doc, items: edit(doc.items, r, () => null) });
  clearSizes();
}
/** The Delete key: the size or rule under the mouse goes, or else the one that was clicked. False: there's neither. */
export function deleteSize(): boolean {
  const [host, id] = document.querySelector<SVGElement>(".size-layer .label:hover")?.dataset.rule?.split(" ") ?? [];
  const r = host ? { host, id } : state.chosen;
  if (!r || !rulesOf(getState().doc.items).some((p) => p.host === r.host && p.rule.id === r.id)) return false;
  removeRule(r);
  return true;
}
/** Its number stands somewhere else now, mm. */
export function moveSize(r: RuleId, at: [number, number]) {
  const doc = getState().doc;
  commitRuled({ ...doc, items: doc.items.map((it) => (it.id === r.host && isRuled(it) ? { ...it, geo: { ...it.geo, rules: it.geo.rules.map((o) => (o.id === r.id ? { ...o, at } : o)) } } : it)) });
}

/** What the parameters come to, or why they don't. */
export async function workOut(params: NonNullable<Doc["params"]>): Promise<{ values: ([number, boolean] | null)[]; trouble: string }> {
  const doc = withParams(getState().doc);
  const a = await api.sketch({ unit: unitNow(doc) === "in" ? 25.4 : 1, params, shapes: [], rules: [] }).catch(() => null);
  return a && !a.trouble ? { values: a.values, trouble: "" } : { values: [], trouble: a?.trouble ? said(a.trouble) : "" };
}
/** Change the parameters: everything that uses them follows, on every page. The message says why it can't be. */
export async function setParams(params: NonNullable<Doc["params"]>): Promise<string> {
  await settled();
  const st = getState(), was = paramsNow(), unit = unitNow(withParams(st.doc));
  const one = async (doc: Doc): Promise<Doc | string> => {
    const to: Doc = { ...doc, params, sizesIn: unit }, q = question(to, to.items.filter(isRuled).map((i) => i.id), null, { was });
    const a = await api.sketch(q.ask).catch((e): SketchAnswer => ({ trouble: String(e), against: [], shapes: [], rules: [], params: [], values: [] }));
    if (a.trouble) { if (doc === st.doc) failed(a, q.rules); return said(a.trouble); }
    return { ...to, params: a.params, items: answered(to.items, q, a) };
  };
  const doc = await one(st.doc);
  if (typeof doc === "string") return doc;
  const pages = new Map<string, Doc>();
  for (const p of st.pages) {
    if (p.id === st.pageId || (!p.doc.params && !p.doc.items.some(isRuled))) continue;
    const d = await one({ ...p.doc, params: p.doc.params ?? was });
    if (typeof d === "string") return t("On {page}: {why}", { page: p.name, why: d });
    pages.set(p.id, d);
  }
  if (getState().doc !== st.doc || getState().pageId !== st.pageId) return t("The design changed while PiLight was working on it, so nothing was done. Try again.");
  commitRuled(doc, {}, pages);
  put({ trouble: "", red: [] });
  return "";
}

// ---------------------------------------------------------------- where sizes are drawn

export interface Look {
  id: RuleId; kind: Kind; by: boolean; text: string; at: Pt;
  /** lines with arrows at both ends, thin lines to them, and an arc (middle, radius, from, to) */
  arrows: [Pt, Pt][]; thin: [Pt, Pt][]; arc?: { c: Pt; r: number; a: number; b: number };
}
/** A size as it's shown: what it comes to; with `full`, what sets it too. */
export function shownSize(r: SizeRule, units: Units, full = false): string {
  const v = r.kind === "angle" ? `${+(r.v ?? 0).toFixed(2)}°` : fmtLen(r.v ?? 0, units);
  const lead = r.kind === "diameter" ? "⌀ " : r.kind === "radius" || r.kind === "round" ? "R " : "";
  return full && r.by ? `${lead}${r.size} = ${v}` : `${lead}${v}`;
}
/** What's typed again when a size is changed: a plain number in the unit shown. */
export function typedSize(r: SizeRule, units: Units): string {
  if (r.by) return r.size ?? "";
  return plainNumber(r.v ?? 0, r.kind === "angle", units);
}
export const plainNumber = (v: number, angle: boolean, units: Units) => String(+(angle || units === "mm" ? v : v / 25.4).toFixed(angle ? 2 : units === "mm" ? 3 : 4));

export const SIGNS: Partial<Record<Kind, string>> = { horizontal: "—", vertical: "|", parallel: "∥", perpendicular: "⟂", equal: "=", tangent: "◯", on: "•", middle: "◎", symmetric: "⇋" };

/** `px`: how many mm a pixel is */
export function lookOf(items: Item[], p: Placed, units: Units, px: number): Look[] {
  const r = p.rule, id = { host: p.host, id: r.id }, g = geoAt(items, p.on[0][0]);
  if (!g) return [];
  const base = { id, kind: r.kind, by: !!r.by, arrows: [] as [Pt, Pt][], thin: [] as [Pt, Pt][] };
  const [mx, my] = r.at ?? [0, 0], mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const center = (o: SizeOn): Pt => { const b = itemBox(itemOf(items, o[0])!); return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }; };
  if (!isSized(r)) {
    const text = SIGNS[r.kind] ?? "?";
    return p.on.flatMap((o, i): Look[] => {
      const l = line(items, o);
      if (r.kind === "perpendicular" && i) return [];
      const q = l ? mid(l[0], l[1]) : o[1] === "s" ? center(o) : pt(items, o);
      if (!q) return [];
      // beside the line, on its inner side; a right angle's in its corner
      if (r.kind === "perpendicular") { const m = line(items, p.on[1]); if (l && m) { const at = [l[1], l[0]].find((e) => m.some((k) => far(k, e) < 1e-3)); if (at) { const c = mid(mid(l[0], l[1]), mid(m[0], m[1])), d = far(c, at) || 1; return [{ ...base, text, at: { x: at.x + ((c.x - at.x) / d) * 14 * px, y: at.y + ((c.y - at.y) / d) * 14 * px } }]; } } }
      if (!l) return [{ ...base, text, at: { x: q.x + 12 * px, y: q.y - 12 * px } }];
      const c = center(o), d = far(l[0], l[1]) || 1, n = { x: -(l[1].y - l[0].y) / d, y: (l[1].x - l[0].x) / d }, k = (c.x - q.x) * n.x + (c.y - q.y) * n.y < 0 ? -1 : 1;
      return [{ ...base, text, at: { x: q.x + n.x * k * 13 * px, y: q.y + n.y * k * 13 * px } }];
    });
  }
  const text = shownSize(r, units), one = (l: Partial<Look> & { at: Pt }): Look[] => [{ ...base, text, ...l }];
  if (r.kind === "diameter" || r.kind === "radius") {
    const c = circleAt(g, p.on[0][2]);
    if (!c) return [];
    const k = Math.SQRT1_2, a = { x: c.x - c.r * k, y: c.y + c.r * k }, b = { x: c.x + c.r * k, y: c.y - c.r * k }, at = { x: b.x + 26 * px + mx, y: b.y - 16 * px + my };
    return one({ at, arrows: [[r.kind === "radius" ? { x: c.x, y: c.y } : a, b]], thin: [[b, at]] });
  }
  if (r.kind === "round") {
    const q = pointsOf(g)[p.on[0][2]];
    if (!q) return [];
    const c = center(p.on[0]), d = far(c, q) || 1, u = { x: (c.x - q.x) / d, y: (c.y - q.y) / d }, tip = { x: q.x + u.x * (r.v ?? 0) * 0.4, y: q.y + u.y * (r.v ?? 0) * 0.4 };
    const at = { x: tip.x + Math.sign(u.x || 1) * 34 * px + mx, y: tip.y + Math.sign(u.y || 1) * 26 * px + my };
    return one({ at, thin: [[tip, at]] });
  }
  if (r.kind === "angle") {
    const a = line(items, p.on[0]), b = line(items, p.on[1]);
    if (!a || !b) return [];
    const go = ([s, e]: [Pt, Pt], back?: boolean) => (back ? Math.atan2(s.y - e.y, s.x - e.x) : Math.atan2(e.y - s.y, e.x - s.x));
    const u = { x: a[1].x - a[0].x, y: a[1].y - a[0].y }, v = { x: b[1].x - b[0].x, y: b[1].y - b[0].y }, k = u.x * v.y - u.y * v.x;
    const m = Math.abs(k) < 1e-9 ? a[0] : (() => { const s = ((b[0].x - a[0].x) * v.y - (b[0].y - a[0].y) * v.x) / k; return { x: a[0].x + u.x * s, y: a[0].y + u.y * s }; })();
    let from = go(a, r.turn?.[0]), to = go(b, r.turn?.[1]);
    if (((to - from + 4 * Math.PI) % (2 * Math.PI)) > Math.PI) [from, to] = [to, from];
    const wide = (to - from + 4 * Math.PI) % (2 * Math.PI), half = from + wide / 2, R = 34 * px + Math.max(0, mx * Math.cos(half) + my * Math.sin(half));
    return one({ at: { x: m.x + Math.cos(half) * (R + 20 * px), y: m.y + Math.sin(half) * (R + 14 * px) }, arc: { c: m, r: R, a: from, b: from + wide } });
  }
  let ends: [Pt, Pt] | null = null, across: Pt | null = null;
  if (r.kind === "apart") {
    const l = line(items, p.on[1]), s = line(items, p.on[0]), q = s ? mid(s[0], s[1]) : pt(items, p.on[0]);
    if (!l || !q) return [];
    const d = far(l[0], l[1]) || 1, u = { x: (l[1].x - l[0].x) / d, y: (l[1].y - l[0].y) / d }, k = (q.x - l[0].x) * u.x + (q.y - l[0].y) * u.y;
    const foot = { x: l[0].x + u.x * k, y: l[0].y + u.y * k };
    // moved sideways along the line, with thin lines to it
    const s2 = mx * u.x + my * u.y, a = { x: q.x + u.x * s2, y: q.y + u.y * s2 }, b = { x: foot.x + u.x * s2, y: foot.y + u.y * s2 };
    return one({ at: mid(a, b), arrows: [[a, b]], thin: Math.abs(s2) > 1e-6 ? [[q, a], [foot, b]] : k < 0 || k > d ? [[k < 0 ? l[0] : l[1], b]] : [] });
  }
  if (p.on.length === 1) ends = line(items, p.on[0]);
  else { const a = pt(items, p.on[0]), b = pt(items, p.on[1]); if (a && b) ends = [a, b]; }
  if (!ends) return [];
  const [a, b] = ends, way = ((r.way ?? 0) * Math.PI) / 180;
  if (r.kind === "wide") across = { x: Math.cos(way), y: Math.sin(way) };
  if (r.kind === "high") across = { x: -Math.sin(way), y: Math.cos(way) };
  const d = far(a, b) || 1, u = across ?? { x: (b.x - a.x) / d, y: (b.y - a.y) / d }, n = { x: -u.y, y: u.x };
  const c = center(p.on[0]), m = mid(a, b), out = (c.x - m.x) * n.x + (c.y - m.y) * n.y > 1e-6 ? -1 : 1;
  // outside the shape, past whichever end is farther out
  const lvl = Math.max(((a.x - m.x) * n.x + (a.y - m.y) * n.y) * out, ((b.x - m.x) * n.x + (b.y - m.y) * n.y) * out) + 24 * px + (mx * n.x + my * n.y) * out;
  const on = (q: Pt): Pt => { const k = lvl - ((q.x - m.x) * n.x + (q.y - m.y) * n.y) * out; return { x: q.x + n.x * out * k, y: q.y + n.y * out * k }; };
  const A = on(a), B = on(b), along = mx * u.x + my * u.y, at = mid(A, B);
  return one({ at: { x: at.x + u.x * along, y: at.y + u.y * along }, arrows: [[A, B]], thin: [[a, A], [b, B]] });
}

/** Open the Size tool, on what's selected if that's one circle or one line. */
export function startSizes() { clearSizes(); setState({ tool: "size" }); }
