// The workspace while a crystal is on the page: the work area in 3D, with the crystal standing where it will on the laser and
// its dots in it (the user, 2026-12-31). It lies over the flat workspace, whose keys go on working. Here the crystal is moved
// and turned on the work area; the model in it is its plugin's.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { zoomBus } from "../lib/actions/menu";
import { upX, upY } from "../lib/coords";
import { crystalOn, isCrystal, type CrystalItem } from "../lib/crystal";
import { t } from "../lib/i18n";
import { editMade, editorOf, usePlugins } from "../lib/plugins/host";
import { commit, getState, pickable, setState, shown, useStore } from "../lib/store";
import { useThemeSeq } from "../lib/themes";
import { pixelRatio } from "../lib/uiScale";
import { pageArea, type PageArea } from "../lib/workArea";
import { showCanvasMenu } from "./contextMenu";
import { Icon } from "./MenuIcon";
import { axes, clear, colorsNow, type Colors, dim, dots, line, roundly, SIDES, sign, solid } from "./PluginScene";
import { PencilIcon } from "./ShapeBadge";
import type { Doc } from "../lib/types";

/** the most dots to look at, as in the plugin's window: more only makes it slower */
const SHOWN = 300_000;
const HANDS: ["position" | "rotate", () => string][] = [["position", () => t("Position")], ["rotate", () => t("Rotate")]];
type Way = [number, number, number];
interface View { show(): void; themed(): void; hand(h: "position" | "rotate" | null): void; from(way: Way): void; near(what: "crystal" | "all"): void; zoom(k: number): void }

/** the last crystals' dots, as x, y and z from the middle of their bottom, y to the back */
const known = new Map<string, Promise<Float32Array>>();
function dotsOf(id: string): Promise<Float32Array> {
  let p = known.get(id);
  if (!p) {
    known.set(id, (p = invoke<ArrayBuffer>("crystal_points", { id, most: SHOWN }).then((b) => {
      const f = new Float32Array(b);
      // in no order, so that the first of them show the whole model from far away
      for (let i = f.length / 3 - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); for (let k = 0; k < 3; k++) { const v = f[i * 3 + k]; f[i * 3 + k] = f[j * 3 + k]; f[j * 3 + k] = v; } }
      return f;
    })));
    p.catch(() => known.delete(id));
    for (const k of [...known.keys()].slice(0, -3)) known.delete(k);
  }
  return p;
}

/** The grid of the part of the work area a crystal is for, its middle at 0, 0, numbered as the flat one is, and what's on Tool
 *  layers, lying on it */
function table(doc: Doc, { x: x0, y: y0, w, h }: PageArea, C: Colors): THREE.Group {
  const g = new THREE.Group(), fine: number[] = [], bold: number[] = [], size = Math.max(w, h), step = size > 600 ? 50 : size > 150 ? 10 : 5, each = size > 150 ? 5 : 2;
  const grid = (at: number, end: number, add: (l: number[], v: number) => void) => { for (let v = 0; v <= at + 1e-6; v += step) add(Math.round(v / step) % each ? fine : bold, v - end); };
  grid(w, w / 2, (l, x) => l.push(x, -h / 2, 0, x, h / 2, 0));
  grid(h, h / 2, (l, y) => l.push(-w / 2, y, 0, w / 2, y, 0));
  if (C.bed !== null) {
    const bed = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ fog: false, color: C.bed, side: THREE.DoubleSide, depthWrite: false }));
    bed.renderOrder = -2; // under all the rest, as paper is
    g.add(bed);
  }
  const grid2 = [line(fine, C.fine, 1), line(bold, C.bold, 1)];
  for (const l of grid2) l.renderOrder = -1;
  g.add(...grid2);
  g.add(line([[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]].flatMap(([a, b, c, d]) => [(a * w) / 2, (b * h) / 2, 0, (c * w) / 2, (d * h) / 2, 0]), C.edge, 1));
  g.add(axes([-w / 2 - size * 0.2, -h / 2 - size * 0.16], size * 0.12, size * 0.04, C));
  // the numbers of its bold lines, along the front and the left; 0, 0 at the front left or where the laser counts from
  const inches = getState().units === "in", big = size * 0.035, name = (v: number) => String(+(inches ? v / 25.4 : v).toFixed(2));
  for (let v = 0; v <= w + 1e-6; v += step * each) g.add(sign(name(Math.abs(upX(x0 + v))), C.text, big, [v - w / 2, -h / 2 - big, 0]));
  for (let v = 0; v <= h + 1e-6; v += step * each) g.add(sign(name(Math.abs(upY(y0 + h - v))), C.text, big, [-w / 2 - big, v - h / 2, 0]));
  for (const it of doc.items) {
    if (isCrystal(it) || !shown(it, doc)) continue;
    const pts: number[] = [], to = (p: { x: number; y: number }) => pts.push(p.x - x0 - w / 2, h / 2 - (p.y - y0), 0.3);
    if (it.kind === "vector") for (const p of it.paths) p.pts.forEach((q, i) => { const n = p.pts[i + 1] ?? (p.closed ? p.pts[0] : null); if (n) { to(q); to(n); } });
    if (pts.length) g.add(line(pts, new THREE.Color(doc.layers.find((l) => l.id === it.layerId)?.color ?? "#888").getHex(), 1));
  }
  return g;
}

