// The 3D view beside a plugin window's fields: solids such as a block of glass, and points in it, drawn by PiLight from plain
// data (lib/plugins/form.ts). The "place" field's handles move, turn and size the points here at once; the plugin makes them
// again for the new place meanwhile, and until then the ones there are follow the handles.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { t } from "../lib/i18n";
import { pixelRatio } from "../lib/uiScale";
import { Icon } from "./MenuIcon";
import type { Placed, Scene, Solid } from "../lib/plugins/form";

/** Points of light in glass only show against the dark, so the view is dark in every theme, as the simulator's are */
const BACK = 0x0d1117, GLASS = 0x7fc4ff, LIMIT = 0xffb35c, LINES = 0x2a3442, POINT = 0xf2f8ff;
const AXES = [0xff5d5d, 0x5ddb7a, 0x5d9bff];
export type Hand = "position" | "rotate" | "scale";
const HANDS: [Hand, () => string, "translate" | "rotate" | "scale"][] = [["position", () => t("Position"), "translate"], ["rotate", () => t("Rotate"), "rotate"], ["scale", () => t("Scale"), "scale"]];
/** where the view is from; y goes to the back */
const SIDES: [string, () => string, [number, number, number]][] = [["corner", () => t("Corner"), [-0.5, -1, 0.42]], ["front", () => t("Front"), [0, -1, 0]], ["right", () => t("Right"), [1, 0, 0]], ["top", () => t("Top"), [0, -0.0001, 1]]];

/** From the model's own middle and size 1 to where it stands */
export function matrixOf(p: Placed, middle: [number, number, number]): THREE.Matrix4 {
  const r = THREE.MathUtils.degToRad;
  return new THREE.Matrix4().compose(new THREE.Vector3(middle[0] + p.x, middle[1] + p.y, middle[2] + p.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(r(p.a), r(p.b), r(p.c), "ZYX")), new THREE.Vector3(p.size, p.size, p.size));
}
/** How far the points have to go from where they were made to where they belong now */
export const since = (made: Placed, now: Placed, middle: [number, number, number]) => matrixOf(now, middle).multiply(matrixOf(made, middle).invert());

const line = (pts: number[], color: number, opacity: number, dashed = false) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  const l = new THREE.LineSegments(g, dashed ? new THREE.LineDashedMaterial({ fog: false, color, opacity, transparent: true, dashSize: 1.2, gapSize: 1.2 }) : new THREE.LineBasicMaterial({ fog: false, color, opacity, transparent: true }));
  if (dashed) l.computeLineDistances();
  return l;
};
const ring = (at: (a: number) => [number, number, number]) => { const out: number[] = []; for (let i = 0; i < 72; i++) out.push(...at((i * Math.PI) / 36), ...at(((i + 1) * Math.PI) / 36)); return out; };

function solid(s: Solid): THREE.Group {
  const g = new THREE.Group(), [w, d, h] = s.size, glass = s.look === "glass", r = w / 2, { cos, sin } = Math;
  let geo: THREE.BufferGeometry, edges: number[];
  if (s.kind === "sphere") {
    geo = new THREE.SphereGeometry(r, 48, 32);
    edges = [ring((a) => [r * cos(a), r * sin(a), 0]), ...(glass ? [ring((a) => [r * cos(a), 0, r * sin(a)]), ring((a) => [0, r * cos(a), r * sin(a)])] : [])].flat();
  } else if (s.kind === "cylinder") {
    geo = new THREE.CylinderGeometry(r, r, h, 64).rotateX(Math.PI / 2);
    edges = [-h / 2, h / 2].flatMap((z) => ring((a) => [r * cos(a), r * sin(a), z])).concat([0, 1, 2, 3].flatMap((i) => { const a = (i * Math.PI) / 2; return [r * cos(a), r * sin(a), -h / 2, r * cos(a), r * sin(a), h / 2]; }));
  } else {
    geo = new THREE.BoxGeometry(w, d, h);
    const e = new THREE.EdgesGeometry(geo);
    edges = [...(e.getAttribute("position").array as Float32Array)];
    e.dispose();
  }
  if (glass) {
    const faces = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ fog: false, color: GLASS, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false }));
    g.add(faces);
  } else geo.dispose();
  g.add(line(edges, glass ? GLASS : LIMIT, glass ? 0.75 : 0.45, !glass));
  g.position.set(s.at[0], s.at[1], s.at[2] + (s.kind === "sphere" ? r : h / 2));
  return g;
}

