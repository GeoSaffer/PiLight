// Which files are solids, and which reader of them PiLight runs (apart from solids.ts, so that the page doesn't carry it)
export const KINDS: Record<string, "step" | "iges"> = { step: "step", stp: "step", iges: "iges", igs: "iges" };
/** occt-import-js 0.0.23, dist/occt-import-js.wasm */
const KNOWN = { size: 7604031, sha256: "33391fc9d94ea5c869a6718488bf0a9a464222bac9bdc764dfe1690cef281952" };

export async function known(wasm: Uint8Array): Promise<boolean> {
  if (wasm.length !== KNOWN.size) return false;
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", wasm as Uint8Array<ArrayBuffer>));
  return [...sum].map((b) => b.toString(16).padStart(2, "0")).join("") === KNOWN.sha256;
}
