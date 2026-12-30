//! Moves shapes until every rule is met, as little as it can. Each rule is one or two equations; they're solved together by
//! Newton's method with the smallest step, group by group: what no rule connects doesn't affect each other. A shape first
//! only moves; if that isn't enough it may turn, and only then change.

use std::ops::{Add, Div, Mul, Neg, Sub};

/// the most values one equation depends on
const MOST: usize = 12;
/// A number that knows how it changes with each value its equation depends on
#[derive(Clone, Copy)]
pub struct D { pub v: f64, pub d: [f64; MOST] }
impl D {
    fn with(self, v: f64, k: f64) -> D { D { v, d: self.d.map(|x| x * k) } }
    pub fn sqrt(self) -> D { let r = self.v.max(1e-24).sqrt(); self.with(r, 0.5 / r) }
    pub fn atan2(y: D, x: D) -> D {
        let n = (x.v * x.v + y.v * y.v).max(1e-24);
        let mut d = [0.0; MOST];
        for (i, d) in d.iter_mut().enumerate() { *d = (y.d[i] * x.v - x.d[i] * y.v) / n; }
        D { v: y.v.atan2(x.v), d }
    }
}
impl Add for D { type Output = D; fn add(self, b: D) -> D { let mut d = self.d; for i in 0..MOST { d[i] += b.d[i]; } D { v: self.v + b.v, d } } }
impl Neg for D { type Output = D; fn neg(self) -> D { self.with(-self.v, -1.0) } }
impl Sub for D { type Output = D; fn sub(self, b: D) -> D { self + -b } }
impl Mul for D { type Output = D; fn mul(self, b: D) -> D { let mut d = [0.0; MOST]; for (i, d) in d.iter_mut().enumerate() { *d = self.d[i] * b.v + b.d[i] * self.v; } D { v: self.v * b.v, d } } }
impl Div for D { type Output = D; fn div(self, b: D) -> D { let k = 1.0 / b.v; self * b.with(k, -k * k) } }
impl Mul<f64> for D { type Output = D; fn mul(self, k: f64) -> D { self.with(self.v * k, k) } }
impl Sub<f64> for D { type Output = D; fn sub(self, k: f64) -> D { D { v: self.v - k, ..self } } }

/// One equation: what it gives is 0 (mm) when it's met
pub struct Eq { /// the number of the rule it's from
    pub rule: usize, pub vars: Vec<usize>, pub f: Box<dyn Fn(&[D]) -> D> }
impl Eq {
    pub fn at(&self, x: &[f64]) -> D {
        let mut l = [D { v: 0.0, d: [0.0; MOST] }; MOST];
        for (i, k) in self.vars.iter().enumerate() { l[i].v = x[*k]; l[i].d[i] = 1.0; }
        (self.f)(&l[..self.vars.len()])
    }
}

/// met well enough, mm
pub const NEAR: f64 = 1e-7;

/// One shape: its points are values `2 * from .. 2 * to` (x, then y)
pub struct Body {
    pub from: usize, pub to: usize,
    /// it keeps its form: it can only move, turn and grow
    pub whole: bool,
    /// it never moves
    pub locked: bool,
    /// it keeps its place if it can: it was just moved or resized
    pub held: bool,
    /// the point that stays where it is while the shape changes
    pub pin: usize,
    /// what it turns and grows about, and how big it is
    pub mid: (f64, f64), pub size: f64,
}

/// What may change in a step: how willingly it moves along (each way), turns, grows, and its points move by themselves
#[derive(Clone, Copy, Default)]
struct Ease { go: f64, turn: f64, grow: f64, own: f64, pin: f64 }

/// A line of a shape that can change: what keeps its direction, and what keeps its length
pub struct Line { pub body: usize, /// the shape's first
    pub first: bool, pub way: Eq, pub size: Eq, /// its length now, the most there is if a rule sets it
    pub long: f64 }
/// While a shape changes, all its lines but this many (the longest) keep their lengths if they can: what's welded to a side
/// goes along with it as it is
const FREE: usize = 6;
/// more lines than this take too long to try that with
const CROWD: usize = 60;

