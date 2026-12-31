// STEP and IGES files, as triangles: a PLY file, which anything that reads 3D models can go on with. The reader is Open
// CASCADE, 7.6 MB, so it isn't in PiLight: a plugin that opens such files brings it along. It isn't in the plugins'
// sandbox (it needs more of the page than that lets it have), so it has to be the one PiLight knows, byte for byte.
import start, { type Read } from "./occt";

/** As a PLY file in mm; null when it can't be read or there's nothing solid in it */
export async function solids(wasm: Uint8Array, kind: "step" | "iges", bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer> | null> {
  const occt = await start({ wasmBinary: wasm, print: () => {}, printErr: () => {} });
  // as fine as a thousandth of the whole, and curves in steps of 0.2 rad
  const r = occt.ReadFile(kind, bytes, { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.2 });
  return r.success ? ply(r) : null;
}

// how bright the light is, to the number a screen takes for it
const shade = (x: number) => Math.round(255 * Math.min(1, Math.max(0, x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)));

export function ply({ meshes = [] }: Read): Uint8Array<ArrayBuffer> | null {
  let corners = 0, faces = 0;
  for (const m of meshes) { corners += m.attributes.position.array.length / 3; faces += m.index.array.length / 3; }
  if (!faces) return null;
  // colors only if there's more than one
  const all = new Set<string>();
  for (const m of meshes) for (const f of m.brep_faces.length ? m.brep_faces : [{ color: null }]) all.add(String(f.color ?? m.color ?? ""));
  const painted = all.size > 1, each = painted ? 15 : 12;
  const head = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${corners}\nproperty float x\nproperty float y\nproperty float z\n${painted ? "property uchar red\nproperty uchar green\nproperty uchar blue\n" : ""}element face ${faces}\nproperty list uchar int vertex_indices\nend_header\n`);
  const out = new Uint8Array(head.length + corners * each + faces * 13), to = new DataView(out.buffer);
  out.set(head);
  let at = head.length, face = at + corners * each, before = 0;
  for (const m of meshes) {
    const p = m.attributes.position.array, tri = m.index.array, n = p.length / 3;
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) to.setFloat32(at + i * each + k * 4, p[i * 3 + k], true);
    if (painted) {
      const color = (i: number, c: number[] | null | undefined) => { for (let k = 0; k < 3; k++) out[at + i * each + 12 + k] = c ? shade(c[k]) : 255; };
      for (let i = 0; i < n; i++) color(i, m.color);
      for (const f of m.brep_faces) if (f.color) for (let i = f.first * 3; i < f.last * 3 + 3; i++) color(tri[i], f.color);
    }
    for (let i = 0; i < tri.length; i += 3, face += 13) {
      out[face] = 3;
      for (let k = 0; k < 3; k++) to.setInt32(face + 1 + k * 4, tri[i + k] + before, true);
    }
    at += n * each;
    before += n;
  }
  return out;
}
