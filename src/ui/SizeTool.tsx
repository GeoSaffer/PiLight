// The Size tool on the design: what's under the mouse and what's picked, the sizes and rules there are, and the bar where
// a size is typed or a rule is given (sizes.ts). With the arrow tool, a selected shape shows its sizes too.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../lib/i18n";
import { circleAt, isRuled, isSized, lineAt, pointsOf, rulesOf } from "../lib/sketch";
import { addRule, choicesFor, chooseRule, clearSizes, geoFor, itemOf, lookOf, measured, moveSize, nameOf, newParam, paramsNow, plainNumber, removeRule, ruleFor, sizeAs, sizeSet, setPlace, shownSize, sizesFor, typedSize, typeSize, useSizes, type Look, type RuleId } from "../lib/sizes";
import { itemBox } from "../lib/geom";
import { getState, setState, useStore } from "../lib/store";
import type { Item, Pt, SizeOn, SizeRule } from "../lib/types";
import { MenuIcon } from "./MenuIcon";

type View = { scale: number; ox: number; oy: number };

/** What a pick looks like: a thick line, a ring, a dot, or a frame. */
function Picked({ items, on, px, cls }: { items: Item[]; on: SizeOn; px: (p: Pt) => Pt; cls: string }) {
  const it = itemOf(items, on[0]), g = it && geoFor(it);
  if (!it || !g) return null;
  if (on[1] === "s") { const b = itemBox(it), a = px({ x: b.minX, y: b.minY }), z = px({ x: b.maxX, y: b.maxY }); return <rect className={cls} x={a.x - 4} y={a.y - 4} width={z.x - a.x + 8} height={z.y - a.y + 8} rx={3} strokeDasharray="5 4" />; }
  if (on[1] === "l") { const l = lineAt(g, on[2]); if (!l) return null; const a = px(l[0]), b = px(l[1]); return <line className={cls} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />; }
  if (on[1] === "c") { const c = circleAt(g, on[2]); if (!c) return null; const m = px(c); return <g className={cls}><circle cx={m.x} cy={m.y} r={px({ x: c.x + c.r, y: c.y }).x - m.x} /><circle className="dot" cx={m.x} cy={m.y} r={3} /></g>; }
  const p = pointsOf(g)[on[2]];
  if (!p) return null;
  const m = px(p);
  return <circle className={`${cls} dot`} cx={m.x} cy={m.y} r={5} />;
}

const arrow = (a: Pt, b: Pt): string => {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (d < 14) return "";
  const u = { x: (b.x - a.x) / d, y: (b.y - a.y) / d }, tip = (p: Pt, k: number) => `M${p.x + (u.x * 8 - u.y * 3) * k} ${p.y + (u.y * 8 + u.x * 3) * k}L${p.x} ${p.y}L${p.x + (u.x * 8 + u.y * 3) * k} ${p.y + (u.y * 8 - u.x * 3) * k}`;
  return tip(a, 1) + tip(b, -1);
};

