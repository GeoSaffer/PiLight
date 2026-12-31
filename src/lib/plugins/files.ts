// The files a user picks in a plugin's window or saves from it. The plugin gets a file's name, size and contents, never where
// it is, and only of files the user chose for it; what it saves goes where the user says, and can only be a file that holds
// something to look at or work with, not one that runs.
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { defaultSavePath, getLastDir, rememberDir } from "../lastDir";
import { KINDS } from "../cad/known";
import { t } from "../i18n";
import { getState } from "../store";
import { MOST_SIDE, No, num, object, plain } from "./check";
import { EXTENSION, type Picked } from "./form";
import { pictures, WithPixels } from "./pictures";

/** the most it can read in one go, and the biggest file, bytes */
const MOST_PART = 8 << 20;
const MOST_FILE = 1 << 30;
/** the biggest STEP or IGES file, bytes, and how long reading one may take, ms */
const MOST_SOLIDS = 200 << 20;
const SOLIDS_MS = 180_000;
/** the biggest image file, bytes */
const MOST_IMAGE = 200 << 20;
/** what a plugin may save */
export const SAVES = ["ply", "stl", "obj", "xyz", "csv", "txt", "json", "svg", "png", "jpg", "dxf"];

const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;
export const extensionOf = (name: string) => /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? "";

/** One plugin's files, for as long as it runs */
export class Files {
  private picked = new Map<string, { path: string; size: number; bytes?: Uint8Array<ArrayBuffer> }>();
  /** STEP and IGES files it had read, by their key: the last one is kept */
  private turned: { key: string; as: Promise<Picked> } | null = null;
  private reader: Worker | null = null;
  private saving = new Map<string, { path: string; first: boolean }>();
  private asking = false;

  /** `solids`: the reader of STEP and IGES files the plugin brought along */
  constructor(private solids: () => Uint8Array | null = () => null) {}

  /** The user chose this file for the plugin */
  async take(path: string): Promise<Picked> {
    const size = await invoke<number>("file_size", { path });
    if (size > MOST_FILE) throw new Error(t("That file is too big."));
    const key = crypto.randomUUID();
    this.picked.set(key, { path, size });
    // the ones before are let go, but for the last few: an open window may still show one
    for (const k of [...this.picked].filter(([, f]) => !f.bytes).map(([k]) => k).slice(0, -10)) this.picked.delete(k);
    return { name: plain(nameOf(path), 200), size, key };
  }
  async pick(extensions: string[], title: string): Promise<Picked | null> {
    const path = await open({ multiple: false, title, defaultPath: getLastDir() ?? undefined, filters: [{ name: title, extensions: [...extensions, ...extensions.map((x) => x.toUpperCase())] }] });
    if (typeof path !== "string") return null;
    rememberDir(path);
    return this.take(path);
  }

  async read(args: unknown[]): Promise<WithPixels> {
    const [file, from, length] = args, f = this.picked.get(String((file as Picked | null)?.key));
    if (!f) throw new No("That's not a file the user picked, or not any more.");
    const start = num(from, "from", 0, MOST_FILE);
    if (f.bytes) return new WithPixels({}, f.bytes.slice(Math.floor(start), Math.floor(start) + Math.floor(num(length ?? MOST_PART, "length", 1, MOST_PART))).buffer);
    return new WithPixels({}, await invoke<ArrayBuffer>("file_part", { path: f.path, from: Math.floor(start), length: Math.floor(num(length ?? MOST_PART, "length", 1, MOST_PART)) }));
  }

