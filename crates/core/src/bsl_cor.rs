//! The lens correction files of BSL galvo cards (`lcsparam*.cor`, "BSLCLD"), read into the table PiLight uses for
//! EZCAD's. Worked out from two files of one laser and the moves LightBurn and the laser's own software sent with them.
//!
//! The file has the lens's full reach (f64 at 10) and the work area it was measured over (f64 at 18), in mm. Then come
//! points, each as where the beam was aimed and where it landed (4 × f32, mm, in the card's own mirror order): a 3 × 3
//! grid at 0x100, aimed with no correction, and in most files a finer grid at 64008 (its size per side at 64000), aimed
//! with the first one's correction on. The numbers between them are derived from the first grid.

use crate::jcz::{CorTable, COR_N};

const FIRST: usize = 0x100;
const FINE_N: usize = 64000;
const FINE: usize = 64008;

pub fn is_bsl_cor(b: &[u8]) -> bool {
    b.starts_with(b"BSLCLD")
}

struct Point {
    aim: [f64; 2],
    hit: [f64; 2],
}

/// `count` points at `at`, checked against the work area's half width.
fn points(b: &[u8], at: usize, count: usize, half: f64) -> Option<Vec<Point>> {
    let raw = b.get(at..at + count * 16)?;
    let v: Vec<f64> = raw.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f64).collect();
    v.chunks_exact(4)
        .map(|p| {
            let ok = p.iter().all(|x| x.is_finite()) && p[0].abs() <= half * 1.001 && p[1].abs() <= half * 1.001;
            // a lens is never off by more than a third
            let near = (p[2] - p[0]).hypot(p[3] - p[1]) < half * 0.34;
            (ok && near).then(|| Point { aim: [p[0], p[1]], hit: [p[2], p[3]] })
        })
        .collect()
}

fn terms(x: f64, y: f64) -> [f64; 9] {
    [1.0, x, y, x * x, x * y, y * y, x * x * y, x * y * y, x * x * y * y]
}

/// Solve 9 equations (each row its right side last); None when the points can't settle it.
fn solve(mut m: [[f64; 10]; 9]) -> Option<[f64; 9]> {
    for i in 0..9 {
        let p = (i..9).max_by(|&a, &b| m[a][i].abs().total_cmp(&m[b][i].abs()))?;
        m.swap(i, p);
        if m[i][i].abs() < 1e-9 {
            return None;
        }
        for r in 0..9 {
            if r != i {
                let f = m[r][i] / m[i][i];
                for c in i..10 {
                    m[r][c] -= f * m[i][c];
                }
            }
        }
    }
    Some(std::array::from_fn(|i| m[i][9] / m[i][i]))
}

/// The fine grid's misses, row by row from -half, -half.
struct Fine {
    n: usize,
    miss: Vec<[f64; 2]>,
}

impl Fine {
    fn read(b: &[u8], half: f64) -> Option<Fine> {
        let n = u32::from_le_bytes(b.get(FINE_N..FINE_N + 4)?.try_into().ok()?) as usize;
        if !(2..=65).contains(&n) {
            return None;
        }
        let mut miss = vec![None; n * n];
        for p in points(b, FINE, n * n, half)? {
            let at = |v: f64| ((v / half + 1.0) / 2.0 * (n - 1) as f64).round() as usize;
            *miss.get_mut(at(p.aim[1]) * n + at(p.aim[0]))? = Some([p.hit[0] - p.aim[0], p.hit[1] - p.aim[1]]);
        }
        Some(Fine { n, miss: miss.into_iter().collect::<Option<_>>()? })
    }

    /// The miss at a point, mm; past the grid, its edge's.
    fn at(&self, x: f64, y: f64, half: f64) -> [f64; 2] {
        let top = (self.n - 1) as f64;
        let cell = |v: f64| {
            let f = ((v / half + 1.0) / 2.0 * top).clamp(0.0, top);
            let i = (f.floor() as usize).min(self.n - 2);
            (i, f - i as f64)
        };
        let ((i, a), (j, d)) = (cell(x), cell(y));
        let g = |i: usize, j: usize| self.miss[j * self.n + i];
        std::array::from_fn(|k| {
            g(i, j)[k] * (1.0 - a) * (1.0 - d) + g(i + 1, j)[k] * a * (1.0 - d) + g(i, j + 1)[k] * (1.0 - a) * d + g(i + 1, j + 1)[k] * a * d
        })
    }
}

