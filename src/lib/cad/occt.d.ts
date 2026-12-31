interface Mesh {
  attributes: { position: { array: ArrayLike<number> } };
  index: { array: ArrayLike<number> };
  color?: number[];
  /** its faces' triangles, first and last, each with corners of its own */
  brep_faces: { first: number; last: number; color: number[] | null }[];
}
export interface Read { success: boolean; meshes?: Mesh[] }
interface Occt { ReadFile(kind: "step" | "iges", bytes: Uint8Array, how: Record<string, string | number>): Read }
declare const start: (how: { wasmBinary: Uint8Array; print: () => void; printErr: () => void }) => Promise<Occt>;
export default start;