/** What it stands on, with X, Y and Z beside the front left corner of the first solid */
function floor(size: number, first?: Solid): THREE.Group {
  const g = new THREE.Group(), step = size > 120 ? 20 : size > 50 ? 10 : 5, n = Math.ceil((size * 0.8) / step), far = n * step, lines: number[] = [];
  for (let i = -n; i <= n; i++) lines.push(i * step, -far, 0, i * step, far, 0, -far, i * step, 0, far, i * step, 0);
  g.add(line(lines, LINES, 1));
  AXES.forEach((color, i) => {
    const way = new THREE.Vector3().setComponent(i, 1), corner = (k: 0 | 1) => (first ? first.at[k] - first.size[k] / 2 : -size * 0.2) - size * 0.05, from = new THREE.Vector3(corner(0), corner(1), 0), long = size * 0.2;
    const arrow = new THREE.ArrowHelper(way, from, long, color, long * 0.16, long * 0.09);
    (arrow.line.material as THREE.LineBasicMaterial).fog = (arrow.cone.material as THREE.MeshBasicMaterial).fog = false;
    g.add(arrow);
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const x = c.getContext("2d")!;
    x.font = "600 48px system-ui, sans-serif"; x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = `#${color.toString(16)}`;
    x.fillText("XYZ"[i], 32, 34);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ fog: false, map: new THREE.CanvasTexture(c), depthTest: false }));
    label.position.copy(from).addScaledVector(way, long * 1.13);
    label.scale.setScalar(size * 0.06);
    g.add(label);
  });
  return g;
}
const clear = (g: THREE.Object3D) => g.traverse((o) => {
  if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Line || o instanceof THREE.Points) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
  if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose(); }
});

