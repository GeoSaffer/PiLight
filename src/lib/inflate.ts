// Unpacking and packing "deflate" data, for zip files. The webview does it itself (DecompressionStream), except on older
// systems: a Mac with a Safari before 16.4, or an old WebKitGTK on Linux. There this does it, by RFC 1951.

/** code lengths → [how many codes of each length, the symbols in order] */
type Codes = [Uint16Array, Uint16Array];
function codes(lengths: ArrayLike<number>): Codes {
  const count = new Uint16Array(16), at = new Uint16Array(16), symbols = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) count[lengths[i]]++;
  count[0] = 0;
  for (let i = 1; i < 16; i++) at[i] = at[i - 1] + count[i - 1];
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) symbols[at[lengths[i]]++] = i;
  return [count, symbols];
}

const LENGTH = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const BACK = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
let fixed: [Codes, Codes] | null = null;

/** What `data` (raw deflate) unpacks to; null if that's more than `most` bytes. Throws if it's damaged. */
export function inflateRaw(data: Uint8Array, most = Infinity): Uint8Array | null {
  let out = new Uint8Array(Math.max(1024, data.length * 4)), n = 0, p = 0, hold = 0, held = 0;
  const bad = () => new Error("damaged deflate data");
  const bits = (k: number) => {
    while (held < k) {
      if (p >= data.length) throw bad();
      hold |= data[p++] << held;
      held += 8;
    }
    const v = hold & ((1 << k) - 1);
    hold >>>= k;
    held -= k;
    return v;
  };
  const symbol = ([count, symbols]: Codes) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      if (code - first < count[len]) return symbols[index + code - first];
      index += count[len];
      first = (first + count[len]) << 1;
      code <<= 1;
    }
    throw bad();
  };
  const room = (k: number) => {
    if (n + k <= out.length) return;
    const more = new Uint8Array(Math.max(out.length * 2, n + k));
    more.set(out.subarray(0, n));
    out = more;
  };
  for (let last = 0; !last; ) {
    last = bits(1);
    const kind = bits(2);
    if (kind === 0) {
      // as it is, from the next whole byte
      hold = held = 0;
      const len = data[p] | (data[p + 1] << 8);
      if (p + 4 > data.length || len !== (~(data[p + 2] | (data[p + 3] << 8)) & 0xffff) || p + 4 + len > data.length) throw bad();
      if (n + len > most) return null;
      room(len);
      out.set(data.subarray(p + 4, p + 4 + len), n);
      n += len;
      p += 4 + len;
      continue;
    }
    if (kind === 3) throw bad();
    let both: [Codes, Codes];
    if (kind === 1) both = fixed ??= [codes(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8))), codes(new Uint8Array(30).fill(5))];
    else {
      const lits = bits(5) + 257, backs = bits(5) + 1, k = bits(4) + 4, small = new Uint8Array(19), all = new Uint8Array(lits + backs);
      for (let i = 0; i < k; i++) small[ORDER[i]] = bits(3);
      const c = codes(small);
      for (let i = 0; i < all.length; ) {
        const s = symbol(c);
        if (s < 16) { all[i++] = s; continue; }
        if (s === 16 && !i) throw bad();
        const v = s === 16 ? all[i - 1] : 0, times = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
        if (i + times > all.length) throw bad();
        all.fill(v, i, (i += times));
      }
      both = [codes(all.subarray(0, lits)), codes(all.subarray(lits))];
    }
    for (;;) {
      const s = symbol(both[0]);
      if (s === 256) break;
      if (s < 256) {
        if (n + 1 > most) return null;
        room(1);
        out[n++] = s;
        continue;
      }
      if (s > 285) throw bad();
      const len = LENGTH[s - 257] + bits(LENGTH_BITS[s - 257]), d = symbol(both[1]);
      if (d > 29) throw bad();
      const back = BACK[d] + bits(d < 4 ? 0 : (d >> 1) - 1);
      if (back > n) throw bad();
      if (n + len > most) return null;
      room(len);
      // byte by byte: a copy may run into itself
      for (let i = 0; i < len; i++, n++) out[n] = out[n - back];
    }
  }
  return out.slice(0, n);
}

/** `data` as raw deflate without making it smaller. */
export function storeRaw(data: Uint8Array): Uint8Array {
  const most = 65535, blocks = Math.max(1, Math.ceil(data.length / most)), out = new Uint8Array(data.length + blocks * 5);
  for (let i = 0, at = 0; i < blocks; i++) {
    const part = data.subarray(i * most, (i + 1) * most), l = part.length;
    out.set([i === blocks - 1 ? 1 : 0, l & 255, l >> 8, ~l & 255, (~l >> 8) & 255], at);
    out.set(part, at + 5);
    at += 5 + l;
  }
  return out;
}
