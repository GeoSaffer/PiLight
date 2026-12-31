// A feature plugin's package (.piplugin): a zip with plugin.json (the manifest), one JavaScript file and its icons.
// Everything in it is checked here before any of it is used.
import { unzip } from "../lbvendor";
import { language, t } from "../i18n";
import { API } from "./boot";
import { plain } from "./check";
import { EXTENSION, readFields, type Field } from "./form";
import { cleanIcon, type PluginIcon } from "./icon";
import { STEPS, type StepAt } from "./steps";
import { known as knownReader } from "../cad/known";
import { metered } from "./wasm";
import { LIMITS } from "./engine";
import type { OwnPane } from "../dock";

export const PERMISSIONS = {
  "design.read": t("See your design: its shapes, images, layers and the project's name"),
  "design.write": t("Add, change and remove things in your design (you can undo it)"),
  "job.shapes": t("Change the shapes a layer cuts or engraves, on layers where you turn it on"),
  "camera": t("Do its part when you take a photo of the bed, and see that photo"),
  "focus": t("Do its part when you measure the material or focus, or do it instead of PiLight, and suggest a height"),
  "laser.read": t("See which lasers you have, and when jobs start and end"),
  "network.local": t("Talk to devices on your network, such as a smart plug, after you allow each one"),
  "maps": t("Look up places and download maps of them, from public map services on the internet"),
} as const;
export type Permission = keyof typeof PERMISSIONS;

/** what a plugin can listen for, and the permission it takes */
export const EVENTS: Record<string, Permission | null> = {
  "tab.opened": "design.read", "tab.activated": "design.read", "tab.closed": "design.read",
  "project.opened": "design.read", "project.saved": "design.read",
  "design.changed": "design.read", "selection.changed": "design.read", "page.changed": "design.read",
  "layer.added": "design.read", "layer.changed": "design.read", "layer.removed": "design.read",
  "laser.added": "laser.read", "laser.changed": "laser.read", "laser.removed": "laser.read", "laser.connected": "laser.read", "laser.disconnected": "laser.read", "laser.state": "laser.read",
  "job.prepared": "laser.read", "job.started": "laser.read", "job.paused": "laser.read", "job.resumed": "laser.read", "job.finished": "laser.read", "job.stopped": "laser.read",
  "units.changed": null,
};

/** what PiLight runs on, for a plugin that isn't for all of them (the user, 2026-12-27). A Raspberry Pi is Linux. */
export const PLATFORMS = { mac: "Mac", windows: "Windows", linux: "Linux" } as const;
export type Platform = keyof typeof PLATFORMS;
const ALL = Object.keys(PLATFORMS) as Platform[];
export const platform = (): Platform => (/Mac/.test(navigator.platform) ? "mac" : /Win/.test(navigator.platform) ? "windows" : "linux");
/** the ones named, in PiLight's order; anything else is left out. None at all: every one. */
export const readPlatforms = (v: unknown): Platform[] => { const l = Array.isArray(v) ? ALL.filter((p) => v.includes(p)) : ALL; return l.length || (Array.isArray(v) && v.length) ? l : ALL; };
export const platformNames = (l: Platform[]) => l.map((p) => PLATFORMS[p]).join(", ");
/** the menus a plugin's items can go in ("workspace": right-click on the design), at the end of each */
export const MENUS = ["file", "edit", "arrange", "tools", "view", "help", "workspace"] as const;
/** what a right-click on the design is about: a workspace item can be only for some of these. "nodes": while editing a shape's
 *  nodes, in that menu, only for those that say so (the user, 2026-12-27) */
export const WHEN = ["nothing", "shapes", "pictures", "nodes"] as const;
export type When = (typeof WHEN)[number];
export type MenuName = (typeof MENUS)[number];
/** the toolbars its buttons can go on ("plugins": the toolbar only plugins have), and the pullouts Apps and Nodes on the left */
export const BARS = ["file", "edit", "view", "arrange", "shape", "modes", "settings", "plugins", "apps", "nodes"] as const;
export type BarName = (typeof BARS)[number];
/** PiLight's own panels its buttons can go in, in a row at the bottom (the user, 2026-12-26) */
export const HOST_PANELS = ["layers", "laser", "console", "move", "job", "history", "printcut", "rotary"] as const satisfies readonly OwnPane[];
export type HostPanel = (typeof HOST_PANELS)[number];
/** `whileRunning`: it can be pressed while the laser works too */
export interface PanelButton { panel: HostPanel; command: string; whileRunning: boolean }

