//! Inner Engraving: dots inside a piece of crystal, on a layer of its own (`LayerMode::Inner`).
//!
//! The crystal lies on the design as an image as big as its base, which shows the dots from above. The dots themselves
//! are in that PNG, in a chunk of its own (`piCR`), so whatever keeps the image (the project, copies, Undo) keeps them.
//!
//! A job goes from the lowest layer of dots up, as the light can't pass well through what's already engraved. Glass bends
//! light: a dot `d` under the top needs the focus only `d / n` below it, and one away from the middle of the lens's field
//! lands off its place, which the plan makes up for.

use std::io::Cursor;
use std::sync::Arc;

use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib_with_limit};

use crate::machine::{Machine, Motion};
use crate::model::{Doc, ImageItem, Layer, LayerMode, Pt};
use crate::moves::{Dots, Moves};

/// The most dots in a crystal.
pub const MOST: usize = 2_500_000;
/// Why a job with a crystal doesn't go to any laser: moving the focus up and down through it is a step of its own for
/// each kind, still to be done.
pub const NOT_YET: &str = "PiLight can plan and show an Inner Engraving job, but can't send it to a laser yet.";
/// Dots are engraved row by row, there and back, in rows this high, mm: short jumps between them.
const ROW: f64 = 0.3;
/// A dot is a line this short, mm, at the speed that takes its time.
pub(crate) const DOT: f64 = 0.01;
const CHUNK: &[u8; 4] = b"piCR";
const BROKEN: &str = "This crystal's dots can't be read.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Shape {
    Block,
    Cylinder,
    Sphere,
}

/// Dots at one height.
#[derive(Debug)]
pub struct Sheet {
    /// mm above the crystal's bottom
    pub z: f64,
    /// mm from the crystal's middle, x to the right and y to the front, in the order they're engraved
    pub dots: Vec<[f32; 2]>,
}

/// A crystal's dots, from the bottom up.
#[derive(Debug)]
pub struct Crystal {
    /// width, depth and height, mm
    pub size: [f64; 3],
    /// how much the glass bends light
    pub index: f64,
    pub sheets: Vec<Sheet>,
}

fn sizes_ok(size: &[f64; 3], index: f64) -> bool {
    size.iter().all(|s| (1.0..=1000.0).contains(s)) && (1.0..=3.0).contains(&index)
}

/// From 0…65535 across `span` mm to mm.
fn at(code: u16, span: f64) -> f64 {
    code as f64 / 65535.0 * span
}

/// The image of a crystal with these dots, as a PNG that has them in it. `raw` is six bytes for each: x from the left,
/// y from the front and z from the bottom, 0…65535 across the crystal, the low byte first.
pub fn image(raw: &[u8], size: [f64; 3], index: f64, shape: Shape) -> Result<Vec<u8>, String> {
    if raw.is_empty() || !raw.len().is_multiple_of(6) || !sizes_ok(&size, index) {
        return Err(BROKEN.into());
    }
    if raw.len() / 6 > MOST {
        return Err(format!("A crystal can have up to {:.1} million dots.", MOST as f64 / 1e6));
    }
    // layer, row, and along it: there and back
    let row = (ROW / size[1] * 65535.0).max(1.0);
    let mut keys: Vec<(u16, u16, u16, u16)> = raw
        .chunks_exact(6)
        .map(|b| {
            let [x, y, z] = std::array::from_fn(|i| u16::from_le_bytes([b[i * 2], b[i * 2 + 1]]));
            let r = (y as f64 / row) as u16;
            (z, r, if r % 2 == 0 { x } else { !x }, y)
        })
        .collect();
    keys.sort_unstable();
    let dots: Vec<[u16; 3]> = keys.into_iter().map(|(z, r, x, y)| [if r % 2 == 0 { x } else { !x }, y, z]).collect();

    let mut png = Vec::new();
    let img = drawn(&dots, size, shape);
    img.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).map_err(|e| e.to_string())?;
    // before the last chunk, which is always 12 bytes
    let end = png.split_off(png.len() - 12);
    let data = packed(&dots, size, index);
    png.extend((data.len() as u32).to_be_bytes());
    let from = png.len();
    png.extend(CHUNK);
    png.extend(&data);
    let sum = crc(&png[from..]);
    png.extend(sum.to_be_bytes());
    png.extend(end);
    Ok(png)
}