/// First only moving, then turning, then changing; the anchors (what was just moved, or else the biggest) come after the
/// others. While shapes change, their lines keep their directions if they can, or at least each one's first line does.
struct Step { turn: bool, anchors_turn: bool, change: bool, anchors_go: bool, keep: u8 }
const STEPS: [Step; 9] = {
    const fn s(turn: bool, anchors_turn: bool, change: bool, anchors_go: bool, keep: u8) -> Step { Step { turn, anchors_turn, change, anchors_go, keep } }
    [s(false, false, false, false, 0), s(true, false, false, false, 0), s(true, true, false, false, 0),
        s(false, false, true, false, 2), s(false, false, true, true, 2), s(false, false, true, false, 1), s(false, false, true, false, 0), s(true, true, true, false, 0), s(true, true, true, true, 0)]
};

pub struct Space<'a> { pub bodies: &'a [Body], /// from here on, values are radii
    pub radii: usize, /// the body each value belongs to
    pub of: Vec<usize> }

impl Space<'_> {
    /// The groups of bodies that equations connect, with the numbers of those equations
    pub fn groups(&self, eqs: &[Eq]) -> Vec<(Vec<usize>, Vec<usize>)> {
        let n = self.bodies.len();
        let mut up: Vec<usize> = (0..n).collect();
        fn top(up: &mut [usize], mut i: usize) -> usize { while up[i] != i { up[i] = up[up[i]]; i = up[i]; } i }
        for e in eqs { for k in &e.vars[1..] { let (a, b) = (top(&mut up, self.of[e.vars[0]]), top(&mut up, self.of[*k])); up[b] = a; } }
        let mut at = vec![usize::MAX; n];
        let mut l: Vec<(Vec<usize>, Vec<usize>)> = vec![];
        for (i, e) in eqs.iter().enumerate() {
            let t = top(&mut up, self.of[e.vars[0]]);
            if at[t] == usize::MAX { at[t] = l.len(); l.push((vec![], vec![])); }
            l[at[t]].0.push(i);
        }
        for i in 0..n { let t = top(&mut up, i); if at[t] != usize::MAX { l[at[t]].1.push(i); } }
        l
    }

    /// Meet all equations. False if they can't all be met; `x` is then of no use. `good`: whether what comes out can be used.
    pub fn solve(&self, x: &mut [f64], eqs: &[Eq], lines: &[Line], good: &dyn Fn(&[f64]) -> bool) -> bool {
        self.groups(eqs).iter().all(|(l, bodies)| {
            let eqs: Vec<&Eq> = l.iter().map(|i| &eqs[*i]).collect();
            if eqs.iter().all(|e| e.at(x).v.abs() < NEAR) { return true; }
            let locked = bodies.iter().any(|b| self.bodies[*b].locked);
            let held = bodies.iter().any(|b| self.bodies[*b].held);
            let most = bodies.iter().copied().filter(|b| !self.bodies[*b].locked).max_by(|a, b| self.bodies[*a].size.total_cmp(&self.bodies[*b].size));
            let anchor = |b: usize| if held { self.bodies[b].held } else { !locked && Some(b) == most };
            let start = x.to_vec();
            let mut near: Vec<&Line> = lines.iter().filter(|l| bodies.contains(&l.body)).collect();
            near.sort_by(|a, b| b.long.total_cmp(&a.long));
            let set = near.iter().filter(|l| l.long == f64::MAX).count();
            for (step, Step { turn, anchors_turn, change, anchors_go, keep }) in STEPS.into_iter().enumerate() {
                let ease: Vec<Ease> = self.bodies.iter().enumerate().map(|(i, b)| {
                    if b.locked { return Ease::default(); }
                    let a = anchor(i);
                    let far = 1e-6 / (b.size * b.size).max(1e-6);
                    Ease { go: if !a { 1.0 } else if anchors_go { 1e-3 } else { 0.0 }, turn: if if a { anchors_turn } else { turn } { far } else { 0.0 },
                        grow: if change && b.whole { far * 1e-2 } else { 0.0 }, own: if change && !b.whole { 1e-7 } else { 0.0 }, pin: if keep == 0 { 1e-12 } else { 0.0 } }
                }).collect();
                if step == 3 && near.len() <= CROWD {
                    for free in set + 1..=(set + FREE).min(near.len().saturating_sub(1)) {
                        x.copy_from_slice(&start);
                        let all: Vec<&Eq> = eqs.iter().copied().chain(near.iter().map(|l| &l.way)).chain(near[free..].iter().map(|l| &l.size)).collect();
                        if self.group(x, &all, &ease) && good(x) { return true; }
                    }
                }
                x.copy_from_slice(&start);
                let mut all = eqs.clone();
                all.extend(near.iter().filter(|l| keep == 2 || (keep == 1 && l.first)).map(|l| &l.way));
                if self.group(x, &all, &ease) && good(x) { return true; }
            }
            false
        })
    }

    /// how a shape's moving, turning and growing add up in one equation
    fn along(&self, e: &Eq, d: &D, x: &[f64]) -> Vec<(usize, [f64; 4])> {
        let mut l: Vec<(usize, [f64; 4])> = vec![];
        for (p, u) in e.vars.iter().enumerate() {
            if *u >= self.radii { continue; }
            let b = self.of[*u];
            let at = l.iter().position(|q| q.0 == b).unwrap_or_else(|| { l.push((b, [0.0; 4])); l.len() - 1 });
            let (g, m, k) = (&mut l[at].1, self.bodies[b].mid, d.d[p]);
            let i = u & !1;
            let (dx, dy) = (x[i] - m.0, x[i + 1] - m.1);
            if u & 1 == 0 { g[0] += k; g[2] -= k * dy; g[3] += k * dx; } else { g[1] += k; g[2] += k * dx; g[3] += k * dy; }
        }
        l
    }

    fn own(&self, u: usize, ease: &[Ease]) -> f64 {
        let b = &self.bodies[self.of[u]];
        // circles rather move than change their size
        if u >= self.radii { return if b.locked { 0.0 } else { 1e-9 }; }
        let e = ease[self.of[u]];
        if u / 2 == b.from + b.pin { e.own.min(e.pin) } else { e.own }
    }

    fn group(&self, x: &mut [f64], eqs: &[&Eq], ease: &[Ease]) -> bool {
        let m = eqs.len();
        let far = |r: &[D]| r.iter().fold(0.0f64, |a, r| a.max(r.v.abs()));
        let sum = |r: &[D]| r.iter().map(|r| r.v * r.v).sum::<f64>();
        let all = |x: &[f64]| eqs.iter().map(|e| e.at(x)).collect::<Vec<D>>();
        let mut r = all(x);
        let mut soft = 1e-12;
        for _ in 0..60 {
            if !sum(&r).is_finite() { return false; }
            if far(&r) < NEAR * 1e-2 { return true; }
            let g: Vec<_> = eqs.iter().zip(&r).map(|(e, d)| self.along(e, d, x)).collect();
            let mut a = vec![0.0; m * m];
            for i in 0..m { for j in 0..=i {
                let mut s = 0.0;
                for (p, u) in eqs[i].vars.iter().enumerate() { for (q, v) in eqs[j].vars.iter().enumerate() { if u == v { s += r[i].d[p] * r[j].d[q] * self.own(*u, ease); } } }
                for (b, f) in &g[i] { for (c, h) in &g[j] { if b == c { let w = ease[*b]; s += w.go * (f[0] * h[0] + f[1] * h[1]) + w.turn * f[2] * h[2] + w.grow * f[3] * h[3]; } } }
                a[i * m + j] = s;
            } }
            // each equation as if its own easiest way were as easy as the others'; one nothing here can change stays unmet
            let k: Vec<f64> = (0..m).map(|i| if a[i * m + i] > 1e-22 { 1.0 / a[i * m + i].sqrt() } else { 0.0 }).collect();
            if (0..m).any(|i| k[i] == 0.0 && r[i].v.abs() > NEAR) { return false; }
            for i in 0..m { for j in 0..=i { a[i * m + j] *= k[i] * k[j]; } }
            let now = sum(&r);
            let mut moved = false;
            // rules that say the same twice leave it without one answer: a little give settles that
            while soft < 1e2 {
                let mut c = a.clone();
                for i in 0..m { c[i * m + i] += soft + if k[i] == 0.0 { 1.0 } else { 0.0 }; }
                if let Some(y) = divide(&mut c, m, (0..m).map(|i| r[i].v * k[i]).collect()) {
                    let mut f = 1.0;
                    for _ in 0..5 {
                        let to = self.moved(x, eqs, &r, &g, ease, &(0..m).map(|i| -f * y[i] * k[i]).collect::<Vec<_>>());
                        let next = all(&to);
                        if sum(&next) < now * (1.0 - 1e-4 * f) { x.copy_from_slice(&to); r = next; moved = true; break; }
                        f *= 0.4;
                    }
                }
                if moved { soft = (soft * 0.1).max(1e-12); break; }
                soft *= 100.0;
            }
            if !moved { break; }
        }
        far(&r) < NEAR
    }

    fn moved(&self, x: &[f64], eqs: &[&Eq], r: &[D], g: &[Vec<(usize, [f64; 4])>], ease: &[Ease], y: &[f64]) -> Vec<f64> {
        let mut to = x.to_vec();
        let mut whole: Vec<(usize, [f64; 4])> = vec![];
        for (l, y) in g.iter().zip(y) { for (b, f) in l {
            let at = whole.iter().position(|w| w.0 == *b).unwrap_or_else(|| { whole.push((*b, [0.0; 4])); whole.len() - 1 });
            let w = ease[*b];
            for (n, e) in [w.go, w.go, w.turn, w.grow].into_iter().enumerate() { whole[at].1[n] += e * f[n] * y; }
        } }
        // really turned and grown, not only as far as the first step goes, so a whole shape keeps its form exactly
        for (b, w) in whole {
            if w == [0.0; 4] { continue; }
            let b = &self.bodies[b];
            let (sin, cos) = w[2].clamp(-0.8, 0.8).sin_cos();
            let k = w[3].clamp(-0.7, 0.7).exp();
            for p in b.from..b.to {
                let (dx, dy) = ((x[2 * p] - b.mid.0) * k, (x[2 * p + 1] - b.mid.1) * k);
                to[2 * p] = b.mid.0 + dx * cos - dy * sin + w[0];
                to[2 * p + 1] = b.mid.1 + dx * sin + dy * cos + w[1];
            }
        }
        for (e, (r, y)) in eqs.iter().zip(r.iter().zip(y)) { for (p, u) in e.vars.iter().enumerate() { to[*u] += self.own(*u, ease) * r.d[p] * y; } }
        for i in self.radii..x.len() { to[i] = to[i].max(x[i] * 0.2); }
        to
    }

    /// How many of these equations say something of their own
    pub fn rank(&self, x: &[f64], eqs: &[&Eq]) -> usize {
        let mut names: Vec<(usize, usize)> = vec![];
        let mut rows: Vec<Vec<(usize, f64)>> = vec![];
        for e in eqs {
            let d = e.at(x);
            let mut row = vec![];
            let mut put = |key: (usize, usize), v: f64| { let at = names.iter().position(|n| *n == key).unwrap_or_else(|| { names.push(key); names.len() - 1 }); row.push((at, v)); };
            for (p, u) in e.vars.iter().enumerate() { if *u >= self.radii || !self.bodies[self.of[*u]].whole { put((0, *u), d.d[p]); } }
            for (b, f) in self.along(e, &d, x) { if self.bodies[b].whole { let s = self.bodies[b].size.max(1e-3); for (n, v) in [f[0], f[1], f[2] / s, f[3] / s].into_iter().enumerate() { put((1 + b, n), v); } } }
            rows.push(row);
        }
        let n = names.len();
        let mut rows: Vec<Vec<f64>> = rows.into_iter().map(|l| {
            let mut row = vec![0.0; n];
            for (i, v) in l { row[i] += v; }
            let long = row.iter().fold(0.0f64, |a, v| a.max(v.abs())).max(1e-12);
            row.iter_mut().for_each(|v| *v /= long);
            row
        }).collect();
        let mut done = 0;
        while done < rows.len() {
            let (mut best, mut at) = (1e-7, None);
            for (i, row) in rows.iter().enumerate().skip(done) { for (j, v) in row.iter().enumerate() { if v.abs() > best { best = v.abs(); at = Some((i, j)); } } }
            let Some((i, j)) = at else { break };
            rows.swap(done, i);
            let row = rows[done].clone();
            for r in rows.iter_mut().skip(done + 1) { if r[j] != 0.0 { let k = r[j] / row[j]; for (v, p) in r.iter_mut().zip(&row) { *v -= k * p; } } }
            done += 1;
        }
        done
    }
}

/// Solves a · y = b for a symmetric positive `a` (its lower half)
fn divide(a: &mut [f64], m: usize, mut b: Vec<f64>) -> Option<Vec<f64>> {
    for i in 0..m { for j in 0..=i {
        let mut s = a[i * m + j];
        for k in 0..j { s -= a[i * m + k] * a[j * m + k]; }
        if i == j { if s <= 0.0 || !s.is_finite() { return None; } a[i * m + i] = s.sqrt(); } else { a[i * m + j] = s / a[j * m + j]; }
    } }
    for i in 0..m { for k in 0..i { b[i] -= a[i * m + k] * b[k]; } b[i] /= a[i * m + i]; }
    for i in (0..m).rev() { for k in i + 1..m { b[i] -= a[k * m + i] * b[k]; } b[i] /= a[i * m + i]; }
    Some(b)
}
