//! "Clustered" G-code: the pixels of a picture's row that follow each other go in one move with a power for each, which the
//! laser spreads evenly over it ("G1X1.6S380:0:0:120"). Less to send, and the controller's planner sees further ahead, so
//! it keeps its speed. A controller that can says so in its answer to `$I`: "[CLUSTER:16]".
//!
//! Worked on the lines as they are sent, so the job, its preview and a saved file stay plain G-code.

/// More powers than this in a move nobody asks for.
const MOST: usize = 16;
/// GRBL's shortest line buffer is 80; no line here gets longer than this.
const LINE: usize = 78;
/// Pixels are smaller than this, mm: a cut's sides aren't pixels.
const PIXEL: f64 = 1.0;
/// How far a pixel's end may be from its place, mm: the lines are rounded to 0.001.
const SLACK: f64 = 0.002;
/// It takes this many moves to be worth one with several powers.
const WORTH: usize = 3;

/// How many powers a move may have, as the controller says in its answer to `$I`.
pub fn size_of(line: &str) -> Option<usize> {
    let n: usize = line.trim().strip_prefix("[CLUSTER:")?.strip_suffix(']')?.trim().parse().ok()?;
    (n >= 2).then_some(n.min(MOST))
}

/// The bytes the controller can take ahead, from `$I`'s "[OPT:VL,15,1024]".
pub fn buffer_of(line: &str) -> Option<usize> {
    line.trim().strip_prefix("[OPT:")?.strip_suffix(']')?.split(',').nth(2)?.trim().parse().ok()
}

/// A straight move with the beam's power given or kept: its words, when the line has nothing else.
struct Words {
    g: Option<u8>,
    x: Option<f64>,
    y: Option<f64>,
    s: Option<i64>,
    /// it sets the speed too: left as it is
    feed: bool,
}

fn words(line: &str) -> Option<Words> {
    let mut w = Words { g: None, x: None, y: None, s: None, feed: false };
    let mut rest = line.trim();
    while let Some(c) = rest.chars().next() {
        if !c.is_ascii() {
            return None;
        }
        let end = rest[1..].find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-')).map_or(rest.len(), |i| i + 1);
        let v = &rest[1..end];
        match c.to_ascii_uppercase() {
            'G' if w.g.is_none() && matches!(v, "0" | "1" | "00" | "01") => w.g = Some(u8::from(v.ends_with('1'))),
            'X' if w.x.is_none() => w.x = Some(v.parse().ok()?),
            'Y' if w.y.is_none() => w.y = Some(v.parse().ok()?),
            'S' if w.s.is_none() => w.s = Some(v.parse().ok()?),
            'F' if !w.feed => {
                v.parse::<f64>().ok()?;
                w.feed = true;
            }
            _ => return None,
        }
        rest = rest[end..].trim_start();
    }
    (w.x.is_some() || w.y.is_some()).then_some(w)
}

/// One pixel or more of a row: where it ends, along the axis it runs on, and its power
struct Step {
    end: f64,
    s: i64,
}

/// How many powers each of `row`'s moves gets when they share one move from `from`, if they're all whole pixels.
fn even(from: f64, row: &[Step], n: usize) -> Option<Vec<usize>> {
    let unit = (row.last()?.end - from) / n as f64;
    let mut before = 0;
    let mut out = Vec::with_capacity(row.len());
    for st in row {
        let k = ((st.end - from) / unit).round();
        if k < before as f64 + 1.0 || (from + k * unit - st.end).abs() > SLACK {
            return None;
        }
        out.push(k as usize - before);
        before = k as usize;
    }
    Some(out)
}

/// The most moves from the start of `row` that make one move of at most `size` powers: how many, and its powers.
fn longest(from: f64, row: &[Step], size: usize, room: usize) -> Option<(usize, Vec<i64>)> {
    let mut best: Option<(usize, Vec<i64>)> = None;
    let mut a = from;
    // a pixel is as long as one of the first moves, or half of one
    for st in &row[..row.len().min(3)] {
        let len = (st.end - a).abs();
        a = st.end;
        for unit in [len, len / 2.0] {
            if unit < 0.02 || unit > PIXEL {
                continue;
            }
            for m in best.as_ref().map_or(WORTH, |b| b.0 + 1)..=row.len().min(size) {
                let n = ((row[m - 1].end - from).abs() / unit).round() as usize;
                if n > size {
                    break;
                }
                let Some(times) = (n >= m).then(|| even(from, &row[..m], n)).flatten() else { continue };
                let powers: Vec<i64> = row.iter().zip(times).flat_map(|(st, k)| std::iter::repeat_n(st.s, k)).collect();
                if powers.iter().map(|s| s.to_string().len() + 1).sum::<usize>() <= room {
                    best = Some((m, powers));
                }
            }
        }
    }
    best
}

