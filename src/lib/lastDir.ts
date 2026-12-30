// Remembers the last directory used to open, import, or save files so subsequent
// file dialogs start in the same folder instead of resetting to the OS default.
const KEY = "pilight.lastDir";

let memDir: string | undefined;

/** Parent directory of a file path (handles both `/` and `\` separators). */
export function dirOf(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (idx < 0) return undefined;
  if (idx === 0) return "/";
  // Preserve Windows drive root (e.g. "C:\file.svg" -> "C:\")
  if (idx === 2 && /^[A-Za-z]:/.test(trimmed)) return trimmed.slice(0, 3);
  return trimmed.slice(0, idx);
}

/** Join a directory path with a filename using the directory's path separator. */
export function joinDir(dir: string | undefined, fileName: string): string {
  if (!dir) return fileName;
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${fileName}` : `${dir}${sep}${fileName}`;
}

/** Last directory used across Open / Import / Save, falling back to `fallbackFile`'s directory if given. */
export function getLastDir(fallbackFile?: string | null): string | undefined {
  if (memDir) return memDir;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) {
      memDir = saved;
      return saved;
    }
  } catch {
    /* ignore storage errors */
  }
  return dirOf(fallbackFile);
}

/** Record the parent directory of `filePath` as the last used folder. */
export function rememberDir(filePath: string | null | undefined) {
  const dir = dirOf(filePath);
  if (!dir) return;
  memDir = dir;
  try {
    localStorage.setItem(KEY, dir);
  } catch {
    /* ignore storage errors */
  }
}

/** Build a `defaultPath` for Save dialogs inside the remembered directory (or `fallbackFile`'s folder). */
export function defaultSavePath(fileName: string, fallbackFile?: string | null): string {
  if (dirOf(fileName)) return fileName;
  return joinDir(getLastDir(fallbackFile), fileName);
}

/** Reset cached folder in tests. */
export function resetLastDir() {
  memDir = undefined;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
