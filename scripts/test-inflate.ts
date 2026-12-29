// PiLight's own unpacking (src/lib/inflate.ts), for systems whose webview has none. Part of `npm run test-plugins`.
import { constants, deflateRawSync, inflateRawSync } from "node:zlib";
import { inflateRaw, storeRaw } from "../src/lib/inflate";
import { unzip } from "../src/lib/lbvendor";
import { readPidev } from "../src/lib/pidev/load";
import { zipPidev } from "../src/lib/pidev/write";

type Check = (ok: boolean, what: string) => void;
const same = (a: Uint8Array | null, b: Uint8Array) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

export default async function (check: Check) {
  // repeatable "random" bytes
  let seed = 7;
  const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
  const bytes = (n: number, of: number) => Uint8Array.from({ length: n }, () => rnd(of));
  const words = new TextEncoder().encode(Array.from({ length: 30000 }, () => ["pilight", "layer", "cut ", "{\"d\":", "0.25", "\n"][rnd(6)]).join(""));
  const inputs = [new Uint8Array(), Uint8Array.of(7), bytes(200, 256), bytes(200000, 256), bytes(100000, 3), new Uint8Array(300000), words];
  let bad = 0;
  for (const x of inputs)
    for (const o of [{ level: 0 }, { level: 1 }, { level: 6 }, { level: 9 }, { strategy: constants.Z_FIXED }, { strategy: constants.Z_HUFFMAN_ONLY }, { strategy: constants.Z_RLE }])
      if (!same(inflateRaw(new Uint8Array(deflateRawSync(x, o))), x)) bad++;
  check(bad === 0, "unpacks all that zlib packs");
  check(inputs.every((x) => same(new Uint8Array(inflateRawSync(storeRaw(x))), x) && same(inflateRaw(storeRaw(x)), x)), "and zlib what it packs");
  const zeros = new Uint8Array(deflateRawSync(new Uint8Array(5_000_000)));
  check(inflateRaw(zeros, 4_999_999) === null && inflateRaw(zeros, 5_000_000)?.length === 5_000_000, "gives up on what unpacks to too much");
  // damaged data ends with an error or other bytes, never a hang
  const whole = new Uint8Array(deflateRawSync(words));
  let threw = 0;
  for (let i = 0; i < 300; i++) {
    const x = whole.slice(0, i % 3 ? whole.length : rnd(whole.length));
    x[rnd(x.length)] ^= 1 << rnd(8);
    try { inflateRaw(x, 1_000_000); } catch { threw++; }
  }
  check(threw > 100, "damaged data is refused");

  // without the webview's own: a laser device file goes out and comes back
  const g = globalThis as unknown as Record<string, unknown>, had = [g.DecompressionStream, g.CompressionStream];
  const zip = await zipPidev({ pidev: 1, id: "a.b", name: "é" }, { "lens/a.json": Array(500).fill(1) });
  delete g.DecompressionStream;
  delete g.CompressionStream;
  try {
    const own = await zipPidev({ pidev: 1, id: "a.b", name: "é" }, { "lens/a.json": Array(500).fill(1) });
    for (const z of [zip, own]) {
      const f = await unzip(z, 10_000);
      check(f.size === 2 && JSON.parse(new TextDecoder().decode(f.get("lens/a.json"))).length === 500 && !!(await readPidev(z, "a.pidev")), "zip files work on an older system");
    }
    check(await unzip(zip, 100).then(() => false, (e) => /too much/.test(String(e))), "and are refused if too big");
  } finally {
    [g.DecompressionStream, g.CompressionStream] = had;
  }
  const f = await unzip(zip);
  check(f.size === 2, "and with the webview's own as before");
}