export function SizeLayer({ view, moving }: { view: View; moving: boolean }) {
  const tool = useStore((s) => s.tool), doc = useStore((s) => s.doc), sel = useStore((s) => s.selection), units = useStore((s) => s.units);
  const s = useSizes(), on = tool === "size";
  const drag = useRef<{ look: Look; x: number; y: number; at: [number, number]; moved: boolean } | null>(null);
  const [shift, setShift] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => { if (!on) clearSizes(); }, [on]);
  // with another tool, a click anywhere else lets a clicked size go
  useEffect(() => {
    if (on || !s.chosen) return;
    const away = (e: PointerEvent) => { if (!(e.target as Element).closest?.(".size-layer .label, .size-bar")) clearSizes(); };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [on, s.chosen]);
  useEffect(() => {
    setPlace((x, y) => {
      const el = document.querySelector(".canvas-wrap canvas"), r = el?.getBoundingClientRect();
      const top = document.elementFromPoint(x, y);
      if (!r || top?.closest(".canvas-wrap") !== el!.parentElement || top?.closest(".params-popup, .size-bar")) return null;
      return { p: { x: (x - r.left - view.ox) / view.scale, y: (y - r.top - view.oy) / view.scale }, tol: 12 / view.scale };
    });
    return () => setPlace(() => null);
  }, [view]);
  if ((!on && !s.drop && tool !== "select") || moving) return null;
  const px = (p: Pt): Pt => ({ x: p.x * view.scale + view.ox, y: p.y * view.scale + view.oy });
  const chosen = new Set(sel), hidden = new Set(doc.layers.filter((l) => l.hidden).map((l) => l.id));
  const items = doc.items.filter((i) => isRuled(i) && !hidden.has(i.layerId) && (on || s.drop || chosen.has(i.id)));
  if (!on && !s.drop && (!items.length || sel.length > 8)) return null;
  const about = new Set([...s.picks, ...(s.hover ? [s.hover] : [])].map((o) => o[0]));
  const looks = rulesOf(items).flatMap((p) => {
    const id = nameOf({ host: p.host, id: p.rule.id }), red = s.red.includes(id), mine = [s.chosen, s.drop?.onto].some((r) => r && nameOf(r) === id);
    // the signs only for the shape that's worked on: a plate with fifty holes would be all signs
    if (!isSized(p.rule) && !(on && (red || mine || p.on.some((o) => about.has(o[0]))))) return [];
    const at = shift?.id === id ? { ...p, rule: { ...p.rule, at: [(p.rule.at?.[0] ?? 0) + shift.dx, (p.rule.at?.[1] ?? 0) + shift.dy] as [number, number] } } : p;
    return lookOf(doc.items, at, units === "in" ? "in" : "mm", 1 / view.scale).map((l, k) => ({ l, k, red, mine, rule: p.rule }));
  });
  const down = (e: React.PointerEvent, look: Look, rule: SizeRule) => {
    if (e.button) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { look, x: e.clientX, y: e.clientY, at: rule.at ?? [0, 0], moved: false };
  };
  const move = (e: React.PointerEvent, sized: boolean) => {
    const d = drag.current;
    if (!d || !sized) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    setShift({ id: nameOf(d.look.id), dx: dx / view.scale, dy: dy / view.scale });
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setShift(null);
    if (!d) return;
    if (d.moved) moveSize(d.look.id, [d.at[0] + (e.clientX - d.x) / view.scale, d.at[1] + (e.clientY - d.y) / view.scale]);
    else chooseRule(d.look.id);
  };
  return (
    <svg className="size-layer">
      {on && !s.drop && s.hover && !s.picks.some((o) => o.join() === s.hover!.join()) && <Picked items={doc.items} on={s.hover} px={px} cls="over" />}
      {on && s.picks.map((o) => <Picked key={o.join()} items={doc.items} on={o} px={px} cls="picked" />)}
      {/* a parameter held over something: everything that would take it lights up */}
      {s.drop && s.hover && (s.picks.some((o) => o.join() === s.hover!.join()) ? s.picks : [s.hover]).flatMap((o) => ["glow", "target"].map((cls) => <Picked key={cls + o.join()} items={doc.items} on={o} px={px} cls={cls} />))}
      {looks.map(({ l, k, red, mine, rule }) => {
        const m = px(l.at), sized = isSized(rule), id = nameOf(l.id);
        // the parameter's name shows while the mouse is on the size
        const text = sized && over === id && !shift ? shownSize(rule, units === "in" ? "in" : "mm", true) : l.text, w = text.length * 6.6 + 12;
        const arc = l.arc && { a: px({ x: l.arc.c.x + Math.cos(l.arc.a) * l.arc.r, y: l.arc.c.y + Math.sin(l.arc.a) * l.arc.r }), b: px({ x: l.arc.c.x + Math.cos(l.arc.b) * l.arc.r, y: l.arc.c.y + Math.sin(l.arc.b) * l.arc.r }), r: l.arc.r * view.scale };
        return (
          <g key={`${nameOf(l.id)} ${k}`} className={`size ${red ? "red" : mine ? "mine" : ""} ${s.drop?.onto && nameOf(s.drop.onto) === nameOf(l.id) ? "target" : ""} ${l.by ? "by" : ""}`}>
            {/* one shape for both: a level line of its own, with no height at all, went missing on a Mac (the user, 2026-12-29) */}
            {l.thin.length > 0 && <path className="thin" d={l.thin.map(([a, b]) => { const p = px(a), q = px(b); return `M${p.x} ${p.y}L${q.x} ${q.y}`; }).join("")} />}
            {l.arrows.map(([a, b], i) => { const p = px(a), q = px(b); return <path key={i} d={`M${p.x} ${p.y}L${q.x} ${q.y}${arrow(p, q)}`} />; })}
            {arc && <path d={`M${arc.a.x} ${arc.a.y}A${arc.r} ${arc.r} 0 0 1 ${arc.b.x} ${arc.b.y}`} />}
            <g className="label" data-size={sized ? id : undefined} data-rule={id} onPointerEnter={() => setOver(id)} onPointerLeave={() => setOver((o) => (o === id ? null : o))} onPointerDown={(e) => down(e, l, rule)} onPointerMove={(e) => move(e, sized)} onPointerUp={up} onDoubleClick={(e) => { e.stopPropagation(); chooseRule(l.id, true); }}>
              <title>{sized ? t("Drag to move it, double-click to change it") : RULES.find((r) => r.kind === rule.kind)?.label ?? ""}</title>
              <rect x={m.x - w / 2} y={m.y - 9} width={w} height={18} rx={4} />
              <text x={m.x} y={m.y + 4}>{text}</text>
              {mine && s.chosen && !s.drop && (
                <g className="size-x" onPointerDown={(e) => e.stopPropagation()} onClick={() => removeRule(l.id)} onDoubleClick={(e) => e.stopPropagation()}>
                  <title>{t("Remove it")}</title>
                  <circle cx={m.x + w / 2 + 10} cy={m.y} r={7} />
                  <path d={`M${m.x + w / 2 + 7.5} ${m.y - 2.5}l5 5m0 -5l-5 5`} />
                </g>
              )}
            </g>
          </g>
        );
      })}
      {s.drop && createPortal(<div className={`param-ghost ${s.hover || s.drop.onto ? "on" : ""}`} style={{ left: s.drop.x + 12, top: s.drop.y + 10 }}><MenuIcon id="tools.size" size={16} />{s.drop.name}</div>, document.body)}
    </svg>
  );
}