/** The lasers something is for: any of these (none given: every laser). What's left empty doesn't matter. */
export interface LaserSpec { maker: string; model: string; type: string }
const TYPES = ["diode", "co2", "fiber", "mopa", "uv", "plasma", "blade"];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const madeFor = (l: LaserSpec[], m: { maker?: string; model?: string; kind: string } | null) =>
  !l.length || (!!m && l.some((x) => (!x.type || x.type === m.kind) && (!x.maker || same(x.maker, m.maker ?? "")) && (!x.model || same(x.model, m.model ?? ""))));

/** A panel on the right: its fields, and what the plugin says of them under those */
export interface PanelSpec { id: string; title: string; fields: Field[]; lasers: LaserSpec[] }
/** Its settings in a layer's settings, on layers of these types */
export interface LayerSpec { title: string; types: LayerType[]; fields: Field[]; lasers: LaserSpec[] }
export const LAYER_TYPES = ["cut", "line", "engrave"] as const;
export type LayerType = (typeof LAYER_TYPES)[number];
/** A drawing tool, on the left with PiLight's own */
export interface ToolSpec { id: string; title: string; hint: string; icon: PluginIcon; lasers: LaserSpec[] }
/** A type of box in the Box Maker's pulldown, with the fields under it (boxes.ts) */
export interface BoxSpec { id: string; title: string; hint: string; fields: Field[]; lasers: LaserSpec[] }
/** Its part at a set moment */
export interface StepSpec { at: StepAt; title: string; lasers: LaserSpec[] }
export interface Command { id: string; title: string; icon: PluginIcon | null; needs: "selection" | null; lasers: LaserSpec[] }
export interface Manifest {
  id: string;
  name: string;
  version: string;
  api: number;
  publisher: string;
  description: string;
  /** the computers its file loads on while it's written or tested (computer_id.rs); one from PiLight's list needs none */
  computers: string[];
  /** what it's for; anywhere else it isn't offered and stays off */
  platforms: Platform[];
  permissions: Permission[];
  /** the lasers all of it is for */
  lasers: LaserSpec[];
  /** events that start it, besides its commands */
  events: string[];
  commands: Command[];
  menus: { menu: MenuName; command: string; /** none: always, but not while editing nodes */ when?: When[] }[];
  /** `start`: before PiLight's own buttons (on the Node pullout: beside the tools in its top row) */
  toolbar: { bar: BarName; command: string; position: "start" | "end" }[];
  panelButtons: PanelButton[];
  panels: PanelSpec[];
  layer: LayerSpec | null;
  tools: ToolSpec[];
  steps: StepSpec[];
  boxes: BoxSpec[];
  /** files it opens: one dropped on the design runs the command, told which file */
  files: { extensions: string[]; command: string }[];
}
/** `native`: its compiled code (WebAssembly), if it has any */
export interface Package {
  manifest: Manifest;
  source: string;
  native: Uint8Array | null;
  /** the reader of STEP and IGES files it brings along, if it does (cad/solids.ts) */
  solids: Uint8Array | null;
  /** PiLight checked and signed it, with this key (null: nobody did) */
  signed: string | null;
  /** its own texts in the language in use, by the English */
  texts: Record<string, string>;
  /** its description in the languages it's in, for the registry's list */
  described: Record<string, string>;
  /** its file's, in bytes */
  size: number;
}

/** A file's size as people read it: 97 KB, 2.3 MB (thousands, as the Finder and the stores count them) */
export const sizeText = (bytes: number) => (bytes < 999_500 ? t("{v} KB", { v: Math.max(1, Math.round(bytes / 1000)) }) : t("{v} MB", { v: (bytes / 1e6).toLocaleString(language(), { maximumFractionDigits: 1 }) }));
export const MAX_FILE = 5 << 20;
const MAX_UNPACKED = 20 << 20;
/** a reverse domain name in lowercase, such as com.example.jigsaw */
export const ID = /^[a-z][a-z0-9-]{0,40}(\.[a-z0-9][a-z0-9-]{0,40}){1,5}$/;
/** a computer's ID, as the Plugins window shows it */
const COMPUTER = /^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/;
const COMMAND = /^[a-zA-Z][a-zA-Z0-9-]{0,40}$/;