/// The crystal from above: dark glass with the dots in it, brighter where there are more.
fn drawn(dots: &[[u16; 3]], size: [f64; 3], shape: Shape) -> image::RgbaImage {
    let k = 1000.0 / size[0].max(size[1]);
    let (w, h) = ((size[0] * k).round().max(1.0) as u32, (size[1] * k).round().max(1.0) as u32);
    let mut n = vec![0u32; (w * h) as usize];
    for d in dots {
        let x = (d[0] as u64 * w as u64 / 65536) as u32;
        let y = h - 1 - (d[1] as u64 * h as u64 / 65536) as u32;
        n[(y * w + x) as usize] += 1;
    }
    // what a pixel in the thick of it has shows as nearly white
    let mut some: Vec<u32> = n.iter().copied().filter(|n| *n > 0).collect();
    let many = if some.is_empty() { 1.0 } else { let i = some.len() * 9 / 10; *some.select_nth_unstable(i).1 as f32 };
    image::RgbaImage::from_fn(w, h, |x, y| {
        let (u, v) = ((x as f64 + 0.5) / w as f64 * 2.0 - 1.0, (y as f64 + 0.5) / h as f64 * 2.0 - 1.0);
        if shape != Shape::Block && u * u + v * v > 1.0 {
            return image::Rgba([0; 4]);
        }
        let n = n[(y * w + x) as usize] as f32;
        let f = if n > 0.0 { 0.25 + 0.75 * (n / many).min(1.0) } else { 0.0 };
        let c = |dark: f32| (dark + (255.0 - dark) * f) as u8;
        image::Rgba([c(24.0), c(38.0), c(52.0), 255])
    })
}

/// The chunk: a version, the crystal, how many dots each height has, then the dots as steps from the one before, all the
/// high bytes together and all the low ones, which packs well.
fn packed(dots: &[[u16; 3]], size: [f64; 3], index: f64) -> Vec<u8> {
    let mut heads: Vec<(u16, u32)> = Vec::new();
    for d in dots {
        match heads.last_mut() {
            Some((z, n)) if *z == d[2] => *n += 1,
            _ => heads.push((d[2], 1)),
        }
    }
    let mut out = vec![1u8];
    for v in [size[0], size[1], size[2], index] {
        out.extend(v.to_le_bytes());
    }
    out.extend((heads.len() as u32).to_le_bytes());
    out.extend((dots.len() as u32).to_le_bytes());
    let mut body = Vec::with_capacity(heads.len() * 6 + dots.len() * 4);
    for (z, n) in &heads {
        body.extend(z.to_le_bytes());
        body.extend(n.to_le_bytes());
    }
    for axis in 0..2 {
        for shift in [8, 0] {
            let mut last = 0u16;
            body.extend(dots.iter().map(|d| (d[axis].wrapping_sub(std::mem::replace(&mut last, d[axis])) >> shift) as u8));
        }
    }
    out.extend(compress_to_vec_zlib(&body, 6));
    out
}

/// The crystal in an image, if it's one of a crystal; an error when it is, but can't be read.
pub fn read(png: &[u8]) -> Option<Result<Crystal, String>> {
    let mut rest = png.strip_prefix(b"\x89PNG\r\n\x1a\n")?;
    loop {
        let n = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let kind = rest.get(4..8)?;
        if kind == CHUNK {
            return Some(rest.get(8..8usize.checked_add(n)?).and_then(unpacked).ok_or_else(|| BROKEN.into()));
        }
        rest = rest.get(n.checked_add(12)?..)?;
    }
}

/// At most this many of its dots, for a 3D view: any of them, not every so many, or they'd show stripes. x, y to the back
/// and z from the middle of the bottom, as 32-bit numbers.
pub fn some(c: &Crystal, most: usize) -> Vec<u8> {
    let n: usize = c.sheets.iter().map(|s| s.dots.len()).sum();
    let (mut left, mut to_go, mut r) = (most.min(n) as u64, n as u64, 0x2545_f491_4f6c_dd1du64);
    let mut out = Vec::with_capacity(left as usize * 12);
    for s in &c.sheets {
        for d in &s.dots {
            r ^= r << 13;
            r ^= r >> 7;
            r ^= r << 17;
            if ((r >> 32) * to_go) >> 32 < left {
                left -= 1;
                for v in [d[0], -d[1], s.z as f32] {
                    out.extend(v.to_le_bytes());
                }
            }
            to_go -= 1;
        }
    }
    out
}

