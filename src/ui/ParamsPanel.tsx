// The parameters, popped up over the design by their button on the left toolbar: names for sizes the project uses more than once. Change one, and every shape that uses it follows.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { dragParam, dropParam, measured, newParam, paramsNow, plainNumber, setParams, sizesFor, typeSize, useSizes, workOut } from "../lib/sizes";
import { placeIn } from "../lib/panelsWindow";
import { rulesOf } from "../lib/sketch";
import { setState, toast, useStore } from "../lib/store";
import { fmtLen } from "../lib/units";
import { MenuIcon } from "./MenuIcon";

/** A field that's done when it's left or Enter is pressed; Esc puts it back. */
function Field({ value, label, onDone }: { value: string; label: string; onDone: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input dir="ltr" value={text} aria-label={label} title={label} spellCheck={false} autoComplete="off"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => { if (text.trim() !== value) onDone(text.trim()); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") { setText(value); const f = e.target as HTMLInputElement; setTimeout(() => f.blur()); }
      }} />
  );
}

function ParamsPane() {
  const doc = useStore((s) => s.doc), pages = useStore((s) => s.pages), tool = useStore((s) => s.tool);
  const units = useStore((s) => (s.units === "in" ? "in" as const : "mm" as const));
  const s = useSizes();
  void doc; void pages; // the parameters are in one of them
  const params = paramsNow(), key = JSON.stringify([params, doc.sizesIn]);
  const [values, setValues] = useState<([number, boolean] | null)[]>([]);
  const [why, setWhy] = useState(""), [name, setName] = useState(""), [value, setValue] = useState(""), [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    void workOut(params).then((r) => { if (live) setValues(r.values); });
    return () => { live = false; };
  }, [key]);
  const wanted = tool === "size" ? (s.chosen ? [] : sizesFor(doc.items, s.picks, s.as)) : [], picked = wanted.length > 0 || (tool === "size" && !!s.chosen);
  const now = wanted.length ? plainNumber(measured(doc.items, wanted[0]), wanted[0].kind === "angle", units) : "";
  const used = (n: string) => rulesOf([...doc.items, ...pages.flatMap((p) => (p.doc.items === doc.items ? [] : p.doc.items))]).filter((r) => r.rule.by && new RegExp(`(^|[^\\p{L}\\p{N}_])${n}($|[^\\p{L}\\p{N}_])`, "u").test(r.rule.size ?? "")).length;
  const change = async (l: typeof params) => { const e = await setParams(l); setWhy(e); if (e) setTurn((n) => n + 1); return !e; };
  const add = async () => {
    const n = name.trim(), v = value.trim() || now;
    if (!n || !v) return;
    if (params.some((p) => p.name === n)) return setWhy(t("There's a parameter named “{name}” already.", { name: n }));
    if (picked && newParam(n, params)) { setWhy(""); if (!(await typeSize(`${n} = ${v}`))) return; }
    else if (!(await change([...params, { name: n, value: v }]))) return;
    setName(""); setValue(""); setWhy("");
  };
  const use = (n: string) => {
    if (picked) return void typeSize(n);
    toast(t("Click a side or a circle, or Shift-click several, then press Apply beside {name}.", { name: n }));
  };
  // a parameter is dragged by its grip, or by anything in its row once the mouse has left the row
  const drag = (e: React.PointerEvent, name: string) => {
    if (e.button) return;
    const row = e.currentTarget as HTMLElement, w = row.ownerDocument.defaultView!, from = { x: e.clientX, y: e.clientY };
    const loose = !(e.target as Element).closest("input, button");
    if (loose) e.preventDefault();
    let going = false;
    const move = (ev: PointerEvent) => {
      const r = row.getBoundingClientRect(), out = ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
      if (!going) {
        if (loose ? Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 4 : !out) return;
        going = true;
        row.setPointerCapture(ev.pointerId);
        (row.ownerDocument.activeElement as HTMLElement | null)?.blur?.();
        w.getSelection()?.removeAllRanges();
      }
      ev.preventDefault();
      dragParam(name, out ? placeIn(window, ev) : null);
    };
    const end = (take: boolean) => {
      w.removeEventListener("pointermove", move); w.removeEventListener("pointerup", up); w.removeEventListener("pointercancel", stop); w.removeEventListener("keydown", key, true);
      if (going) void dropParam(take);
    };
    const up = (ev: PointerEvent) => { if (going) move(ev); end(true); }, stop = () => end(false);
    const key = (ev: KeyboardEvent) => { if (going && ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); end(false); } };
    w.addEventListener("pointermove", move); w.addEventListener("pointerup", up); w.addEventListener("pointercancel", stop); w.addEventListener("keydown", key, true);
  };
  return (
    <div className="params-pane" key={turn}>
      {params.length > 0 && (
        <div className="params-list">
          {params.map((p, i) => {
            const v = values[i], n = used(p.name);
            return (
              <div className={`params-row ${s.drop?.name === p.name ? "dragged" : ""}`} key={i} onPointerDown={(e) => drag(e, p.name)}>
                <span className="params-tag" title={t("Drag it onto a side, a circle or a size")}><MenuIcon id="tools.size" size={16} /></span>
                <Field value={p.name} label={t("Name")} onDone={(x) => void (x ? change(params.map((o, k) => (k === i ? { ...o, name: x } : o))) : setTurn(turn + 1))} />
                <span>=</span>
                <Field value={p.value} label={t("Value: a number, or a sum with other parameters")} onDone={(x) => void (x ? change(params.map((o, k) => (k === i ? { ...o, value: x } : o))) : setTurn(turn + 1))} />
                <span className="params-value muted-text" dir="ltr">{v && !/^[\d.,\s]+$/.test(p.value) ? (v[1] ? fmtLen(v[0], units) : String(+v[0].toFixed(3))) : ""}</span>
                <button className="btn small" title={picked ? t("Use it for what's picked") : t("Pick the sides that get this size")} onClick={() => use(p.name)}>{t("Apply")}</button>
                <button className="icon-btn" title={n ? t("Remove it. The {n} sizes that use it keep their numbers.", { n: String(n) }) : t("Remove it")} onClick={() => void change(params.filter((_, k) => k !== i))}><MenuIcon id="edit.delete" size={16} /></button>
              </div>
            );
          })}
        </div>
      )}
      <form className="params-row params-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input dir="ltr" value={name} placeholder={params.length ? t("Name") : t("Length")} aria-label={t("Name")} spellCheck={false} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        <span>=</span>
        <input dir="ltr" value={value} placeholder={now || "80"} aria-label={t("Value: a number, or a sum with other parameters")} spellCheck={false} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
        <button className="btn small" disabled={!name.trim() || !(value.trim() || now)}>{picked ? t("Add & Apply") : t("Add")}</button>
      </form>
      {(why || (picked && s.trouble)) && <div className="err params-why" role="alert">{why || s.trouble}</div>}
      {!params.some((p) => used(p.name)) && <p className="muted-text">{t("Add a parameter and drag it onto a side or a circle. For several at once, Shift-click them and press Apply. Change its value here and every shape that uses it follows.")}</p>}
    </div>
  );
}

