// Checks one material for all layers (src/lib/jobMaterial.ts). Run with `npm run test-material`.
Object.assign(globalThis, { window: Object.assign(globalThis, { __TAURI_INTERNALS__: { invoke: async () => null, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } } }) });
let failed = 0, checks = 0;
const check = (ok: unknown, what: string) => { checks++; if (!ok) { failed++; console.error(`✗ ${what}`); } };

(async () => {
  const S = await import("../src/lib/store");
  const J = await import("../src/lib/jobMaterial");
  const { DEFAULT_SETTINGS } = await import("../src/lib/library");
  const { setJobMaterial, applyEntry } = await import("../src/lib/libraryActions");
  const { saveForJobMaterial } = await import("../src/lib/libraryActions");
  const m: any = { id: "m1", name: "Mine", kind: "co2", motion: "gantry", controller: "grbl", maker: "A", model: "B", options: {} };
  const e = (id: string, material: string, thickness: number | null, type: string, speed: number, more: any = {}): any => ({
    id, material, thickness, name: "", machineId: "m1", machineName: "Mine", notes: "", tested: true, source: "user", created: "", updated: "2026-01-01",
    ...(type === "cut" ? { cut: true } : type === "line" ? { cut: false } : {}), ...more,
    settings: { ...DEFAULT_SETTINGS, mode: type === "cut" ? "line" : type, speed, ...more.settings },
  });
  const lib = [
    e("c3", "Birch", 3, "cut", 6), e("c6", "Birch", 6, "cut", 2), e("light", "birch ", 0, "fill", 200, { name: "Light" }), e("dark", "Birch", null, "fill", 100, { name: "Dark", favoriteFor: ["m1"] }),
    e("other", "Birch", 3, "image", 50, { machineId: "m2" }), e("any", "Slate", null, "image", 80, { machineId: "" }), e("line6", "Birch", 6, "line", 40),
  ];
  const mats = J.jobMaterials(lib, m).map((x) => `${x.name} ${x.thickness} ${x.fav}`);
  check(mats.join() === "Birch 3 true,Birch 6 true,Slate null false", `materials: ${mats}`);
  check(J.jobMaterials(lib, null).length === 1, "without a laser: only what's for any laser");

  const b3 = { name: "Birch", thickness: 3 };
  const L = (o: any) => S.makeLayer(0, o);
  const id = (l: any, mat: any = b3, first?: string) => J.bestFor(l, mat, lib, m, first)?.id;
  check(id(L({ cut: true })) === "c3" && id(L({ cut: true }), { name: "BIRCH", thickness: 6 }) === "c6", "a cut takes its thickness");
  check(id(L({ cut: true }), { name: "Birch", thickness: 9 }) === undefined, "never a cut for another thickness");
  check(id(L({ cut: true }), { name: "Birch", thickness: null }) === undefined && J.choicesFor(L({ cut: true }), { name: "Birch", thickness: null }, lib, m).length === 2, "thickness not said: cuts to choose from, none picked");
  check(id(L({ mode: "fill" })) === "dark" && id(L({ mode: "fill" }), b3, "light") === "light", "the starred fill, or the one asked for");
  check(id(L({ mode: "fill", material: { entryId: "light", label: "" } })) === "light", "a layer keeps the one it has");
  check(id(L({ mode: "line" })) === "line6", "a line saved for another thickness fits");
  check(id(L({ mode: "image" })) === undefined, "not another laser's setting");
  check(id(L({ mode: "tool" })) === undefined, "nothing for a tool layer");
  const slices = [e("photo", "Oak", null, "image", 90, { favoriteFor: ["m1"], settings: { dither: "jarvis" } }), e("deep", "Oak", null, "image", 30, { settings: { dither: "slices" } })];
  check(J.bestFor(L({ mode: "image", dither: "slices" }), { name: "Oak", thickness: null }, slices, m)?.id === "deep", "a 3D slice layer takes the 3D slice setting");
  check(J.bestFor(L({ cut: false, mode: "line" }), b3, lib, { ...m, kind: "plasma" })?.id === "c3", "a torch cuts a Line layer: the cut setting");

  // the whole design, in one Undo step
  const sub = (o: any) => ({ ...L(o), id: o.id });
  const layers: any[] = [
    L({ name: "Outline", cut: true, kerfOffset: 0.2 }), L({ name: "Name", mode: "fill", subs: [sub({ id: "s1", name: "Round", cut: true }), sub({ id: "s2", name: "Photo2", mode: "image" })] }),
    L({ name: "Photo", mode: "image", speed: 11 }), L({ name: "Guide", mode: "tool", speed: 12 }),
    L({ name: "Relief", mode: "image", dither: "slices", subs: [sub({ id: "s3", name: "Clean", mode: "fill", cleanEvery: 2, speed: 999 })] }),
  ].map((l, i) => ({ ...l, id: `L${i}` }));
  S.resetHistory?.();
  S.setState({ machine: m, library: { version: 1, entries: lib }, doc: { layers, items: [] }, activeLayerId: "L0" } as any);
  setJobMaterial(b3);
  let d = S.getState().doc;
  check(d.layers[0].speed === 6 && d.layers[0].cut && d.layers[0].kerfOffset === 0 && d.layers[0].material?.entryId === "c3", "cut layer set");
  check(d.layers[1].speed === 100 && d.layers[1].subs![0].speed === 6, "fill layer and its sub-layer set");
  check(d.layers[2].speed === 11 && d.layers[3].speed === 12 && d.layers[4].subs![0].speed === 999, "no setting, tool and cleaning pass left alone");
  check(d.layers.map((l) => l.name).join() === "Outline,Name,Photo,Guide,Relief", "names kept");
  const said = S.getState().toast?.text ?? "";
  check(["Name ▸ Photo2", "Photo", "Relief"].every((n) => said.includes(n)) && !said.includes("Guide") && !said.includes("Clean"), `says which had none: ${said}`);
  check(d.material?.name === "Birch" && d.material.thickness === 3 && !("fav" in d.material), "kept with the design");

  // from an engraving without a thickness: the thickness picked before is kept
  setJobMaterial({ name: "Birch", thickness: null }, "light");
  d = S.getState().doc;
  check(d.material?.thickness === 3 && d.layers[0].speed === 6 && d.layers[1].speed === 200, "keeps the thickness, and uses the setting asked for");
  S.stepEdit("undo");
  check(J.withThickness({ name: "Birch", thickness: null }, undefined, lib, m).several, "several thicknesses: none is guessed");
  check(J.withThickness({ name: "Slate", thickness: null }, b3, lib, m).mat.thickness === null, "another material's thickness isn't taken over");

  // new layers, and another type
  const pic = S.getState().doc.layers.length;
  check(S.ofMaterial(L({ cut: true })).speed === 6 && S.ofMaterial(L({ mode: "image", speed: 33 })).speed === 33, "a new layer gets it, when there's a setting");
  check(S.getState().doc.layers.length === pic, "asking adds nothing");
  const st = () => S.getState();
  const cutL = st().doc.layers[0];
  const p = J.typePatch(cutL, "fill", b3, lib, m);
  check(p.speed === 100 && p.mode === "fill" && !p.cut, "changing the type takes that type's setting");
  check(J.typePatch({ ...cutL, speed: 7 }, "fill", b3, lib, m).speed === undefined, "not over settings of one's own");
  check(J.typePatch(cutL, "tool", b3, lib, m).speed === undefined && J.typePatch(cutL, "fill", undefined, lib, m).speed === undefined, "nor on a tool layer, or without a material");
  applyEntry("L1", lib[2]);
  const s1 = J.materialState(st().doc.layers[1], b3, lib, m);
  check(s1.has?.id === "light" && !s1.changed && s1.choices.length === 2, "another setting for one layer");
  S.updateLayer("L1", { speed: 5 });
  check(J.materialState(st().doc.layers[1], b3, lib, m).changed, "changed by hand: says so");
  S.stepEdit("undo"); S.stepEdit("undo"); S.stepEdit("undo");
  d = st().doc;
  check(d.layers[0].speed === 10 && d.layers[1].speed === 10 && !d.material, "one Undo takes the material back off every layer");
  S.stepEdit("redo");
  // filling the gaps: a photo setting (no thickness), and a sub-layer's
  saveForJobMaterial("L2");
  const made = st().library.entries.at(-1)!;
  check(made.material === "Birch" && made.thickness === null && made.settings.speed === 11 && st().doc.layers[2].material?.entryId === made.id, "a layer's settings saved for the material");
  check(J.bestFor(st().doc.layers[1].subs![1], b3, st().library.entries, m)?.id === made.id, "and used where there was none");
  S.setState({ library: { version: 1, entries: lib } } as any); saveForJobMaterial("L1~s2");
  check(st().doc.layers[1].subs![1].material?.entryId === st().library.entries.at(-1)!.id, "a sub-layer is linked to its saved setting");
  setJobMaterial(undefined);
  check(!st().doc.material && st().doc.layers[0].speed === 6, "no material: the layers keep their settings");
  console.log(failed ? `${failed} of ${checks} checks failed` : `ok: ${checks} material checks`);
  if (failed) process.exit(1); else process.exit(0);
})();
