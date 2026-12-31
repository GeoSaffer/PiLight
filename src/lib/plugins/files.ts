// The files a user picks in a plugin's window or saves from it. The plugin gets a file's name, size and contents, never where
// it is, and only of files the user chose for it; what it saves goes where the user says, and can only be a file that holds
// something to look at or work with, not one that runs.
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { defaultSavePath, getLastDir, rememberDir } from "../lastDir";
import { t } from "../i18n";
import { getState } from "../store";
import { No, num, plain } from "./check";
import { EXTENSION, type Picked } from "./form";
import { WithPixels } from "./pictures";

/** the most it can read in one go, and the biggest file, bytes */
const MOST_PART = 8 << 20;
const MOST_FILE = 1 << 30;
/** what a plugin may save */
export const SAVES = ["ply", "stl", "obj", "xyz", "csv", "txt", "json", "svg", "png", "jpg", "dxf"];

const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;
export const extensionOf = (name: string) => /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? "";

/** One plugin's files, for as long as it runs */
export class Files {
  private picked = new Map<string, { path: string; size: number }>();
  private saving = new Map<string, { path: string; first: boolean }>();
  private asking = false;

  /** The user chose this file for the plugin */
  async take(path: string): Promise<Picked> {
    const size = await invoke<number>("file_size", { path });
    if (size > MOST_FILE) throw new Error(t("That file is too big."));
    const key = crypto.randomUUID();
    this.picked.set(key, { path, size });
    // the ones before are let go, but for the last few: an open window may still show one
    for (const k of [...this.picked.keys()].slice(0, -10)) this.picked.delete(k);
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
    return new WithPixels({}, await invoke<ArrayBuffer>("file_part", { path: f.path, from: Math.floor(start), length: Math.floor(num(length ?? MOST_PART, "length", 1, MOST_PART)) }));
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
  stop() { for (const k of [...this.saving.keys()]) void this.end([k, false]).catch(() => {}); }
}