/// `lines` with the pixels of pictures put together, at most `size` to a move. Everything else stays as it was.
pub fn cluster(lines: Vec<String>, size: usize) -> Vec<String> {
    if size < 2 {
        return lines;
    }
    let mut out = Vec::with_capacity(lines.len());
    // where the lines so far leave the laser; none: not known
    let (mut at, mut g, mut s): ([Option<f64>; 2], Option<u8>, Option<i64>) = ([None; 2], None, None);
    let mut absolute = true;
    // the last move had several powers, so the next one says its own again
    let mut again = false;
    let mut i = 0;
    while i < lines.len() {
        let Some(w) = words(&lines[i]) else {
            let l = lines[i].to_ascii_uppercase();
            for word in l.split_whitespace() {
                match word {
                    "G90" => absolute = true,
                    "G91" => absolute = false,
                    _ => {}
                }
            }
            if l.contains('S') {
                (s, again) = (None, false);
            }
            // an arc or a move with more to it goes on with the power there was
            let moves = l.contains(['X', 'Y']);
            let line = match s {
                Some(p) if again && moves => format!("{}S{p}", lines[i]),
                _ => lines[i].clone(),
            };
            again &= !moves;
            if l.contains(['G', 'X', 'Y', '$', 'M']) {
                (at, g) = ([None; 2], None);
            }
            out.push(line);
            i += 1;
            continue;
        };
        // the row from here: moves along one axis, one way, each stating nothing but where to and its power
        if let (true, Some(x), Some(y), Some(p)) = (absolute && w.g.or(g) == Some(1), at[0], at[1], w.s.or(s)) {
            let to = [w.x.unwrap_or(x), w.y.unwrap_or(y)];
            let along = if to[1] == y { 0 } else { 1 };
            let (from, across) = if along == 0 { (x, y) } else { (y, x) };
            let way = (to[along] - from).signum();
            let (mut row, mut end, mut power): (Vec<Step>, f64, i64) = (Vec::new(), from, p);
            while let Some(v) = lines.get(i + row.len()).filter(|_| row.len() < size).and_then(|l| words(l)) {
                let (along_to, across_to) = if along == 0 { (v.x, v.y) } else { (v.y, v.x) };
                let e = along_to.unwrap_or(end);
                if v.feed || v.g == Some(0) || across_to.unwrap_or(across) != across || (e - end) * way <= 0.0 {
                    break;
                }
                (end, power) = (e, v.s.unwrap_or(power));
                row.push(Step { end, s: power });
            }
            let head = |to: f64| format!("G1{}{}S", ["X", "Y"][along], crate::gcode::num(to));
            if let Some((m, powers)) = longest(from, &row, size, LINE - head(-1000.123).len()) {
                let all: Vec<String> = powers.iter().map(|p| p.to_string()).collect();
                out.push(head(row[m - 1].end) + &all.join(":"));
                at[along] = Some(row[m - 1].end);
                (g, s, again) = (Some(1), Some(row[m - 1].s), true);
                i += m;
                continue;
            }
        }
        g = w.g.or(g);
        at = if absolute { [w.x.or(at[0]), w.y.or(at[1])] } else { [None; 2] };
        let mut line = lines[i].clone();
        if w.s.is_some() {
            (s, again) = (w.s, false);
        } else if let (true, Some(p), true) = (again, s, g != Some(0)) {
            line += &format!("S{p}");
            again = false;
        }
        out.push(line);
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(l: &[&str], size: usize) -> Vec<String> {
        cluster(l.iter().map(|s| s.to_string()).collect(), size)
    }

    /// Every stretch burned, as a plain laser would (a move's powers spread evenly over it): (x0, y0, x1, y1, S)
    fn burns(lines: &[String]) -> Vec<(f64, f64, f64, f64, i64)> {
        let (mut x, mut y, mut g, mut s) = (0.0, 0.0, 0, 0);
        let mut out: Vec<(f64, f64, f64, f64, i64)> = Vec::new();
        for l in lines {
            let (l, powers) = match l.split_once('S').filter(|p| p.1.contains(':')) {
                Some((a, p)) => (a.to_string(), p.split(':').map(|v| v.parse().unwrap()).collect()),
                None => (l.clone(), vec![]),
            };
            let Some(w) = words(&l) else {
                if let Some(v) = l.split_once('S').and_then(|p| p.1.parse().ok()) {
                    s = v;
                }
                continue;
            };
            g = w.g.unwrap_or(g);
            s = w.s.unwrap_or(s);
            let (tx, ty) = (w.x.unwrap_or(x), w.y.unwrap_or(y));
            let p = if powers.is_empty() { vec![s] } else { powers };
            // what it leaves the power at isn't written anywhere: nothing may count on it
            for (k, &v) in p.iter().enumerate() {
                let at = |k: usize| (x + (tx - x) * k as f64 / p.len() as f64, y + (ty - y) * k as f64 / p.len() as f64);
                let ((x0, y0), (x1, y1)) = (at(k), at(k + 1));
                if g == 1 {
                    match out.last_mut() {
                        Some(b) if b.4 == v && (b.2 - x0).abs() < 0.004 && (b.3 - y0).abs() < 0.004 && (y1 == y0) == (b.1 == b.3) && (x1 - x0) * (b.2 - b.0) >= 0.0 && (y1 - y0) * (b.3 - b.1) >= 0.0 => (b.2, b.3) = (x1, y1),
                        _ => out.push((x0, y0, x1, y1, v)),
                    }
                }
            }
            if p.len() > 1 {
                s = -99;
            }
            (x, y) = (tx, ty);
        }
        out.retain(|b| b.4 != 0);
        out
    }
    fn same(a: &[String], b: &[String]) {
        let (a, b) = (burns(a), burns(b));
        assert_eq!(a.len(), b.len());
        for (p, q) in a.iter().zip(&b) {
            let near = |u: f64, v: f64| (u - v).abs() < 0.004;
            assert!(p.4 == q.4 && near(p.0, q.0) && near(p.1, q.1) && near(p.2, q.2) && near(p.3, q.3), "{p:?} {q:?}");
        }
    }

    #[test]
    fn what_a_controller_says() {
        assert_eq!(size_of("[CLUSTER:16]"), Some(16));
        assert_eq!(size_of("[CLUSTER:64]"), Some(16));
        assert_eq!(size_of("[CLUSTER:8]\r"), Some(8));
        assert!(["[CLUSTER:1]", "[CLUSTER:]", "[OPT:VL,15,128]", "ok"].iter().all(|l| size_of(l).is_none()));
        assert_eq!(buffer_of("[OPT:VL,15,1024]"), Some(1024));
        assert_eq!(buffer_of("[OPT:VNMSL,35,1024,3,0]"), Some(1024));
        assert_eq!(buffer_of("[OPT:VL]"), None);
    }

    #[test]
    fn pixels_go_in_one_move() {
        let row = ["G90", "G0X10Y5", "G1X10.1Y5S380F6000", "X10.2Y5S0", "X10.4Y5S120", "X10.5Y5S7", "X10.6Y5S9", "G0X20Y6"];
        // the line that sets the speed stays; 10.2 to 10.4 is two pixels
        assert_eq!(of(&row, 16), ["G90", "G0X10Y5", "G1X10.1Y5S380F6000", "G1X10.6S0:120:120:7:9", "G0X20Y6"]);
        assert_eq!(of(&row, 4)[3..], ["G1X10.5S0:120:120:7", "X10.6Y5S9", "G0X20Y6"]);
        assert_eq!(of(&row, 1), row);
        // back along the row, and up a column
        assert_eq!(of(&["G0X10Y5", "G1X9.9Y5S1", "X9.8Y5S2", "X9.7Y5S3"], 16)[1..], ["G1X9.7S1:2:3"]);
        assert_eq!(of(&["G0X10Y5", "G1X10Y5.1S1", "X10Y5.2S2", "X10Y5.3S3"], 16)[1..], ["G1Y5.3S1:2:3"]);
    }

    #[test]
    fn the_next_move_says_its_power_again() {
        let row = ["G0X0Y0", "G1X0.1Y0S1", "X0.2Y0S2", "X0.3Y0S3"];
        let with = |more: &[&str]| of(&[&row[..], more].concat(), 16)[2..].to_vec();
        assert_eq!(with(&["X9Y0", "X9Y9"]), ["X9Y0S3", "X9Y9"]);
        assert_eq!(with(&["G0X9Y9", "G1X5Y5"]), ["G0X9Y9", "G1X5Y5S3"]);
        assert_eq!(with(&["G2X1Y1I1J0", "G1X5Y5"]), ["G2X1Y1I1J0S3", "G1X5Y5"]);
        assert_eq!(with(&["M8", "G1X5Y5"]), ["M8", "G1X5Y5S3"]);
        assert_eq!(with(&["M5", "M2"]), ["M5", "M2"]);
    }

    #[test]
    fn what_isnt_pixels_stays() {
        for l in [
            // uneven, across the bed, a square's sides, at an angle, relative, and from a place nobody knows
            &["G0X0Y0", "G1X0.1Y0S1", "X0.27Y0S2", "X0.31Y0S3", "X0.5Y0S4"][..],
            &["G0X0Y0", "G1X10Y0S1", "X20Y0S2", "X30Y0S3", "X40Y0S4"],
            &["G0X0Y0", "G1X0.5Y0S1", "X0.5Y0.5", "X0Y0.5", "X0Y0"],
            &["G0X0Y0", "G1X0.1Y0.1S1", "X0.2Y0.2S2", "X0.3Y0.3S3", "X0.4Y0.4S4"],
            &["G91", "G0X5Y0", "G1X0.1Y0S1", "X0.2Y0S2", "X0.3Y0S3", "X0.4Y0S4"],
            &["G1X0.1Y0S1", "X0.2Y0S2", "X0.3Y0S3"],
        ] {
            assert_eq!(of(l, 16), l);
        }
    }

    /// Whole pictures: gray, dots, at angles, with a dot width and a scanning offset
    #[test]
    fn a_picture_burns_the_same() {
        use crate::{model::*, raster::GrayImage};
        let (w, h) = (400, 40);
        let mut seed = 5u32;
        let data = (0..w * h).map(|i| { seed = seed.wrapping_mul(1103515245).wrapping_add(12345); ((i % w) as f32 / 37.0).sin() * 0.3 + 0.5 + (seed >> 16 & 255) as f32 / 900.0 }).collect();
        let mut store = crate::raster::ImageStore::new();
        store.insert("i".into(), GrayImage { w, h, data });
        for (dither, angle, interval, dot, few) in [(Dither::Grayscale, 0.0, 0.1, 0.0, 6), (Dither::Grayscale, 90.0, 0.1, 0.0, 6), (Dither::Grayscale, 0.0, 0.0847, 0.0, 6), (Dither::Floyd, 0.0, 0.1, 0.0, 3), (Dither::Floyd, 0.0, 0.1, 0.03, 0), (Dither::Grayscale, 30.0, 0.1, 0.0, 0)] {
            let im: ImageItem = ImageItem {
                id: "1".into(), layer_id: "a".into(), name: "p".into(), image_id: "i".into(), x: 20.0, y: 50.0, w: 40.0, h: 4.0,
                brightness: 0.0, contrast: 0.0, gamma: 1.0, invert: false, black_point: 0.0, white_point: 1.0, sharpen: 0.0, sharpen_radius: 0.3,
                mask: vec![], rotation: 0.0, skew: 0.0, flip_x: false, flip_y: false,
            };
            let layer = Layer { id: "a".into(), mode: LayerMode::Image, dither, interval, scan_angle: angle, dot_width: dot, passes: 1, ..Default::default() };
            let doc = Doc { layers: vec![layer], items: vec![Item::Image(im)], ..Default::default() };
            let m = crate::machine::presets().remove(0);
            let job = crate::plan::plan(&doc, &m, &store).unwrap();
            let plain: Vec<String> = crate::gcode::emit_grbl(&job, &m).lines().map(|l| l.split(';').next().unwrap().trim().to_string()).filter(|l| !l.is_empty()).collect();
            let t = std::time::Instant::now();
            let short = cluster(plain.clone(), 16);
            println!("{dither:?} {angle}° {interval}: {} lines, then {} ({:?})", plain.len(), short.len(), t.elapsed());
            assert!(plain.len() > 3000 && short.iter().all(|l| l.len() <= LINE));
            assert!(plain.len() >= short.len() * few, "{} {}", plain.len(), short.len());
            same(&plain, &short);
        }
    }
}
