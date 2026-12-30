//! Sizes and rules on shapes (parametric drawing): "this side is width / 2 + 3", "these two are parallel", "the hole is in
//! the middle of the plate". The editor sends the shapes that rules connect and what was just done to them; what comes back
//! is where everything has to be so that every rule is met, or which rules don't go together.

mod solve;
#[cfg(test)]
mod tests;
mod words;

use serde::{Deserialize, Serialize};
use solve::{Body, Eq, Line, Space, D};
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::PI;
use words::{said, Size};

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Horizontal, Vertical, Parallel, Perpendicular, Equal, Tangent, On, Middle, Symmetric, /// from here on they have a size
    Length, Wide, High, Apart, Radius, Diameter, Angle, /// corners' radius: it changes the outline, not where its corners are
    Round }
impl Kind {
    fn sized(self) -> bool { use Kind::*; matches!(self, Length | Wide | High | Apart | Radius | Diameter | Angle | Round) }
    fn long(self) -> bool { self.sized() && self != Kind::Angle }
}

/// What a rule is about: a shape (its number), then a point of it ("p"), the line that starts at a point ("l"), the circle
/// around a point ("c"), or the whole shape ("s")
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct On(pub usize, pub char, pub usize);

/// `size`: as it was typed. `v`: what it came to last, in mm or degrees. `turn`: which ends of two lines their angle is
/// measured between. `way`: how far level has turned with the shapes, in degrees
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Rule { pub kind: Kind, pub on: Vec<On>, #[serde(default)] pub size: Option<String>, #[serde(default)] pub v: f64, #[serde(default)] pub turn: Option<[bool; 2]>,
    #[serde(default)] pub way: f64, #[serde(default)] pub cove: bool }
#[derive(Clone, Default, Debug, PartialEq, Serialize, Deserialize)]
pub struct Param { pub name: String, pub value: String }

/// One outline: corners with straight lines between them, or a circle (its middle, and `r`)
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Part { pub pts: Vec<[f64; 2]>, #[serde(default)] pub closed: bool, #[serde(default)] pub r: Option<f64> }
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Shape { pub parts: Vec<Part>, /// it keeps its form, whatever it is
    #[serde(default)] pub whole: bool, #[serde(default)] pub locked: bool, /// just moved or resized: the others follow it
    #[serde(default)] pub held: bool, /// just made bigger or smaller: sizes typed as numbers follow, those with a parameter hold
    #[serde(default)] pub resized: bool, /// the point that stays where it is while the shape changes
    #[serde(default)] pub pin: usize }

#[derive(Clone, Deserialize)]
pub struct Ask { /// mm in one of the units plain numbers are typed in
    pub unit: f64, #[serde(default)] pub params: Vec<Param>, /// the parameters before they were changed: one that was renamed gets its new name everywhere, and one that's gone leaves its number behind
    #[serde(default)] pub was: Option<Vec<Param>>, pub shapes: Vec<Shape>, pub rules: Vec<Rule>, /// the rule that's new, or whose size is
    #[serde(default)] pub changed: Option<usize>, /// the changed one is new: it has to say something the others don't
    #[serde(default)] pub new: bool }

/// A rule's size now: as typed, in mm or degrees, and whether a parameter sets it
#[derive(Debug, Default, Serialize)]
pub struct Sized { pub size: Option<String>, pub v: f64, pub by: bool }
#[derive(Debug, Default, Serialize)]
pub struct Answer { /// why it can't be done; everything else is then empty but `against`
    pub trouble: Option<String>, /// the rules it doesn't go with
    pub against: Vec<usize>, pub shapes: Vec<Shape>, pub rules: Vec<Sized>, pub params: Vec<Param>, /// what each parameter comes to (mm, or a plain number), and whether it's a length
    pub values: Vec<Option<(f64, bool)>> }

struct Trouble { text: String, rules: Vec<usize> }
impl From<String> for Trouble { fn from(text: String) -> Self { Trouble { text, rules: vec![] } } }
impl From<&str> for Trouble { fn from(text: &str) -> Self { text.to_string().into() } }

type P = (D, D);
fn dist(a: P, b: P) -> D { let (x, y) = (b.0 - a.0, b.1 - a.1); (x * x + y * y).sqrt() }
fn cross(a: P, b: P) -> D { a.0 * b.1 - a.1 * b.0 }
fn dot(a: P, b: P) -> D { a.0 * b.0 + a.1 * b.1 }
fn way(a: P, b: P) -> P { (b.0 - a.0, b.1 - a.1) }
/// from the line through `a` and `b` to `p`, below 0 on its other side
fn off(p: P, a: P, b: P) -> D { let u = way(a, b); cross(u, way(a, p)) / dot(u, u).sqrt() }
fn pt(l: &[D], i: usize) -> P { (l[2 * i], l[2 * i + 1]) }

/// the smallest size anything can have, mm
const LEAST: f64 = 0.001;
const FITS_NOT: &str = "That rule doesn't fit what's selected.";

/// The shapes and rules, with all points in one row
struct Sketch { unit: f64, x: Vec<f64>, bodies: Vec<Body>, /// where each shape's points start
    from: Vec<usize>, /// each point's next one along its outline
    next: Vec<Option<usize>>, before: Vec<Option<usize>>, /// the circle around a point: where its radius is
    round: Vec<Option<usize>>, rules: Vec<Rule>, names: BTreeMap<String, Size> }

/// The parameters' sizes; one that's still being filled in is left out
fn sizes(params: &[Param], unit: f64) -> Result<BTreeMap<String, Size>, String> {
    let mut l = BTreeMap::new();
    let mut wait: Vec<&Param> = vec![];
    let mut seen = BTreeSet::new();
    for p in params {
        if p.name.is_empty() || p.value.trim().is_empty() { continue; }
        if !words::is_name(&p.name) { return Err(said("“{it}” can't be a parameter's name. Use letters, digits and _, starting with a letter.", &p.name)); }
        if !seen.insert(&p.name) { return Err(said("There are two parameters named “{it}”.", &p.name)); }
        wait.push(p);
    }
    while !wait.is_empty() {
        let n = wait.len();
        let mut rest = vec![];
        for p in wait {
            if words::names(&p.value).iter().any(|w| seen.contains(w) && !l.contains_key(w)) { rest.push(p); continue; }
            l.insert(p.name.clone(), words::read(&p.value, &l, unit)?);
        }
        if rest.len() == n { return Err(said("“{it}” depends on itself.", &rest[0].name)); }
        wait = rest;
    }
    Ok(l)
}

/// Sizes typed with parameters that were renamed or taken away
fn follow(params: &mut [Param], rules: &mut [Rule], was: &[Param], unit: f64) -> Result<(), String> {
    let old = sizes(was, unit).unwrap_or_default();
    let named = |l: &[Param]| l.iter().map(|p| p.name.clone()).collect::<Vec<_>>();
    let (from, to) = (named(was), named(params));
    for n in from.iter().filter(|n| !n.is_empty() && !to.contains(n)) {
        let new = if from.len() == to.len() { from.iter().position(|w| w == n).map(|i| to[i].clone()).filter(|w| !w.is_empty() && !from.contains(w)) } else { None };
        if let Some(new) = &new { if !words::is_name(new) { return Err(said("“{it}” can't be a parameter's name. Use letters, digits and _, starting with a letter.", new)); } }
        let put = |s: &mut String, long: Option<bool>| {
            if !words::names(s).contains(n) { return; }
            *s = match (&new, long) {
                (Some(new), _) => words::renamed(s, n, new),
                (_, Some(long)) => words::value(s, &old, unit, long).map_or(s.clone(), |v| shown(if long { v / unit } else { v })),
                _ => match words::read(s, &old, unit) { Ok(v) if v.power == 1 => format!("{} mm", shown(v.v)), Ok(v) => shown(v.v), _ => s.clone() },
            };
        };
        for p in params.iter_mut() { put(&mut p.value, None); }
        for r in rules.iter_mut() { let long = r.kind.long(); if let Some(s) = &mut r.size { put(s, Some(long)); } }
    }
    Ok(())
}

impl Sketch {
    fn new(unit: f64, shapes: &[Shape], rules: Vec<Rule>, names: BTreeMap<String, Size>) -> Sketch {
        let mut s = Sketch { unit, x: vec![], bodies: vec![], from: vec![], next: vec![], before: vec![], round: vec![], rules, names };
        let mut radii = vec![];
        for shape in shapes {
            let from = s.next.len();
            s.from.push(from);
            let mut b = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
            for part in &shape.parts {
                let (at, n) = (s.next.len(), part.pts.len());
                for (i, p) in part.pts.iter().enumerate() {
                    let r = part.r.unwrap_or(0.0);
                    b = [b[0].min(p[0] - r), b[1].min(p[1] - r), b[2].max(p[0] + r), b[3].max(p[1] + r)];
                    s.x.extend(p);
                    let line = part.r.is_none() && n > 1;
                    s.next.push(if !line { None } else if i + 1 < n { Some(at + i + 1) } else if part.closed { Some(at) } else { None });
                    s.before.push(if !line { None } else if i > 0 { Some(at + i - 1) } else if part.closed { Some(at + n - 1) } else { None });
                    s.round.push(None);
                }
                if let (Some(r), true) = (part.r, n > 0) { s.round[at] = Some(radii.len()); radii.push((r, s.bodies.len())); }
            }
            if b[0] > b[2] { b = [0.0; 4]; }
            let mid = ((b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0);
            // the middle of a shape that keeps its form is one more point of it
            if shape.whole { s.x.extend([mid.0, mid.1]); s.next.push(None); s.before.push(None); s.round.push(None); }
            s.bodies.push(Body { from, to: s.next.len(), whole: shape.whole, locked: shape.locked, held: shape.held, pin: shape.pin, mid, size: (b[2] - b[0]).hypot(b[3] - b[1]).max(LEAST) });
        }
        for r in &mut s.round { if let Some(i) = r { *i += s.x.len(); } }
        s.from.push(s.next.len());
        s.x.extend(radii.iter().map(|r| r.0));
        s
    }
    fn radii(&self) -> usize { 2 * self.next.len() }
    fn space(&self) -> Space<'_> {
        let mut of = vec![0; self.x.len()];
        for (i, b) in self.bodies.iter().enumerate() { for p in b.from..b.to { of[2 * p] = i; of[2 * p + 1] = i; if let Some(r) = self.round[p] { of[r] = i; } } }
        Space { bodies: &self.bodies, radii: self.radii(), of }
    }
    fn xy(&self, p: usize) -> (f64, f64) { (self.x[2 * p], self.x[2 * p + 1]) }

    // ---------------------------------------------------------------- what a rule is about

    fn nth(&self, o: &On) -> Option<usize> { let p = self.from.get(o.0)? + o.2; (o.0 < self.bodies.len() && p < self.bodies[o.0].to).then_some(p) }
    /// a point, or a circle's middle
    fn point(&self, o: &On) -> Option<usize> { let p = self.nth(o)?; (o.1 == 'p' || (o.1 == 'c' && self.round[p].is_some())).then_some(p) }
    fn ends(&self, o: &On) -> Option<[usize; 2]> { if o.1 != 'l' { return None; } let p = self.nth(o)?; Some([p, self.next[p]?]) }
    fn radius(&self, o: &On) -> Option<(usize, usize)> { if o.1 != 'c' { return None; } let p = self.nth(o)?; Some((p, self.round[p]?)) }
    /// A spot as the mean of a few values, across and down: a line's is halfway, a shape's the middle of its box
    fn spot(&self, o: &On) -> Option<[Vec<usize>; 2]> {
        if let Some(p) = self.point(o) { return Some([vec![2 * p], vec![2 * p + 1]]); }
        if let Some([a, b]) = self.ends(o) { return Some([vec![2 * a, 2 * b], vec![2 * a + 1, 2 * b + 1]]); }
        if o.1 != 's' { return None; }
        let b = self.bodies.get(o.0)?;
        if b.whole { let p = b.to - 1; return Some([vec![2 * p], vec![2 * p + 1]]); }
        let side = |k: usize, s: f64| (b.from..b.to).max_by(|p, q| { let at = |p: usize| self.x[2 * p + k] * s + self.round[p].map_or(0.0, |r| self.x[r]); at(*p).total_cmp(&at(*q)) }).map(|p| 2 * p + k);
        if b.to == b.from + 1 { return Some([vec![2 * b.from], vec![2 * b.from + 1]]); }
        let two = |k: usize| Some(vec![side(k, -1.0)?, side(k, 1.0)?]);
        Some([two(0)?, two(1)?])
    }

    fn eq(&self, rule: usize, points: &[usize], more: &[usize], f: impl Fn(&[D]) -> D + 'static) -> Eq {
        Eq { rule, vars: points.iter().flat_map(|p| [2 * p, 2 * p + 1]).chain(more.iter().copied()).collect(), f: Box::new(f) }
    }

    /// The equations of one rule. None: what it's about isn't there, or doesn't go with that rule
    fn rule(&self, id: usize, r: &Rule, size: f64) -> Option<Vec<Eq>> {
        use Kind::*;
        let on = &r.on;
        for (i, a) in on.iter().enumerate() { if on[..i].contains(a) { return None; } }
        let at = |p: usize| self.xy(p);
        // which side of a line a point is on now: it stays there
        let side = |p: (f64, f64), l: [usize; 2]| { let (a, b) = (at(l[0]), at(l[1])); if (b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0) < 0.0 { -1.0 } else { 1.0 } };
        let two = || match &on[..] { [a] => self.ends(a), [a, b] => Some([self.point(a)?, self.point(b)?]), _ => None };
        let lines = || match &on[..] { [a, b] => Some((self.ends(a)?, self.ends(b)?)), _ => None };
        let (sin, cos) = r.way.to_radians().sin_cos();
        Some(match r.kind {
            Round => { if on.is_empty() || !on.iter().all(|o| o.1 == 'p' && self.nth(o).is_some_and(|p| self.next[p].is_some() && self.before[p].is_some())) { return None; } vec![] }
            Horizontal | High => {
                let [a, b] = two()?;
                let now = (at(b).1 - at(a).1) * cos - (at(b).0 - at(a).0) * sin;
                let to = if r.kind == Horizontal { 0.0 } else if now < 0.0 { -size } else { size };
                vec![self.eq(id, &[a, b], &[], move |l| (l[3] - l[1]) * cos - (l[2] - l[0]) * sin - to)]
            }
            Vertical | Wide => {
                let [a, b] = two()?;
                let now = (at(b).0 - at(a).0) * cos + (at(b).1 - at(a).1) * sin;
                let to = if r.kind == Vertical { 0.0 } else if now < 0.0 { -size } else { size };
                vec![self.eq(id, &[a, b], &[], move |l| (l[2] - l[0]) * cos + (l[3] - l[1]) * sin - to)]
            }
            Length => vec![self.eq(id, &two()?, &[], move |l| dist(pt(l, 0), pt(l, 1)) - size)],
            Parallel | Perpendicular | Angle => {
                let ([mut a, mut b], [mut c, mut d]) = lines()?;
                let [s, t] = r.turn.unwrap_or_default();
                if s { (a, b) = (b, a); }
                if t { (c, d) = (d, c); }
                let go = |a: usize, b: usize| (at(b).0 - at(a).0, at(b).1 - at(a).1);
                let (u, v) = (go(a, b), go(c, d));
                // as mm at the end of the shorter line, like all the others; by their angle, which finds the way from however far off
                let long = u.0.hypot(u.1).min(v.0.hypot(v.1)).max(1.0);
                let (to, whole) = match r.kind { Parallel => (0.0, PI), Perpendicular => (PI / 2.0, PI), _ => (if u.0 * v.1 - u.1 * v.0 < 0.0 { -size } else { size }.to_radians(), 2.0 * PI) };
                vec![self.eq(id, &[a, b, c, d], &[], move |l| {
                    let (u, v) = (way(pt(l, 0), pt(l, 1)), way(pt(l, 2), pt(l, 3)));
                    let mut a = D::atan2(cross(u, v), dot(u, v)) - to;
                    a.v -= (a.v / whole).round() * whole;
                    a * long
                })]
            }
            Equal => {
                if let Some(([a, b], [c, d])) = lines() { return Some(vec![self.eq(id, &[a, b, c, d], &[], |l| dist(pt(l, 0), pt(l, 1)) - dist(pt(l, 2), pt(l, 3)))]); }
                let [a, b] = &on[..] else { return None };
                vec![self.eq(id, &[], &[self.radius(a)?.1, self.radius(b)?.1], |l| l[0] - l[1])]
            }
            Radius | Diameter => {
                let to = if r.kind == Diameter { size / 2.0 } else { size };
                let [a] = &on[..] else { return None };
                vec![self.eq(id, &[], &[self.radius(a)?.1], move |l| l[0] - to)]
            }
            On => {
                let [p, o] = &on[..] else { return None };
                let p = self.point(p)?;
                if let Some([a, b]) = self.ends(o) { if p == a || p == b { return None; } return Some(vec![self.eq(id, &[p, a, b], &[], |l| off(pt(l, 0), pt(l, 1), pt(l, 2)))]); }
                let (c, r) = self.radius(o)?;
                vec![self.eq(id, &[p, c], &[r], |l| dist(pt(l, 0), pt(l, 1)) - l[4])]
            }
            Apart => {
                let [p, o] = &on[..] else { return None };
                let l = self.ends(o)?;
                let line = self.ends(p);
                let s = |p: usize| side(at(p), l) * size;
                let one = |p: usize| { let s = s(p); self.eq(id, &[p, l[0], l[1]], &[], move |l| off(pt(l, 0), pt(l, 1), pt(l, 2)) - s) };
                // two lines: they run side by side, at that distance
                if let Some([a, b]) = line { if [a, b].iter().any(|p| l.contains(p)) { return None; } let s = s(a); return Some([a, b].map(|p| self.eq(id, &[p, l[0], l[1]], &[], move |l| off(pt(l, 0), pt(l, 1), pt(l, 2)) - s)).into()); }
                let p = self.point(p)?;
                if l.contains(&p) { return None; }
                vec![one(p)]
            }
            Middle => {
                let p = self.spot(on.first()?)?;
                if let [_, a, b] = &on[..] {
                    let mean = |l: &[usize]| l.iter().map(|i| self.x[*i]).sum::<f64>() / l.len() as f64;
                    let now = (mean(&p[0]), mean(&p[1]));
                    let (n, m) = (p[0].len(), p[1].len());
                    let spot = move |l: &[D], k: usize| -> P { let sum = |l: &[D]| l.iter().skip(1).fold(l[0], |a, b| a + *b) * (1.0 / l.len() as f64); (sum(&l[k..k + n]), sum(&l[k + n..k + n + m])) };
                    let more = p.concat();
                    // between two lines, or two points
                    if let (Some(a), Some(b)) = (self.ends(a), self.ends(b)) {
                        let (s, t) = (side(now, a), side(now, b));
                        return Some(vec![self.eq(id, &[a[0], a[1], b[0], b[1]], &more, move |l| off(spot(l, 8), pt(l, 0), pt(l, 1)) * s - off(spot(l, 8), pt(l, 2), pt(l, 3)) * t)]);
                    }
                    let (a, b) = (self.point(a)?, self.point(b)?);
                    let f = |k: usize| self.eq(id, &[a, b], &more, move |l| { let p = spot(l, 4); (if k == 0 { p.0 } else { p.1 }) * 2.0 - l[k] - l[2 + k] });
                    return Some(vec![f(0), f(1)]);
                }
                let [_, b] = &on[..] else { return None };
                let q = self.spot(b)?;
                (0..2).map(|k| {
                    let (n, m) = (p[k].len(), q[k].len());
                    let vars: Vec<usize> = p[k].iter().chain(&q[k]).copied().collect();
                    if p[k].iter().any(|v| q[k].contains(v)) { return None; }
                    Some(self.eq(id, &[], &vars, move |l| l[1..n].iter().fold(l[0], |a, b| a + *b) * (1.0 / n as f64) - l[n + 1..].iter().fold(l[n], |a, b| a + *b) * (1.0 / m as f64)))
                }).collect::<Option<Vec<_>>>()?
            }
            Symmetric => {
                let [p, q, o] = &on[..] else { return None };
                let ([a, b], p, q) = (self.ends(o)?, self.point(p)?, self.point(q)?);
                vec![self.eq(id, &[p, q, a, b], &[], |l| off(pt(l, 0), pt(l, 2), pt(l, 3)) + off(pt(l, 1), pt(l, 2), pt(l, 3))),
                    self.eq(id, &[p, q, a, b], &[], |l| { let u = way(pt(l, 2), pt(l, 3)); dot(u, way(pt(l, 0), pt(l, 1))) / dot(u, u).sqrt() })]
            }
            Tangent => {
                let [a, b] = &on[..] else { return None };
                let (a, b) = if self.ends(b).is_some() { (b, a) } else { (a, b) };
                let (c, r2) = self.radius(b)?;
                if let Some(e) = self.ends(a) {
                    let s = side(at(c), e);
                    return Some(vec![self.eq(id, &[c, e[0], e[1]], &[r2], move |l| off(pt(l, 0), pt(l, 1), pt(l, 2)) * s - l[6])]);
                }
                let (d, r1) = self.radius(a)?;
                // side by side, or one inside the other: as they are now
                let (far, a, b) = ({ let (p, q) = (at(c), at(d)); (p.0 - q.0).hypot(p.1 - q.1) }, self.x[r1], self.x[r2]);
                let (s, t) = if (far - a - b).abs() <= (far - (a - b).abs()).abs() { (1.0, 1.0) } else if a > b { (1.0, -1.0) } else { (-1.0, 1.0) };
                vec![self.eq(id, &[d, c], &[r1, r2], move |l| dist(pt(l, 0), pt(l, 1)) - l[4] * s - l[5] * t)]
            }
        })
    }

    /// A rule's size, in mm or degrees
    fn size(&self, r: &Rule) -> Result<f64, String> {
        if !r.kind.sized() { return Ok(0.0); }
        let v = words::value(r.size.as_deref().unwrap_or(""), &self.names, self.unit, r.kind.long())?;
        if r.kind == Kind::Angle && !(0.01..=179.99).contains(&v) { return Err("An angle has to be between 0 and 180°.".into()); }
        if r.kind == Kind::Round && v == 0.0 { return Ok(0.0); }
        if !(LEAST..=100_000.0).contains(&v) { return Err("That size has to be more than 0.".into()); }
        Ok(v)
    }
    fn equations(&self) -> Result<Vec<Eq>, String> {
        let mut l = vec![];
        for (i, r) in self.rules.iter().enumerate() { l.extend(self.rule(i, r, self.size(r)?).unwrap_or_default()); }
        Ok(l)
    }
    /// What a rule measures now
    fn measure(&self, r: &Rule) -> Option<f64> {
        let far = |a: usize, b: usize| { let (p, q) = (self.xy(a), self.xy(b)); (q.0 - p.0, q.1 - p.1) };
        let two = || match &r.on[..] { [a] => self.ends(a), [a, b] => Some([self.point(a)?, self.point(b)?]), _ => None };
        let (sin, cos) = r.way.to_radians().sin_cos();
        let along = |k: bool| two().map(|[a, b]| { let d = far(a, b); if k { d.0 * cos + d.1 * sin } else { d.1 * cos - d.0 * sin }.abs() });
        match r.kind {
            Kind::Length => two().map(|[a, b]| { let d = far(a, b); d.0.hypot(d.1) }),
            Kind::Wide => along(true),
            Kind::High => along(false),
            Kind::Radius => self.radius(r.on.first()?).map(|c| self.x[c.1]),
            Kind::Diameter => self.radius(r.on.first()?).map(|c| self.x[c.1] * 2.0),
            Kind::Apart => {
                let [p, o] = &r.on[..] else { return None };
                let p = self.point(p).or_else(|| self.ends(p).map(|e| e[0]))?;
                let [a, b] = self.ends(o)?;
                let (u, v) = (far(a, b), far(a, p));
                Some(((u.0 * v.1 - u.1 * v.0) / u.0.hypot(u.1).max(1e-9)).abs())
            }
            Kind::Angle => {
                let [a, b] = &r.on[..] else { return None };
                let ([a, b], [c, d]) = (self.ends(a)?, self.ends(b)?);
                let [s, t] = r.turn.unwrap_or_default();
                let (u, v) = (if s { far(b, a) } else { far(a, b) }, if t { far(d, c) } else { far(c, d) });
                Some((u.0 * v.1 - u.1 * v.0).abs().atan2(u.0 * v.0 + u.1 * v.1).to_degrees())
            }
            _ => None,
        }
    }

    fn proper(&self, x: &[f64]) -> bool {
        x[self.radii()..].iter().all(|r| *r >= LEAST) && self.next.iter().enumerate().all(|(p, n)| n.is_none_or(|n| (x[2 * p] - x[2 * n]).hypot(x[2 * p + 1] - x[2 * n + 1]) >= LEAST))
    }
    /// Meet the rules. False if they can't all be met, and it's as it was
    fn settle(&mut self) -> Result<bool, String> {
        let eqs = self.equations()?;
        let mut x = self.x.clone();
        // what was no line before (two points on the same spot) needn't be one now
        let was = self.proper(&x);
        let mut lines = vec![];
        // lines whose length a rule sets may always change
        let set: BTreeSet<usize> = self.rules.iter().filter(|r| matches!(r.kind, Kind::Length | Kind::Wide | Kind::High | Kind::Equal)).flat_map(|r| &r.on).filter_map(|o| self.ends(o)).map(|e| e[0]).collect();
        for (i, b) in self.bodies.iter().enumerate().filter(|(_, b)| !b.whole && !b.locked) {
            for p in b.from..b.to {
                let Some(n) = self.next[p] else { continue };
                let (u, v) = (self.x[2 * n] - self.x[2 * p], self.x[2 * n + 1] - self.x[2 * p + 1]);
                let long = u.hypot(v).max(1e-9);
                let (u, v) = (u / long, v / long);
                lines.push(Line { body: i, first: p == b.from, way: self.eq(usize::MAX, &[p, n], &[], move |l| (l[3] - l[1]) * u - (l[2] - l[0]) * v), size: self.eq(usize::MAX, &[p, n], &[], move |l| (l[2] - l[0]) * u + (l[3] - l[1]) * v - long), long: if set.contains(&p) { f64::MAX } else { long } });
            }
        }
        let ok = self.space().solve(&mut x, &eqs, &lines, &|x| !was || self.proper(x));
        if ok { self.x = x; }
        Ok(ok)
    }
    /// The rules that stand in the way: without any one of them, all the others can be met
    fn against(&mut self, but: Option<usize>) -> Vec<usize> {
        let near: BTreeSet<usize> = match (but, self.equations()) {
            (Some(b), Ok(eqs)) => self.space().groups(&eqs).into_iter().map(|(l, _)| l.into_iter().map(|i| eqs[i].rule).collect::<BTreeSet<_>>()).find(|l| l.contains(&b)).unwrap_or_default(),
            _ => (0..self.rules.len()).collect(),
        };
        let all = self.rules.clone();
        let was = self.x.clone();
        near.into_iter().filter(|i| Some(*i) != but).take(60).filter(|i| {
            self.rules[*i].on.clear();
            let ok = self.settle().unwrap_or(false);
            self.rules[*i] = all[*i].clone();
            self.x.copy_from_slice(&was);
            ok
        }).collect()
    }

    /// Whether rounded corners have room on the lines they're between
    fn rounds_fit(&self) -> Result<bool, String> {
        let mut cut: BTreeMap<usize, f64> = BTreeMap::new();
        for r in self.rules.iter().filter(|r| r.kind == Kind::Round) {
            let v = self.size(r)?;
            for o in &r.on {
                let Some(p) = self.nth(o) else { continue };
                let (Some(a), Some(b)) = (self.before[p], self.next[p]) else { continue };
                let (p0, a, b) = (self.xy(p), self.xy(a), self.xy(b));
                let (u, w) = ((a.0 - p0.0, a.1 - p0.1), (b.0 - p0.0, b.1 - p0.1));
                let half = (u.0 * w.1 - u.1 * w.0).abs().atan2(u.0 * w.0 + u.1 * w.1) / 2.0;
                cut.insert(p, if r.cove { v } else { v / half.tan().max(1e-9) });
            }
        }
        Ok(cut.iter().all(|(p, t)| [self.next[*p], self.before[*p]].into_iter().flatten().all(|q| {
            let (a, b) = (self.xy(*p), self.xy(q));
            t + cut.get(&q).unwrap_or(&0.0) <= (a.0 - b.0).hypot(a.1 - b.1) + 1e-6
        })))
    }
}

/// Bring the shapes to where the rules want them
pub fn sketch(ask: Ask) -> Answer {
    let mut out = Answer::default();
    match work(ask, &mut out) { Ok(()) => out, Err(t) => Answer { trouble: Some(t.text), against: t.rules, ..Answer::default() } }
}

fn work(ask: Ask, out: &mut Answer) -> Result<(), Trouble> {
    let Ask { unit, mut params, was, shapes, mut rules, changed, new } = ask;
    if let Some(was) = &was { follow(&mut params, &mut rules, was, unit)?; }
    let names = sizes(&params, unit)?;
    // pasted into a project that doesn't have its parameters: the number it had stays
    for (i, r) in rules.iter_mut().enumerate() {
        let Some(s) = &r.size else { continue };
        if r.v > 0.0 && Some(i) != changed && words::names(s).iter().any(|n| !names.contains_key(n)) { r.size = Some(shown(if r.kind.long() { r.v / unit } else { r.v })); }
    }
    let mut s = Sketch::new(unit, &shapes, rules, names);
    if let Some(r) = changed.and_then(|i| s.rules.get(i)) { let v = s.size(r)?; if s.rule(0, r, v).is_none() { return Err(FITS_NOT.into()); } }
    for i in 0..s.rules.len() {
        let r = &s.rules[i];
        let number = r.size.as_ref().is_some_and(|t| words::names(t).is_empty());
        if number && Some(i) != changed && !r.on.is_empty() && r.on.iter().all(|o| shapes.get(o.0).is_some_and(|b| b.resized)) {
            if let Some(v) = s.measure(r) { s.rules[i].size = Some(shown(if r.kind.long() { v / unit } else { v })); }
        }
    }
    if !s.settle()? {
        let rules = s.against(changed);
        return Err(Trouble { text: if rules.is_empty() { "The rules can't all be met that way.".into() } else { "That doesn't go with the rules shown in red.".into() }, rules });
    }
    if let (true, Some(i)) = (new, changed) {
        let eqs = s.equations()?;
        let count = eqs.iter().filter(|e| e.rule == i).count();
        let space = s.space();
        let near = space.groups(&eqs).into_iter().map(|g| g.0).find(|l| l.iter().any(|k| eqs[*k].rule == i)).unwrap_or_default();
        let rank = |all: bool| space.rank(&s.x, &near.iter().map(|k| &eqs[*k]).filter(|e| all || e.rule != i).collect::<Vec<_>>());
        if count > 0 && rank(true) < rank(false) + count { return Err("That already follows from the other rules.".into()); }
    }
    // while a shape is being made smaller, its corners give way; typed sizes have to fit
    if (changed.is_some() || was.is_some()) && !s.rounds_fit()? { return Err("That's too round for these corners.".into()); }
    let mut p = 0;
    out.shapes = shapes;
    for shape in &mut out.shapes {
        for part in &mut shape.parts { for q in &mut part.pts { let (x, y) = s.xy(p); *q = [x, y]; if let Some(r) = s.round[p] { part.r = Some(s.x[r]); } p += 1; } }
        if shape.whole { p += 1; }
    }
    for r in &s.rules { out.rules.push(Sized { size: r.size.clone(), v: s.size(r)?, by: r.size.as_ref().is_some_and(|t| !words::names(t).is_empty()) }); }
    out.values = params.iter().map(|p| s.names.get(&p.name).map(|v| (v.v, v.power == 1))).collect();
    out.params = params;
    Ok(())
}

/// A number as short as it can be, to four decimals
fn shown(v: f64) -> String {
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() { "0".into() } else { s.into() }
}
