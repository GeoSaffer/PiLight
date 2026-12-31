// Files the user picks for a plugin, the places and 3D views in its windows, and the kinds of files it opens
import { onTab, readFields, readForm, readPreview, showing, tabAt, valuesOf, type Picked } from "../src/lib/plugins/form";
import { KINDS, known } from "../src/lib/cad/known";
import { ply } from "../src/lib/cad/solids";
import { readManifest } from "../src/lib/plugins/manifest";

export default function (check: (ok: boolean, what: string) => void) {
  const no = (f: () => unknown) => { try { f(); return false; } catch { return true; } };
  const file = { type: "file", id: "f", label: "File", extensions: ["stl"] }, place = { type: "place", id: "p", label: "Place", min: 2, max: 50, reach: 30, when: { field: "f", is: ["there"] } };
  const fields = readFields([file, place], false, true), key = "0f-1", picked: Picked = { name: "a.stl", size: 5, key };
  const v = valuesOf(fields);
  check(v.f === null && JSON.stringify(v.p) === '{"x":0,"y":0,"z":0,"a":0,"b":0,"c":0,"size":50}', "a window starts without a file");
  check(!showing(fields[1], v) && showing(fields[1], { ...v, f: picked }), "a field that shows only with a file");
  check(JSON.stringify(valuesOf(fields, { f: picked, p: { x: 99, y: -99, z: 1, size: 0.1, c: 400 } })) === '{"f":{"name":"a.stl","size":5,"key":"0f-1"},"p":{"x":30,"y":-30,"z":1,"a":0,"b":0,"c":360,"size":2}}', "a place stays within its limits");
  check(valuesOf(fields, { f: { name: "a", size: 1, key: "../x" } }).f === null && valuesOf(fields, { f: { ...picked, path: "/x" } }).f === null, "only a file PiLight gave");
  for (const f of [{ ...file, extensions: [] }, { ...file, extensions: [".stl"] }, { ...file, extensions: ["STL"] }, { ...place, when: undefined, min: 60 }]) check(no(() => readFields([f], false, true)), `not a field: ${JSON.stringify(f)}`);
  check(no(() => readFields([1, 2, 3, 4, 5].map((n) => ({ ...place, when: undefined, id: `p${n}` })), false, true)) && readFields([1, 2].map((n) => ({ ...place, when: undefined, id: `p${n}` })), false, true).length === 2, "up to 4 places in a window");
  {
    const words = readFields([{ type: "text", id: "t", lines: true, most: 12 }, { type: "text", id: "u" }, { type: "font", id: "g", value: "Georgia" }], false, true), w = valuesOf(words, { t: " Anna\r\nand  Bob\u202e!!", u: "a\nb", g: "" });
    check(w.t === "Anna\nand Bob" && w.u === "a b" && w.g === "Georgia", "text on several lines, and a font");
    check(no(() => readFields([{ type: "font", id: "g" }])), "no font in a panel");
  }
  {
    // STEP and IGES files as a PLY file: two triangles, the second red
    const at = { attributes: { position: { array: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1] } }, index: { array: [0, 1, 2, 3, 4, 5] } }, face = (n: number, color: number[] | null) => ({ first: n, last: n, color });
    const of = (b: Uint8Array | null) => { const s = new TextDecoder("latin1").decode(b!), end = s.indexOf("end_header\n") + 11; return { head: s.slice(0, end), rest: b!.length - end, v: new DataView(b!.buffer, end) }; };
    const two = of(ply({ success: true, meshes: [{ ...at, brep_faces: [face(0, null), face(1, [1, 0.214, 0])] }] })), one = of(ply({ success: true, meshes: [{ ...at, color: [1, 0, 0], brep_faces: [] }, { ...at, color: [1, 0, 0], brep_faces: [] }] }));
    check(/vertex 6\n/.test(two.head) && /red/.test(two.head) && two.rest === 6 * 15 + 2 * 13 && two.v.getUint8(12) === 255 && two.v.getUint8(13) === 255 && two.v.getUint8(3 * 15 + 13) === 127 && two.v.getUint8(3 * 15 + 14) === 0, "a solid's faces keep their colors");
    check(/vertex 12\n/.test(one.head) && !/red/.test(one.head) && one.rest === 12 * 12 + 4 * 13 && one.v.getInt32(12 * 12 + 2 * 13 + 1, true) === 6, "one color is none, and the parts go one after another");
    check(ply({ success: true }) === null && KINDS.stp === "step" && KINDS.igs === "iges", "nothing solid in it");
    void known(new Uint8Array(9)).then((k) => { if (k) throw new Error("not the reader PiLight knows"); });
  }
  check(readPreview({ scene: { solids: [{ kind: "box", size: [1, 1, 1], look: "dark" }] } }, null)?.scene?.solids[0].look === "dark", "glass that's dark inside, for a photo");
  {
    const by = { when: [{ field: "f", is: [".png", ".jpg"] }] }, one = (name: string) => ({ f: { name, size: 1, key: "k" } });
    check(showing(by, one("a.b.PNG")) && !showing(by, one("a.stl")) && !showing(by, one("png")) && !showing(by, { f: null }), "a field shown by the kind of file");
  }
  check(no(() => readFields([file])) && no(() => readFields([file], true)), "none in a panel");
  check(no(() => readForm({ title: "x", fields: [file], remember: ["f"] })), "a file isn't remembered");
  {
    const fields = [{ type: "number", id: "top" }, file, { type: "place", id: "p", when: { field: "f", is: ["there"] } }], of = (tabs: unknown) => readForm({ title: "x", fields, tabs });
    const form = of([{ label: "One", fields: ["f"] }, { label: "Two", fields: ["p"] }]), none = valuesOf(form.fields), some = { ...none, f: { name: "a.stl", size: 1, key: "k" } };
    const shown = (at: number) => form.fields.filter((x) => onTab(form, x, at)).map((x) => "id" in x && x.id).join();
    check(shown(0) === "top,f" && shown(1) === "top,p", "each field is behind its tab, and the rest are above them");
    check(tabAt(form, none, 1) === 0 && tabAt(form, some, 1) === 1, "a tab with nothing in it yet isn't shown");
    check(tabAt(of(undefined), none, 0) === -1 && onTab(of(undefined), form.fields[1], -1), "a window without tabs shows all its fields");
    check(no(() => of([{ label: "One", fields: ["x"] }])) && no(() => of([{ label: "", fields: ["f"] }])) && no(() => of([{ label: "One", fields: [] }])) && no(() => of([{ label: "A", fields: ["f"] }, { label: "B", fields: ["f"] }])), "tabs with unknown, no or shared fields are refused");
  }

  const bytes = new Uint8Array(new Float32Array([1, 2, 3, 4, 5, 6]).buffer);
  const s = readPreview({ scene: { solids: [{ kind: "box", size: [1, 2, 3] }, { kind: "sphere", size: [2, 2, 2], at: [0, 0, 5], look: "limit" }], middle: [0, 0, 1], placed: { size: 4 }, fit: 7 }, values: { p: { size: 3 } } }, bytes);
  check(s.scene?.points.join() === "1,2,3,4,5,6" && s.scene.solids[0].look === "glass" && s.scene.solids[1].at[2] === 5 && s.scene.parts.length === 1 && s.scene.parts[0].placed?.size === 4 && s.scene.parts[0].fit === 7 && s.scene.parts[0].count === 2 && JSON.stringify(s.values) === '{"p":{"size":3}}', "a 3D view is read");
  check(readPreview({ scene: {} }).scene?.points.length === 0 && readPreview({}).scene === null, "…and an empty one");
  const two = readPreview({ scene: { parts: [{ field: "p", count: 1, fit: 3 }, { field: "q", placed: { size: 4 }, count: 1 }] } }, bytes).scene!.parts;
  check(two[0].fit === 3 && two[1].from === 1 && two[1].placed?.size === 4, "points of two places");
  for (const [scene, b] of [[{ parts: [{ field: "p", count: 1 }] }, bytes], [{ parts: [{ field: "p", count: 3 }] }, bytes], [{ fit: 2, parts: [{ field: "p", count: 2 }] }, bytes], [{ parts: [{ count: 2 }] }, bytes], [{}, bytes.slice(0, 8)], [{}, new Uint8Array(new Float32Array([1, NaN, 3]).buffer)], [{ solids: [{ kind: "cone", size: [1, 1, 1] }] }, null], [{ solids: [{ kind: "box", size: [1, 0, 1] }] }, null], [{ middle: [1, 2] }, null], [{ x: 1 }, null]] as const) check(no(() => readPreview({ scene }, b)), `not a 3D view: ${JSON.stringify(scene)}`);

  const manifest = (files: unknown) => readManifest(JSON.stringify({ id: "com.example.x", name: "X", version: "1.0.0", api: 1, publisher: "x", description: "x", main: "plugin.js", permissions: [], contributes: { commands: [{ id: "go", title: "Go" }], files } }), () => null);
  check(JSON.stringify(manifest([{ extensions: ["stl"], command: "go" }]).files) === '[{"extensions":["stl"],"command":"go"}]' && manifest([]).files.length === 0, "the files a plugin opens");
  for (const f of [{ extensions: ["*"], command: "go" }, { extensions: [], command: "go" }, { extensions: ["stl"], command: "no" }, { extensions: ["stl"], command: "go", x: 1 }]) check(no(() => manifest([f])), `not files: ${JSON.stringify(f)}`);
}
