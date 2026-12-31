// A plugin's window: fields it asked for, with its picture of the result beside them. PiLight draws all of it from plain
// data (lib/plugins/form.ts), so it looks like PiLight's own; the plugin's name is always at the top.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { getState, toast, useStore } from "../lib/store";
import { takeDrops } from "../lib/dropTarget";
import { t } from "../lib/i18n";
import { usePlugins, type OpenForm } from "../lib/plugins/host";
import { onTab, showing, tabAt, valuesOf, withOptions, type Picked, type Placed, type Stroke, type Value, type View } from "../lib/plugins/form";
import { PluginFields, PluginResult } from "./PluginFields";
import { PluginPicture } from "./PluginPicture";
import { PluginIcon } from "./PluginsDialog";
import { NodeOptimizeCompare } from "./NodeOptimizeCompare";

// three.js only loads when a plugin shows something in 3D
const PluginScene = lazy(() => import("./PluginScene"));

export function PluginForm() {
  const { form, plugins } = usePlugins();
  if (!form) return null;
  // a new window each time, with the values it starts with
  return <Window key={form.form.title + form.plugin} f={form} icon={plugins.find((p) => p.manifest.id === form.plugin)?.manifest.commands.find((c) => c.icon)?.icon} />;
}

function Window({ f, icon }: { f: OpenForm; icon: Parameters<typeof PluginIcon>[0]["icon"] }) {
  const { preview } = f;
  // choices and colors whose options the plugin gave anew, such as the places it found
  const fields = f.form.fields.map((x) => withOptions(x, "id" in x ? preview?.options[x.id] : undefined)), form = { ...f.form, fields };
  const [v, setV] = useState(() => valuesOf(form.fields));
  const set = (id: string, x: Value) => { const n = { ...v, [id]: x }; setV(n); f.change(n); };
  // it never stays in front of a working laser or another design
  const busy = useStore((s) => !!s.progress?.running || s.framing), tab = useStore((s) => s.tabId);
  const [mine] = useState(() => getState().tabId);
  useEffect(() => { if (busy || tab !== mine) f.close(null); }, [busy, tab]);
  // what was chosen isn't there any more: the first that is
  useEffect(() => {
    const gone = fields.flatMap((x) => (x.type === "choice" && preview?.options[x.id] && !x.options.some((o) => o.value === v[x.id]) ? [x] : []));
    if (gone.length) { const n = { ...v, ...Object.fromEntries(gone.map((x) => [x.id, x.options[0].value])) }; setV(n); f.change(n); }
  }, [preview]);
  // the plugin had the window change some values, such as the size of a model just picked: it knows of them already
  useEffect(() => { if (preview && Object.keys(preview.values).length) setV(preview.values as typeof v); }, [preview]);
  // a file dropped on the window goes to the field that takes it
  const files = form.fields.filter((x) => x.type === "file"), dropped = useRef<(paths: string[]) => void>(() => {});
  dropped.current = (paths) => void f.drop(paths).then((x) => x ? set(x.field, x.file) : toast(t("This window takes {kinds} files.", { kinds: files.flatMap((y) => y.extensions).map((y) => y.toUpperCase()).join(", ") }), "error")).catch((e) => toast(e instanceof Error ? e.message : String(e), "error"));
  useEffect(() => (files.length ? takeDrops((paths) => dropped.current(paths)) : undefined), []);
  const places = form.fields.flatMap((x) => (x.type === "place" ? [x] : [])), solid = !!places.length || !!preview?.scene;
  const problem = preview?.problem, stuck = !!problem || (f.working && Object.keys(preview?.options ?? {}).length > 0), viewed = form.fields.find((x) => x.type === "view"), painted = form.fields.find((x) => x.type === "brush");
  const isNodeOptimizer = f.plugin === "com.pilight.node-optimizer";
  const [picked, setPicked] = useState(0), at = tabAt(form, v, picked);
  // the handles in the 3D view are for the place on the tab in front, or else the first one
  const held = places.find((x) => form.tabs.length && onTab(form, x, at) && showing(x, v)) ?? places[0], partOf = (id: string) => preview?.scene?.parts.find((x) => x.field === id || (!x.field && id === places[0]?.id));
  const [brush, setBrush] = useState({ kind: painted?.options[0].value ?? "", size: painted?.size ?? 0 });
  return (
    <div className="modal-back" onKeyDown={(e) => e.key === "Escape" && f.close(null)}>
      <div className={`modal plugin-form ${f.pictures ? "wide" : ""} ${painted || viewed ? "painted" : ""} ${solid ? "solid custom-scrollbars" : ""} ${isNodeOptimizer ? "node-opt-wide" : ""}`} role="dialog" aria-label={form.title} data-modal-key={`plugin:${f.plugin}:${form.title}`}>
        <header>
          <PluginIcon icon={icon} size={22} />
          <h2>{form.title}</h2>
          {f.by && <span className="muted-text">{t("{name} plugin", { name: f.by })}</span>}
          <button className="icon-btn" onClick={() => f.close(null)} autoFocus>✕</button>
        </header>
        <div className="plugin-form-body">
          <div className="plugin-form-fields">
            {form.text && <p>{form.text}</p>}
            {form.tabs.length > 0 && (
              <div className="tabs plugin-tabs" role="tablist">
                {form.tabs.map((x, i) => <button key={i} type="button" role="tab" aria-selected={i === at} className={i === at ? "on" : ""} disabled={i !== at && tabAt(form, v, i) !== i} onClick={() => setPicked(i)}>{x.label}</button>)}
              </div>
            )}
            <PluginFields key={at} fields={form.fields.filter((x) => onTab(form, x, at))} values={v} set={set} typing={(id, n) => f.change({ ...v, [id]: n })} brush={brush} setBrush={setBrush} pick={(id): Promise<Picked | null> => f.pick(id)} fit={(id) => partOf(id)?.fit ?? null} />
          </div>
          {f.pictures && (
            <div className="plugin-form-side">
              {isNodeOptimizer ? (
                <NodeOptimizeCompare preview={preview} includeTexts={!!v.texts} working={f.working} />
              ) : solid ? (
                <div className="plugin-form-picture">
                  <Suspense fallback={null}><PluginScene scene={preview?.scene ?? null} held={held?.id ?? ""} places={places.map((x) => ({ id: x.id, now: v[x.id] as Placed, min: x.min, max: x.max, reach: x.reach, change: (n) => set(x.id, n) }))} /></Suspense>
                  {f.working && <span className="spinner plugin-form-busy" role="status" aria-label={t("Working…")} />}
                </div>
              ) : (
                <div className="plugin-form-picture">
                  <PluginPicture zooms p={preview} painting={painted ? { brush, kinds: painted.options.map((o) => o.value), strokes: v[painted.id] as Stroke[], change: (s) => set(painted.id, s) } : null}
                    viewing={viewed ? { now: v[viewed.id] as View, shown: (f.shown?.[viewed.id] ?? v[viewed.id]) as View, limits: viewed, change: (x) => set(viewed.id, x) } : null} />
                  {f.working && preview && <span className="spinner plugin-form-busy" role="status" aria-label={t("Working…")} />}
                </div>
              )}
              <div className={problem ? "plugin-warn" : "muted-text"}>{problem || preview?.note || "\u00a0"}</div>
              {!isNodeOptimizer && !viewed && (preview?.image || preview?.picture) && <div className="muted-text plugin-zoom-hint">{painted ? t("Scroll to zoom · Right-drag to pan") : t("Scroll to zoom · Drag to pan · Double-click to reset")}</div>}
              {!!preview?.rows.length && <PluginResult p={{ ...preview, picture: null, image: null, note: "", problem: "" }} />}
            </div>
          )}
        </div>
        <footer>
          {form.also && <button className="btn" disabled={stuck} onClick={() => f.close(v, true)}>{form.also}</button>}
          <span className="spacer" />
          <button className="btn" onClick={() => f.close(null)}>{t("Cancel")}</button>
          <button className="btn primary" disabled={stuck} onClick={() => f.close(v)}>{form.ok || t("OK")}</button>
        </footer>
      </div>
    </div>
  );
}
