// The Plugins window (Tools ▸ Plugins…): PiLight's list to browse, and the feature plugins installed, each on or off, what it may do and what it last said. One goes in
// after a look at what it asks for. Files can be loaded only in Developer Mode, and only those made for this computer.
import { useEffect, useState } from "react";
import { ask, open as openFile } from "@tauri-apps/plugin-dialog";
import { getState, setState, toast, useStore } from "../lib/store";
import { blockedIn, checkList, elsewhere, fetchListed, forHere, forPlatform, forgetDevice, installPlugin, readPluginFile, removePlugin, resumePlugins, setDeveloper, setPluginOn, usePlugins, updateOf, useWith, type Plugin } from "../lib/plugins/host";
import { API } from "../lib/plugins/boot";
import { PERMISSIONS, platform, platformNames, sizeText, type Package } from "../lib/plugins/manifest";
import { categoriesOf, categoryName, updateFor, type Category, type Listed, type PluginList } from "../lib/plugins/online";
import type { PluginIcon as Icon } from "../lib/plugins/icon";
import { MenuIcon } from "./MenuIcon";
import { Toggle } from "./fields";
import { t } from "../lib/i18n";
import { getPrefs } from "../lib/prefs";

/** A plugin's icon (made safe when its package was read); without one, the plug */
export function PluginIcon({ icon, size = 18 }: { icon: Icon | null | undefined; size?: number }) {
  if (!icon) return <MenuIcon id="tools.plugins" size={size} />;
  return <svg width={size} height={size} viewBox={icon.viewBox} aria-hidden dangerouslySetInnerHTML={{ __html: icon.body }} />;
}

/** What it may do; `had`: what the version there is already may, so anything more is pointed out */
const Can = ({ p, had }: { p: Package; had?: Package }) => (
  <ul className="plugin-can">
    {p.manifest.permissions.length ? p.manifest.permissions.map((x) => <li key={x}>{PERMISSIONS[x]}{had && !had.manifest.permissions.includes(x) && <b className="plugin-new"> {t("New")}</b>}</li>) : <li>{t("Nothing in your design or about your lasers")}</li>}
  </ul>
);
/** `list`: the same version there has the size of what's downloaded, signature and all, so both tabs say the same */
const By = ({ p, list }: { p: Package; list: PluginList | null }) => (
  <span className="muted-text">{p.manifest.version}{p.manifest.publisher && ` · ${p.manifest.publisher}`} · {sizeText(list?.plugins.find((e) => e.id === p.manifest.id && e.version === p.manifest.version)?.size || p.size)} · {platformNames(p.manifest.platforms)} · {p.manifest.id}</span>
);

