// Pictures of the design for plugins: a copy of one at a size they can work with, and what they make of it put back
// (gate.ts checks both). Browser drawing, kept apart so the tests can stand in for it.
import { invoke } from "@tauri-apps/api/core";
import { api } from "../api";
import { cacheImage, imageCache } from "../actions/importing";
import { t } from "../i18n";
import { modelReady } from "../models";
import { No } from "./check";
import type { ImageItem } from "../types";

/** A result with a picture's pixels beside it: they go to the plugin as they are, not as JSON */
export class WithPixels { constructor(readonly value: Record<string, unknown>, readonly pixels: ArrayBuffer) {} }

export interface NewPicture { width: number; height: number; /** four bytes a pixel, or with `cut` one: how much of the old picture stays */ bytes: Uint8Array; cut: boolean }

async function loaded(it: ImageItem, id = it.imageId): Promise<HTMLImageElement> {
  const el = imageCache.get(id)?.el;
  if (el && !(el.complete && el.naturalWidth)) await el.decode().catch(() => {});
  if (!el?.naturalWidth) throw new No(`The image ${it.name} can't be read.`);
  return el;
}
/** An image file as the browser reads it, turned the way the camera was held */
async function decoded(bytes: Uint8Array<ArrayBuffer>): Promise<HTMLImageElement> {
  const el = new Image(), url = URL.createObjectURL(new Blob([bytes]));
  el.src = url;
  await el.decode().catch(() => {});
  URL.revokeObjectURL(url);
  if (!el.naturalWidth) throw new Error(t("The image can't be read."));
  return el;
}
function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  return { c, g };
}

/** A copy of a picture with its longer side at most `size` pixels */
function copy(el: HTMLImageElement, size: number) {
  const fullWidth = el.naturalWidth, fullHeight = el.naturalHeight, k = Math.min(1, size / Math.max(fullWidth, fullHeight));
  const width = Math.max(1, Math.round(fullWidth * k)), height = Math.max(1, Math.round(fullHeight * k)), { g } = canvas(width, height);
  g.drawImage(el, 0, 0, width, height);
  return { width, height, fullWidth, fullHeight, pixels: g.getImageData(0, 0, width, height).data.buffer as ArrayBuffer };
}

/** A picture with its longer side at most `size` pixels; see-through is white, as when it's engraved */
function onWhite(el: HTMLImageElement, size: number) {
  const k = Math.min(1, size / Math.max(el.naturalWidth, el.naturalHeight));
  const { c, g } = canvas(Math.max(1, Math.round(el.naturalWidth * k)), Math.max(1, Math.round(el.naturalHeight * k)));
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(el, 0, 0, c.width, c.height);
  return c;
}
/** as PNG, in base64 */
const png = (c: HTMLCanvasElement) => { const url = c.toDataURL("image/png"); return url.slice(url.indexOf(",") + 1); };

export const pictures = {
  /** A picture that isn't in the design (a data URL), such as one from a camera on the network */
  async open(url: string, size: number) {
    const el = new Image();
    el.src = url;
    await el.decode().catch(() => { throw new No("The image can't be read."); });
    return copy(el, size);
  },
  /** An image file's pixels, with its longer side at most `size` */
  file: async (bytes: Uint8Array<ArrayBuffer>, size: number) => copy(await decoded(bytes), size),
  has: (id: string) => imageCache.has(id),
  /** The picture (or the one it was made from) with its longer side at most `size` pixels, as it was imported */
  async read(it: ImageItem, size: number, from?: string) {
    return copy(await loaded(it, from), size);
  },
  /** What a picture shows, one byte a pixel, of a copy as `read` gives it; null if this computer can't tell (subject.rs) */
  async subject(it: ImageItem | Uint8Array<ArrayBuffer>, size: number, from?: string): Promise<{ width: number; height: number; mask: ArrayBuffer } | null> {
    if (!(await modelReady("subject"))) return null;
    const el = it instanceof Uint8Array ? await decoded(it) : await loaded(it, from), c = onWhite(el, size);
    const r = await invoke<{ width: number; height: number; mask: string } | null>("find_subject", { data: png(c) }).catch(() => null);
    if (!r || r.width !== c.width || r.height !== c.height) return null;
    return { width: r.width, height: r.height, mask: Uint8Array.from(atob(r.mask), (x) => x.charCodeAt(0)).buffer };
  },
  /** How near each place in an image file's photo is, two bytes each, as big as the model sees it; null if this computer can't tell (depth.rs) */
  async depth(bytes: Uint8Array<ArrayBuffer>): Promise<{ width: number; height: number; near: ArrayBuffer } | null> {
    if (!(await modelReady("depth"))) return null;
    const r = await invoke<{ width: number; height: number; near: string } | null>("find_depth", { data: png(onWhite(await decoded(bytes), 1024)) })
      .catch((e) => { console.warn(`Finding a photo's depth: ${e}`); return null; });
    return r && { width: r.width, height: r.height, near: Uint8Array.from(atob(r.near), (x) => x.charCodeAt(0)).buffer };
  },
  /** A crystal's image with its dots in it (crates/core/src/crystal.rs); gives its id and how many layers of dots there are */
  async crystal(bytes: Uint8Array, c: { shape: string; width: number; depth: number; height: number; index: number }): Promise<{ imageId: string; layers: number }> {
    const r = await invoke<{ id: string; url: string; layers: number }>("crystal_image", bytes, { headers: { shape: c.shape, size: [c.width, c.depth, c.height, c.index].join(",") } }).catch((e) => { throw new No(String(e)); });
    await cacheImage(r.id, r.url);
    return { imageId: r.id, layers: r.layers };
  },
  /** Make the new picture and load it, cut out of `it` (or `from`, if that's given); gives its id. The old one stays, for Undo. */
  async write(it: ImageItem | null, p: NewPicture, from?: string): Promise<string> {
    let done: HTMLCanvasElement;
    const small = canvas(p.width, p.height), data = small.g.createImageData(p.width, p.height);
    if (p.cut) for (let i = 0; i < p.bytes.length; i++) data.data[i * 4 + 3] = p.bytes[i];
    else data.data.set(p.bytes);
    small.g.putImageData(data, 0, 0);
    if (p.cut && it) {
      // the full picture, with the plugin's smaller copy only saying what stays
      const el = await loaded(it, from), { c, g } = canvas(el.naturalWidth, el.naturalHeight);
      g.drawImage(el, 0, 0);
      g.globalCompositeOperation = "destination-in";
      g.drawImage(small.c, 0, 0, c.width, c.height);
      // see-through counts as white, which a negative picture burns: there, what's cut away is black
      if (it.invert) { g.globalCompositeOperation = "destination-over"; g.fillStyle = "#000"; g.fillRect(0, 0, c.width, c.height); }
      done = c;
    } else done = small.c;
    const url = done.toDataURL("image/png");
    if (!url.startsWith("data:image/png")) throw new No("The image is too big to change.");
    const info = await api.importImage(url.slice(url.indexOf(",") + 1));
    await cacheImage(info.id, url);
    return info.id;
  },
};