type RuleKind = Parameters<typeof addRule>[0];
export const RULES: { kind: RuleKind; name: string; label: string }[] = [
  { kind: "equal", name: t("Equal"), label: t("Equal: the same length or radius") },
  { kind: "parallel", name: t("Parallel"), label: t("Parallel: the same direction") },
  { kind: "perpendicular", name: t("Right angle"), label: t("Right angle between two lines") },
  { kind: "horizontal", name: t("Level"), label: t("Level: straight across, or two points at the same height") },
  { kind: "vertical", name: t("Upright"), label: t("Upright: straight up, or two points right above each other") },
  { kind: "middle", name: t("Center"), label: t("Center: one in the middle of the other, or between two others") },
  { kind: "symmetric", name: t("Mirror"), label: t("Mirror: two points on either side of a line") },
  { kind: "tangent", name: t("Touching"), label: t("Touching: a circle and a line, or two circles") },
  { kind: "join", name: t("Join"), label: t("Join: a point on another point, a line or a circle") },
];

/** The bar over the design while the Size tool is on. */
export function SizeBar() {
  const tool = useStore((s) => s.tool), doc = useStore((s) => s.doc), units = useStore((s) => (s.units === "in" ? "in" as const : "mm" as const));
  const pages = useStore((s) => s.pages);
  const s = useSizes();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const items = doc.items, params = (void pages, paramsNow());
  const open = tool === "size" || s.edit;
  const own = s.chosen && s.edit ? rulesOf(items).find((p) => p.host === s.chosen!.host && p.rule.id === s.chosen!.id) : undefined;
  const wanted = own ? [] : sizesFor(items, s.picks, s.as), set = own && isSized(own.rule) ? own : wanted.length ? sizeSet(items, wanted[0]) : undefined;
  const sized = !!set || wanted.length > 0;
  const now = () => (set ? typedSize(set.rule, units) : wanted.length ? plainNumber(measured(items, wanted[0]), wanted[0].kind === "angle", units) : "");
  useEffect(() => {
    if (!open || !sized) return;
    setText(now());
    // after the click that picked it is over, so the canvas doesn't take the keyboard back
    const id = setTimeout(() => { field.current?.focus(); field.current?.select(); });
    return () => clearTimeout(id);
  }, [s.ask, open, sized]);
  if (!open) return null;
  const run = async (f: () => Promise<unknown>) => { setBusy(true); try { await f(); } finally { setBusy(false); } };
  const apply = (v: string) => run(async () => { if (!v.trim() && set) removeRule({ host: set.host, id: set.rule.id }); else if (!(await typeSize(v))) { field.current?.focus(); field.current?.select(); } });
  const rules = own ? [] : RULES.filter((r) => ruleFor(items, s.picks, r.kind));
  const choices = own ? [] : choicesFor(items, s.picks);
  const fresh = sized ? newParam(text, params) : null;
  const angle = (set?.rule.kind ?? wanted[0]?.kind) === "angle";
  let head: ReactNode = null;
  if (!s.picks.length && !own) head = <span className="muted-text">{t("Click a side, a corner or a circle. Shift-click picks more. Esc to finish.")}</span>;
  return (
    <div className="size-bar" onPointerDown={(e) => e.stopPropagation()}>
      {head}
      {choices.length > 1 && (
        <div className="segmented">
          {choices.map((c) => <button key={c.label} className={s.as === c.as ? "on" : ""} onClick={() => sizeAs(c.as as never)}>{c.label}</button>)}
        </div>
      )}
      {sized && (
        <form onSubmit={(e) => { e.preventDefault(); void apply(text); }}>
          <input
            ref={field} dir="ltr" value={text} disabled={busy} spellCheck={false} autoComplete="off" aria-label={t("Size")}
            title={t("A number, a parameter's name, or a sum with them, such as width / 2 + 3")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); field.current?.blur(); clearSizes(); } }}
          />
          <span className="muted-text">{angle ? "°" : units}</span>
          <button className="btn small primary" disabled={busy}>{fresh && !params.some((p) => p.name === fresh.name) ? t("Add “{name}”", { name: fresh.name }) : t("Set")}</button>
        </form>
      )}
      {rules.map((r) => <button key={r.kind} className="btn small size-rule" title={r.label} disabled={busy} onClick={() => void run(() => addRule(r.kind))}><MenuIcon id={`size.${r.kind}`} size={16} />{r.name}</button>)}
      {own && !isSized(own.rule) && <span>{RULES.find((r) => r.kind === own.rule.kind)?.label ?? (own.rule.kind === "on" ? RULES[8].label : "")}</span>}
      {(own || set) && <button className="icon-btn" title={t("Remove it")} onClick={() => removeRule(own ? s.chosen! : { host: set!.host, id: set!.rule.id })}><MenuIcon id="edit.delete" size={18} /></button>}
      {s.trouble && <span className="err" role="alert">{s.trouble}</span>}
    </div>
  );
}
