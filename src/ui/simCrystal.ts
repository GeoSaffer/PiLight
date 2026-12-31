// The Virtual Laser with a crystal on its bed (Inner Engraving; the user, 2026-12-31): the glass, and the dots in it as the
// laser makes them, from the bottom up. The rest of the machine is Sim3D's.
import { invoke } from "@tauri-apps/api/core";
import * as THREE from "three";
import type { SimCrystal } from "../lib/simLink";
import { clear as free, colorsNow, dim, dots, solid } from "./PluginScene";

/** `W`, `H`: the work area; `floor`: how high the bed is */
export function simCrystalView(scene: THREE.Scene, c: SimCrystal, [W, H]: [number, number], floor: number, camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer) {
  const wx = (x: number) => x - W / 2, wz = (y: number) => y - H / 2;
  // the crystal's own way: x to the right, y to the back, z up from the middle of its bottom
  const stand = new THREE.Group(), body = new THREE.Group();
  stand.rotation.set(-Math.PI / 2, 0, -THREE.MathUtils.degToRad(c.turned));
  stand.position.set(wx(c.x), floor + 0.1, wz(c.y)); // a hair over the bed, or the two flicker through each other
  body.scale.set(c.flipX ? -1 : 1, c.flipY ? -1 : 1, 1);
  stand.add(body);
  scene.add(stand);
  stand.updateMatrixWorld(true);

  const plate = new THREE.MeshStandardMaterial({ metalness: 0.1, roughness: 0.8 });
  // room for every dot from the start; which ones are drawn grows as they're made
  const room = Math.max(1, c.dots), at = new Float32Array(room * 3);
  const middle = new THREE.Vector3(wx(c.x), floor + c.height / 2, wz(c.y)), half = Math.min(c.width, c.depth, c.height) / 2;
  let glass: THREE.Group | null = null, points!: THREE.Points, next = 0, made = 0;
  const still = new THREE.Matrix4(), fog = new THREE.Fog(0);
  const themed = () => {
    const C = colorsNow();
    if (glass) { free(glass); glass.removeFromParent(); }
    glass = solid({ kind: c.shape === "block" ? "box" : c.shape, size: [c.width, c.depth, c.height], at: [0, 0, 0], look: "glass" }, C);
    body.add(glass);
    if (points) { free(points); points.removeFromParent(); }
    points = dots(at, C);
    points.geometry.boundingSphere = new THREE.Sphere(middle, half * (C.night ? 0.55 : 0.9)); // about how big a model is, for how bright its dots are
    points.geometry.setDrawRange(0, made);
    scene.add(points);
    plate.color.set(C.night ? 0x1b2027 : 0xe4e8ec);
  };
  themed();

  let from = Infinity, to = -Infinity;
  const put = (x: number, y: number, z: number) => {
    // engraved again: over the first ones
    const i = next % room;
    at[i * 3] = x; at[i * 3 + 1] = y; at[i * 3 + 2] = z;
    next = i + 1;
    made = Math.max(made, next);
    from = Math.min(from, i); to = Math.max(to, i);
  };
  // a layer's later passes go over the dots of its first
  let layer = NaN, first: [number, number] | null = null, last: [number, number] = [NaN, NaN], again = false;
  const near = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) < 0.012 && Math.abs(a[1] - b[1]) < 0.012;
  const now = { at: floor, deep: c.height }, lens = Math.max(100, c.area.w * 1.5, c.height / c.index + 45);

  return {
    plate,
    themed,
    /** what to look at first: the crystal and a little round it, up to a galvo's lens */
    all: (galvo: boolean) => {
      const high = galvo ? lens + c.height * (1 - 1 / c.index) + 25 : c.height;
      return new THREE.Sphere(middle.clone().setY(floor + high / 2), Math.hypot(c.width, c.depth, high) / 2 * (galvo ? 1.05 : 1.25));
    },
    /** how far over its focus the lens is: some 1.5 × its reach, as others are, and clear of the crystal's top */
    lens,
    highest: c.height,
    /** a head that rides close over what it engraves: over the top of this */
    over: c.height,
    /** how high the dot being made is */
    get at() { return now.at; },
    /** how far the head has gone up from where the focus is on the bed: glass bends light, so less far down than the dot */
    get raised() { return c.height - now.deep / c.index; },
    /** What the laser burned: x and y in the design, and its Z, which is how far the focus is under the top */
    engrave(segs: number[][]) {
      for (const g of segs) {
        if (g[4] <= 0) continue;
        const z = g[6], p: [number, number] = [g[0], g[1]];
        if (z !== layer) { layer = z; first = null; last = [NaN, NaN]; again = false; }
        // a dot can come in pieces
        if (near(p, last)) continue;
        last = p;
        if (!first) first = p;
        else if (near(p, first)) again = true;
        now.deep = Math.min(c.height, Math.max(0, -z * c.index));
        now.at = floor + c.height - now.deep;
        if (!again) put(wx(p[0]), now.at, wz(p[1]));
      }
    },
    /** All of it at once, but for what's outside the lens's reach, which isn't engraved */
    async whole() {
      const f = new Float32Array(await invoke<ArrayBuffer>("crystal_points", { id: c.imageId, most: room })), v = new THREE.Vector3(), a = c.area;
      next = made = 0;
      for (let i = 0; i + 2 < f.length; i += 3) {
        v.set(f[i], f[i + 1], f[i + 2]).applyMatrix4(body.matrixWorld);
        const x = v.x + W / 2, y = v.z + H / 2;
        if (x >= a.x && y >= a.y && x <= a.x + a.w && y <= a.y + a.h) put(v.x, v.y, v.z);
      }
    },
    clear() { next = made = 0; layer = NaN; },
    beforeDraw() {
      if (to >= from) {
        const p = points.geometry.getAttribute("position") as THREE.BufferAttribute;
        p.addUpdateRange(from * 3, (to - from + 1) * 3);
        p.needsUpdate = true;
        from = Infinity; to = -Infinity;
      }
      points.geometry.setDrawRange(0, made);
      dim(points, still, camera, renderer.domElement.height, fog);
    },
    dispose() { free(stand); free(points); },
  };
}