export function PluginsDialog() {
  const open = useStore((s) => s.pluginsOpen);
  const st = usePlugins(), machines = useStore((s) => s.machines);
  /** the file just picked, before it's agreed to */
  const [pick, setPick] = useState<(Package & { b64: string }) | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [browse, setBrowse] = useState(false);
  const [find, setFind] = useState("");
  const [category, setCategory] = useState<Category | null>(null);
  /** the listed plugin being fetched */
  const [busy, setBusy] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const look = () => { setTrouble(null); checkList().catch((e) => setTrouble(e instanceof Error ? e.message : String(e))); };
  // Installed has the updates (the user, 2026-12-27), so it looks too, unless checking for them is off
  useEffect(() => { if (open && (browse || (st.hasList && getPrefs().checkUpdatesOnStart && st.plugins.some((p) => p.signed !== null)))) look(); }, [open, browse]);
  // files dropped on PiLight, each shown once the one before it is installed or cancelled
  const dropped = useStore((s) => s.pluginFiles), [reading, setReading] = useState(false);
  useEffect(() => {
    if (!open || pick || reading || !dropped.length) return;
    setReading(true);
    readPluginFile(dropped[0])
      .then((p) => { if (getState().pluginsOpen) setPick(p); }, (e) => toast(e instanceof Error ? e.message : String(e), "error"))
      .finally(() => { setState((s) => ({ pluginFiles: s.pluginFiles.slice(1) })); setReading(false); });
  }, [open, pick, reading, dropped]);
  if (!open) return null;
  const close = () => { setPick(null); setBrowse(false); setState({ pluginsOpen: false, pluginFiles: [] }); };
  const load = async () => {
    const path = await openFile({ multiple: false, filters: [{ name: t("PiLight plugin"), extensions: ["piplugin"] }] });
    if (typeof path !== "string") return;
    try {
      setPick(await readPluginFile(path));
    } catch (e) { toast(e instanceof Error ? e.message : String(e), "error"); }
  };
  const add = async () => {
    try { await installPlugin(pick!, pick!.b64); setPick(null); } catch (e) { toast(e instanceof Error ? e.message : String(e), "error"); }
  };
  /** Fetch a listed one; an update that asks for nothing new goes straight in, anything else is shown first */
  const get = async (e: Listed) => {
    setBusy(e.id);
    try {
      const p = await fetchListed(e), had = st.plugins.find((x) => x.manifest.id === e.id);
      if (had && had.signed !== null && p.manifest.permissions.every((x) => had.manifest.permissions.includes(x))) {
        await installPlugin(p, p.b64, had.on);
        toast(t("{name} is now version {version}.", { name: e.name, version: e.version }));
      } else setPick(p);
    } catch (x) { toast(x instanceof Error ? x.message : String(x), "error"); }
    setBusy(null);
  };
  const remove = async (p: Plugin) => {
    if (await ask(t("Remove {name}?", { name: p.manifest.name }), { title: t("Plugins"), kind: "warning" })) await removePlugin(p.manifest.id);
  };
  const categories = categoriesOf(st.list?.plugins ?? []), only = categories.some((c) => c.id === category) ? category : null;
  // a search looks through all of them
  const listed = (st.list?.plugins ?? []).filter((e) => (find.trim() || !only || e.category === only) && `${e.name} ${e.publisher} ${e.description}`.toLowerCase().includes(find.trim().toLowerCase()));
  const old = pick && st.plugins.find((p) => p.manifest.id === pick.manifest.id);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal plugins-dialog custom-scrollbars" role="dialog" aria-label={t("Plugins")}>
        <header>
          <h2>{t("Plugins")}</h2>
          <button className="icon-btn" onClick={close} autoFocus>✕</button>
        </header>
        {!pick && st.hasList && (
          <div className="segmented plugins-tabs">
            <button className={browse ? "" : "on"} onClick={() => setBrowse(false)}>{t("Installed")}</button>
            <button className={browse ? "on" : ""} onClick={() => setBrowse(true)}>{t("Browse")}</button>
          </div>
        )}
        {pick ? (
          <div className="plugins-body">
            <div className="plugin-head">
              <PluginIcon icon={pick.manifest.commands.find((c) => c.icon)?.icon} size={28} />
              <div><b>{pick.manifest.name}</b><By p={pick} list={st.list} /></div>
            </div>
            {pick.manifest.description && <p>{pick.manifest.description}</p>}
            <div>{t("It will be able to:")}</div>
            <Can p={pick} had={old || undefined} />
            <p className="muted-text">{pick.manifest.permissions.includes("network.local")
              ? t("It can't start or move your laser, change speed or power, open files or reach the internet. A device you allow could pass on what it's sent.")
              : t("It can't start or move your laser, change speed or power, open files or go online.")}</p>
            {pick.signed !== null ? <p className="plugin-good">✓ {t("Checked by PiLight")}</p> : <p className="plugin-warn">{t("Nobody has checked this plugin. Install it only if you trust where it came from.")}</p>}
          </div>
        ) : browse && st.hasList ? (
          <>
          {st.list && (
            <div className="plugins-find">
              <input type="search" placeholder={t("Search plugins")} aria-label={t("Search plugins")} value={find} onChange={(e) => setFind(e.target.value)} />
              {categories.length > 0 && !find.trim() && (
                <div className="plugins-categories" role="group" aria-label={t("Categories")}>
                  {[{ id: null, count: st.list.plugins.length }, ...categories].map((c) => (
                    <button key={c.id ?? "all"} className={only === c.id ? "on" : ""} aria-pressed={only === c.id} onClick={() => setCategory(c.id)}>
                      {c.id ? categoryName(c.id) : t("All||plugins")} <span>{c.count}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="plugins-body">
            {trouble && <p className="plugin-warn">{trouble} <button className="btn small" onClick={look}>{t("Try Again")}</button></p>}
            {!st.list && !trouble && <p className="muted-text">{t("Reading the list…")}</p>}
            {st.list && (
              <>
                {!listed.length && <p className="muted-text">{find ? t("No plugin matches.") : t("The list is empty.")}</p>}
                {listed.map((e) => {
                  const had = st.plugins.find((p) => p.manifest.id === e.id), 
                    // one loaded from a file can be replaced by the listed one here; updates are under Installed
                    here = had && (had.signed !== null || had.included || !updateFor(st.list, e.id, had.manifest.version));
                  return (
                    <div key={e.id} className="plugin">
                      <div className="plugin-head">
                        <PluginIcon icon={e.icon} size={28} />
                        <div><b>{e.name}</b><span className="muted-text">{e.version}{e.publisher && ` · ${e.publisher}`}{e.size > 0 && ` · ${sizeText(e.size)}`} · {platformNames(e.platforms)}</span></div>
                        {e.api > API ? <span className="muted-text">{t("Needs a newer PiLight")}</span>
                          : !e.platforms.includes(platform()) ? <span className="muted-text">{t("Only for {platforms}", { platforms: platformNames(e.platforms) })}</span>
                          : here ? <span className="plugin-good">✓ {t("Installed")}</span>
                          : <button className="btn small primary" disabled={busy !== null} onClick={() => get(e)}>{busy === e.id ? t("Fetching…") : t("Install")}</button>}
                      </div>
                      {e.description && <div>{e.description}</div>}
                    </div>
                  );
                })}
              </>
            )}
          </div>
          </>
        ) : (
          <div className="plugins-body">
            {st.paused && (
              <div className="plugin-paused">
                <span>{st.paused === "asked" ? t("PiLight started without plugins.") : t("PiLight stopped right after its plugins started last time, so they're off.")}</span>
                <button className="btn small" onClick={resumePlugins}>{t("Turn Them On")}</button>
              </div>
            )}
            {!st.plugins.length && <p className="muted-text">{t("No plugins yet.")}</p>}
            {st.plugins.map((p) => {
              const { id, name, description, commands, version } = p.manifest, block = blockedIn(st, p), here = forHere(st, p), update = updateOf(st, p);
              return (
                <div key={id} className={`plugin ${p.on && !st.paused && !block && here ? "" : "off"}`}>
                  <div className="plugin-head">
                    <PluginIcon icon={commands.find((c) => c.icon)?.icon} size={28} />
                    <div><b>{name}{p.signed !== null && <span className="plugin-good" title={t("Checked by PiLight")}> ✓</span>}</b><By p={p} list={st.list} /></div>
                    {update && <button className="btn small primary" disabled={busy !== null} onClick={() => get(update)}>{busy === id ? t("Fetching…") : t("Update to {version}", { version: update.version })}</button>}
                    {!block && here && <Toggle label={t("On")} value={p.on} onChange={(on) => setPluginOn(id, on)} />}
                    <button className="btn small" onClick={() => setShown(shown === id ? null : id)}>{shown === id ? t("Hide details") : t("Show details")}</button>
                    {!p.included && <button className="btn small" onClick={() => remove(p)}>{t("Remove")}</button>}
                  </div>
                  {description && <div>{description}</div>}
                  {p.included ? <div className="muted-text">{t("Comes with PiLight")}</div> : p.signed === null && <div className="muted-text">{t("Not checked by PiLight")}</div>}
                  {!here && <div className="plugin-warn">{!forPlatform(p) ? t("Off, because it's only for {platforms}.", { platforms: platformNames(p.manifest.platforms) }) : t("Off, because it isn't made for this computer. Its author can add this computer's ID to it.")}</div>}
                  {block && <div className="plugin-warn">{t("Turned off by PiLight: {why}", { why: block.why })}</div>}
                  {p.on && !block && here && elsewhere(p) && <div className="muted-text">{t("Not for this laser")}</div>}
                  {p.only && (
                    <div className="plugin-only">
                      <span className="muted-text">{t("Only with {lasers}", { lasers: machines.filter((m) => p.only!.includes(m.id)).map((m) => m.name).join(", ") || "—" })}</span>
                      <button className="btn small" onClick={() => useWith(id, null)}>{t("Use with All Lasers")}</button>
                    </div>
                  )}
                  {p.ended && <div className="plugin-warn">{t("Stopped: {why}", { why: p.ended })}</div>}
                  {shown === id && (
                    <>
                      <Can p={p} />
                      {p.devices.map((d) => (
                        <div key={d} className="plugin-device">
                          <span>{t("May talk to {device}", { device: d })}</span>
                          <button className="btn small" onClick={() => forgetDevice(id, d)}>{t("Stop Allowing")}</button>
                        </div>
                      ))}
                      <div className="plugin-log">
                        {p.log.length ? p.log.map((l, i) => <div key={i} className={l.kind}>{new Date(l.at).toLocaleTimeString()} {l.text}</div>) : t("It hasn't said anything yet.")}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
            <div className="plugin-developer">
              <Toggle label={t("Developer Mode")} value={st.developer} onChange={setDeveloper} />
              {st.developer && (
                <>
                  <span className="muted-text">{t("For writing and testing plugins. PiLight loads plugin files whose plugin.json lists this computer's ID.")}</span>
                  <div className="plugin-device">
                    <span>{t("This computer's ID:")} <code>{st.computer || "—"}</code></span>
                    {st.computer && <button className="btn small" onClick={() => navigator.clipboard.writeText(st.computer).then(() => toast(t("Copied.")), (e) => toast(String(e), "error"))}>{t("Copy")}</button>}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
        <footer>
          {!pick && !browse && st.developer && <><button className="btn" onClick={load}>{t("Load from File…")}</button><span className="muted-text">{t("or drop a plugin file here")}</span></>}
          <span className="spacer" />
          {pick ? (
            <>
              <button className="btn" onClick={() => setPick(null)}>{t("Cancel")}</button>
              <button className="btn primary" onClick={add}>{old ? t("Replace {version}", { version: old.manifest.version }) : t("Install")}</button>
            </>
          ) : (
            <button className="btn primary" onClick={close}>{t("Done")}</button>
          )}
        </footer>
      </div>
    </div>
  );
}