/** `place`: the field's value and how to change it, if the window has one */
export default function PluginScene({ scene, place }: { scene: Scene | null; place: { now: Placed; min: number; max: number; reach: number; change: (p: Placed) => void } | null }) {
  const host = useRef<HTMLDivElement>(null), view = useRef<{ show(s: Scene | null): void; stand(): void; hand(h: Hand): void; from(way: [number, number, number]): void } | null>(null);
  const [failed, setFailed] = useState(false), [hand, setHand] = useState<Hand>("position");
  const latest = useRef({ scene, place });
  latest.current = { scene, place };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { setFailed(true); return; }
    renderer.setPixelRatio(pixelRatio());
    renderer.domElement.dataset.view = "3d";
    el.appendChild(renderer.domElement);
    const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, 0.5, 5000);
    world.background = new THREE.Color(BACK);
    camera.up.set(0, 0, 1);
    const orbit = new OrbitControls(camera, renderer.domElement), hands = new TransformControls(camera, renderer.domElement);
    // what the handles hold on to: the points follow it
    const held = new THREE.Object3D(), grips = hands.getHelper();
    held.rotation.order = "ZYX";
    world.add(held, grips);
    hands.attach(held);
    hands.setSize(0.8);
    let drawing = 0, stage: THREE.Group | null = null, stageOf = "", size = 0, points: THREE.Points | null = null, dragged = false, from = 1;
    const draw = () => { drawing ||= requestAnimationFrame(() => { drawing = 0; dim(); renderer.render(world, camera); }); };
    // Many dots on one spot would add up to plain white and hide the shape: each gives as much light as leaves the model
    // readable at this zoom, and those at the back less than those in front.
    const fog = new THREE.Fog(0, 1, 2), ball = new THREE.Sphere();
    const dim = () => {
      if (!points) return;
      const m = points.material as THREE.PointsMaterial, g = points.geometry;
      ball.copy(g.boundingSphere!).applyMatrix4(points.matrix);
      const far = Math.max(1, camera.position.distanceTo(ball.center)), r = Math.max(0.5, ball.radius * 0.8);
      const px = (r / far / Math.tan((camera.fov * Math.PI) / 360)) * (renderer.domElement.height / 2);
      m.opacity = Math.min(0.9, Math.max(0.012, (0.75 * px * px) / (g.getAttribute("position").count * m.size * m.size)));
      fog.near = far - r * 0.9;
      fog.far = far + r * 1.25;
    };
    orbit.addEventListener("change", draw);
    hands.addEventListener("change", draw);
    hands.addEventListener("dragging-changed", (e) => { dragged = e.value === true; orbit.enabled = !dragged; from = latest.current.place?.now.size ?? 1; if (!dragged) view.current?.stand(); });
    hands.addEventListener("objectChange", () => {
      const { place: p, scene: s } = latest.current;
      if (!p || !s || !dragged) return;
      const deg = (r: number) => +THREE.MathUtils.radToDeg(r).toFixed(1), at = (i: 0 | 1 | 2) => +Math.min(p.reach, Math.max(-p.reach, held.position.getComponent(i) - s.middle[i])).toFixed(2);
      // whichever handle is pulled, all of it grows
      const k = held.scale.toArray().reduce((m, x) => (Math.abs(x - 1) > Math.abs(m - 1) ? x : m), 1);
      p.change(hands.mode === "scale" ? { ...p.now, size: +Math.min(p.max, Math.max(p.min, from * Math.max(0.01, k))).toFixed(1) }
        : hands.mode === "rotate" ? { ...p.now, a: deg(held.rotation.x), b: deg(held.rotation.y), c: deg(held.rotation.z) } : { ...p.now, x: at(0), y: at(1), z: at(2) });
    });
    // with Shift it turns in steps of 15°
    const shift = (e: KeyboardEvent) => { if (e.key === "Shift") hands.setRotationSnap(e.type === "keydown" ? Math.PI / 12 : null); };
    window.addEventListener("keydown", shift);
    window.addEventListener("keyup", shift);
    const resize = () => {
      const w = Math.max(el.clientWidth, 1), h = Math.max(el.clientHeight, 1);
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
    };
    // how high the view looks: just under the middle of the first solid, so the arrows beside it show too
    const level = (s: Scene | null | undefined) => { const x = s?.solids[0]; return (x ? x.size[x.kind === "sphere" ? 0 : 2] : 50) * 0.46; };
    let looks = 0;
    const look = (way: [number, number, number]) => {
      orbit.target.set(0, 0, looks = level(latest.current.scene));
      camera.position.set(...way).normalize().multiplyScalar(size * 2.1).add(orbit.target);
      orbit.update();
      draw();
    };
    view.current = {
      from: look,
      hand: (h) => { hands.setMode(HANDS.find((x) => x[0] === h)![2]); draw(); },
      stand: () => {
        const { place: p, scene: s } = latest.current;
        grips.visible = hands.enabled = !!p && !!points;
        if (p && s) {
          if (!dragged) { const m = matrixOf({ ...p.now, size: 1 }, s.middle); m.decompose(held.position, held.quaternion, held.scale); held.scale.setScalar(1); }
          if (points && s.placed) points.matrix.copy(since(s.placed, p.now, s.middle));
        }
        draw();
      },
      show: (s) => {
        const key = JSON.stringify(s?.solids ?? []);
        if (key !== stageOf) {
          stageOf = key;
          if (stage) { world.remove(stage); clear(stage); }
          stage = new THREE.Group();
          const now = Math.max(20, ...(s?.solids ?? []).map((x) => Math.hypot(...x.size)));
          stage.add(floor(now, s?.solids[0]), ...(s?.solids ?? []).map(solid));
          world.add(stage);
          const first = !size;
          if (size) {
            const up = level(s) - looks;
            looks += up;
            camera.position.sub(orbit.target).multiplyScalar(now / size);
            orbit.target.z += up;
            camera.position.add(orbit.target);
            orbit.update();
          }
          size = now;
          if (first) look(SIDES[0][2]);
          orbit.minDistance = size * 0.15;
          orbit.maxDistance = size * 6;
        }
        if (points) { world.remove(points); clear(points); points = null; }
        if (s?.points.length) {
          const g = new THREE.BufferGeometry();
          g.setAttribute("position", new THREE.BufferAttribute(s.points, 3));
          points = new THREE.Points(g, new THREE.PointsMaterial({ color: POINT, size: pixelRatio(), sizeAttenuation: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
          g.computeBoundingSphere();
          points.matrixAutoUpdate = false;
          points.frustumCulled = false;
          world.fog = fog;
          world.add(points);
        }
        view.current?.stand();
      },
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => {
      view.current = null;
      ro.disconnect();
      cancelAnimationFrame(drawing);
      window.removeEventListener("keydown", shift);
      window.removeEventListener("keyup", shift);
      hands.dispose();
      orbit.dispose();
      clear(world);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  useEffect(() => view.current?.show(scene), [scene]);
  useEffect(() => view.current?.stand(), [place?.now]);
  useEffect(() => view.current?.hand(hand), [hand]);

  if (failed) return <p className="muted-text">{t("The 3D view doesn't work on this computer.")}</p>;
  return (
    <div className="plugin-scene">
      <div ref={host} className="plugin-scene-view" title={t("Drag to look round, scroll to zoom, right-drag to pan")} />
      {place && !!scene?.points.length && <div className="plugin-scene-bar" role="group">{HANDS.map(([h, name]) => <button key={h} className={`btn small ${hand === h ? "primary" : ""}`} title={name()} aria-label={name()} aria-pressed={hand === h} onClick={() => setHand(h)}><Icon id={`view.${h}`} size={22} /></button>)}</div>}
      <div className="plugin-scene-bar right" role="group">{SIDES.map(([id, name, way]) => <button key={id} className="btn small" title={name()} aria-label={name()} onClick={() => view.current?.from(way)}><Icon id={`view.${id}`} size={22} /></button>)}</div>
    </div>
  );
}