const PLACE = "pilight.paramsAt";
/** The parameters while their tool is on. Dragged by its title; it stays where it's put. */
export function ParamsPopup() {
  const on = useStore((s) => s.tool === "size");
  const box = useRef<HTMLDivElement>(null), away = !!useSizes().drop;
  const [at, setAt] = useState<{ x: number; y: number }>(() => {
    try { const p = JSON.parse(localStorage.getItem(PLACE) ?? ""); if (Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y }; } catch { /* not moved yet */ }
    return { x: 10, y: 76 };
  });
  /** never off the design, where it couldn't be reached */
  const fit = (p: { x: number; y: number }) => {
    const b = box.current, o = b?.offsetParent;
    return b && o ? { x: Math.max(0, Math.min(p.x, o.clientWidth - b.offsetWidth)), y: Math.max(0, Math.min(p.y, o.clientHeight - 40)) } : p;
  };
  useLayoutEffect(() => {
    const o = box.current?.offsetParent;
    if (!on || !o) return;
    const back = () => setAt((p) => { const q = fit(p); return q.x === p.x && q.y === p.y ? p : q; });
    back();
    const w = new ResizeObserver(back);
    w.observe(o);
    return () => w.disconnect();
  }, [on]);
  if (!on) return null;
  // while a parameter is dragged the box steps back: what's under it can take the parameter too
  const grab = (e: React.PointerEvent) => {
    if (e.button || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement, from = { x: e.clientX - at.x, y: e.clientY - at.y };
    let last = at;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => { last = fit({ x: ev.clientX - from.x, y: ev.clientY - from.y }); setAt(last); };
    const end = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", end); el.removeEventListener("pointercancel", end); localStorage.setItem(PLACE, JSON.stringify(last)); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
  };
  const keep = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div ref={box} className={`params-popup ${away ? "away" : ""}`} style={{ left: at.x, top: at.y }} onPointerDown={keep} onDoubleClick={keep} onContextMenu={keep} onWheel={keep}>
      <div className="params-title" onPointerDown={grab}>
        <strong>{t("Parameters")}</strong>
        <button className="icon-btn" title={t("Close")} aria-label={t("Close")} onClick={() => setState({ tool: "select" })}>×</button>
      </div>
      <ParamsPane />
    </div>
  );
}