export default function CrystalView() {
  const host = useRef<HTMLDivElement>(null), view = useRef<View | null>(null);
  const [failed, setFailed] = useState(false), [hand, setHand] = useState<"position" | "rotate" | null>("position"); // none: pressed again
  const doc = useStore((s) => s.doc), selection = useStore((s) => s.selection), machine = useStore((s) => s.machine), units = useStore((s) => s.units);
  const it = crystalOn(doc), editor = editorOf(usePlugins(), it), held = !!it && selection.includes(it.id) && pickable(it);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { setFailed(true); return; }
    renderer.setPixelRatio(pixelRatio());
    renderer.domElement.dataset.view = "3d";
    el.appendChild(renderer.domElement);
    const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, 0.5, 20000), fog = new THREE.Fog(0, 1, 2);
    let C = colorsNow();
    const paint = () => { world.background = new THREE.Color(C.back); fog.color.set(C.night ? 0 : C.back); };
    paint();
    world.fog = fog;
    camera.up.set(0, 0, 1);
    const orbit = new OrbitControls(camera, renderer.domElement), hands = new TransformControls(camera, renderer.domElement);
    // the crystal: `place` stands on the work area, `body` in it is as the crystal is mirrored
    const place = new THREE.Group(), body = new THREE.Group(), grips = hands.getHelper();
    place.add(body);
    world.add(place, grips);
    hands.attach(place);
    hands.setSize(0.8);
    let gone = false, drawing = 0, now: CrystalItem | undefined, glass: THREE.Group | null = null, glassOf = "", points: THREE.Points | null = null, pointsOf = "", ground: THREE.Group | null = null;
    let groundOf: unknown[] = [], area: PageArea = { x: 0, y: 0, w: 70, h: 70 }, dragged = false, started = false;
    const drawNow = () => {
      cancelAnimationFrame(drawing);
      drawing = 0;
      place.updateMatrixWorld(true);
      if (points) dim(points, points.matrixWorld, camera, renderer.domElement.height, fog, true);
      renderer.render(world, camera);
    };
    const draw = () => { drawing ||= requestAnimationFrame(drawNow); };
    const size = () => Math.max(20, now ? Math.hypot(now.crystal.width, now.crystal.depth, now.crystal.height) : 100);
    let way: Way = SIDES[0][2], near: "crystal" | "all" = "all";
    const look = () => {
      const all = near === "all" || !now, high = now?.crystal.height ?? 0, far = all ? Math.max(size(), Math.hypot(area.w, area.h, high)) : size();
      orbit.target.set(all ? 0 : place.position.x, all ? 0 : place.position.y, high * (all ? 0.4 : 0.46));
      camera.position.set(...way).normalize().multiplyScalar(far * 2.1).add(orbit.target);
      orbit.update();
      draw();
    };
    /** Where the crystal is in the design; not while it's dragged */
    const stand = () => {
      if (!now || dragged) return;
      place.position.set(now.x + now.w / 2 - area.x - area.w / 2, area.h / 2 + area.y - now.y - now.h / 2, 0);
      place.rotation.set(0, 0, -THREE.MathUtils.degToRad(now.rotation ?? 0));
      body.scale.set(now.flipX ? -1 : 1, now.flipY ? -1 : 1, 1);
    };
    const drop = () => {
      const { doc: d } = getState(), was = crystalOn(d);
      if (!was || was.id !== now?.id) return;
      const x = +(place.position.x + area.x + area.w / 2 - was.w / 2).toFixed(2), y = +(area.y + area.h / 2 - place.position.y - was.h / 2).toFixed(2);
      const rotation = +((((-THREE.MathUtils.radToDeg(place.rotation.z)) % 360) + 360) % 360).toFixed(1);
      if (x !== was.x || y !== was.y || rotation !== (was.rotation ?? 0)) commit({ ...d, items: d.items.map((i) => (i.id === was.id ? { ...was, x, y, rotation } : i)) });
    };
    const still = roundly(hands, camera, renderer.domElement);
    orbit.addEventListener("change", draw);
    hands.addEventListener("change", draw);
    hands.addEventListener("dragging-changed", (e) => { dragged = e.value === true; orbit.enabled = !dragged; if (!dragged) { drop(); view.current?.show(); } });
    const shift = (e: KeyboardEvent) => { if (e.key === "Shift") hands.setRotationSnap(e.type === "keydown" ? Math.PI / 12 : null); };
    window.addEventListener("keydown", shift);
    window.addEventListener("keyup", shift);

    // a click takes the crystal or lets go of it; a right-click has the workspace's menu
    let from: { x: number; y: number; b: number } | null = null;
    const ray = new THREE.Raycaster();
    const on = (e: MouseEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), camera);
      return !!now && !!glass && pickable(now) && ray.intersectObjects(glass.children.filter((o) => o instanceof THREE.Mesh)).length > 0;
    };
    const down = (e: PointerEvent) => { from = dragged || (hands.enabled && hands.axis) ? null : { x: e.clientX, y: e.clientY, b: e.button }; };
    const up = (e: PointerEvent) => {
      const still = !!from && from.b === e.button && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4;
      from = null;
      if (!still) return;
      const hit = on(e) ? now! : null;
      if (e.button === 0) setState({ selection: hit ? [hit.id] : [] });
      else if (e.button === 2) void showCanvasMenu(hit).catch(() => {});
    };
    const c = renderer.domElement, quiet = (e: Event) => e.preventDefault();
    c.addEventListener("pointerdown", down, true);
    c.addEventListener("pointerup", up);
    c.addEventListener("contextmenu", quiet);

    let off = false, has = false; // no tool picked; a crystal to hold
    const mode = (h: "position" | "rotate" | null) => { off = !h; grips.visible = hands.enabled = !off && has; if (!h) return draw(); const move = h === "position"; hands.setMode(move ? "translate" : "rotate"); hands.showX = hands.showY = move; hands.showZ = !move; draw(); };
    view.current = {
      themed: () => { C = colorsNow(); paint(); groundOf = []; glassOf = pointsOf = ""; view.current?.show(); },
      from: (w) => { way = w; look(); },
      near: (n) => { near = n; look(); },
      zoom: (k) => { camera.position.sub(orbit.target).multiplyScalar(1 / k).add(orbit.target); orbit.update(); draw(); },
      hand: mode,
      show: () => {
        const s = getState(), a = pageArea(s.machine, s.doc);
        now = crystalOn(s.doc);
        const of = [s.doc, a.x, a.y, a.w, a.h, s.units, s.machine];
        if (of.some((v, i) => v !== groundOf[i])) {
          groundOf = of;
          area = a;
          if (ground) { world.remove(ground); clear(ground); }
          world.add((ground = table(s.doc, a, C)));
          ground.renderOrder = -1; // under the crystal, also when that's dark inside
          orbit.maxDistance = Math.hypot(a.w, a.h, 100) * 6;
        }
        const x = now?.crystal, taken = !!now && s.selection.includes(now.id), key = x ? JSON.stringify([x.shape, x.width, x.depth, x.height, x.dark, taken]) : "";
        if (key !== glassOf) {
          glassOf = key;
          if (glass) { body.remove(glass); clear(glass); glass = null; }
          if (x) {
            const make = (look: "glass" | "dark") => solid({ kind: x.shape === "block" ? "box" : x.shape, size: [x.width, x.depth, x.height], at: [0, 0, 0], look }, C);
            body.add((glass = make(x.dark ? "dark" : "glass")));
            // taken: its edges stand out
            if (!taken) for (const o of glass.children) if (o instanceof THREE.LineSegments) (o.material as THREE.LineBasicMaterial).opacity = 0.4;
          }
        }
        const id = now?.imageId ?? "";
        if (id !== pointsOf) {
          pointsOf = id;
          const swap = (p: THREE.Points | null) => { if (points) { body.remove(points); clear(points); } points = p; if (p) body.add(p); draw(); };
          // the ones before stay until the new ones are there
          if (id) dotsOf(id).then((f) => { if (!gone && pointsOf === id) swap(dots(f, C, !!now?.crystal.dark)); }, () => { if (!gone && pointsOf === id) swap(null); });
          else swap(null);
        }
        stand();
        has = taken && pickable(now!);
        grips.visible = hands.enabled = !off && has;
        if (!started && now) { started = true; orbit.minDistance = 5; look(); }
        draw();
      },
    };
    mode("position");
    const zoom = (z: string) => { const v = view.current; if (z === "in" || z === "out") v?.zoom(z === "in" ? 1.25 : 0.8); else v?.near(z === "fit" ? "all" : "crystal"); };
    zoomBus.add(zoom);
    const resize = () => {
      const w = Math.max(el.clientWidth, 1), h = Math.max(el.clientHeight, 1);
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      // a new size empties the picture: drawn at once, or the flat workspace flickers through (the user, 2026-12-31)
      drawNow();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => {
      gone = true;
      view.current = null;
      zoomBus.delete(zoom);
      ro.disconnect();
      cancelAnimationFrame(drawing);
      window.removeEventListener("keydown", shift);
      window.removeEventListener("keyup", shift);
      still();
      hands.dispose();
      orbit.dispose();
      clear(world);
      renderer.dispose();
      renderer.forceContextLoss(); // a browser keeps only so many
      c.remove();
    };
  }, []);
  const themeSeq = useThemeSeq();
  useEffect(() => view.current?.themed(), [themeSeq]);
  useEffect(() => view.current?.show(), [doc, selection, machine, units]);
  useEffect(() => view.current?.hand(hand), [hand]);

  if (failed) return null; // the flat workspace is under it
  return (
    <div className="crystal-view plugin-scene">
      <div ref={host} className="plugin-scene-view" title={t("Drag to look round, scroll to zoom, right-drag to pan")} />
      <div className="plugin-scene-bar" role="group">
        {held && HANDS.map(([h, name]) => <button key={h} className={`btn small ${hand === h ? "primary" : ""}`} title={name()} aria-label={name()} aria-pressed={hand === h} onClick={() => setHand(hand === h ? null : h)}><Icon id={`view.${h}`} size={18} /></button>)}
        {it && editor && <button className="btn small" title={t("Edit in {name}…", { name: editor.p.manifest.name })} aria-label={t("Edit in {name}…", { name: editor.p.manifest.name })} onClick={() => editMade(it)}><PencilIcon /></button>}
      </div>
      <div className="plugin-scene-bar right" role="group">{SIDES.map(([id, name, way]) => <button key={id} className="btn small" title={name()} aria-label={name()} onClick={() => view.current?.from(way)}><Icon id={`view.${id}`} size={18} /></button>)}</div>
    </div>
  );
}