const bad = (what: string) => new Error(t("plugin.json: {problem}", { problem: what }));
const list = (v: unknown, what: string): unknown[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 100) throw bad(`${what} must be a list.`);
  return v;
};
const known = (o: object, keys: string[], where: string) => {
  const odd = Object.keys(o).find((k) => !keys.includes(k));
  // something it needs that this PiLight doesn't have: better said than quietly missing
  if (odd) throw bad(t("this PiLight doesn't know “{what}” ({where}). The plugin may need a newer PiLight.", { what: plain(odd, 40), where }));
};
const obj = (v: unknown, what: string) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(`${what} must be an object.`);
  return v as Record<string, unknown>;
};

/** The texts a plugin has in one language (locales/<code>.json): the English, and what it is there */
function readTexts(file: string, path: string): Record<string, string> {
  let raw: unknown;
  try { raw = JSON.parse(file.replace(/^\uFEFF/, "")); } catch { throw new Error(`${path} can't be read.`); }
  const all = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw) : null;
  if (file.length > 200_000 || !all || all.length > 2000 || all.some(([, v]) => typeof v !== "string" || v.length > 2000)) throw new Error(`${path} can't be read.`);
  return Object.fromEntries((all as [string, string][]).filter(([, v]) => v));
}
const SHOWN = ["title", "label", "hint", "text", "description"];
/** plugin.json with what the user sees of it in their language */
const translated = (v: unknown, texts: Record<string, string>, key = ""): unknown =>
  Array.isArray(v) ? v.map((x) => translated(x, texts))
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, translated(x, texts, k)]))
  : typeof v === "string" && SHOWN.includes(key) && Object.prototype.hasOwnProperty.call(texts, v) ? texts[v] : v;

