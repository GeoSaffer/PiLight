// Checks sizes, rules and parameters on shapes from the page's side, with the real engine (the example `sketch` of
// crates/core): giving sides a parameter, what follows it, what may not change them, copies, Undo and other pages.
// Run with `npm run test-sizes`.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const engine = spawn("target/debug/examples/sketch");
const waiting: ((l: string) => void)[] = [];
createInterface({ input: engine.stdout }).on("line", (l) => waiting.shift()?.(l));
const invoke = async (cmd: string, a: any) => {
  if (cmd !== "sketch") return cmd === "boolean_op" ? [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }] }] : null;
  const l = await new Promise<string>((r) => { waiting.push(r); engine.stdin.write(`${JSON.stringify(a.ask)}\n`); });
  const v = JSON.parse(l);
  if (v.error) throw v.error;
  return v;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0, checks = 0;
function check(ok: unknown, what: string, got?: unknown) {
  checks++;
  if (!ok) { failed++; console.error(`✗ ${what}${got === undefined ? "" : ` (${JSON.stringify(got)})`}`); }
}

(async () => {
  const S = await import("../src/lib/store");
  const Z = await import("../src/lib/sizes");
  const { settled } = await import("../src/lib/settle");
  const G = await import("../src/lib/geom");
  const C = await import("../src/lib/corners");
  const K = await import("../src/lib/sketch");
  const A = await import("../src/lib/actions/shapes");
  const B = await import("../src/lib/actions/arrange");
  const { getState, setState, commit, undo, redo, preview, pushHistory } = S;
  const rect = (id: string, x: number, y: number, w: number, h: number, more = {}): any => { const shape = { type: "rect", x, y, w, h, rotation: 0, radius: 0, sides: 4, inner: 0.5, ...more }; return { kind: "vector", id, layerId: "L1", name: id, shape, paths: G.shapePaths(shape as any) }; };
  const circle = (id: string, cx: number, cy: number, r: number): any => rect(id, cx - r, cy - r, 2 * r, 2 * r, { type: "ellipse" });
  const doc = () => getState().doc, it = (id: string) => doc().items.find((i) => i.id === id) as any;
  const box = (id: string) => { const b = G.itemBox(it(id)); return [b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY].map((v) => +v.toFixed(3)); };
  const is = (id: string, want: number[], what: string) => check(box(id).every((v, i) => Math.abs(v - want[i]) < 0.02), what, box(id));
  const reset = (items: any[]) => { Z.clearSizes(); setState({ doc: { layers: [S.makeLayer(0, { id: "L1" }), S.makeLayer(1, { id: "L2" })], items } as any, selection: [], units: "mm", toast: null } as any); };
  // sides of a rectangle as drawn: 0 top, 1 right, 2 bottom, 3 left
  const pick = (at: [number, number][]) => { Z.clearSizes(); at.forEach(([x, y], i) => Z.pickSize({ x, y }, 0.5, i > 0)); return Z.sizeState().picks.map((p) => p.join(" ")); };
  const wait = async () => { for (let i = 0; i < 8; i++) { await settled(); await new Promise((r) => setTimeout(r, 2)); } };
  const move = async (id: string, f: (i: any) => any) => { commit({ ...doc(), items: doc().items.map((i) => (i.id === id ? f(i) : i)) }); await wait(); };

  // the workflow asked for: a parameter first, then the sides it's for
  reset([rect("a", 10, 10, 50, 30)]);
  check((await Z.setParams([{ name: "Length", value: "80" }])) === "", "a parameter is added");
  check(pick([[35, 10]]).join() === "a l 0", "a click on a side picks it", Z.sizeState().picks);
  check(await Z.typeSize("Length"), "the side takes it", Z.sizeState());
  is("a", [10, 10, 80, 30], "the rectangle is 80 wide, and still one");
  check(Z.sizeState().picks.length === 0, "the picks are let go");
  await Z.setParams([{ name: "Length", value: "60" }]);
  is("a", [10, 10, 60, 30], "it follows the parameter");
  undo();
  is("a", [10, 10, 80, 30], "Undo takes that back");
  redo();
  is("a", [10, 10, 60, 30], "and Redo does it again");

  // several sides at once: also the opposite one, which follows by itself
  reset([rect("a", 0, 0, 50, 30)]);
  pick([[25, 0], [25, 30], [50, 15]]);
  check(Z.sizeState().picks.length === 3, "Shift-click picks several");
  const before = doc();
  check(await Z.typeSize("Length = 40"), "a name with a value adds the parameter and uses it", Z.sizeState());
  is("a", [0, 0, 40, 40], "all three sides are 40");
  check(doc().params?.[0].value === "40", "the parameter is there", doc().params);
  undo();
  check(doc() === before, "one Undo takes it all back");

  // a side first, and a name there's no parameter for
  reset([rect("a", 0, 0, 50, 30)]);
  pick([[0, 15]]);
  check(await Z.typeSize("Height"), "a new name");
  check(doc().params?.[0].name === "Height" && doc().params?.[0].value === "30", "starts at what the side measures", doc().params);
  is("a", [0, 0, 50, 30], "nothing moves");
  await Z.setParams([{ name: "Height", value: "20" }, { name: "Half", value: "Height / 2" }]);
  is("a", [0, 0, 50, 20], "and it follows");
  await Z.setParams([{ name: "Tall", value: "20" }, { name: "Half", value: "Tall / 2" }]);
  check(it("a").geo.rules.some((r: any) => r.size === "Tall"), "a new name goes into the sizes", it("a").geo.rules);
  check(/depends on itself/.test(await Z.setParams([{ name: "Tall", value: "Half" }, { name: "Half", value: "Tall" }])), "a circle of parameters is refused");
  check(/no parameter/i.test(await Z.setParams([{ name: "Tall", value: "Nope + 1" }])), "so is a name there isn't");
  check(doc().params?.length === 2, "and nothing changed");
  await Z.setParams([]);
  check(it("a").geo.rules.every((r: any) => !r.by), "removed, the sizes keep their numbers");
  is("a", [0, 0, 50, 20], "and the shape its size");

  // nothing in the editor changes a side with a parameter
  reset([rect("a", 0, 0, 50, 30), rect("b", 100, 0, 20, 20)]);
  pick([[25, 0]]);
  await Z.typeSize("W = 50");
  await move("a", (i) => G.scaleAbout(i, 0, 0, 2, 2));
  is("a", [0, 0, 50, 60], "scaled: the side with the parameter stays, the other grows");
  undo();
  is("a", [0, 0, 50, 30], "one Undo");
  const from = doc();
  preview({ ...from, items: from.items.map((i) => (i.id === "a" ? G.scaleAbout(i, 0, 0, 3, 1) : i)) });
  await wait();
  is("a", [0, 0, 50, 30], "nor while it's dragged");
  preview({ ...from, items: from.items.map((i) => (i.id === "a" ? G.scaleAbout(i, 0, 0, 1, 1.5) : i)) });
  await wait();
  is("a", [0, 0, 50, 45], "the other side follows the mouse");
  pushHistory(from);
  undo();
  is("a", [0, 0, 50, 30], "a drag is one step");
  await move("a", (i) => G.translate(i, 5, 7));
  is("a", [5, 7, 50, 30], "it can be moved");
  await move("a", (i) => G.rotateAbout(i, 5, 7, 90));
  check(Math.abs(box("a")[2] - 30) < 0.02 && Math.abs(box("a")[3] - 50) < 0.02, "and turned", box("a"));
  let now = doc();
  setState({ selection: ["a", "b"] });
  await B.booleanSelection("union" as any); await wait();
  check(doc() === now && /keeps the sizes/.test(getState().toast?.text ?? ""), "Weld is refused, and says why", getState().toast);
  A.combineSelection(); A.breakApart(); await A.convertToBitmap();
  check(doc() === now, "so are Combine, Break Apart and Convert to Bitmap");
  commit({ ...now, items: now.items.map((i: any) => (i.id === "a" ? { ...i, paths: [{ ...i.paths[0], pts: i.paths[0].pts.map((p: any, k: number) => (k ? p : { x: p.x + 9, y: p.y })) }] } : i)) });
  check(doc() === now, "and a node can't be moved");
  setState({ selection: ["a"] });
  A.convertToPath();
  check(!it("a").geo && it("a").paths.length === 1, "Convert to Path takes the sizes off");
  check(it("b").shape, "what has no sizes is as it was");

  // corners: rounded, the side stays as it is
  reset([rect("a", 0, 0, 50, 30)]);
  pick([[25, 0]]);
  await Z.typeSize("W = 50");
  check(C.cornersOf(it("a")).length === 4, "corners have their dots");
  await move("a", (i) => C.roundAll(i, 5));
  is("a", [0, 0, 50, 30], "rounded, it's as wide");
  check(it("a").paths[0].nodes?.length === 8, "and round", it("a").paths[0].nodes?.length);
  await Z.setParams([{ name: "W", value: "70" }]);
  is("a", [0, 0, 70, 30], "and follows, round corners and all");
  pick([[0, 0]]);
  check(await Z.typeSize("R = 3"), "a corner takes a radius parameter", Z.sizeState());
  check(C.cornersOf(it("a")).length === 3, "that corner's dot is gone");
  reset([rect("a", 0, 0, 50, 30, { radius: 4 })]);
  pick([[25, 0]]);
  await Z.typeSize("60");
  check(it("a").paths[0].nodes?.length === 8 && !it("a").geo.rules.some((r: any) => r.by), "a rounded rectangle stays round, and a number is no parameter");
  is("a", [0, 0, 60, 30], "60 wide");
  await move("a", (i) => G.scaleAbout(i, 0, 0, 2, 1));
  is("a", [0, 0, 120, 30], "a plain number doesn't hold it in a scale");

  // rules between shapes: a hole in the middle of a plate
  reset([rect("plate", 0, 0, 100, 60), circle("hole", 20, 20, 5)]);
  pick([[50, 0]]);
  await Z.typeSize("W = 100");
  Z.clearSizes();
  Z.pickSize({ x: 20, y: 20 }, 0.5, false);
  Z.pickSize({ x: 70, y: 40 }, 0.5, true);
  check(Z.sizeState().picks.map((p) => p.join(" ")).join() === "hole c 0,plate s 0", "a circle and a plate", Z.sizeState().picks);
  await Z.addRule("middle");
  is("hole", [45, 25, 10, 10], "the hole goes to the middle");
  is("plate", [0, 0, 100, 60], "the plate stays");
  await Z.setParams([{ name: "W", value: "140" }]);
  const p = box("plate"), h = box("hole");
  check(Math.abs(p[2] - 140) < 0.02 && Math.abs(h[0] + 5 - p[0] - 70) < 0.02, "and stays in the middle", [p, h]);
  const at = box("hole");
  await move("plate", (i) => G.translate(i, 30, 10));
  check(Math.abs(box("hole")[0] - at[0] - 30) < 0.02 && Math.abs(box("hole")[1] - at[1] - 10) < 0.02, "it moves along with the plate", box("hole"));
  check(K.tiedOut(doc().items, ["plate"]) && !K.tiedOut(doc().items, ["plate", "hole"]), "PiLight knows what's tied");
  // copies have rules of their own
  commit({ ...doc(), items: [...doc().items, ...doc().items.map((i) => ({ ...G.translate(i, 0, 200), id: `${i.id}2` }))] });
  await wait();
  await move("plate2", (i) => G.translate(i, 50, 0));
  check(Math.abs(box("hole2")[0] - box("hole")[0] - 50) < 0.02, "a copy's hole goes with the copy", [box("hole2"), box("hole")]);
  // a rule that doesn't go
  pick([[p[0] + 30 + 70, p[1] + 10]]);
  const same = doc();
  check(Z.sizeState().picks.length === 1, "the plate's side is found", Z.sizeState().picks);
  check(!(await Z.typeSize("nope +")) && !!Z.sizeState().trouble && doc() === same, "nonsense changes nothing and says so", Z.sizeState());
  commit({ ...doc(), items: doc().items.filter((i) => i.id !== "plate") });
  await wait();
  check(it("hole").geo.rules.every((r: any) => r.kind !== "middle"), "a deleted plate takes its rules along");

  // inches, and other pages
  reset([rect("a", 0, 0, 50.8, 25.4)]);
  setState({ units: "in", pages: [{ id: getState().pageId, name: "Page 1", doc: doc() }, { id: "p2", name: "Page 2", doc: { ...doc(), items: [rect("z", 0, 0, 10, 10)] } }] } as any);
  pick([[25, 0]]);
  await Z.typeSize("W = 3");
  is("a", [0, 0, 76.2, 25.4], "3 is inches when inches are shown");
  setState({ units: "mm" } as any);
  pick([[0, 10]]);
  await Z.typeSize("40");
  is("a", [0, 0, 76.2, 40], "and 40 is mm when mm are");
  const one = getState().pageId;
  S.switchPage?.("p2");
  check(Z.paramsNow()[0]?.name === "W", "the other page has the parameter too", Z.paramsNow());
  pick([[5, 0]]);
  check(await Z.typeSize("W / 3"), "and can use it", Z.sizeState());
  is("z", [0, 0, 25.4, 10], "an inch");
  await Z.setParams([{ name: "W", value: "6" }]);
  is("z", [0, 0, 50.8, 10], "it follows here");
  S.switchPage?.(one);
  is("a", [0, 0, 152.4, 40], "and there");
  // saved and opened again
  const kept = JSON.parse(JSON.stringify(doc()));
  reset([]); setState({ doc: kept });
  await Z.setParams([{ name: "W", value: "2" }]);
  is("a", [0, 0, 50.8, 40], "a saved design still follows");

  console.log(failed ? `${failed} of ${checks} checks failed` : `All ${checks} size checks passed`);
  engine.kill();
  process.exit(failed ? 1 : 0);
})();
