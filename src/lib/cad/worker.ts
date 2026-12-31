// The reader of STEP and IGES files, in a thread of its own: it can take long, and its memory goes with it
import { known } from "./known";
import { solids } from "./solids";

self.onmessage = async (e: MessageEvent<{ wasm: Uint8Array; kind: "step" | "iges"; bytes: Uint8Array }>) => {
  try {
    const { wasm, kind, bytes } = e.data;
    if (!(await known(wasm))) return self.postMessage({ unknown: true });
    const ply = await solids(wasm, kind, bytes);
    self.postMessage({ ply }, { transfer: ply ? [ply.buffer] : [] });
  } catch (x) { self.postMessage({ failed: x instanceof Error ? x.message : String(x) }); }
};