/** Read and check a manifest. `icon`: an icon file's text, or null if there's no such file. */
export function readManifest(text: string, icon: (path: string) => string | null, texts: Record<string, string> = {}): Manifest & { main: string; wasm: string | null; solids: string | null } {
  let raw: unknown;
  try { raw = translated(JSON.parse(text.replace(/^\uFEFF/, "")), texts); } catch { throw bad("not valid JSON."); }
  const m = obj(raw, "it");
  known(m, ["$schema", "id", "name", "version", "api", "publisher", "description", "main", "wasm", "solids", "computers", "platforms", "permissions", "lasers", "activate", "contributes"], "plugin.json");
  if (typeof m.id !== "string" || !ID.test(m.id)) throw bad("id must be a reverse domain name in lowercase, such as com.example.jigsaw.");
  const name = plain(m.name, 40);
  if (!name) throw bad("name is missing.");
  // it can't pass itself off as PiLight's own (the letters only, so not by spacing or punctuation either)
  if (/^pilight/i.test(name.replace(/[^\p{L}]/gu, ""))) throw bad("name can't start with PiLight.");
  if (typeof m.version !== "string" || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(m.version)) throw bad("version must be three numbers, such as 1.0.0.");
  if (typeof m.api !== "number" || !Number.isInteger(m.api) || m.api < 1) throw bad("api must be a whole number.");
  if (m.api > API) throw new Error(t("{name} needs a newer PiLight.", { name }));
  if (typeof m.main !== "string" || !/^[\w./-]+\.js$/.test(m.main)) throw bad("main must name a .js file.");
  for (const k of ["wasm", "solids"] as const) if (m[k] !== undefined && (typeof m[k] !== "string" || !/^[\w./-]+\.wasm$/.test(m[k]))) throw bad(`${k} must name a .wasm file.`);
  const platforms = m.platforms === undefined ? ALL : (list(m.platforms, "platforms") as Platform[]);
  if (!platforms.length || platforms.some((p) => !ALL.includes(p))) throw bad(`platforms must be some of ${ALL.join(", ")}.`);
  const computers = list(m.computers, "computers").map((c) => {
    if (typeof c !== "string" || !COMPUTER.test(c)) throw bad("computers must be IDs such as 7K3F-9QXA-2MWD, as the Plugins window shows them.");
    return c;
  });
  const permissions = [...new Set(list(m.permissions, "permissions"))].map((p) => {
    if (typeof p !== "string" || !Object.prototype.hasOwnProperty.call(PERMISSIONS, p)) throw bad(t("this PiLight doesn't know “{what}” ({where}). The plugin may need a newer PiLight.", { what: plain(String(p), 40), where: "permissions" }));
    return p as Permission;
  });

  const lasersOf = (v: unknown) => list(v, "lasers").map((l): LaserSpec => {
    const x = obj(l, "a laser"), maker = plain(x.maker, 60), model = plain(x.model, 60), type = plain(x.type, 20);
    known(x, ["maker", "model", "type"], "lasers");
    if (type && !TYPES.includes(type)) throw bad(`a laser's type must be one of ${TYPES.join(", ")}.`);
    if (!maker && (model || !type)) throw bad("a laser needs its maker or type.");
    return { maker, model, type };
  });
  const c = obj(m.contributes ?? {}, "contributes");
  known(c, ["commands", "menus", "toolbar", "panelButtons", "panels", "layer", "tools", "steps", "boxes", "files"], "contributes");
  const iconOf = (v: unknown, of: string): PluginIcon => {
    const svg = typeof v === "string" ? icon(v) : null;
    if (svg === null) throw bad(`the icon of ${of} isn't in the package.`);
    const r = cleanIcon(svg);
    if (typeof r === "string") throw bad(`the icon of ${of}: ${r}`);
    return r;
  };
  const commands = list(c.commands, "commands").map((v): Command => {
    const o = obj(v, "a command");
    known(o, ["id", "title", "icon", "needs", "lasers"], "commands");
    if (typeof o.id !== "string" || !COMMAND.test(o.id)) throw bad("a command's id is letters, numbers and dashes.");
    const title = plain(o.title, 60);
    if (!title) throw bad(`the command ${o.id} has no title.`);
    if (o.needs !== undefined && o.needs !== "selection") throw bad("needs can only be \"selection\".");
    return { id: o.id, title, icon: o.icon === undefined ? null : iconOf(o.icon, o.id), needs: o.needs === "selection" ? "selection" : null, lasers: lasersOf(o.lasers) };
  });
  if (new Set(commands.map((x) => x.id)).size !== commands.length) throw bad("two commands have the same id.");
  const command = (v: unknown) => {
    if (!commands.some((x) => x.id === v)) throw bad(`there's no command ${plain(String(v), 40)}.`);
    return v as string;
  };
  const menus = list(c.menus, "menus").map((v) => {
    const o = obj(v, "a menu item");
    known(o, ["menu", "command", "when"], "menus");
    if (!MENUS.includes(o.menu as MenuName)) throw bad(`menu must be one of ${MENUS.join(", ")}.`);
    if (o.when !== undefined && (o.menu !== "workspace" || !Array.isArray(o.when) || !o.when.length || !o.when.every((w) => WHEN.includes(w as When)))) throw bad(`when is only for the workspace menu, and is a list of ${WHEN.join(", ")}.`);
    return { menu: o.menu as MenuName, command: command(o.command), ...(o.when ? { when: [...new Set(o.when as When[])] } : {}) };
  });
  const toolbar = list(c.toolbar, "toolbar").map((v) => {
    const o = obj(v, "a toolbar button");
    known(o, ["bar", "command", "position"], "toolbar");
    if (!BARS.includes(o.bar as BarName)) throw bad(`bar must be one of ${BARS.join(", ")}.`);
    if (o.position !== undefined && o.position !== "start" && o.position !== "end") throw bad("a toolbar button's position is start or end.");
    return { bar: o.bar as BarName, command: command(o.command), position: (o.position ?? "end") as "start" | "end" };
  });
  // a few places, not a whole toolbar of one plugin's
  if (menus.length > 20 || toolbar.length > 10) throw bad("at most 20 menu items and 10 toolbar buttons.");
  const panelButtons = list(c.panelButtons, "panelButtons").map((v): PanelButton => {
    const o = obj(v, "a panel's button");
    known(o, ["panel", "command", "whileRunning"], "panelButtons");
    if (!HOST_PANELS.includes(o.panel as HostPanel)) throw bad(`panel must be one of ${HOST_PANELS.join(", ")}.`);
    if (o.whileRunning !== undefined && typeof o.whileRunning !== "boolean") throw bad("whileRunning is true or false.");
    return { panel: o.panel as HostPanel, command: command(o.command), whileRunning: o.whileRunning === true };
  });
  if (HOST_PANELS.some((p) => panelButtons.filter((b) => b.panel === p).length > 2)) throw bad("at most 2 buttons in each of PiLight's panels.");

  const fieldsOf = (v: unknown, what: string, buttons: boolean) => {
    try { return readFields(v ?? [], buttons); } catch (e) { throw bad(`${what}: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const panels = list(c.panels, "panels").map((v): PanelSpec => {
    const o = obj(v, "a panel");
    known(o, ["id", "title", "fields", "lasers"], "panels");
    if (typeof o.id !== "string" || !COMMAND.test(o.id)) throw bad("a panel's id is letters, numbers and dashes.");
    const title = plain(o.title, 24);
    if (!title) throw bad(`the panel ${o.id} has no title.`);
    return { id: o.id, title, fields: fieldsOf(o.fields, `the panel ${o.id}`, true), lasers: lasersOf(o.lasers) };
  });
  if (panels.length > 4 || new Set(panels.map((x) => x.id)).size !== panels.length) throw bad("at most 4 panels, each with its own id.");
  // a request names a password by its field alone
  const passwords = panels.flatMap((x) => x.fields.flatMap((f) => (f.type === "password" ? [f.id] : [])));
  if (new Set(passwords).size !== passwords.length) throw bad("give each password field its own id, in all the panels together.");
  if (passwords.length && !permissions.includes("network.local")) throw bad("a password field needs the permission network.local.");
  let layer: LayerSpec | null = null;
  if (c.layer !== undefined) {
    const o = obj(c.layer, "layer");
    known(o, ["title", "types", "fields", "lasers"], "layer");
    if (!permissions.includes("job.shapes")) throw bad("layer needs the permission job.shapes.");
    const types = list(o.types ?? LAYER_TYPES, "types") as LayerType[];
    if (!types.length || types.some((x) => !LAYER_TYPES.includes(x))) throw bad(`types must be some of ${LAYER_TYPES.join(", ")}.`);
    layer = { title: plain(o.title, 40) || name, types, fields: fieldsOf(o.fields, "layer", false), lasers: lasersOf(o.lasers) };
  }

  const tools = list(c.tools, "tools").map((v): ToolSpec => {
    const o = obj(v, "a tool");
    known(o, ["id", "title", "hint", "icon", "lasers"], "tools");
    if (typeof o.id !== "string" || !COMMAND.test(o.id)) throw bad("a tool's id is letters, numbers and dashes.");
    const title = plain(o.title, 40);
    if (!title) throw bad(`the tool ${o.id} has no title.`);
    return { id: o.id, title, hint: plain(o.hint, 100), icon: iconOf(o.icon, o.id), lasers: lasersOf(o.lasers) };
  });
  if (tools.length > 4 || new Set(tools.map((x) => x.id)).size !== tools.length) throw bad("at most 4 tools, each with its own id.");
  const steps = list(c.steps, "steps").map((v): StepSpec => {
    const o = obj(v, "a step");
    known(o, ["at", "title", "lasers"], "steps");
    if (!STEPS.includes(o.at as StepAt)) throw bad(`at must be one of ${STEPS.join(", ")}.`);
    const needs = (o.at as string).startsWith("photo") ? "camera" : "focus", title = plain(o.title, 20);
    if (!permissions.includes(needs)) throw bad(`${o.at} needs the permission ${needs}.`);
    if (o.at === "focus.measure" && !title) throw bad("focus.measure needs a title, for its button.");
    return { at: o.at as StepAt, title, lasers: lasersOf(o.lasers) };
  });
  if (new Set(steps.map((x) => x.at)).size !== steps.length) throw bad("two steps are at the same moment.");

  const boxes = list(c.boxes, "boxes").map((v): BoxSpec => {
    const o = obj(v, "a box");
    known(o, ["id", "title", "hint", "fields", "lasers"], "boxes");
    if (typeof o.id !== "string" || !COMMAND.test(o.id)) throw bad("a box's id is letters, numbers and dashes.");
    const title = plain(o.title, 40);
    if (!title) throw bad(`the box ${o.id} has no title.`);
    return { id: o.id, title, hint: plain(o.hint, 100), fields: fieldsOf(o.fields, `the box ${o.id}`, false), lasers: lasersOf(o.lasers) };
  });
  if (boxes.length > 20 || new Set(boxes.map((x) => x.id)).size !== boxes.length) throw bad("at most 20 boxes, each with its own id.");

  const files = list(c.files, "files").map((v) => {
    const o = obj(v, "a kind of file");
    known(o, ["extensions", "command"], "files");
    const extensions = list(o.extensions, "extensions") as string[];
    if (!extensions.length || extensions.length > 20 || extensions.some((x) => typeof x !== "string" || !EXTENSION.test(x))) throw bad("extensions are such as \"stl\", without the dot.");
    return { extensions, command: command(o.command) };
  });

  const events: string[] = [];
  for (const v of list(m.activate, "activate")) {
    const [kind, what] = typeof v === "string" ? [v.slice(0, v.indexOf(":")), v.slice(v.indexOf(":") + 1)] : ["", ""];
    if (kind === "command") command(what); // a command starts it anyway
    else if (kind === "event" && Object.prototype.hasOwnProperty.call(EVENTS, what)) {
      const p = EVENTS[what];
      if (p && !permissions.includes(p)) throw bad(`${what} needs the permission ${p}.`);
      events.push(what);
    } else throw bad(`activate: ${plain(String(v), 60)} isn't command:… or event:….`);
  }
  return { id: m.id, name, version: m.version, api: m.api, publisher: plain(m.publisher, 60), description: plain(m.description, 300), main: m.main, wasm: (m.wasm as string | undefined) ?? null, solids: (m.solids as string | undefined) ?? null, computers, platforms: readPlatforms(platforms), permissions, lasers: lasersOf(m.lasers), events, commands, menus, toolbar, panelButtons, panels, layer, tools, steps, boxes, files };
}

/** Read a .piplugin file. Throws with a message to show. `checked`: its compiled code too (done again when it starts). */
export async function readPackage(bytes: Uint8Array, checked = false): Promise<Package> {
  if (bytes.length > MAX_FILE) throw new Error(t("The plugin's file is too big (5 MB at most)."));
  const files = await unzip(bytes, MAX_UNPACKED).catch((e) => { throw new Error(t("It isn't a plugin file ({error}).", { error: e instanceof Error ? e.message : String(e) })); });
  const text = (path: string) => { const f = files.get(path); return f ? new TextDecoder().decode(f) : null; };
  const json = text("plugin.json");
  if (json === null) throw new Error(t("It isn't a plugin file ({error}).", { error: t("there's no plugin.json in it") }));
  const all = new Map([...files.keys()].flatMap((f): [string, Record<string, string>][] => {
    const code = /^locales\/([a-z]{2,3}(-[A-Za-z]{2,8})?)\.json$/.exec(f)?.[1];
    return code ? [[code, readTexts(text(f)!, f)]] : [];
  }));
  const texts = all.get(language()) ?? {};
  const { main, wasm, solids: reader, ...manifest } = readManifest(json, text, texts), english = readManifest(json, text).description;
  const described = Object.fromEntries([...all].flatMap(([code, l]) => (l[english] ? [[code, plain(l[english], 300)]] : [])));
  const source = text(main);
  if (source === null) throw bad(`${main} isn't in the package.`);
  const native = wasm === null ? null : files.get(wasm) ?? null;
  if (wasm !== null && !native) throw bad(`${wasm} isn't in the package.`);
  if (native && checked) metered(native, LIMITS.nativeMemory); // said now, not when it's first used
  const solids = reader === null ? null : files.get(reader) ?? null;
  if (reader !== null && !solids) throw bad(`${reader} isn't in the package.`);
  if (solids && checked && !(await knownReader(solids))) throw bad(`${reader} isn't the reader of STEP and IGES files PiLight knows.`);
  return { manifest, source, native, solids, signed: null, texts, described, size: bytes.length };
}