  /** A STEP or IGES file as triangles: a PLY file only the plugin sees */
  convert([file]: unknown[]): Promise<Picked> {
    const key = String((file as Picked | null)?.key), f = this.picked.get(key), wasm = this.solids();
    if (!f) throw new No("That's not a file the user picked, or not any more.");
    const kind = KINDS[extensionOf(f.path)];
    if (!kind || f.bytes) throw new No("It turns STEP and IGES files into PLY files.");
    if (!wasm) throw new No("The plugin has to bring the reader along: name it as solids in plugin.json.");
    if (f.size > MOST_SOLIDS) throw new Error(t("That file is too big."));
    if (this.turned?.key === key) return this.turned.as;
    if (this.turned) { const old = this.turned; void old.as.then((p) => this.picked.delete(p.key), () => {}); }
    const as = this.triangles(wasm, kind, f.path, f.size).then((bytes) => {
      const made = { name: plain(nameOf(f.path), 200).replace(/\.[^.]*$/, ".ply"), size: bytes.length, key: crypto.randomUUID() };
      this.picked.set(made.key, { path: "", size: bytes.length, bytes });
      return made;
    });
    this.turned = { key, as };
    as.catch(() => { if (this.turned?.as === as) this.turned = null; });
    return as;
  }
  private async whole({ path, size }: { path: string; size: number }): Promise<Uint8Array<ArrayBuffer>> {
    const bytes = new Uint8Array(size);
    for (let at = 0; at < size; at += MOST_PART) bytes.set(new Uint8Array(await invoke<ArrayBuffer>("file_part", { path, from: at, length: Math.min(MOST_PART, size - at) })), at);
    return bytes;
  }
  /** An image file's pixels, which of them are what it shows, or how near each place is: null where the computer can't tell */
  async image([file, v]: unknown[], what: "image" | "subject" | "depth"): Promise<WithPixels | null> {
    const o = object(v ?? {}, "The settings", what === "depth" ? [] : ["size"]), size = Math.floor(num(o.size ?? 1024, "size", 1, MOST_SIDE)), f = this.picked.get(String((file as Picked | null)?.key));
    if (!f || f.bytes) throw new No("That's not a file the user picked, or not any more.");
    if (f.size > MOST_IMAGE) throw new Error(t("That file is too big."));
    const bytes = await this.whole(f);
    if (what === "depth") { const r = await pictures.depth(bytes); return r && new WithPixels({ width: r.width, height: r.height }, r.near); }
    if (what === "image") { const { pixels, ...r } = await pictures.file(bytes, size); return new WithPixels(r, pixels); }
    const r = await pictures.subject(bytes, size);
    return r && new WithPixels({ width: r.width, height: r.height }, r.mask);
  }
  private async triangles(wasm: Uint8Array, kind: "step" | "iges", path: string, size: number): Promise<Uint8Array<ArrayBuffer>> {
    const bytes = await this.whole({ path, size });
    this.reader?.terminate();
    const w = (this.reader = new Worker(new URL("../cad/worker.ts", import.meta.url), { type: "module", name: "solids" }));
    let timer = 0;
    try {
      const r = await new Promise<{ ply?: Uint8Array<ArrayBuffer> | null; unknown?: boolean; failed?: string }>((done, no) => {
        timer = window.setTimeout(() => no(new Error(t("Reading that file takes too long."))), SOLIDS_MS);
        w.onmessage = (e) => done(e.data);
        w.onerror = (e) => { e.preventDefault(); done({ failed: e.message }); };
        w.postMessage({ wasm, kind, bytes }, [bytes.buffer]);
      });
      if (r.unknown) throw new No("The plugin's reader isn't the one PiLight knows.");
      if (r.failed) console.warn(`Reading a ${kind} file: ${r.failed}`);
      if (!r.ply) throw new Error(t("That file can't be read, or there's nothing solid in it."));
      return r.ply;
    } finally {
      window.clearTimeout(timer);
      w.terminate();
      if (this.reader === w) this.reader = null;
    }
  }

  async start([name]: unknown[]): Promise<{ key: string; name: string } | null> {
    const n = plain(name, 100).replace(/[\\/:*?"<>|]/g, "-").replace(/^\.+/, ""), extension = extensionOf(n);
    if (!EXTENSION.test(extension) || !SAVES.includes(extension)) throw new No(`A plugin can save ${SAVES.join(", ")} files.`);
    if (this.asking || this.saving.size) throw new No("It's saving a file already.");
    this.asking = true;
    try {
      let path = await save({ title: t("Save As"), defaultPath: defaultSavePath(n, getState().projectPath), filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
      if (!path) return null;
      // whatever was typed, it's the kind of file it said
      if (extensionOf(path) !== extension) path += `.${extension}`;
      rememberDir(path);
      const key = crypto.randomUUID();
      this.saving.set(key, { path, first: true });
      return { key, name: nameOf(path) };
    } finally { this.asking = false; }
  }
  async part([key, text]: unknown[], bytes: Uint8Array | null): Promise<null> {
    const f = this.saving.get(String(key));
    if (!f) throw new No("There's no file being saved.");
    const data = bytes ?? new TextEncoder().encode(String(text ?? ""));
    await invoke("save_part", data, { headers: { path: encodeURIComponent(f.path), first: f.first ? "1" : "0" } });
    f.first = false;
    return null;
  }
  /** All of it is there, or it went wrong: only a whole file takes its place */
  async end([key, good]: unknown[]): Promise<null> {
    const f = this.saving.get(String(key));
    if (!f) return null;
    this.saving.delete(String(key));
    await invoke("save_end", { path: f.path, good: good === true && !f.first });
    return null;
  }
  /** The plugin stopped: what it was saving isn't whole */
  stop() { this.reader?.terminate(); for (const k of [...this.saving.keys()]) void this.end([k, false]).catch(() => {}); }
}