pub fn parse(b: &[u8]) -> Result<CorTable, String> {
    let bad = || "PiLight can't read this lens correction file (.cor).".to_string();
    if !is_bsl_cor(b) {
        return Err("This isn't a lens correction file (.cor) for a BSL card.".into());
    }
    let num = |at: usize| b.get(at..at + 8).map(|s| f64::from_le_bytes(s.try_into().unwrap())).filter(|v| (10.0..=1000.0).contains(v));
    let (reach, area) = (num(10).ok_or_else(bad)?, num(18).ok_or_else(bad)?);
    if reach < area {
        return Err(bad());
    }
    let half = area / 2.0;
    let first = points(b, FIRST, 9, half).ok_or_else(bad)?;
    // where to aim for the beam to land at a point: through all nine
    let fit = |k: usize| {
        solve(std::array::from_fn(|i| {
            let t = terms(first[i].hit[0] / half, first[i].hit[1] / half);
            std::array::from_fn(|c| if c < 9 { t[c] } else { first[i].aim[k] })
        }))
    };
    let (cx, cy) = (fit(0).ok_or_else(bad)?, fit(1).ok_or_else(bad)?);
    let fine = Fine::read(b, half);
    let k = 65536.0 / reach;
    let (mut dx, mut dy) = (Vec::with_capacity(COR_N * COR_N), Vec::with_capacity(COR_N * COR_N));
    for j in 0..COR_N {
        for i in 0..COR_N {
            let at = |n: usize| (n as f64 / (COR_N - 1) as f64 - 0.5) * reach;
            let (x, y) = (at(i), at(j));
            // beyond the measured area the edge's shift goes on
            let (ex, ey) = (x.clamp(-half, half), y.clamp(-half, half));
            let m = fine.as_ref().map_or([0.0; 2], |f| f.at(ex, ey, half));
            let t = terms((ex - m[0]) / half, (ey - m[1]) / half);
            let aim = |c: &[f64; 9]| c.iter().zip(&t).map(|(a, b)| a * b).sum::<f64>();
            dx.push(((ex - aim(&cx)) * k).round() as i32);
            dy.push(((ey - aim(&cy)) * k).round() as i32);
        }
    }
    Ok(CorTable { units_per_mm: k, dx, dy })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A made-up lens that throws points short by `s` toward the edge, and a fine grid that finds the rest `miss` off.
    fn file(miss: Option<f64>) -> Vec<u8> {
        let mut b = vec![0u8; FINE + 9 * 9 * 16];
        b[..6].copy_from_slice(b"BSLCLD");
        b[10..18].copy_from_slice(&200f64.to_le_bytes());
        b[18..26].copy_from_slice(&150f64.to_le_bytes());
        let put = |b: &mut Vec<u8>, at: usize, v: [f64; 4]| {
            for (i, x) in v.iter().enumerate() {
                b[at + i * 4..at + i * 4 + 4].copy_from_slice(&(*x as f32).to_le_bytes());
            }
        };
        for n in 0..9 {
            let (x, y) = ((n % 3) as f64 * 75.0 - 75.0, 75.0 - (n / 3) as f64 * 75.0);
            put(&mut b, FIRST + n * 16, [x, y, x * 0.9, y * 0.8]);
        }
        let Some(miss) = miss else {
            b.truncate(4772);
            return b;
        };
        b[FINE_N..FINE_N + 4].copy_from_slice(&9u32.to_le_bytes());
        for n in 0..81 {
            let (x, y) = ((n % 9) as f64 * 18.75 - 75.0, 75.0 - (n / 9) as f64 * 18.75);
            put(&mut b, FINE + n * 16, [x, y, x + miss, y]);
        }
        b
    }

    #[test]
    fn aims_past_what_the_lens_falls_short() {
        let mm = |t: &CorTable, x: f64, y: f64| {
            let k = t.units_per_mm;
            let (u, v) = t.apply(32768.0 + x * k, 32768.0 + y * k);
            ((u - 32768.0) / k, (v - 32768.0) / k)
        };
        let near = |a: (f64, f64), b: (f64, f64)| assert!((a.0 - b.0).hypot(a.1 - b.1) < 0.02, "{a:?} {b:?}");
        let t = parse(&file(None)).unwrap();
        assert_eq!(t.units_per_mm, 65536.0 / 200.0);
        near(mm(&t, 0.0, 0.0), (0.0, 0.0));
        near(mm(&t, 45.0, 40.0), (50.0, 50.0));
        near(mm(&t, -45.0, 40.0), (-50.0, 50.0));
        // the fine grid: everything lands 0.3 mm to the right, so aim 0.3 mm to the left first
        near(mm(&parse(&file(Some(0.3))).unwrap(), 45.3, -40.0), (50.0, -50.0));
    }

    #[test]
    fn refuses_what_it_cannot_read() {
        assert!(parse(b"JCZ_COR_2_1").is_err());
        assert!(parse(&file(None)[..300]).is_err());
        let mut b = file(None);
        b[FIRST + 8..FIRST + 12].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(parse(&b).is_err());
        let mut b = file(None);
        b[10..18].copy_from_slice(&1e9f64.to_le_bytes());
        assert!(parse(&b).is_err());
    }
}