fn unpacked(b: &[u8]) -> Option<Crystal> {
    let (head, body) = (b.get(..41)?, b.get(41..)?);
    if head[0] != 1 {
        return None;
    }
    let f = |i: usize| f64::from_le_bytes(head[1 + i * 8..9 + i * 8].try_into().unwrap());
    let u = |i: usize| u32::from_le_bytes(head[i..i + 4].try_into().unwrap()) as usize;
    let (size, index, heads, n) = ([f(0), f(1), f(2)], f(3), u(33), u(37));
    if !sizes_ok(&size, index) || n > MOST || heads > 65536 {
        return None;
    }
    let whole = heads * 6 + n * 4;
    let body = decompress_to_vec_zlib_with_limit(body, whole).ok().filter(|b| b.len() == whole)?;
    let (tops, dots) = body.split_at(heads * 6);
    let (mut x, mut y, mut i) = (0u16, 0u16, 0usize);
    let mut sheets = Vec::with_capacity(heads);
    for t in tops.chunks_exact(6) {
        let z = at(u16::from_le_bytes([t[0], t[1]]), size[2]);
        let many = u32::from_le_bytes([t[2], t[3], t[4], t[5]]) as usize;
        if many > n - i {
            return None;
        }
        let sheet = (i..i + many)
            .map(|i| {
                x = x.wrapping_add(u16::from_be_bytes([dots[i], dots[n + i]]));
                y = y.wrapping_add(u16::from_be_bytes([dots[2 * n + i], dots[3 * n + i]]));
                [(at(x, size[0]) - size[0] / 2.0) as f32, (size[1] / 2.0 - at(y, size[1])) as f32]
            })
            .collect();
        i += many;
        sheets.push(Sheet { z, dots: sheet });
    }
    (i == n && sheets.windows(2).all(|w| w[0].z < w[1].z)).then_some(Crystal { size, index, sheets })
}

/// PNG's checksum.
fn crc(b: &[u8]) -> u32 {
    let table: [u32; 256] = std::array::from_fn(|i| (0..8).fold(i as u32, |c, _| if c & 1 == 1 { 0xedb88320 ^ (c >> 1) } else { c >> 1 }));
    !b.iter().fold(!0u32, |c, b| table[((c ^ *b as u32) & 255) as usize] ^ (c >> 8))
}

/// How far from the middle of the field to aim so that a dot `deep` under the top lands `r` from it, mm. The beam comes
/// in at an angle that grows with the distance (`lens`: mm for each radian), and the glass makes it steeper. The focus
/// is `deep / n` under the top, so near the middle nothing is off.
fn aim(r: f64, deep: f64, n: f64, lens: f64) -> f64 {
    let mut a = r;
    for _ in 0..20 {
        let angle = (a / lens).min(1.2);
        let inside = (angle.sin() / n).asin();
        let next = r + deep / n * angle.tan() - deep * inside.tan();
        if (next - a).abs() < 1e-6 {
            return next;
        }
        a = next;
    }
    a
}

/// Whether the design's job is a crystal's.
pub fn in_job(doc: &Doc) -> bool {
    doc.layers.iter().any(|l| l.burns() && l.mode == LayerMode::Inner && doc.items.iter().any(|i| i.layer_id() == l.id))
}

/// The laser as the simulation of a crystal's job plans it: the dots where they come out, not where the beam has to aim
/// for the glass to bend it there, as the virtual laser has no glass that bends light. Its Z is how far the focus is
/// under the crystal's top.
pub(crate) fn simulated(m: &Machine) -> Machine {
    let mut m = Machine { inner_area: area_of(m), motion: Motion::Gantry, z_axis: true, z_reverse: false, ..m.clone() };
    m.rotary.enabled = false;
    m
}

/// How far the lens for this reaches each way, mm, unless the laser has its own.
const AREA: f64 = 70.0;
fn area_of(m: &Machine) -> f64 {
    if m.inner_area > 0.0 { m.inner_area } else { AREA }
}

/// That lens's focal length by its field: they reach about 20° to each side.
fn lens_of(m: &Machine) -> f64 {
    let field = area_of(m).min(m.bed_w.max(m.bed_h));
    field / 2.0 / 20f64.to_radians()
}

