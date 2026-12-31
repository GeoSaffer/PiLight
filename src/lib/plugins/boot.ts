// What a plugin finds in its sandbox: `pilight` (the plugin API) and `console`. This runs inside the sandbox, before the
// plugin, so nothing here keeps PiLight safe: the checks are in gate.ts, on the other side.

/** The plugin API's number: goes up only when a plugin written for the one before would stop working. */
export const API = 1;

/** the functions a plugin can call, as `pilight.<group>.<name>` */
export const FUNCTIONS = {
  design: ["info", "list", "get", "add", "redraw", "reshape", "picture", "subject", "setPicture", "addPicture", "setCrystal", "update", "remove", "toPages", "select", "group", "combine", "offset", "addLayer"],
  laser: ["current", "list", "useWith"],
  ui: ["message", "form", "read", "saveFile", "textOutline", "convert", "image", "subject", "depth"],
  network: ["request", "picture"],
  maps: ["find", "heights", "tiles"],
} as const;

export const BOOT = `(function (hostCall, hostLog, hostDone, hostStep, hostNative, hostAsk, infoText) {
  "use strict";
  const { parse, stringify } = JSON, info = parse(infoText);
  const commands = new Map(), listeners = new Map(), waiting = new Map(), previews = new Map(), panels = new Map(), tools = new Map(), steps = new Map(), boxes = new Map();
  let shaper = null, opened = null;
  let seq = 0;
  const say = (e) => (e && typeof e === "object" && "message" in e ? String(e.message) : String(e));
  // a picture's pixels go beside the request, as they are
  const bytesOf = (v) => (ArrayBuffer.isView(v) ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : undefined);
  const call = (method, args, bytes) => new Promise((resolve, reject) => {
    if (waiting.size >= 64) throw new Error("Too many requests at once: wait for some to finish (await).");
    const id = ++seq;
    hostCall(id, method, stringify(args), bytes);
    waiting.set(id, { resolve, reject });
  });
  // what to show, with its picture's pixels beside it
  const view = (method, id, p) => {
    // a picture from design.picture or network.picture can go in as it is
    if (p?.scene) { const { points, ...scene } = p.scene; return call(method, [id, { ...p, scene }], bytesOf(points)); }
    const { width, height, pixels } = p?.image ?? {}, bytes = bytesOf(pixels);
    return bytes ? call(method, [id, { ...p, image: { width, height } }], bytes) : call(method, [id, p]);
  };
  const show = (a) => { try { return typeof a === "string" ? a : a instanceof Error ? say(a) : stringify(a) ?? String(a); } catch { return String(a); } };
  const log = (kind) => (...a) => hostLog(kind, a.map(show).join(" "));
  const wants = (f) => { if (typeof f !== "function") throw new TypeError("Give a function to run."); };
  const texts = info.texts ?? {}, own = Object.prototype.hasOwnProperty;
  const pilight = {
    language: info.language ?? "en",
    // the plugin's text in the user's language, from its locales folder; {name} is filled in from values
    t(text, values) {
      const s = own.call(texts, text) ? texts[text] : String(text);
      return values ? s.replace(/\\{(\\w+)\\}/g, (m, k) => (own.call(values, k) ? String(values[k]) : m)) : s;
    },
    api: info.api, version: info.pilight, app: { id: info.app }, plugin: { id: info.id, name: info.name, version: info.version },
    commands: { on(name, f) { wants(f); commands.set(String(name), f); } },
    // a panel: draw(values) says what's under its fields, press(button, values) runs when a button is pressed
    panels: {
      on(name, p) { wants(p?.draw ?? p?.press); panels.set(String(name), p); },
      redraw(name, options) { return call("panel.redraw", [String(name), options ?? null]); },
      values(name) { return call("panel.values", [String(name)]); },
    },
    // a drawing tool: draw(at) says what to show while the mouse is dragged, done(at) runs when it's let go
    tools: { on(name, p) { wants(p?.done); if (p.draw !== undefined) wants(p.draw); tools.set(String(name), p); } },
    // its part at a set moment, while PiLight waits: f(info)
    steps: { on(when, f) { wants(f); steps.set(String(when), f); } },
    // a type of box in the Box Maker: f({ values, thickness }) gives its parts
    boxes: { on(name, f) { wants(f); boxes.set(String(name), f); } },
    // the shapes of a layer with the plugin's settings on, just before a job: f({ values, type, shapes }) gives new ones
    layers: { on(f) { wants(f); shaper = f; } },
    events: {
      on(name, f) {
        wants(f); name = String(name);
        if (!listeners.has(name)) { listeners.set(name, new Set()); call("events.on", [name]).catch((e) => hostLog("error", say(e))); }
        listeners.get(name).add(f);
        return () => { listeners.get(name)?.delete(f); };
      },
    },
  };
  for (const [group, names] of Object.entries(${JSON.stringify(FUNCTIONS)})) {
    pilight[group] = {};
    for (const n of names) pilight[group][n] = (...args) => call(group + "." + n, args);
  }
  pilight.design.subject = (id, p) => call("design.subject", [id, p]).then((r) => { if (!r) return null; const { pixels, ...rest } = r; return { ...rest, opacity: pixels }; });
  pilight.design.setPicture = (id, p) => {
    const { pixels, opacity, ...rest } = p ?? {}, bytes = bytesOf(pixels ?? opacity);
    if (!bytes || (pixels && opacity)) return Promise.reject(new TypeError("Give the image's pixels, or its opacity, as a Uint8Array."));
    return call("design.setPicture", [id, { ...rest, cut: !pixels }], bytes);
  };
  pilight.design.addPicture = (p, place) => {
    const { pixels, ...rest } = p ?? {}, bytes = bytesOf(pixels);
    return bytes ? call("design.addPicture", [rest, place], bytes) : Promise.reject(new TypeError("Give the image's pixels as a Uint8Array."));
  };
  pilight.design.setCrystal = (c) => {
    const { dots, ...rest } = c ?? {}, bytes = dots instanceof Uint16Array ? bytesOf(dots) : null;
    return bytes ? call("design.setCrystal", [rest], bytes) : Promise.reject(new TypeError("Give the crystal's dots as a Uint16Array."));
  };
  pilight.maps.heights = (area, p) => call("maps.heights", [area, p]).then(({ pixels, ...rest }) => ({ ...rest, heights: new Float32Array(pixels.buffer) }));
  pilight.maps.tiles = (area, p) => call("maps.tiles", [area, p]).then(({ pixels, ...rest }) => ({ ...rest, bytes: new Uint8Array(pixels.buffer) }));
  // a window with fields; preview(values), if there is one, is asked for a picture each time a value changes
  pilight.ui.form = (form, preview) => {
    if (preview !== undefined) wants(preview);
    const id = seq + 1;
    if (preview) previews.set(id, preview);
    return call("ui.form", [form, !!preview]).finally(() => { previews.delete(id); });
  };
  // some of a file the user picked in the window
  pilight.ui.read = (file, from, length) => call("ui.read", [file, from ?? 0, length ?? null]).then(({ pixels }) => new Uint8Array(pixels.buffer));
  pilight.ui.subject = (file, p) => call("ui.subject", [file, p]).then((r) => { if (!r) return null; const { pixels, ...rest } = r; return { ...rest, opacity: pixels }; });
  pilight.ui.depth = (file) => call("ui.depth", [file]).then((r) => { if (!r) return null; const { pixels, ...rest } = r; return { ...rest, near: new Uint16Array(pixels.buffer) }; });
  // the user says where, and part(0), part(1), … give what goes in it, until one gives nothing; null: they changed their mind
  pilight.ui.saveFile = async (name, part) => {
    wants(part);
    const f = await call("ui.saveFile", [name]);
    if (!f) return null;
    let good = false;
    try {
      for (let i = 0; ; i++) {
        const p = await part(i), bytes = typeof p === "string" ? undefined : bytesOf(p);
        if (typeof p === "string" ? !p : !bytes?.byteLength) break;
        await call("ui.savePart", [f.key, bytes ? null : p], bytes);
      }
      good = true;
    } finally { await call("ui.saved", [f.key, good]); }
    return f.name;
  };
  // a signed plugin asks whether this is PiLight, and only goes on with the right answer; the signing tool puts this in
  pilight.sealed = (question, go) => { wants(go); if (opened) throw new Error("Asked already."); opened = go; hostAsk(String(question)); };
  // its compiled code: pilight.wasm.<name>(...), with bytes, texts, numbers, Float64Array, or anything else as JSON
  pilight.wasm = info.native && Object.fromEntries(info.native.map((name) => [name, (...args) => {
    const given = [];
    for (const a of args) {
      if (typeof a === "number") given.push(5, a);
      else if (typeof a === "string") given.push(1, a);
      else if (a instanceof ArrayBuffer) given.push(0, a);
      else if (ArrayBuffer.isView(a)) given.push(a instanceof Float64Array ? 3 : 0, a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength));
      else given.push(2, stringify(a ?? null) ?? "null");
    }
    const { kind, data } = hostNative(name, ...given);
    // copied into the plugin's own memory, where it counts
    return kind === 0 ? new Uint8Array(data.slice(0)) : kind === 3 ? new Float64Array(data.slice(0)) : kind === 2 ? parse(data) : data;
  }]));
  for (const v of Object.values(pilight)) Object.freeze(v);
  const fixed = (name, value) => Object.defineProperty(globalThis, name, { value: Object.freeze(value), writable: false, configurable: false });
  fixed("pilight", pilight);
  fixed("console", { log: log("info"), info: log("info"), warn: log("info"), error: log("error") });
  return {
    opened(answer) { opened(answer); },
    // text: what's being edited, if the user pressed Edit on something it made
    command(run, name, text) {
      const f = commands.get(name);
      if (!f) return hostDone(run, "The plugin has nothing set up for this button.");
      Promise.resolve().then(() => (text === undefined ? f() : f(parse(text)))).then(() => hostDone(run, null), (e) => hostDone(run, say(e)));
    },
    event(name, text) {
      const data = parse(text);
      for (const f of [...(listeners.get(name) ?? [])]) Promise.resolve().then(() => f(data)).catch((e) => hostLog("error", name + ": " + say(e)));
    },
    preview(id, text) {
      const f = previews.get(id), tell = (p) => view("ui.preview", id, p);
      if (f) Promise.resolve().then(() => f(parse(text))).then((p) => tell(p ?? null)).catch((e) => tell({ problem: say(e) })).catch((e) => hostLog("error", "preview: " + say(e)));
    },
    draw(name, text) {
      const f = panels.get(name)?.draw, tell = (p) => view("panel.view", name, p);
      Promise.resolve().then(() => f?.(parse(text))).then((p) => tell(p ?? null)).catch((e) => tell({ problem: say(e) })).catch((e) => hostLog("error", name + ": " + say(e)));
    },
    press(run, name, text) {
      const f = panels.get(name)?.press, [button, values] = parse(text);
      if (!f) return hostDone(run, "The plugin has nothing set up for this button.");
      Promise.resolve().then(() => f(button, values)).then(() => hostDone(run, null), (e) => hostDone(run, say(e)));
    },
    drag(name, text) {
      const f = tools.get(name)?.draw, tell = (p) => call("tool.view", [name, p]);
      Promise.resolve().then(() => f?.(parse(text))).then((p) => tell(p ?? null)).catch((e) => tell({ problem: say(e) })).catch((e) => hostLog("error", name + ": " + say(e)));
    },
    drop(run, name, text) {
      const f = tools.get(name)?.done;
      if (!f) return hostDone(run, "The plugin has nothing set up for this tool.");
      Promise.resolve().then(() => f(parse(text))).then(() => hostDone(run, null), (e) => hostDone(run, say(e)));
    },
    step(run, name, text, pixels) {
      const f = steps.get(name);
      Promise.resolve().then(() => {
        if (!f) throw new Error("The plugin has nothing set up for " + name + ".");
        const about = parse(text);
        if (pixels) about.pixels = new Uint8ClampedArray(pixels);
        return f(about);
      }).then((r) => (ArrayBuffer.isView(r) ? hostStep(run, "null", null, r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength)) : hostStep(run, stringify(r ?? null) ?? "null", null)))
        .catch((e) => hostStep(run, "null", say(e)));
    },
    shape(id, text) {
      Promise.resolve().then(() => { if (!shaper) throw new Error("The plugin has nothing set up for layers."); return shaper(parse(text)); })
        .then((l) => call("layer.shapes", [id, l ?? null])).catch((e) => call("layer.shapes", [id, null, say(e)])).catch((e) => hostLog("error", say(e)));
    },
    box(id, name, text) {
      const f = boxes.get(name);
      Promise.resolve().then(() => { if (!f) throw new Error("The plugin has nothing set up for this box."); return f(parse(text)); })
        .then((b) => call("box.parts", [id, b ?? null])).catch((e) => call("box.parts", [id, null, say(e)])).catch((e) => hostLog("error", say(e)));
    },
    answer(id, ok, text, pixels) {
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (ok) { const r = parse(text); if (pixels) r.pixels = new Uint8ClampedArray(pixels); w.resolve(r); } else w.reject(new Error(text));
    },
  };
})`;