/// The crystal's layers of dots as moves, from the bottom up: how far under the top the focus is for each, mm, and
/// whether any dot was left out because it's off the work area.
pub(crate) fn plan(c: &Crystal, im: &ImageItem, layer: &Layer, m: &Machine) -> Result<(Vec<(f64, Moves)>, bool), String> {
    if (im.w - c.size[0]).abs() > 0.01 || (im.h - c.size[1]).abs() > 0.01 {
        return Err("The crystal was stretched. Undo that, or open it with its plugin to change its size.".into());
    }
    let power = (layer.power_max / 100.0).clamp(0.0, 1.0);
    let feed = DOT / (layer.dot_time.clamp(1.0, 100_000.0) * 1e-6) * 60.0;
    let rapid_feed = layer.speed.max(1.0) * 60.0;
    let (cx, cy) = (im.x + im.w / 2.0, im.y + im.h / 2.0);
    let (fx, fy) = (if im.flip_x { -1.0 } else { 1.0 }, if im.flip_y { -1.0 } else { 1.0 });
    let galvo = m.motion == Motion::Galvo;
    let (mx, my, lens) = (m.bed_w / 2.0, m.bed_h / 2.0, lens_of(m));
    let (hx, hy) = (area_of(m).min(m.bed_w) / 2.0 + 1e-6, area_of(m).min(m.bed_h) / 2.0 + 1e-6);
    let mut cut = false;
    let mut out = Vec::with_capacity(c.sheets.len());
    for s in &c.sheets {
        let deep = (c.size[2] - s.z).max(0.0);
        // how much farther out to aim, for each half millimeter from the middle
        let far = mx.hypot(my) + 1.0;
        let off: Vec<f64> = if galvo { (0..=(far * 2.0) as usize + 1).map(|i| { let r = i as f64 / 2.0; aim(r, deep, c.index, lens) - r }).collect() } else { vec![] };
        let mut dots = Vec::with_capacity(s.dots.len());
        for d in &s.dots {
            let (u, v) = im.lay(d[0] as f64 * fx, d[1] as f64 * fy);
            let mut p = Pt::new(cx + u, cy + v);
            if (p.x - mx).abs() > hx || (p.y - my).abs() > hy {
                cut = true;
                continue;
            }
            let r = (p.x - mx).hypot(p.y - my);
            if galvo && r > 1e-9 && r < far {
                let (i, f) = ((r * 2.0) as usize, (r * 2.0).fract());
                let k = 1.0 + (off[i] * (1.0 - f) + off[i + 1] * f) / r;
                p = Pt::new(mx + (p.x - mx) * k, my + (p.y - my) * k);
            }
            if p.x < 0.0 || p.y < 0.0 || p.x > m.bed_w - DOT || p.y > m.bed_h {
                cut = true;
                continue;
            }
            dots.push([p.x as f32, p.y as f32]);
        }
        if !dots.is_empty() {
            let dots = Arc::new(Dots { at: dots, power, feed, rapid_feed });
            let mut moves = Moves::default();
            (0..layer.passes.max(1)).for_each(|_| moves.push_dots(dots.clone()));
            out.push((deep / c.index, moves));
        }
    }
    Ok((out, cut))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aims_where_glass_bends_the_light() {
        // straight down nothing is off; at 28° and 80 mm deep it's about 2 mm (sin 28° / 1.54)
        assert_eq!(aim(0.0, 80.0, 1.54, 100.0), 0.0);
        let lens = 100.0;
        for (r, deep) in [(5.0, 80.0), (25.0, 50.0), (48.0, 80.0)] {
            let a = aim(r, deep, 1.54, lens);
            // follow the beam: in at the top, then on to the dot
            let angle: f64 = a / lens;
            let lands = a - deep / 1.54 * angle.tan() + deep * (angle.sin() / 1.54).asin().tan();
            assert!((lands - r).abs() < 1e-4, "{r} {deep}: {lands}");
        }
        assert!((aim(48.0, 80.0, 1.54, lens) - 48.0 - 1.9).abs() < 0.4, "{}", aim(48.0, 80.0, 1.54, lens));
        assert!((aim(3.0, 60.0, 1.54, lens) - 3.0).abs() < 0.01);
    }
}
